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
  const updateData = jest.fn(() => Promise.resolve());
  const context: MeliProductUpdateJobContext = {
    job: {
      data: {
        itemId: 'MLA1',
        appKey: 'promotions-engine-api',
        batchId: 'batch',
      },
      updateData,
    },
    rateLimit,
  };
  return { context, rateLimit, updateData };
};

const meliResult = (
  fields: Partial<UpdateMeliProductResult> = {},
): UpdateMeliProductResult => ({
  id: 'MLA1',
  appKey: 'promotions-engine-api',
  price: 200,
  status: 'active',
  availableQuantity: 4,
  originalPrice: null,
  subStatus: [],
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

describe('MeliProductUpdateProcessor: Mercado Libre answers OK but keeps another value', () => {
  it('fails without retry, saying what was requested and what ML has, and drops the value', async () => {
    const { state, pending } = createState({ status: 'active', price: 200 });
    // Ítem con la foto en proceso: ML aplica el precio pero lo deja pausado
    const updater = updaterReturning(() =>
      Promise.resolve(
        meliResult({
          status: 'paused',
          price: 200,
          subStatus: ['picture_download_pending'],
        }),
      ),
    );

    const error = await new MeliProductUpdateProcessor(state, updater)
      .process(createContext().context)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(UnrecoverableError);
    expect(JSON.parse((error as Error).message)).toEqual({
      message: 'Mercado Libre did not apply status to MLA1',
      requested: { status: 'active', price: 200 },
      meli: {
        price: 200,
        originalPrice: null,
        status: 'paused',
        availableQuantity: 4,
        subStatus: ['picture_download_pending'],
        lastUpdated: '2026-12-11T10:00:00.000Z',
      },
    });
    expect(pending()).toEqual({});
  });

  it('does not treat a field ML did not return (null) as not applied', async () => {
    const { state } = createState({ availableQuantity: 9 });
    const updater = updaterReturning(() =>
      Promise.resolve(meliResult({ availableQuantity: null })),
    );

    const result = await new MeliProductUpdateProcessor(state, updater).process(
      createContext().context,
    );

    expect(result.applied).toEqual({ availableQuantity: 9 });
  });

  it('takes the price as applied when ML keeps it as original_price (item in promotion)', async () => {
    const { state, pending } = createState({ price: 1000 });
    const updater = updaterReturning(() =>
      Promise.resolve(meliResult({ price: 800, originalPrice: 1000 })),
    );

    const result = await new MeliProductUpdateProcessor(state, updater).process(
      createContext().context,
    );

    expect(result).toMatchObject({
      applied: { price: 1000 },
      meli: { price: 800, originalPrice: 1000 },
    });
    expect(pending()).toEqual({});
  });

  it('still fails when the price is neither price nor original_price', async () => {
    const { state } = createState({ price: 1000 });
    const updater = updaterReturning(() =>
      Promise.resolve(meliResult({ price: 800, originalPrice: 900 })),
    );

    await expect(
      new MeliProductUpdateProcessor(state, updater).process(
        createContext().context,
      ),
    ).rejects.toThrow('Mercado Libre did not apply price to MLA1');
  });
});

describe('MeliProductUpdateProcessor: jobData.changes', () => {
  it('shows in the job what this attempt reads from Redis, before writing', async () => {
    const { state } = createState({ price: 300, availableQuantity: 2 });
    const { context, updateData } = createContext();
    const updater = updaterReturning(() => {
      expect(updateData).toHaveBeenCalled();
      return Promise.resolve(meliResult({ price: 300, availableQuantity: 2 }));
    });

    await new MeliProductUpdateProcessor(state, updater).process(context);

    expect(updateData).toHaveBeenCalledWith({
      itemId: 'MLA1',
      appKey: 'promotions-engine-api',
      batchId: 'batch',
      changes: { price: 300, availableQuantity: 2 },
    });
  });

  it('still writes to Mercado Libre if updating jobData fails', async () => {
    const { state } = createState({ price: 300 });
    const { context, updateData } = createContext();
    updateData.mockRejectedValueOnce(new Error('redis hiccup'));
    const updater = updaterReturning(() =>
      Promise.resolve(meliResult({ price: 300 })),
    );

    const result = await new MeliProductUpdateProcessor(state, updater).process(
      context,
    );

    expect(result.applied).toEqual({ price: 300 });
  });
});
