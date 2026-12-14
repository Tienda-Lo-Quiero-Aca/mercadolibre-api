import { BadGatewayException } from '@nestjs/common';
import { MeliProductDetailRepository } from './MeliProductDetailRepository';

const item = (id: string) => ({ id, title: `Item ${id}` });
// Mock asíncrono como el cliente HTTP real
const respond = <A extends unknown[], R>(fn: (...args: A) => R) =>
  jest.fn((...args: A) => Promise.resolve(fn(...args)));
const isMultiGet = (path: string) => path.startsWith('/items?ids=');
const multiGetIds = (path: string) =>
  decodeURIComponent(path.split('ids=')[1]).split(',');

const createRepository = (http: Record<string, jest.Mock>) => {
  const repo = new MeliProductDetailRepository(http as never);
  // Los reintentos del multiget no esperan en los tests
  jest.spyOn(repo as never, 'sleep').mockResolvedValue(undefined as never);
  return repo;
};

describe('MeliProductDetailRepository.getProductsDetail', () => {
  it('returns every item from the multiget, in the requested order', async () => {
    const http = {
      get: respond((path: string) => {
        if (isMultiGet(path)) {
          return multiGetIds(path)
            .reverse()
            .map((id) => ({ code: 200, body: item(id) }));
        }
        return null;
      }),
      getWithMeta: jest.fn(),
    };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA2', 'MLA3']);

    expect(result.map((product) => product.id)).toEqual([
      'MLA1',
      'MLA2',
      'MLA3',
    ]);
    expect(http.getWithMeta).not.toHaveBeenCalled();
  });

  it('retries a multiget that Mercado Libre rejected (403 Resource deprecated)', async () => {
    let multiGetCalls = 0;
    const http = {
      get: respond((path: string) => {
        if (!isMultiGet(path)) return null;
        multiGetCalls++;
        // El handler convierte el 403 en null
        return multiGetCalls < 3
          ? null
          : multiGetIds(path).map((id) => ({ code: 200, body: item(id) }));
      }),
      getWithMeta: jest.fn(),
    };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA2']);

    expect(multiGetCalls).toBe(3);
    expect(result).toHaveLength(2);
    expect(http.getWithMeta).not.toHaveBeenCalled();
  });

  it('fetches the items one by one when the multiget keeps being rejected', async () => {
    const http = {
      get: respond(() => null),
      getWithMeta: respond((path: string) => ({
        status: 200,
        data: item(path.replace('/items/', '')),
      })),
    };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA2', 'MLA3']);

    expect(result.map((product) => product.id)).toEqual([
      'MLA1',
      'MLA2',
      'MLA3',
    ]);
    expect(http.getWithMeta).toHaveBeenCalledTimes(3);
  });

  it('omits an item only when Mercado Libre confirms it does not exist (404)', async () => {
    const http = {
      get: respond((path: string) =>
        isMultiGet(path)
          ? [
              { code: 200, body: item('MLA1') },
              { code: 404, body: { message: 'not found' } },
            ]
          : null,
      ),
      getWithMeta: respond(() => ({ status: 404, data: null })),
    };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA404']);

    expect(result.map((product) => product.id)).toEqual(['MLA1']);
    expect(http.getWithMeta).toHaveBeenCalledWith('/items/MLA404');
  });

  it('returns [] only when Mercado Libre confirms none of the items exist', async () => {
    const http = {
      get: respond(() => null),
      getWithMeta: respond(() => ({ status: 404, data: null })),
    };
    const repo = createRepository(http);

    expect(await repo.getProductsDetail(['MLA1', 'MLA2'])).toEqual([]);
  });

  it('fails with 502 and the unresolved ids instead of answering a partial list', async () => {
    const http = {
      get: respond((path: string) =>
        isMultiGet(path) ? [{ code: 200, body: item('MLA1') }] : null,
      ),
      getWithMeta: respond(() => ({ status: 403, data: null })),
    };
    const repo = createRepository(http);

    const error = await repo
      .getProductsDetail(['MLA1', 'MLA2'])
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).getResponse()).toMatchObject({
      unresolvedIds: ['MLA2'],
    });
  });

  it('fails with 502 when Mercado Libre does not answer anything at all', async () => {
    const http = {
      get: respond(() => null),
      getWithMeta: respond(() => null),
    };
    const repo = createRepository(http);

    await expect(
      repo.getProductsDetail(['MLA1', 'MLA2', 'MLA3']),
    ).rejects.toThrow(BadGatewayException);
  });
});

describe('MeliProductDetailRepository.updateProduct', () => {
  it('sends the fields in a single PUT, mapping availableQuantity', async () => {
    const http = {
      putWithMeta: respond(() => ({
        status: 200,
        data: {
          id: 'MLA1',
          price: 200,
          status: 'paused',
          available_quantity: 0,
          sub_status: ['out_of_stock'],
          last_updated: '2026-12-11T10:00:00.000Z',
        },
      })),
      get: jest.fn(),
    };
    const repo = createRepository(http);

    const result = await repo.updateProduct(
      'MLA1',
      { price: 200, status: 'paused', availableQuantity: 0 },
      'promotions-engine-api',
    );

    expect(http.get).not.toHaveBeenCalled();
    expect(http.putWithMeta).toHaveBeenCalledWith(
      '/items/MLA1',
      { price: 200, status: 'paused', available_quantity: 0 },
      { appKey: 'promotions-engine-api' },
    );
    expect(result).toEqual({
      id: 'MLA1',
      appKey: 'promotions-engine-api',
      price: 200,
      status: 'paused',
      availableQuantity: 0,
      originalPrice: null,
      subStatus: ['out_of_stock'],
      lastUpdated: '2026-12-11T10:00:00.000Z',
    });
  });

  it('returns null for a missing item and a 502 with meliStatus when ML rejects it', async () => {
    const notFound = createRepository({
      putWithMeta: respond(() => ({ status: 404, data: null })),
    });
    await expect(notFound.updateProduct('MLA1', { price: 1 })).resolves.toBe(
      null,
    );

    const rejected = createRepository({
      putWithMeta: respond(() => ({
        status: 400,
        data: { message: 'item.price.invalid' },
      })),
    });
    const error: unknown = await rejected
      .updateProduct('MLA1', { price: 1 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BadGatewayException);
    expect((error as BadGatewayException).getResponse()).toMatchObject({
      operation: 'update',
      meliStatus: 400,
      meliResponse: { message: 'item.price.invalid' },
    });
  });

  describe('includeDescription', () => {
    const isDescription = (path: string) => path.endsWith('/description');
    const buildHttp = () => ({
      get: respond((path: string) => {
        if (isMultiGet(path)) {
          return multiGetIds(path).map((id) => ({ code: 200, body: item(id) }));
        }
        if (isDescription(path)) {
          return { plain_text: `Descripcion de ${path.split('/')[2]}` };
        }
        return null;
      }),
      getWithMeta: jest.fn(),
    });
    const descriptionCalls = (http: { get: jest.Mock }) =>
      http.get.mock.calls.filter(([path]) => isDescription(path as string))
        .length;

    it('por defecto pide la descripcion de cada item', async () => {
      const http = buildHttp();
      const repo = createRepository(http);

      const result = await repo.getProductsDetail(['MLA1', 'MLA2']);

      expect(descriptionCalls(http)).toBe(2);
      expect(result[0].description).toBe('Descripcion de MLA1');
    });

    it('con includeDescription false no la pide y el campo no viene', async () => {
      const http = buildHttp();
      const repo = createRepository(http);

      const result = await repo.getProductsDetail(['MLA1', 'MLA2'], {
        includeDescription: false,
      });

      expect(descriptionCalls(http)).toBe(0);
      expect(result.map((product) => product.id)).toEqual(['MLA1', 'MLA2']);
      expect(result[0].description).toBeUndefined();
    });
  });
});
