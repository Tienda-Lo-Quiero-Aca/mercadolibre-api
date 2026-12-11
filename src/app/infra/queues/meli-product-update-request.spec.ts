import { BadRequestException } from '@nestjs/common';
import {
  BULK_UPDATE_MAX_ITEMS,
  parseBulkUpdateRequest,
} from './meli-product-update-request';

const errorsOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse();
  }
  throw new Error('expected a BadRequestException');
};

describe('parseBulkUpdateRequest', () => {
  it('accepts price, status and availableQuantity, with appKey default', () => {
    expect(
      parseBulkUpdateRequest({
        items: [
          { itemId: 'MLA1', price: 1500.5 },
          { itemId: ' MLA2 ', status: 'paused', availableQuantity: 0 },
        ],
      }),
    ).toEqual({
      appKey: 'default',
      items: [
        { itemId: 'MLA1', changes: { price: 1500.5 } },
        { itemId: 'MLA2', changes: { status: 'paused', availableQuantity: 0 } },
      ],
    });
  });

  it('merges a repeated itemId, the later entry winning field by field', () => {
    const parsed = parseBulkUpdateRequest({
      appKey: 'promotions-engine-api',
      items: [
        { itemId: 'MLA1', price: 100, availableQuantity: 3 },
        { itemId: 'MLA1', price: 200 },
      ],
    });

    expect(parsed).toEqual({
      appKey: 'promotions-engine-api',
      items: [
        { itemId: 'MLA1', changes: { price: 200, availableQuantity: 3 } },
      ],
    });
  });

  it('rejects the whole request and reports every invalid item', () => {
    const response = errorsOf(() =>
      parseBulkUpdateRequest({
        items: [
          { itemId: 'MLA1', price: 100 },
          { itemId: 'nope', price: 100 },
          { itemId: 'MLA3', price: 0 },
          { itemId: 'MLA4', status: 'deleted' },
          { itemId: 'MLA5', availableQuantity: 1.5 },
          { itemId: 'MLA6' },
          { itemId: 'MLA7', price: '100' },
        ],
      }),
    );

    expect(response).toMatchObject({
      message: 'Invalid items: nothing was queued',
      errors: [
        { index: 1, itemId: 'nope' },
        {
          index: 2,
          itemId: 'MLA3',
          message: 'price must be a positive number',
        },
        { index: 3, itemId: 'MLA4' },
        { index: 4, itemId: 'MLA5' },
        { index: 5, itemId: 'MLA6' },
        { index: 6, itemId: 'MLA7' },
      ],
    });
  });

  it('rejects an unknown appKey, an empty list and too many items', () => {
    expect(() =>
      parseBulkUpdateRequest({
        appKey: 'other',
        items: [{ itemId: 'MLA1', price: 1 }],
      }),
    ).toThrow('Unsupported appKey "other"');
    expect(() => parseBulkUpdateRequest({ items: [] })).toThrow(
      'items must be a non-empty array',
    );
    expect(() => parseBulkUpdateRequest(undefined)).toThrow(
      BadRequestException,
    );
    expect(() =>
      parseBulkUpdateRequest({
        items: Array.from({ length: BULK_UPDATE_MAX_ITEMS + 1 }, (_, i) => ({
          itemId: `MLA${i + 1}`,
          price: 1,
        })),
      }),
    ).toThrow(`at most ${BULK_UPDATE_MAX_ITEMS}`);
  });
});
