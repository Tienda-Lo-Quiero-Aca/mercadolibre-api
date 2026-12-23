import { MeliProductUpdateAppKey } from './meli-product-update.queue';

/** Cada cuánto el worker escribe el resumen de lo procesado */
export const MELI_PRODUCT_UPDATE_SUMMARY_INTERVAL_MS = 60_000;

/** Tope de batches detallados por resumen; el resto suma solo en los totales */
export const MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES = 200;

export interface MeliProductUpdateCounters {
  /** Jobs terminados bien (applied + alreadyApplied) */
  completed: number;
  /** Escribieron algo en Mercado Libre */
  applied: number;
  /** No había nada para escribir: un job anterior del ítem ya lo había aplicado */
  alreadyApplied: number;
  /** Fallaron y no se reintentan: sin intentos restantes o error definitivo */
  failed: number;
  /** Fallaron y se van a reintentar */
  retrying: number;
}

export interface MeliProductUpdateBatchSummary extends MeliProductUpdateCounters {
  batchId: string;
  appKey: MeliProductUpdateAppKey;
}

export interface MeliProductUpdateSummaryLog {
  windowStartedAt: string;
  windowEndedAt: string;
  totals: MeliProductUpdateCounters;
  batches: MeliProductUpdateBatchSummary[];
  /** Batches que no entraron en batches por el tope (sí están en totals) */
  batchesOmitted: number;
}

const emptyCounters = (): MeliProductUpdateCounters => ({
  completed: 0,
  applied: 0,
  alreadyApplied: 0,
  failed: 0,
  retrying: 0,
});

/**
 * Junta en memoria lo que procesa el worker para escribir un solo log por
 * ventana de tiempo en lugar de uno por ítem: con un recálculo de premiums
 * pueden ser cientos de miles de jobs.
 *
 * Es por ventana y no "al terminar el batch" a propósito: con la
 * deduplicación de la cola, el cambio de un ítem puede aplicarlo el job de
 * otro batch, o el job pedido puede no llegar a existir, así que un batch no
 * siempre llega a sumar todos sus ítems.
 *
 * Cada réplica lleva sus propios contadores. Si el proceso muere sin
 * cerrarse se pierde a lo sumo la ventana en curso (solo el resumen: los
 * fallos ya quedaron logueados uno por uno).
 */
export class MeliProductUpdateSummary {
  private batches = new Map<string, MeliProductUpdateBatchSummary>();
  private totals = emptyCounters();
  private windowStartedAt: Date;

  constructor(private readonly now: () => Date = () => new Date()) {
    this.windowStartedAt = this.now();
  }

  recordCompleted(
    appKey: MeliProductUpdateAppKey,
    batchId: string | undefined,
    wroteSomething: boolean,
  ): void {
    const field = wroteSomething ? 'applied' : 'alreadyApplied';
    this.add(appKey, batchId, 'completed');
    this.add(appKey, batchId, field);
  }

  recordFailed(
    appKey: MeliProductUpdateAppKey,
    batchId: string | undefined,
    final: boolean,
  ): void {
    this.add(appKey, batchId, final ? 'failed' : 'retrying');
  }

  /** Devuelve el resumen y arranca una ventana nueva; null si no hubo nada */
  flush(): MeliProductUpdateSummaryLog | null {
    const windowEndedAt = this.now();
    const batches = [...this.batches.values()];
    const totals = this.totals;
    const windowStartedAt = this.windowStartedAt;

    this.batches = new Map();
    this.totals = emptyCounters();
    this.windowStartedAt = windowEndedAt;

    if (batches.length === 0) return null;

    return {
      windowStartedAt: windowStartedAt.toISOString(),
      windowEndedAt: windowEndedAt.toISOString(),
      totals,
      batches: batches.slice(0, MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES),
      batchesOmitted: Math.max(
        0,
        batches.length - MELI_PRODUCT_UPDATE_SUMMARY_MAX_BATCHES,
      ),
    };
  }

  private add(
    appKey: MeliProductUpdateAppKey,
    batchId: string | undefined,
    field: keyof MeliProductUpdateCounters,
  ): void {
    const id = batchId ?? 'sin-batch';
    const key = `${appKey}:${id}`;
    let batch = this.batches.get(key);
    if (!batch) {
      batch = { batchId: id, appKey, ...emptyCounters() };
      this.batches.set(key, batch);
    }
    batch[field] += 1;
    this.totals[field] += 1;
  }
}
