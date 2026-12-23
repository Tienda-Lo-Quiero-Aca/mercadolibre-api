import { MeliProductDetail } from 'src/core/entitis/mercadolibre/products/get/MeliProductDetail';
import { MeliProductDescription } from 'src/core/entitis/mercadolibre/products/get/MeliProductDescription';
import { MeliListingPrice } from 'src/core/entitis/mercadolibre/products/get/MeliListingPrice';
import { MeliSalePrice } from 'src/core/entitis/mercadolibre/products/get/MeliSalePrice';

export interface DeleteMeliProductResult {
  id: string;
  appKey: string;
  deleted: boolean;
  alreadyDeleted: boolean;
  closePerformed: boolean;
  status: string;
  subStatus: string[];
}

export interface UpdateMeliProductPriceResult {
  id: string;
  appKey: string;
  previousPrice: number | null;
  price: number;
  currency: string | null;
  status: string | null;
  lastUpdated: string | null;
}

export interface MeliProductUpdateFields {
  price?: number;
  status?: string;
  availableQuantity?: number;
}

export interface UpdateMeliProductResult {
  id: string;
  appKey: string;
  price: number | null;
  status: string | null;
  availableQuantity: number | null;
  /** Precio de lista cuando está en promoción (price es el de descuento); null si no */
  originalPrice: number | null;
  /** Motivo de ML del estado (paused_by_seller, out_of_stock, picture_download_pending…) */
  subStatus: string[] | null;
  lastUpdated: string | null;
}

export type GetProductsDetailOptions = {
  /**
   * Pedir la descripcion de cada item. Son una llamada extra a Mercado Libre
   * por item (20 de las ~21 de un lote), asi que quien ya la tiene guardada
   * puede saltearla. Por defecto true.
   */
  includeDescription?: boolean;
};

export interface IMeliProductDetailRepository {
  getProductDetail(itemId: string): Promise<MeliProductDetail | null>;
  getProductsDetail(
    itemIds: string[],
    options?: GetProductsDetailOptions,
  ): Promise<MeliProductDetail[]>;
  /**
   * Lo que paga el comprador, en el orden pedido. Omite solo las que Mercado
   * Libre confirma que no existen (404); cualquier otra falla es un 502 con
   * unresolvedIds, igual que getProductsDetail.
   */
  getSalePrices(itemIds: string[]): Promise<MeliSalePrice[]>;
  deleteProduct(
    itemId: string,
    appKey?: string,
  ): Promise<DeleteMeliProductResult | null>;
  updateProductPrice(
    itemId: string,
    price: number,
    appKey?: string,
  ): Promise<UpdateMeliProductPriceResult | null>;
  /** PUT /items/:itemId con los campos que vengan; null si el ítem no existe */
  updateProduct(
    itemId: string,
    fields: MeliProductUpdateFields,
    appKey?: string,
  ): Promise<UpdateMeliProductResult | null>;
  getProductDescription(itemId: string): Promise<MeliProductDescription | null>;
  getListingPrices(
    itemId: string,
    params?: {
      price?: number;
      categoryId?: string;
      listingTypeId?: string;
    },
  ): Promise<MeliListingPrice[] | null>;
}
