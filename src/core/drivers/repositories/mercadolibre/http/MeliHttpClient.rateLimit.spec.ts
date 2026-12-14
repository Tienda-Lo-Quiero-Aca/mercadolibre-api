import type { AxiosAdapter, AxiosInstance } from 'axios';
import type { GetValidMeliAccessTokenInteractor } from 'src/core/interactors/GetValidMeliAccessTokenInteractor';
import { MeliRateLimitException } from './error/meliHttpError';
import { MeliHttpClient } from './MeliHttpClient';

/** Cliente con la respuesta de Mercado Libre fija (sin red) */
const clientAnswering = (
  status: number,
  headers: Record<string, string> = {},
) => {
  const getToken = {
    execute: jest.fn(() => Promise.resolve('APP_USR-token')),
  } as unknown as GetValidMeliAccessTokenInteractor;
  const client = new MeliHttpClient(getToken);

  const adapter: AxiosAdapter = (config) =>
    Promise.resolve({
      status,
      statusText: '',
      headers,
      config,
      data: { message: `status ${status}` },
      request: {},
    });
  (client as unknown as { client: AxiosInstance }).client.defaults.adapter =
    adapter;

  return client;
};

describe('MeliHttpClient: 429 de Mercado Libre', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('putWithMeta lo convierte en MeliRateLimitException con el Retry-After', async () => {
    const client = clientAnswering(429, { 'retry-after': '7' });

    const error = await client
      .putWithMeta('/items/MLA1', { price: 1 })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(MeliRateLimitException);
    expect((error as MeliRateLimitException).retryAfterSeconds).toBe(7);
  });

  it('putWithMeta sigue devolviendo los demás 4xx como respuesta', async () => {
    const client = clientAnswering(400);

    await expect(
      client.putWithMeta('/items/MLA1', { price: 1 }),
    ).resolves.toMatchObject({ status: 400 });
  });

  it('postWithMeta no cambia: el 429 vuelve como respuesta', async () => {
    const client = clientAnswering(429, { 'retry-after': '7' });

    await expect(
      client.postWithMeta('/seller-promotions/items/MLA1', {}),
    ).resolves.toMatchObject({ status: 429 });
  });
});
