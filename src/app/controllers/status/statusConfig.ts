import { MeliConfig } from 'src/core/drivers/repositories/mercadolibre/config/MeliConfig';
import { getMeliSellerId } from 'src/core/drivers/repositories/mercadolibre/getSeller/getMeliSellerId';
import { MadreConfig } from 'src/core/drivers/repositories/madre/config/MadreConfig';
import { MELI_PRODUCT_UPDATE_APP_KEYS } from 'src/app/infra/queues/meli-product-update.queue';
import { readMeliProductUpdateWorkerSettings } from 'src/app/infra/queues/meli-product-update-settings';
import { MELI_PRODUCT_UPDATE_SUMMARY_INTERVAL_MS } from 'src/app/infra/queues/meli-product-update-summary';

const configured = (value: string | undefined): boolean =>
  Boolean(value && value.trim() !== '');

/** Si MeliConfig resuelve client id y secret para la app (sin mostrarlos) */
const credentialsConfigured = (appKey: string): boolean => {
  try {
    const auth = MeliConfig.getAuthConfig(appKey);
    return configured(auth.clientId) && configured(auth.clientSecret);
  } catch {
    return false;
  }
};

/** Corre la misma resolución que usa la app; si falla, el error en vez del valor */
const tryRead = <T>(read: () => T): T | { error: string } => {
  try {
    return read();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * Configuración que la app está usando, para mirarla rápido en /status.
 *
 * Cada valor sale de la misma función o constante que usa el código (con sus
 * defaults), no de releer la variable de entorno por su cuenta.
 *
 * /status pide x-internal-api-key, pero igual nada de secretos: de claves y
 * credenciales solo se dice
 * si están cargadas, y de Redis no se muestra nada.
 */
export const buildStatusConfig = () => {
  const updates = readMeliProductUpdateWorkerSettings();

  return {
    productUpdates: {
      appKeys: [...MELI_PRODUCT_UPDATE_APP_KEYS],
      concurrency: updates.concurrency,
      rateLimit: {
        max: updates.limiter.max,
        durationMs: updates.limiter.duration,
      },
      summaryIntervalMs: MELI_PRODUCT_UPDATE_SUMMARY_INTERVAL_MS,
    },
    // Por appKey: el seller y si las credenciales de la app están completas
    apps: Object.fromEntries(
      MELI_PRODUCT_UPDATE_APP_KEYS.map((appKey) => [
        appKey,
        {
          sellerId: tryRead(() => getMeliSellerId(appKey)),
          credentialsConfigured: credentialsConfigured(appKey),
        },
      ]),
    ),
    meliApi: {
      baseUrl: MeliConfig.api.baseUrl,
      timeoutMs: MeliConfig.api.timeout,
    },
    madreApi: {
      baseUrl: MadreConfig.api.baseUrl ?? null,
      timeoutMs: MadreConfig.api.timeout,
      apiKeyConfigured: configured(MadreConfig.api.internalApiKey),
    },
    internalApiKeyConfigured: configured(process.env.INTERNAL_API_KEY),
  };
};
