import { GetValidMeliAccessTokenInteractor } from './GetValidMeliAccessTokenInteractor';

describe('GetValidMeliAccessTokenInteractor', () => {
  const expiredToken = {
    access_token: 'APP_USR-old-token-xxxxxxxxxxxxxxxxxxxx',
    refresh_token: 'TG-old',
    expires_in: 21600,
    expires_at: new Date(Date.now() - 1000),
  };

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('refreshes only once for concurrent requests on the same appKey', async () => {
    const tokenRepository = {
      getToken: jest.fn().mockResolvedValue(expiredToken),
      saveToken: jest.fn(),
      updateToken: jest.fn().mockResolvedValue(undefined),
    };
    const authRepository = {
      refreshToken: jest.fn().mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  access_token: 'APP_USR-new-token-xxxxxxxxxxxxxxxxxxxx',
                  refresh_token: 'TG-new',
                  expires_in: 21600,
                  expires_at: new Date(Date.now() + 21600 * 1000),
                }),
              20,
            ),
          ),
      ),
    };

    const interactor = new GetValidMeliAccessTokenInteractor(
      tokenRepository as never,
      authRepository as never,
    );

    const tokens = await Promise.all([
      interactor.execute('default'),
      interactor.execute('default'),
      interactor.execute('default'),
    ]);

    expect(authRepository.refreshToken).toHaveBeenCalledTimes(1);
    expect(tokenRepository.updateToken).toHaveBeenCalledTimes(1);
    expect(new Set(tokens)).toEqual(
      new Set(['APP_USR-new-token-xxxxxxxxxxxxxxxxxxxx']),
    );
  });

  describe('cache en memoria', () => {
    const validToken = (suffix: string, msLeft = 3 * 60 * 60 * 1000) => ({
      access_token: `APP_USR-${suffix}-xxxxxxxxxxxxxxxxxxxx`,
      refresh_token: `TG-${suffix}`,
      expires_in: 21600,
      expires_at: new Date(Date.now() + msLeft),
    });

    const build = (getToken: jest.Mock) => {
      const tokenRepository = {
        getToken,
        saveToken: jest.fn(),
        updateToken: jest.fn().mockResolvedValue(undefined),
      };
      const authRepository = { refreshToken: jest.fn() };
      const interactor = new GetValidMeliAccessTokenInteractor(
        tokenRepository as never,
        authRepository as never,
      );
      return { interactor, tokenRepository, authRepository };
    };

    it('reusa el token vigente sin volver a pedirlo a madre-api', async () => {
      const getToken = jest.fn().mockResolvedValue(validToken('a'));
      const { interactor } = build(getToken);

      await interactor.execute('default');
      await interactor.execute('default');
      const token = await interactor.execute('default');

      expect(token).toBe('APP_USR-a-xxxxxxxxxxxxxxxxxxxx');
      expect(getToken).toHaveBeenCalledTimes(1);
    });

    it('con el cache frio, pedidos concurrentes hacen una sola lectura a madre-api', async () => {
      const getToken = jest
        .fn()
        .mockImplementation(
          () =>
            new Promise((resolve) =>
              setTimeout(() => resolve(validToken('a')), 20),
            ),
        );
      const { interactor } = build(getToken);

      await Promise.all(
        Array.from({ length: 50 }, () => interactor.execute('default')),
      );

      expect(getToken).toHaveBeenCalledTimes(1);
    });

    it('cachea por appKey', async () => {
      const getToken = jest
        .fn()
        .mockImplementation((appKey: string) =>
          Promise.resolve(validToken(appKey)),
        );
      const { interactor } = build(getToken);

      expect(await interactor.execute('default')).toContain('default');
      expect(await interactor.execute('promotions-engine-api')).toContain(
        'promotions-engine-api',
      );
      await interactor.execute('default');

      expect(getToken).toHaveBeenCalledTimes(2);
    });

    it('invalidate() fuerza a releer el token de madre-api', async () => {
      const getToken = jest
        .fn()
        .mockResolvedValueOnce(validToken('viejo'))
        .mockResolvedValueOnce(validToken('nuevo'));
      const { interactor } = build(getToken);

      expect(await interactor.execute('default')).toContain('viejo');
      interactor.invalidate('default');
      expect(await interactor.execute('default')).toContain('nuevo');
      expect(getToken).toHaveBeenCalledTimes(2);
    });

    it('relee de madre-api cuando el token en cache entra en la ventana de refresh', async () => {
      const getToken = jest
        .fn()
        // vence en 10 minutos: vigente ahora, pero 6 minutos despues queda dentro del umbral de 5
        .mockResolvedValueOnce(validToken('casi', 10 * 60 * 1000))
        .mockResolvedValueOnce(validToken('nuevo'));
      const { interactor } = build(getToken);

      expect(await interactor.execute('default')).toContain('casi');
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(new Date().getTime() + 6 * 60 * 1000);
      try {
        expect(await interactor.execute('default')).toContain('nuevo');
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
      expect(getToken).toHaveBeenCalledTimes(2);
    });

    it('despues de refrescar usa el token nuevo sin volver a madre-api', async () => {
      const getToken = jest.fn().mockResolvedValue(expiredToken);
      const { interactor, authRepository } = build(getToken);
      authRepository.refreshToken.mockResolvedValue({
        access_token: 'APP_USR-refrescado-xxxxxxxxxxxxxxxxxxxx',
        refresh_token: 'TG-refrescado',
        expires_in: 21600,
      });

      await interactor.execute('default');
      const token = await interactor.execute('default');

      expect(token).toBe('APP_USR-refrescado-xxxxxxxxxxxxxxxxxxxx');
      expect(getToken).toHaveBeenCalledTimes(1);
      expect(authRepository.refreshToken).toHaveBeenCalledTimes(1);
    });
  });
});
