import { BadGatewayException, ForbiddenException } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import type { UpdateMeliProductResult } from 'src/core/adapters/repositories/mercadolibre/products/get/IMeliProductDetailRepository';
import { MeliRateLimitException } from 'src/core/drivers/repositories/mercadolibre/http/error/meliHttpError';
import {
  MeliProductUpdateJobContext,
  MeliProductUpdateProcessor,
  MeliProductUpdater,
} from './meli-product-update.processor';
import { MeliProductChanges } from './meli-product-update.queue';
import { IMeliProductUpdateState } from './meli-product-update-state';

/** Lo pendiente del ítem MLA1 en memoria; clearApplied borra solo lo que no cambió */
const createState = (initial: MeliProductChanges) => {
  let pending: MeliProductChanges = { ...initial };
  const state: IMeliProductUpdateState = {
    setPending: (_appKey, _itemId, changes) => {
      pending = { ...pending, ...changes };
      return Promise.resolve();
    },
    getPending: () => Promise.resolve({ ...pending }),
    clearApplied: (_appKey, _itemId, applied) => {
      for (const [field, value] of Object.entries(applied)) {
        const key = field as keyof MeliProductChanges;
        if (pending[key] === value) delete pending[key];
      }
      return Promise.resolve();
    },
  };
  return { state, pending: () => pending };
};

const createContext = () => {
  const rateLimit = jest.fn(() => Promise.resolve());
  const context: MeliProductUpdateJobContext = {
    job: {
      data: {
        itemId: 'MLA1',
        appKey: 'promotions-engine-api',
        batchId: 'batch',
      },
    },
    rateLimit,
  };
  return { context, rateLimit };
};

const meliResult = (
  fields: Partial<UpdateMeliProductResult> = {},
): UpdateMeliProductResult => ({
  id: 'MLA1',
  appKey: 'promotions-engine-api',
  price: 200,
  status: 'active',
  availableQuantity: 4,
  lastUpdated: '2026-12-11T10:00:00.000Z',
  ...fields,
});

const updaterReturning = (
  run: () => Promise<UpdateMeliProductResult | null>,
) => {
  const updateProduct = jest.fn(run);
  const updater: MeliProductUpdater = { updateProduct };
  return Object.assign(updater, { updateProduct });
};

describe('MeliProductUpdateProcessor', () => {
  it('writes what is pending for the item in one call and clears it', async () => {
    const { state, pending } = createState({
      price: 200,
      availableQuantity: 4,
    });
    const updater = updaterReturning(() => Promise.resolve(meliResult()));

    const result = await new MeliProductUpdateProcessor(state, updater).process(
      createContext().context,
    );

    expect(updater.updateProduct).toHaveBeenCalledWith(
      'MLA1',
      { price: 200, availableQuantity: 4 },
      'promotions-engine-api',
    );
    expect(result).toMatchObject({
      applied: { price: 200, availableQuantity: 4 },
      meli: { price: 200, availableQuantity: 4 },
    });
    expect(pending()).toEqual({});
  });

  it('keeps a value that changed while it was being written', async () => {
    const { state, pending } = createState({ price: 100 });
    const updater = updaterReturning(async () => {
      // Llega un precio nuevo mientras se escribe el anterior
      await state.setPending('promotions-engine-api', 'MLA1', { price: 300 });
      return meliResult({ price: 100 });
    });

    await new MeliProductUpdateProcessor(state, updater).process(
      createContext().context,
    );

    expect(pending()).toEqual({ price: 300 });
  });

  it('does not call Mercado Libre when a previous job already applied everything', async () => {
    const { state } = createState({});
    const updater = updaterReturning(() => Promise.resolve(meliResult()));

    const result = await new MeliProductUpdateProcessor(state, updater).process(
      createContext().context,
    );

    expect(updater.updateProduct).not.toHaveBeenCalled();
    expect(result).toMatchObject({ applied: {}, meli: null });
  });

  it('on a 429 pauses the queue for Retry-After and keeps the value pending', async () => {
    const { state, pending } = createState({ price: 100 });
    const updater = updaterReturning(() =>
      Promise.reject(new MeliRateLimitException(30, '/items/MLA1')),
    );
    const { context, rateLimit } = createContext();

    await expect(
      new MeliProductUpdateProcessor(state, updater).process(context),
    ).rejects.toThrow('bullmq:rateLimitExceeded');

    expect(rateLimit).toHaveBeenCalledWith(30_000);
    expect(pending()).toEqual({ price: 100 });
  });

  it('does not retry nor keep a value Mercado Libre rejected (400 inside a 502)', async () => {
    const { state, pending } = createState({ availableQuantity: 1 });
    const updater = updaterReturning(() =>
      Promise.reject(
        new BadGatewayException({
          message: 'Mercado Libre could not update item MLA1',
          meliStatus: 400,
          meliResponse: { message: 'item.available_quantity.invalid' },
        }),
      ),
    );

    const error: unknown = await new MeliProductUpdateProcessor(state, updater)
      .process(createContext().context)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain(
      'item.available_quantity.invalid',
    );
    expect(pending()).toEqual({});
  });

  it('does not retry a 403 nor a missing item', async () => {
    for (const updater of [
      updaterReturning(() =>
        Promise.reject(new ForbiddenException({ meliStatus: 403 })),
      ),
      updaterReturning(() => Promise.resolve(null)),
    ]) {
      const { state, pending } = createState({ price: 100 });

      await expect(
        new MeliProductUpdateProcessor(state, updater).process(
          createContext().context,
        ),
      ).rejects.toBeInstanceOf(UnrecoverableError);
      expect(pending()).toEqual({});
    }
  });

  it('lets BullMQ retry network errors, 5xx and optimistic locking (409), keeping the value', async () => {
    for (const error of [
      new BadGatewayException({ meliStatus: 500 }),
      new BadGatewayException({ meliStatus: 409 }),
      new Error('socket hang up'),
    ]) {
      const { state, pending } = createState({ price: 100 });

      const caught: unknown = await new MeliProductUpdateProcessor(
        state,
        updaterReturning(() => Promise.reject(error)),
      )
        .process(createContext().context)
        .catch((value: unknown) => value);

      expect(caught).toBe(error);
      expect(pending()).toEqual({ price: 100 });
    }
  });
});
