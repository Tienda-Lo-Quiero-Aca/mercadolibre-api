const readPositiveInt = (name: string, defaultValue: number): number => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : defaultValue;
};

export interface MeliProductUpdateWorkerSettings {
  /** Jobs en paralelo por cola */
  concurrency: number;
  /** Límite por appKey, global entre réplicas: BullMQ lo lleva en Redis */
  limiter: { max: number; duration: number };
}

/**
 * Lo que usa el worker de la cola de cambios, ya resuelto (defaults incluidos).
 * También lo muestra /health, así se ve el valor real y no el de la variable.
 */
export const readMeliProductUpdateWorkerSettings =
  (): MeliProductUpdateWorkerSettings => ({
    concurrency: readPositiveInt('MELI_PRODUCT_UPDATE_CONCURRENCY', 5),
    limiter: {
      max: readPositiveInt('MELI_PRODUCT_UPDATE_RATE_LIMIT_MAX', 10),
      duration: readPositiveInt(
        'MELI_PRODUCT_UPDATE_RATE_LIMIT_DURATION_MS',
        1000,
      ),
    },
  });
