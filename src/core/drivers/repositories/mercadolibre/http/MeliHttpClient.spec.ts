import { AxiosError, AxiosHeaders } from 'axios';
import { MeliHttpClient } from './MeliHttpClient';

const unauthorized = () =>
  new AxiosError(
    'Request failed with status code 401',
    '401',
    undefined,
    undefined,
    {
      status: 401,
      statusText: 'Unauthorized',
      data: { message: 'invalid access token' },
      headers: {},
      config: { headers: new AxiosHeaders() },
    },
  );

describe('MeliHttpClient con token cacheado', () => {
  const build = () => {
    const getToken = {
      execute: jest
        .fn()
        .mockResolvedValueOnce('token-viejo')
        .mockResolvedValue('token-nuevo'),
      invalidate: jest.fn(),
    };
    const client = new MeliHttpClient(getToken as never);
    const axiosMock = {
      get: jest.fn(),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    };
    (client as unknown as { client: unknown }).client = axiosMock;
    return { client, getToken, axiosMock };
  };

  const authHeader = (call: unknown[]) =>
    (call[call.length - 1] as { headers: Record<string, string> }).headers
      .Authorization;

  it('ante un 401 descarta el token y reintenta una vez con el nuevo', async () => {
    const { client, getToken, axiosMock } = build();
    axiosMock.get
      .mockRejectedValueOnce(unauthorized())
      .mockResolvedValueOnce({ status: 200, data: { id: 'MLA1' } });

    const result = await client.get('/items/MLA1');

    expect(result).toEqual({ id: 'MLA1' });
    expect(getToken.invalidate).toHaveBeenCalledTimes(1);
    expect(authHeader(axiosMock.get.mock.calls[0] as unknown[])).toBe(
      'Bearer token-viejo',
    );
    expect(authHeader(axiosMock.get.mock.calls[1] as unknown[])).toBe(
      'Bearer token-nuevo',
    );
  });

  it('tambien reintenta cuando el 401 vuelve como respuesta (validateStatus)', async () => {
    const { client, getToken, axiosMock } = build();
    axiosMock.put
      .mockResolvedValueOnce({
        status: 401,
        data: { message: 'invalid token' },
      })
      .mockResolvedValueOnce({ status: 200, data: { ok: true } });

    const result = await client.putWithMeta('/items/MLA1', { price: 10 });

    expect(result).toEqual({ status: 200, data: { ok: true } });
    expect(getToken.invalidate).toHaveBeenCalledTimes(1);
    expect(axiosMock.put).toHaveBeenCalledTimes(2);
  });

  it('reintenta una sola vez: un segundo 401 sigue el camino de siempre', async () => {
    const { client, getToken, axiosMock } = build();
    axiosMock.get
      .mockResolvedValueOnce({ status: 401, data: null })
      .mockResolvedValueOnce({ status: 401, data: null });

    const result = await client.getWithMeta('/items/MLA1');

    expect(result).toEqual({ status: 401, data: null });
    expect(axiosMock.get).toHaveBeenCalledTimes(2);
    expect(getToken.invalidate).toHaveBeenCalledTimes(1);
  });

  it('otros errores no invalidan el token ni reintentan', async () => {
    const { client, getToken, axiosMock } = build();
    axiosMock.get.mockResolvedValueOnce({ status: 404, data: null });

    const result = await client.getWithMeta('/items/MLA1');

    expect(result).toEqual({ status: 404, data: null });
    expect(axiosMock.get).toHaveBeenCalledTimes(1);
    expect(getToken.invalidate).not.toHaveBeenCalled();
  });
});
