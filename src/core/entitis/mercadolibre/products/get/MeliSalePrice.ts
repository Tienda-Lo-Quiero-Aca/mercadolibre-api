/**
 * Lo que paga el comprador en Mercado Libre, segun
 * /items/{id}/sale_price?context=channel_marketplace.
 *
 * /items devuelve el precio de lista aunque la publicacion este en una
 * campania de la Central de Promociones (verificado el 23/12/2026 con 25
 * publicaciones participando: ninguna traia el precio de la promo ni el
 * tachado). Este es el precio que ve el comprador.
 */
export interface MeliSalePrice {
  id: string;
  /** Lo que paga el comprador. */
  amount: number;
  /** Precio tachado ("antes") cuando hay una promocion; null si no hay. */
  regularAmount: number | null;
  currency: string | null;
  /** Ej. OFFER-MLA...; null sin promocion. */
  promotionId: string | null;
  /** Ej. campaign, DEAL, SMART; null sin promocion. */
  promotionType: string | null;
  /** Ej. P-MLA18325002; null si la promocion no es de una campania. */
  campaignId: string | null;
  referenceDate: string | null;
}
