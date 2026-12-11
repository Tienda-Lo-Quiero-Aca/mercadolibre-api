import {
  changedFields,
  MeliProductChanges,
  MeliProductStatus,
  MeliProductUpdateAppKey,
} from './meli-product-update.queue';

// Red de seguridad: lo normal es que se borre al aplicarse. Queda solo si el
// job agotó los reintentos (Mercado Libre caído mucho tiempo)
const PENDING_TTL_SECONDS = 24 * 60 * 60;

// Borra cada campo solo si sigue teniendo el valor aplicado: si mientras se
// escribía llegó otro, queda para el job siguiente
const CLEAR_APPLIED_SCRIPT = `
for i = 1, #ARGV, 2 do
  if redis.call('HGET', KEYS[1], ARGV[i]) == ARGV[i + 1] then
    redis.call('HDEL', KEYS[1], ARGV[i])
  end
end
return 1
`;

/**
 * Último valor pedido de cada campo de cada ítem, pendiente de escribir en
 * Mercado Libre. Un pedido nuevo pisa el valor anterior del mismo campo; el
 * job lo lee recién al procesarse, así que siempre escribe lo más nuevo.
 */
export interface IMeliProductUpdateState {
  setPending(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
    changes: MeliProductChanges,
  ): Promise<void>;
  getPending(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
  ): Promise<MeliProductChanges>;
  /** Saca los campos aplicados, salvo los que cambiaron mientras tanto */
  clearApplied(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
    applied: MeliProductChanges,
  ): Promise<void>;
}

/** Los comandos de ioredis que se usan (BullMQ tipa su cliente de forma genérica) */
export interface MeliProductUpdateRedis {
  hset(key: string, values: Record<string, string>): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  eval(
    script: string,
    numKeys: number,
    ...args: (string | number)[]
  ): Promise<unknown>;
}

export class RedisMeliProductUpdateState implements IMeliProductUpdateState {
  constructor(
    private readonly getClient: () => Promise<MeliProductUpdateRedis>,
  ) {}

  async setPending(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
    changes: MeliProductChanges,
  ): Promise<void> {
    const client = await this.getClient();
    const key = pendingKey(appKey, itemId);
    await client.hset(key, serialize(changes));
    await client.expire(key, PENDING_TTL_SECONDS);
  }

  async getPending(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
  ): Promise<MeliProductChanges> {
    const client = await this.getClient();
    const stored = await client.hgetall(pendingKey(appKey, itemId));

    const changes: MeliProductChanges = {};
    if (stored.price !== undefined) changes.price = Number(stored.price);
    if (stored.status !== undefined) {
      changes.status = stored.status as MeliProductStatus;
    }
    if (stored.availableQuantity !== undefined) {
      changes.availableQuantity = Number(stored.availableQuantity);
    }
    return changes;
  }

  async clearApplied(
    appKey: MeliProductUpdateAppKey,
    itemId: string,
    applied: MeliProductChanges,
  ): Promise<void> {
    const pairs = Object.entries(serialize(applied)).flat();
    if (pairs.length === 0) {
      return;
    }

    const client = await this.getClient();
    await client.eval(
      CLEAR_APPLIED_SCRIPT,
      1,
      pendingKey(appKey, itemId),
      ...pairs,
    );
  }
}

const pendingKey = (appKey: MeliProductUpdateAppKey, itemId: string): string =>
  `meli-product-update:pending:${appKey}:${itemId}`;

// Mismo formato al guardar y al comparar en CLEAR_APPLIED_SCRIPT
const serialize = (changes: MeliProductChanges): Record<string, string> =>
  Object.fromEntries(
    changedFields(changes).map((field) => [field, String(changes[field])]),
  );
