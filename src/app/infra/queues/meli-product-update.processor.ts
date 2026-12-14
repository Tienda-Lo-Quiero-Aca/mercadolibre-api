import { HttpException } from '@nestjs/common';
import { Job, UnrecoverableError, Worker } from 'bullmq';
import type {
  MeliProductUpdateFields,
  UpdateMeliProductResult,
} from 'src/core/adapters/repositories/mercadolibre/products/get/IMeliProductDetailRepository';
import { MeliRateLimitException } from 'src/core/drivers/repositories/mercadolibre/http/error/meliHttpError';
import {
  changedFields,
  MeliProductChangeField,
  MeliProductChanges,
  UpdateMeliProductJobData,
  UpdateMeliProductJobResult,
} from './meli-product-update.queue';
import { IMeliProductUpdateState } from './meli-product-update-state';

// 4xx de Mercado Libre que pueden salir bien al reintentar
const RETRYABLE_CLIENT_STATUSES = [401, 408, 409, 429];

export interface MeliProductUpdater {
  updateProduct(
    itemId: string,
    fields: MeliProductUpdateFields,
    appKey?: string,
  ): Promise<UpdateMeliProductResult | null>;
}

export interface MeliProductUpdateJobContext {
  job: Pick<Job<UpdateMeliProductJobData>, 'data' | 'updateData'>;
  /** worker.rateLimit: pausa la cola del appKey entera */
  rateLimit(delayMs: number): Promise<void>;
}

/**
 * Procesa un job de la cola meli-product-update-<appKey>: lee el último valor
 * pedido para el ítem y lo escribe con un solo PUT. La deduplicación de la
 * cola garantiza que no corren dos jobs del mismo ítem a la vez.
 *
 * - Sin nada pendiente (un job anterior ya lo aplicó) termina sin llamar a ML.
 * - Ante un 429 pausa la cola lo que indica Retry-After y devuelve el job a la
 *   cola sin gastar un intento. El valor queda pendiente.
 * - Si Mercado Libre rechaza el valor no se reintenta y el valor se descarta,
 *   para que no viaje de nuevo con el próximo cambio del ítem.
 * - Si contesta OK pero algún campo quedó con otro valor, el job falla sin
 *   reintento, con lo pedido y lo que devolvió ML en el motivo.
 */
export class MeliProductUpdateProcessor {
  constructor(
    private readonly state: IMeliProductUpdateState,
    private readonly updater: MeliProductUpdater,
  ) {}

  async process(
    context: MeliProductUpdateJobContext,
  ): Promise<UpdateMeliProductJobResult> {
    const { itemId, appKey } = context.job.data;
    const pending = await this.state.getPending(appKey, itemId);
    await this.showChanges(context, pending);

    if (changedFields(pending).length === 0) {
      return { itemId, appKey, applied: {}, meli: null };
    }

    const result = await this.update(context, pending);
    // También lo que no quedó: reintentar con el mismo valor da lo mismo
    await this.state.clearApplied(appKey, itemId, pending);

    const meli = {
      price: result.price,
      originalPrice: result.originalPrice,
      status: result.status,
      availableQuantity: result.availableQuantity,
      subStatus: result.subStatus,
      lastUpdated: result.lastUpdated,
    };

    // ML puede contestar 200 sin aplicar un campo (p. ej. no activa un ítem
    // con la foto en proceso o con datos faltantes): se marca como fallido
    const notApplied = notAppliedFields(pending, meli);
    if (notApplied.length > 0) {
      throw new UnrecoverableError(
        JSON.stringify({
          message: `Mercado Libre did not apply ${notApplied.join(', ')} to ${itemId}`,
          requested: pending,
          meli,
        }),
      );
    }

    return { itemId, appKey, applied: pending, meli };
  }

  /** jobData.changes, solo para Bull Board: lo que este intento va a escribir */
  private async showChanges(
    context: MeliProductUpdateJobContext,
    changes: MeliProductChanges,
  ): Promise<void> {
    try {
      await context.job.updateData({ ...context.job.data, changes });
    } catch {
      // Visual: no frena la escritura en Mercado Libre
    }
  }

  private async update(
    context: MeliProductUpdateJobContext,
    pending: MeliProductChanges,
  ): Promise<UpdateMeliProductResult> {
    const { itemId, appKey } = context.job.data;
    let result: UpdateMeliProductResult | null;

    try {
      result = await this.updater.updateProduct(itemId, pending, appKey);
    } catch (error) {
      if (error instanceof MeliRateLimitException) {
        await context.rateLimit(error.retryAfterSeconds * 1000);
        throw Worker.RateLimitError();
      }
      if (isUnrecoverable(error)) {
        await this.state.clearApplied(appKey, itemId, pending);
        throw new UnrecoverableError(describe(error));
      }
      throw error;
    }

    if (!result) {
      // 404: reintentar no cambia nada
      await this.state.clearApplied(appKey, itemId, pending);
      throw new UnrecoverableError(`Meli item ${itemId} not found`);
    }

    return result;
  }
}

/**
 * Campos pedidos cuyo valor en la respuesta de ML es otro; null en ML es
 * desconocido. En promoción ML devuelve en price el precio con descuento y en
 * original_price el de lista: el precio pedido vale si coincide con cualquiera.
 */
const notAppliedFields = (
  requested: MeliProductChanges,
  meli: Pick<
    UpdateMeliProductResult,
    'price' | 'originalPrice' | 'status' | 'availableQuantity'
  >,
): MeliProductChangeField[] =>
  changedFields(requested).filter((field) => {
    if (meli[field] === null || meli[field] === requested[field]) {
      return false;
    }
    return !(field === 'price' && meli.originalPrice === requested.price);
  });

const isUnrecoverable = (error: unknown): boolean => {
  if (!(error instanceof HttpException)) {
    return false;
  }

  // Un rechazo de Mercado Libre llega como 502 con el status original en meliStatus
  const response = error.getResponse() as { meliStatus?: unknown };
  const status =
    typeof response?.meliStatus === 'number'
      ? response.meliStatus
      : error.getStatus();

  return (
    status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUSES.includes(status)
  );
};

const describe = (error: unknown): string => {
  if (error instanceof HttpException) {
    const response = error.getResponse() as {
      message?: unknown;
      meliStatus?: unknown;
      meliResponse?: unknown;
    };
    return JSON.stringify({
      message: response?.message ?? error.message,
      meliStatus: response?.meliStatus ?? error.getStatus(),
      meliResponse: response?.meliResponse ?? null,
    });
  }
  return error instanceof Error ? error.message : String(error);
};
