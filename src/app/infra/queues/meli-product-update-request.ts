import { BadRequestException } from '@nestjs/common';
import {
  changedFields,
  MELI_PRODUCT_STATUSES,
  MELI_PRODUCT_UPDATE_APP_KEYS,
  MeliProductChanges,
  MeliProductStatus,
  MeliProductUpdateAppKey,
} from './meli-product-update.queue';

export const BULK_UPDATE_MAX_ITEMS = 500;

const ITEM_ID_PATTERN = /^[A-Z]{3}\d+$/;

export interface BulkUpdateMeliProductItemBody {
  itemId?: unknown;
  price?: unknown;
  status?: unknown;
  availableQuantity?: unknown;
}

export interface BulkUpdateMeliProductsBody {
  items?: unknown;
  appKey?: unknown;
}

export interface ParsedBulkUpdate {
  appKey: MeliProductUpdateAppKey;
  items: { itemId: string; changes: MeliProductChanges }[];
}

/**
 * Valida el pedido completo antes de encolar nada: con un solo ítem inválido
 * responde 400 con el detalle y no encola ninguno.
 *
 * Si el mismo itemId viene más de una vez, se unifica en un solo cambio y,
 * campo por campo, gana el que aparece más abajo.
 */
export const parseBulkUpdateRequest = (
  body: BulkUpdateMeliProductsBody | undefined,
): ParsedBulkUpdate => {
  const appKey = body?.appKey ?? 'default';
  if (
    typeof appKey !== 'string' ||
    !(MELI_PRODUCT_UPDATE_APP_KEYS as readonly string[]).includes(appKey)
  ) {
    throw new BadRequestException(
      `Unsupported appKey ${JSON.stringify(appKey)}`,
    );
  }

  const rawItems = body?.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new BadRequestException('items must be a non-empty array');
  }
  if (rawItems.length > BULK_UPDATE_MAX_ITEMS) {
    throw new BadRequestException(
      `items accepts at most ${BULK_UPDATE_MAX_ITEMS} entries`,
    );
  }

  const errors: { index: number; itemId: unknown; message: string }[] = [];
  const merged = new Map<string, MeliProductChanges>();

  rawItems.forEach((raw: BulkUpdateMeliProductItemBody, index) => {
    const fail = (message: string) =>
      errors.push({ index, itemId: raw?.itemId ?? null, message });

    if (!raw || typeof raw !== 'object') {
      fail('item must be an object');
      return;
    }

    const itemId = typeof raw.itemId === 'string' ? raw.itemId.trim() : '';
    if (!ITEM_ID_PATTERN.test(itemId)) {
      fail('itemId must look like MLA123456789');
      return;
    }

    const changes: MeliProductChanges = {};

    if (raw.price !== undefined) {
      if (
        typeof raw.price !== 'number' ||
        !Number.isFinite(raw.price) ||
        raw.price <= 0
      ) {
        fail('price must be a positive number');
        return;
      }
      changes.price = raw.price;
    }

    if (raw.status !== undefined) {
      if (
        typeof raw.status !== 'string' ||
        !(MELI_PRODUCT_STATUSES as readonly string[]).includes(raw.status)
      ) {
        fail(`status must be one of ${MELI_PRODUCT_STATUSES.join(', ')}`);
        return;
      }
      changes.status = raw.status as MeliProductStatus;
    }

    if (raw.availableQuantity !== undefined) {
      if (
        typeof raw.availableQuantity !== 'number' ||
        !Number.isInteger(raw.availableQuantity) ||
        raw.availableQuantity < 0
      ) {
        fail('availableQuantity must be an integer >= 0');
        return;
      }
      changes.availableQuantity = raw.availableQuantity;
    }

    if (changedFields(changes).length === 0) {
      fail('at least one of price, status or availableQuantity is required');
      return;
    }

    merged.set(itemId, { ...(merged.get(itemId) ?? {}), ...changes });
  });

  if (errors.length > 0) {
    throw new BadRequestException({
      statusCode: 400,
      message: 'Invalid items: nothing was queued',
      errors,
    });
  }

  return {
    appKey: appKey as MeliProductUpdateAppKey,
    items: [...merged].map(([itemId, changes]) => ({ itemId, changes })),
  };
};
