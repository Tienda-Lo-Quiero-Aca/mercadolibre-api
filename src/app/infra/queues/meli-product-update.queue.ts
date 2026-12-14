export const MELI_PRODUCT_UPDATE_APP_KEYS = [
  'default',
  'promotions-engine-api',
] as const;

export type MeliProductUpdateAppKey =
  (typeof MELI_PRODUCT_UPDATE_APP_KEYS)[number];

/** Una cola por appKey: el límite de Mercado Libre y la pausa por 429 son por aplicación */
export const meliProductUpdateQueueName = (
  appKey: MeliProductUpdateAppKey,
): string => `meli-product-update-${appKey}`;

export const MELI_PRODUCT_STATUSES = ['active', 'paused', 'closed'] as const;

export type MeliProductStatus = (typeof MELI_PRODUCT_STATUSES)[number];

export interface MeliProductChanges {
  price?: number;
  status?: MeliProductStatus;
  availableQuantity?: number;
}

export type MeliProductChangeField = keyof MeliProductChanges;

export const MELI_PRODUCT_CHANGE_FIELDS: MeliProductChangeField[] = [
  'price',
  'status',
  'availableQuantity',
];

/**
 * El job no lleva los valores: al procesarse lee de Redis el último valor
 * pedido para el ítem (ver meli-product-update-state.ts). Así un job que
 * espera en la cola siempre escribe lo más nuevo.
 */
export interface UpdateMeliProductJobData {
  itemId: string;
  appKey: MeliProductUpdateAppKey;
  /** Lote que creó el job; si el ítem ya tenía un job pendiente, es el de ese lote */
  batchId: string;
  /**
   * Solo para verlo en Bull Board: lo que el job va a escribir. Se llena al
   * encolar, se actualiza si llega otro cambio mientras espera y, en cada
   * intento, se pisa con lo que el processor leyó de Redis. El processor no
   * lo usa: escribe lo que hay en Redis.
   */
  changes?: MeliProductChanges;
}

export interface UpdateMeliProductJobResult {
  itemId: string;
  appKey: MeliProductUpdateAppKey;
  /** Campos escritos en Mercado Libre; vacío si un job anterior ya los había aplicado */
  applied: MeliProductChanges;
  meli: {
    price: number | null;
    status: string | null;
    availableQuantity: number | null;
    originalPrice: number | null;
    subStatus: string[] | null;
    lastUpdated: string | null;
  } | null;
}

export const changedFields = (
  changes: MeliProductChanges,
): MeliProductChangeField[] =>
  MELI_PRODUCT_CHANGE_FIELDS.filter((field) => changes[field] !== undefined);
