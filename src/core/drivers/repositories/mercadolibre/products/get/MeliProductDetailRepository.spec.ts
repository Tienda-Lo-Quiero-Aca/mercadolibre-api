import { BadGatewayException } from '@nestjs/common';
import { MeliProductDetailRepository } from './MeliProductDetailRepository';

const item = (id: string) => ({ id, title: `Item ${id}` });
// Mock asíncrono como el cliente HTTP real
const respond = <A extends unknown[], R>(fn: (...args: A) => R) =>
  jest.fn((...args: A) => Promise.resolve(fn(...args)));

const createRepository = (http: Record<string, jest.Mock>) => {
  const repo = new MeliProductDetailRepository(http as never);
  // Los reintentos de los PUT no esperan en los tests
  jest.spyOn(repo as never, 'sleep').mockResolvedValue(undefined as never);
  return repo;
};

describe('MeliProductDetailRepository.getProductsDetail', () => {
  const found = (path: string) => ({
    status: 200,
    data: item(decodeURIComponent(path.replace('/items/', ''))),
  });

  it('pide cada publicacion de a una y devuelve el orden pedido, sin multiget', async () => {
    const http = { get: jest.fn(), getWithMeta: respond(found) };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA2', 'MLA3']);

    expect(result.map((product) => product.id)).toEqual([
      'MLA1',
      'MLA2',
      'MLA3',
    ]);
    expect(http.getWithMeta).toHaveBeenCalledTimes(3);
    const paths = [
      ...(http.get.mock.calls as [string][]),
      ...(http.getWithMeta.mock.calls as [string][]),
    ].map(([path]) => path);
    expect(paths.some((path) => path.startsWith('/items?ids='))).toBe(false);
  });

  it('pide varias a la vez, pero no mas de 10', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const http = {
      get: jest.fn(),
      getWithMeta: jest.fn(async (path: string) => {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return found(path);
      }),
    };
    const repo = createRepository(http);
    const ids = Array.from({ length: 20 }, (_, i) => `MLA${i + 1}`);

    const result = await repo.getProductsDetail(ids);

    expect(result).toHaveLength(20);
    expect(maxInFlight).toBe(10);
  });

  it('omite una publicacion solo cuando Mercado Libre confirma que no existe (404)', async () => {
    const http = {
      get: jest.fn(),
      getWithMeta: respond((path: string) =>
        path.endsWith('MLA404') ? { status: 404, data: null } : found(path),
      ),
    };
    const repo = createRepository(http);

    const result = await repo.getProductsDetail(['MLA1', 'MLA404']);

    expect(result.map((product) => product.id)).toEqual(['MLA1']);
  });

  it('devuelve [] solo cuando Mercado Libre confirma que ninguna existe', async () => {
    const http = {
      get: jest.fn(),
      getWithMeta: respond(() => ({ status: 404, data: null })),
    };
    const repo = createRepository(http);

    expect(await repo.getProductsDetail(['MLA1', 'MLA2'])).toEqual([]);
  });

  it.each([403, 410])(
    'falla con 502 y los ids sin resolver ante un %i, en vez de una lista parcial',
    async (status) => {
      const http = {
        get: jest.fn(),
        getWithMeta: respond((path: string) =>
          path.endsWith('MLA2') ? { status, data: null } : found(path),
        ),
      };
      const repo = createRepository(http);

      const error = await repo
        .getProductsDetail(['MLA1', 'MLA2'])
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadGatewayException);
      expect((error as BadGatewayException).getResponse()).toMatchObject({
        unresolvedIds: ['MLA2'],
      });
    },
  );

  it('falla con 502 cuando Mercado Libre no responde nada', async () => {
    const http = { get: jest.fn(), getWithMeta: respond(() => null) };
    const repo = createRepository(http);

    await expect(
      repo.getProductsDetail(['MLA1', 'MLA2', 'MLA3']),
    ).rejects.toThrow(BadGatewayException);
  });
});

describe('MeliProductDetailRepository.getSalePrices', () => {
  const salePrice = (path: string) => {
    const id = path.split('/')[2];
    return {
      status: 200,
      data:
        id === 'MLA1'
          ? {
              amount: 1485900,
              regular_amount: 1651000,
              currency_id: 'ARS',
              reference_date: '2026-12-23T15:16:40Z',
              metadata: {
                campaign_id: 'P-MLA18325002',
                promotion_id: 'OFFER-MLA1-1',
                promotion_type: 'campaign',
              },
            }
          : {
              amount: 979999,
              regular_amount: null,
              currency_id: 'ARS',
              reference_date: '2026-12-23T15:16:40Z',
              metadata: {},
            },
    };
  };

  it('pide sale_price del canal marketplace y mapea promo y sin promo, en el orden pedido', async () => {
    const http = { getWithMeta: respond(salePrice) };
    const repo = createRepository(http);

    const result = await repo.getSalePrices(['MLA2', 'MLA1', 'MLA2']);

    expect(http.getWithMeta).toHaveBeenCalledTimes(2);
    expect(http.getWithMeta).toHaveBeenCalledWith(
      '/items/MLA1/sale_price?context=channel_marketplace',
    );
    expect(result).toEqual([
      {
        id: 'MLA2',
        amount: 979999,
        regularAmount: null,
        currency: 'ARS',
        promotionId: null,
        promotionType: null,
        campaignId: null,
        referenceDate: '2026-12-23T15:16:40Z',
      },
      {
        id: 'MLA1',
        amount: 1485900,
        regularAmount: 1651000,
        currency: 'ARS',
        promotionId: 'OFFER-MLA1-1',
        promotionType: 'campaign',
        campaignId: 'P-MLA18325002',
        referenceDate: '2026-12-23T15:16:40Z',
      },
    ]);
  });

  it('omite solo las que Mercado Libre confirma que no existen (404)', async () => {
    const http = {
      getWithMeta: respond((path: string) =>
        path.includes('MLA404') ? { status: 404, data: null } : salePrice(path),
      ),
    };
    const repo = createRepository(http);

    const result = await repo.getSalePrices(['MLA1', 'MLA404']);

    expect(result.map((price) => price.id)).toEqual(['MLA1']);
  });

  it.each([403, 410])(
    'falla con 502 y los ids sin resolver ante un %i',
    async (status) => {
      const http = {
        getWithMeta: respond((path: string) =>
          path.includes('MLA2') ? { status, data: null } : salePrice(path),
        ),
      };
      const repo = createRepository(http);

      const error = await repo
        .getSalePrices(['MLA1', 'MLA2'])
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadGatewayException);
      expect((error as BadGatewayException).getResponse()).toMatchObject({
        unresolvedIds: ['MLA2'],
      });
    },
  );

  it('sin ids no llama a Mercado Libre', async () => {
    const http = { getWithMeta: jest.fn() };
    const repo = createRepository(http);

    expect(await repo.getSalePrices([' ', ''])).toEqual([]);
    expect(http.getWithMeta).not.toHaveBeenCalled();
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
      get: respond((path: string) =>
        isDescription(path)
          ? { plain_text: `Descripcion de ${path.split('/')[2]}` }
          : null,
      ),
      getWithMeta: respond((path: string) => ({
        status: 200,
        data: item(path.replace('/items/', '')),
      })),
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
