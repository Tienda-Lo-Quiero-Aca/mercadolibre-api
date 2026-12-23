import {
  BadGatewayException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type {
  IMeliHttpClient,
  MeliPutResponse,
} from 'src/core/adapters/repositories/mercadolibre/http/IMeliHttpClient';
import {
  DeleteMeliProductResult,
  IMeliProductDetailRepository,
  MeliProductUpdateFields,
  UpdateMeliProductPriceResult,
  UpdateMeliProductResult,
  GetProductsDetailOptions,
} from 'src/core/adapters/repositories/mercadolibre/products/get/IMeliProductDetailRepository';
import { MeliProductDescription } from 'src/core/entitis/mercadolibre/products/get/MeliProductDescription';
import { MeliProductDetail } from 'src/core/entitis/mercadolibre/products/get/MeliProductDetail';
import { MeliListingPrice } from 'src/core/entitis/mercadolibre/products/get/MeliListingPrice';
import { MeliSalePrice } from 'src/core/entitis/mercadolibre/products/get/MeliSalePrice';

type MeliItemAttribute = {
  id?: string;
  value_name?: string;
  [key: string]: unknown;
};

type MeliItemPicture = {
  url?: string;
  secure_url?: string;
  [key: string]: unknown;
};

type MeliItemResponse = {
  id?: string;
  site_id?: string;
  category_id?: string;
  title?: string;
  price?: number;
  base_price?: number;
  original_price?: number;
  currency_id?: string;
  initial_quantity?: number;
  available_quantity?: number;
  sold_quantity?: number;
  status?: string;
  sub_status?: unknown[] | null;
  condition?: string;
  buying_mode?: string;
  listing_type_id?: string;
  permalink?: string;
  thumbnail_id?: string;
  thumbnail?: string;
  pictures?: MeliItemPicture[] | null;
  attributes?: MeliItemAttribute[] | null;
  variations?: unknown[] | null;
  sale_terms?: unknown[] | null;
  warranty?: string;
  shipping?: {
    free_shipping?: boolean;
    [key: string]: unknown;
  } | null;
  health?: number;
  seller_id?: number;
  user_product_id?: string;
  family_name?: string;
  family_id?: string;
  official_store_id?: number;
  inventory_id?: string;
  start_time?: string;
  stop_time?: string;
  end_time?: string;
  expiration_time?: string;
  date_created?: string;
  last_updated?: string;
  video_id?: string;
  accepts_mercadopago?: boolean;
  international_delivery_mode?: string;
  tags?: string[] | null;
  catalog_product_id?: string;
  domain_id?: string;
  seller_custom_field?: string;
  parent_item_id?: string;
  automatic_relist?: boolean;
  catalog_listing?: boolean;
  channels?: string[] | null;
  warnings?: unknown[] | null;
  item_relations?: unknown[] | null;
  deal_ids?: string[] | null;
};

type MeliSalePriceResponse = {
  amount?: number | null;
  regular_amount?: number | null;
  currency_id?: string | null;
  reference_date?: string | null;
  metadata?: {
    promotion_id?: string | null;
    promotion_type?: string | null;
    campaign_id?: string | null;
  } | null;
};

type MeliDescriptionResponse = {
  text?: string;
  plain_text?: string;
  last_updated?: string;
  date_created?: string;
  snapshot?: {
    url?: string;
    width?: number;
    height?: number;
    status?: string;
  };
};

const DELETE_MAX_ATTEMPTS = 3;
/**
 * Publicaciones que se piden a la vez, de a una por llamada.
 *
 * El multiget (/items?ids=, 20 por llamada) ya no se usa: desde noviembre de
 * 2026 Mercado Libre lo rechazaba al azar con 403 "Resource deprecated", y el
 * 22/12/2026 empezo a responder 410 a todas las llamadas. Ese 410 hacia fallar
 * cada lote de /meli/products/bulk y freno el webhook de catalog-sync-api.
 * Con 10 en paralelo un lote de 20 son dos tandas de llamadas.
 */
const ITEM_GET_CONCURRENCY = Math.max(
  1,
  Number(process.env.MELI_ITEM_GET_CONCURRENCY ?? 10) || 10,
);
const DESCRIPTION_CONCURRENCY = 5;

const chunk = <T>(values: T[], size: number): T[][] => {
  const chunks: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    chunks.push(values.slice(i, i + size));
  }
  return chunks;
};
const DELETE_RETRY_DELAY_MS = 1000;

@Injectable()
export class MeliProductDetailRepository implements IMeliProductDetailRepository {
  private readonly logger = new Logger(MeliProductDetailRepository.name);

  constructor(
    @Inject('IMeliHttpClient')
    private readonly httpClient: IMeliHttpClient,
  ) {}

  async getProductDetail(itemId: string): Promise<MeliProductDetail | null> {
    if (!itemId) return null;

    const [item, descriptionResponse] = await Promise.all([
      this.httpClient.get<MeliItemResponse | null>(`/items/${itemId}`),
      this.httpClient
        .get<MeliDescriptionResponse | null>(`/items/${itemId}/description`)
        .catch(() => null),
    ]);

    if (!item) return null;

    try {
      return this.mapItemDetail(item, itemId, descriptionResponse);
    } catch (error: unknown) {
      this.logger.error(`Failed to map Mercado Libre product detail`, {
        itemId,
        error,
        item,
      });
      throw error;
    }
  }

  async getProductsDetail(
    itemIds: string[],
    options: GetProductsDetailOptions = {},
  ): Promise<MeliProductDetail[]> {
    const includeDescription = options.includeDescription ?? true;

    const normalizedIds = [
      ...new Set(
        itemIds
          .map((itemId) => itemId.trim())
          .filter((itemId) => itemId.length > 0),
      ),
    ];

    if (normalizedIds.length === 0) {
      return [];
    }

    const items = await this.getEachItem<MeliItemResponse>(
      normalizedIds,
      (itemId) => `/items/${encodeURIComponent(itemId)}`,
      'items',
    );

    const foundIds = normalizedIds.filter((itemId) => items.has(itemId));

    const descriptionMap = new Map<string, MeliDescriptionResponse | null>();
    const descriptionIds = includeDescription ? foundIds : [];
    for (const idsChunk of chunk(descriptionIds, DESCRIPTION_CONCURRENCY)) {
      const descriptions = await Promise.all(
        idsChunk.map(
          async (itemId) =>
            [
              itemId,
              await this.getProductDescription(itemId).catch(() => null),
            ] as const,
        ),
      );
      descriptions.forEach(([itemId, description]) =>
        descriptionMap.set(itemId, description),
      );
    }

    return foundIds.map((itemId) =>
      this.mapItemDetail(
        items.get(itemId)!,
        itemId,
        descriptionMap.get(itemId) ?? null,
      ),
    );
  }

  async getSalePrices(itemIds: string[]): Promise<MeliSalePrice[]> {
    const normalizedIds = [
      ...new Set(
        itemIds
          .map((itemId) => itemId.trim())
          .filter((itemId) => itemId.length > 0),
      ),
    ];

    if (normalizedIds.length === 0) {
      return [];
    }

    const prices = await this.getEachItem<MeliSalePriceResponse>(
      normalizedIds,
      (itemId) =>
        `/items/${encodeURIComponent(itemId)}/sale_price?context=channel_marketplace`,
      'sale prices',
    );

    return normalizedIds
      .filter((itemId) => prices.has(itemId))
      .map((itemId) => {
        const price = prices.get(itemId)!;
        return {
          id: itemId,
          amount: Number(price.amount),
          regularAmount: price.regular_amount ?? null,
          currency: price.currency_id ?? null,
          promotionId: price.metadata?.promotion_id ?? null,
          promotionType: price.metadata?.promotion_type ?? null,
          campaignId: price.metadata?.campaign_id ?? null,
          referenceDate: price.reference_date ?? null,
        };
      });
  }

  /**
   * Pide un recurso por publicacion, ITEM_GET_CONCURRENCY a la vez. Devuelve
   * las que respondieron 200; omite las que Mercado Libre confirma que no
   * existen (404). Cualquier otra falla hace fallar todo con 502 y los ids
   * sin resolver: una respuesta parcial se leeria como "no existen".
   */
  private async getEachItem<T>(
    itemIds: string[],
    pathFor: (itemId: string) => string,
    what: string,
  ): Promise<Map<string, T>> {
    const found = new Map<string, T>();
    const unresolved: string[] = [];

    for (const idsChunk of chunk(itemIds, ITEM_GET_CONCURRENCY)) {
      const responses = await Promise.all(
        idsChunk.map(
          async (itemId) =>
            [
              itemId,
              await this.httpClient.getWithMeta<T>(pathFor(itemId)),
            ] as const,
        ),
      );

      for (const [itemId, response] of responses) {
        if (response?.status === 200 && response.data) {
          found.set(itemId, response.data);
        } else if (response?.status !== 404) {
          unresolved.push(itemId);
        }
      }
    }

    if (unresolved.length > 0) {
      this.logger.warn(
        `Mercado Libre did not return ${what} for ${unresolved.length} of ${itemIds.length} requested items`,
        { unresolved },
      );
      throw new BadGatewayException({
        statusCode: 502,
        message:
          'Mercado Libre did not return some of the requested items. Retry the request.',
        unresolvedIds: unresolved,
      });
    }

    return found;
  }

  async deleteProduct(
    itemId: string,
    appKey = 'default',
  ): Promise<DeleteMeliProductResult | null> {
    if (!itemId) return null;

    const path = `/items/${encodeURIComponent(itemId)}`;
    const currentItem = await this.httpClient.get<MeliItemResponse | null>(
      path,
      { appKey },
    );

    if (!currentItem) {
      return null;
    }

    const currentSubStatus = this.toStringArray(currentItem.sub_status);
    if (currentSubStatus.includes('deleted')) {
      return {
        id: currentItem.id ?? itemId,
        appKey,
        deleted: true,
        alreadyDeleted: true,
        closePerformed: false,
        status: currentItem.status ?? 'closed',
        subStatus: currentSubStatus,
      };
    }

    let closePerformed = false;
    if (currentItem.status !== 'closed') {
      const closeResponse = await this.httpClient.putWithMeta<MeliItemResponse>(
        path,
        { status: 'closed' },
        { appKey },
      );

      if (!closeResponse || !this.isSuccessful(closeResponse.status)) {
        throw this.createMutationError(
          itemId,
          'close',
          closeResponse?.status,
          closeResponse?.data,
        );
      }

      closePerformed = true;
      await this.sleep(DELETE_RETRY_DELAY_MS);
    }

    let deleteResponse: MeliPutResponse<MeliItemResponse> | null = null;
    for (let attempt = 1; attempt <= DELETE_MAX_ATTEMPTS; attempt++) {
      deleteResponse = await this.httpClient.putWithMeta<MeliItemResponse>(
        path,
        { deleted: true },
        { appKey },
      );

      if (deleteResponse && this.isSuccessful(deleteResponse.status)) {
        break;
      }

      const shouldRetry =
        attempt < DELETE_MAX_ATTEMPTS &&
        (deleteResponse?.status === 409 ||
          this.isOptimisticLockError(deleteResponse?.data));

      if (!shouldRetry) {
        break;
      }

      await this.sleep(DELETE_RETRY_DELAY_MS);
    }

    if (!deleteResponse || !this.isSuccessful(deleteResponse.status)) {
      throw this.createMutationError(
        itemId,
        'delete',
        deleteResponse?.status,
        deleteResponse?.data,
      );
    }

    const deletedItem =
      deleteResponse.data ??
      (await this.httpClient.get<MeliItemResponse | null>(path, { appKey }));
    const subStatus = this.toStringArray(deletedItem?.sub_status);

    return {
      id: deletedItem?.id ?? currentItem.id ?? itemId,
      appKey,
      deleted: subStatus.includes('deleted') || deleteResponse.status === 200,
      alreadyDeleted: false,
      closePerformed,
      status: deletedItem?.status ?? 'closed',
      subStatus,
    };
  }

  async updateProductPrice(
    itemId: string,
    price: number,
    appKey = 'default',
  ): Promise<UpdateMeliProductPriceResult | null> {
    if (!itemId) return null;

    const path = `/items/${encodeURIComponent(itemId)}`;
    const currentItem = await this.httpClient.get<MeliItemResponse | null>(
      path,
      { appKey },
    );

    if (!currentItem) {
      return null;
    }

    const updateResponse = await this.httpClient.putWithMeta<MeliItemResponse>(
      path,
      { price },
      { appKey },
    );

    if (!updateResponse || !this.isSuccessful(updateResponse.status)) {
      throw this.createMutationError(
        itemId,
        'update_price',
        updateResponse?.status,
        updateResponse?.data,
      );
    }

    const updatedItem = updateResponse.data;

    return {
      id: updatedItem?.id ?? currentItem.id ?? itemId,
      appKey,
      previousPrice: currentItem.price ?? null,
      price: updatedItem?.price ?? price,
      currency: updatedItem?.currency_id ?? currentItem.currency_id ?? null,
      status: updatedItem?.status ?? currentItem.status ?? null,
      lastUpdated: updatedItem?.last_updated ?? null,
    };
  }

  async updateProduct(
    itemId: string,
    fields: MeliProductUpdateFields,
    appKey = 'default',
  ): Promise<UpdateMeliProductResult | null> {
    if (!itemId) return null;

    const body: Record<string, unknown> = {};
    if (fields.price !== undefined) body.price = fields.price;
    if (fields.status !== undefined) body.status = fields.status;
    if (fields.availableQuantity !== undefined) {
      body.available_quantity = fields.availableQuantity;
    }

    // Un solo PUT, sin GET previo: cada llamada cuenta para el límite de ML
    const response = await this.httpClient.putWithMeta<MeliItemResponse>(
      `/items/${encodeURIComponent(itemId)}`,
      body,
      { appKey },
    );

    if (response?.status === 404) {
      return null;
    }

    if (!response || !this.isSuccessful(response.status)) {
      throw this.createMutationError(
        itemId,
        'update',
        response?.status,
        response?.data,
      );
    }

    const item = response.data;

    return {
      id: item?.id ?? itemId,
      appKey,
      price: item?.price ?? fields.price ?? null,
      status: item?.status ?? fields.status ?? null,
      availableQuantity:
        item?.available_quantity ?? fields.availableQuantity ?? null,
      originalPrice: item?.original_price ?? null,
      subStatus: Array.isArray(item?.sub_status)
        ? this.toStringArray(item.sub_status)
        : null,
      lastUpdated: item?.last_updated ?? null,
    };
  }

  async getProductDescription(
    itemId: string,
  ): Promise<MeliProductDescription | null> {
    if (!itemId) return null;

    const description =
      await this.httpClient.get<MeliDescriptionResponse | null>(
        `/items/${itemId}/description`,
      );

    if (!description) {
      return null;
    }

    return description;
  }

  async getListingPrices(
    itemId: string,
    params?: {
      price?: number;
      categoryId?: string;
      listingTypeId?: string;
    },
  ): Promise<MeliListingPrice[] | null> {
    if (!itemId) return null;

    let price = params?.price;
    let categoryId = params?.categoryId;
    let listingTypeId = params?.listingTypeId;

    if (typeof price !== 'number' || !categoryId || !listingTypeId) {
      const item = await this.httpClient.get<MeliItemResponse | null>(
        `/items/${itemId}`,
      );

      if (!item) {
        return null;
      }

      price = price ?? item.price;
      categoryId = categoryId ?? item.category_id;
      listingTypeId = listingTypeId ?? item.listing_type_id;
    }

    if (
      typeof price !== 'number' ||
      !Number.isFinite(price) ||
      !categoryId ||
      !listingTypeId
    ) {
      return null;
    }

    const query = new URLSearchParams({
      price: String(price),
      category_id: categoryId,
      listing_type_id: listingTypeId,
    });

    return this.httpClient.get<MeliListingPrice[] | null>(
      `/sites/MLA/listing_prices?${query.toString()}`,
    );
  }

  private mapItemDetail(
    item: MeliItemResponse,
    itemId: string,
    descriptionResponse: MeliDescriptionResponse | null,
  ): MeliProductDetail {
    const attributes = Array.isArray(item.attributes) ? item.attributes : [];
    const pictures = Array.isArray(item.pictures) ? item.pictures : [];

    const sellerSkuAttr = attributes.find((attr) => attr.id === 'SELLER_SKU');
    const brandAttr = attributes.find((attr) => attr.id === 'BRAND');

    return {
      id: item.id ?? itemId,
      categoryId: item.category_id ?? '',
      title: item.title ?? '',
      price: item.price ?? 0,
      currency: item.currency_id ?? '',
      stock: item.available_quantity ?? 0,
      soldQuantity: item.sold_quantity ?? 0,
      status: item.status ?? '',
      condition: item.condition ?? '',
      buyingMode: item.buying_mode ?? '',
      listingTypeId: item.listing_type_id ?? '',
      permalink: item.permalink ?? '',
      thumbnailId: item.thumbnail_id ?? '',
      thumbnail: item.thumbnail ?? '',
      pictures: pictures
        .map((pic) => pic.secure_url ?? pic.url)
        .filter((picUrl): picUrl is string => typeof picUrl === 'string'),
      sellerSku: sellerSkuAttr?.value_name ?? undefined,
      brand: brandAttr?.value_name ?? undefined,
      warranty: item.warranty ?? undefined,
      freeShipping: item.shipping?.free_shipping ?? false,
      health: item.health ?? 0,
      lastUpdated: item.last_updated ?? '',
      description: descriptionResponse?.plain_text ?? undefined,
      site_id: item.site_id ?? null,
      family_name: item.family_name ?? null,
      family_id: item.family_id ?? null,
      seller_id: item.seller_id ?? null,
      user_product_id: item.user_product_id ?? null,
      official_store_id: item.official_store_id ?? null,
      base_price: item.base_price ?? null,
      original_price: item.original_price ?? null,
      inventory_id: item.inventory_id ?? null,
      initial_quantity: item.initial_quantity ?? null,
      available_quantity: item.available_quantity ?? null,
      sale_terms: Array.isArray(item.sale_terms) ? item.sale_terms : [],
      start_time: item.start_time ?? null,
      stop_time: item.stop_time ?? null,
      end_time: item.end_time ?? null,
      expiration_time: item.expiration_time ?? null,
      date_created: item.date_created ?? null,
      last_updated: item.last_updated ?? null,
      video_id: item.video_id ?? null,
      accepts_mercadopago: item.accepts_mercadopago ?? null,
      shipping: item.shipping ?? null,
      international_delivery_mode: item.international_delivery_mode ?? null,
      attributes,
      variations: Array.isArray(item.variations) ? item.variations : [],
      sub_status: Array.isArray(item.sub_status) ? item.sub_status : [],
      tags: Array.isArray(item.tags) ? item.tags : [],
      catalog_product_id: item.catalog_product_id ?? null,
      domain_id: item.domain_id ?? null,
      seller_custom_field: item.seller_custom_field ?? null,
      parent_item_id: item.parent_item_id ?? null,
      automatic_relist: item.automatic_relist ?? null,
      catalog_listing: item.catalog_listing ?? null,
      channels: Array.isArray(item.channels) ? item.channels : [],
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      item_relations: Array.isArray(item.item_relations)
        ? item.item_relations
        : [],
      deal_ids: Array.isArray(item.deal_ids) ? item.deal_ids : [],
    };
  }

  private isSuccessful(status: number): boolean {
    return status >= 200 && status < 300;
  }

  private createMutationError(
    itemId: string,
    operation: 'close' | 'delete' | 'update_price' | 'update',
    status?: number,
    response?: unknown,
  ): HttpException {
    const exceptionBody = {
      statusCode: status === 403 ? 403 : 502,
      message: `Mercado Libre could not ${operation} item ${itemId}`,
      operation,
      itemId,
      meliStatus: status ?? null,
      meliResponse: response ?? null,
    };

    return status === 403
      ? new ForbiddenException(exceptionBody)
      : new BadGatewayException(exceptionBody);
  }

  private isOptimisticLockError(data: unknown): boolean {
    if (!data || typeof data !== 'object') {
      return false;
    }

    const message = (data as Record<string, unknown>).message;
    return (
      typeof message === 'string' &&
      message.toLowerCase().includes('optimistic locking')
    );
  }

  private toStringArray(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
