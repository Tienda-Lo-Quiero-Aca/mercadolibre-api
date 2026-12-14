import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { IMadreMeliTokenRepository } from 'src/core/adapters/repositories/madre/mercadolibre/token/IMadreMeliTokenRepository';
import type { IMeliAuthRepository } from 'src/core/adapters/repositories/mercadolibre/auth/IMeliAuthRepository';
import { MeliToken } from 'src/core/entitis/madre/mercadolibre/token/MeliToken';

const maskToken = (token: string): string =>
  `${token.slice(0, 18)}...${token.slice(-14)}`;

@Injectable()
export class GetValidMeliAccessTokenInteractor {
  private readonly refreshThresholdSeconds = 300;

  // Un único refresh en vuelo por appKey: Mercado Libre invalida el
  // refresh_token al usarlo, así que dos refresh concurrentes rompen el segundo.
  private readonly inFlightRefresh = new Map<string, Promise<string>>();

  /**
   * El token vigente por appKey, en memoria.
   *
   * Antes cada llamada a Mercado Libre le pedia el token a madre-api, asi que
   * un lote de /meli/products/bulk eran ~21 llamadas a Meli y otras ~21 a
   * madre-api, y en paralelo madre-api pasaba a ser el cuello. El token dura
   * horas: se reusa hasta 5 minutos antes de vencer, igual que el umbral de
   * refresh.
   *
   * Si otro proceso lo refresca o se revoca, Meli responde 401 y el cliente
   * HTTP llama a invalidate() y reintenta con el que tenga madre-api.
   */
  private readonly cache = new Map<string, MeliToken>();

  // Una sola lectura a madre-api en vuelo por appKey: con el cache frio, los
  // 200 pedidos concurrentes del webhook no salen todos juntos a buscarlo.
  private readonly inFlightFetch = new Map<string, Promise<MeliToken | null>>();

  constructor(
    @Inject('IMadreMeliTokenRepository')
    private readonly tokenRepository: IMadreMeliTokenRepository,

    @Inject('IMeliAuthRepository')
    private readonly authRepository: IMeliAuthRepository,
  ) {}

  async execute(appKey = 'default'): Promise<string> {
    const cached = this.cache.get(appKey);
    if (cached && this.isTokenValid(cached)) {
      return cached.access_token;
    }

    const token = await this.fetchStoredToken(appKey);

    if (!token) {
      throw new UnauthorizedException(
        `MercadoLibre token not found for app "${appKey}". Reauthorize application.`,
      );
    }

    if (this.isTokenValid(token)) {
      this.cache.set(appKey, token);
      return token.access_token;
    }

    const pending = this.inFlightRefresh.get(appKey);
    if (pending) {
      return pending;
    }

    const refresh = this.refresh(token, appKey).finally(() => {
      this.inFlightRefresh.delete(appKey);
    });
    this.inFlightRefresh.set(appKey, refresh);

    return refresh;
  }

  /** Descarta el token en memoria: el proximo execute() lo vuelve a leer. */
  invalidate(appKey = 'default'): void {
    this.cache.delete(appKey);
  }

  private fetchStoredToken(appKey: string): Promise<MeliToken | null> {
    const pending = this.inFlightFetch.get(appKey);
    if (pending) {
      return pending;
    }

    const fetch = this.tokenRepository.getToken(appKey).finally(() => {
      this.inFlightFetch.delete(appKey);
    });
    this.inFlightFetch.set(appKey, fetch);

    return fetch;
  }

  private async refresh(token: MeliToken, appKey: string): Promise<string> {
    console.warn(`[MELI TOKEN] token expired for app "${appKey}" → refreshing`);

    const refreshed = await this.authRepository.refreshToken(
      token.refresh_token,
      appKey,
    );

    if (
      !refreshed ||
      !refreshed.access_token ||
      !refreshed.refresh_token ||
      typeof refreshed.expires_in !== 'number'
    ) {
      throw new UnauthorizedException(
        'Invalid refresh token response from MercadoLibre. Reauthorize application.',
      );
    }

    const stored: MeliToken = {
      app_key: appKey,
      access_token: refreshed.access_token,
      refresh_token: refreshed.refresh_token,
      expires_in: refreshed.expires_in,
      expires_at: new Date(Date.now() + refreshed.expires_in * 1000),
    };

    await this.tokenRepository.updateToken(stored, appKey);
    this.cache.set(appKey, stored);

    console.log(`[MELI TOKEN] token refreshed and stored for app "${appKey}"`, {
      token: maskToken(refreshed.access_token),
      expires_at: refreshed.expires_at,
    });

    return refreshed.access_token;
  }

  private isTokenValid(token: MeliToken): boolean {
    const now = Date.now();
    const expiresAt = new Date(token.expires_at).getTime();

    return now < expiresAt - this.refreshThresholdSeconds * 1000;
  }
}
