import { buildHealthConfig } from './healthConfig';

const ENV_KEYS = [
  'MELI_PRODUCT_UPDATE_CONCURRENCY',
  'MELI_PRODUCT_UPDATE_RATE_LIMIT_MAX',
  'MELI_PRODUCT_UPDATE_RATE_LIMIT_DURATION_MS',
  'MELI_SELLER_ID',
  'MELI_PROMOTIONS_ENGINE_API_SELLER_ID',
  'MELI_CLIENT_ID',
  'MELI_CLIENT_SECRET',
  'MELI_PROMOTIONS_ENGINE_API_CLIENT_ID',
  'MELI_PROMOTIONS_ENGINE_API_CLIENT_SECRET',
  'INTERNAL_API_KEY',
];

describe('buildHealthConfig', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('sin variables muestra los defaults que usa el worker', () => {
    const config = buildHealthConfig();

    expect(config.productUpdates).toEqual({
      appKeys: ['default', 'promotions-engine-api'],
      concurrency: 5,
      rateLimit: { max: 10, durationMs: 1000 },
      summaryIntervalMs: 60000,
    });
    expect(config.internalApiKeyConfigured).toBe(false);
    expect(config.apps.default).toEqual({
      sellerId: { error: 'MELI_SELLER_ID is not defined' },
      credentialsConfigured: false,
    });
  });

  it('un valor inválido cae en el default, igual que en el worker', () => {
    process.env.MELI_PRODUCT_UPDATE_RATE_LIMIT_MAX = 'abc';
    process.env.MELI_PRODUCT_UPDATE_CONCURRENCY = '3';

    expect(buildHealthConfig().productUpdates).toMatchObject({
      concurrency: 3,
      rateLimit: { max: 10 },
    });
  });

  it('muestra sellers y si hay credenciales, nunca los secretos', () => {
    process.env.MELI_SELLER_ID = '1757836744';
    process.env.MELI_CLIENT_ID = 'client-123';
    process.env.MELI_CLIENT_SECRET = 'very-secret';
    process.env.MELI_PROMOTIONS_ENGINE_API_SELLER_ID = '1757836744';
    process.env.INTERNAL_API_KEY = 'internal-secret';

    const config = buildHealthConfig();

    expect(config.apps).toEqual({
      default: { sellerId: '1757836744', credentialsConfigured: true },
      'promotions-engine-api': {
        sellerId: '1757836744',
        credentialsConfigured: false,
      },
    });
    expect(config.internalApiKeyConfigured).toBe(true);
    const json = JSON.stringify(config);
    expect(json).not.toContain('very-secret');
    expect(json).not.toContain('internal-secret');
    expect(json).not.toContain('client-123');
  });
});
