import { Public } from 'src/app/guards/Public.decorator';
import {
  Controller,
  Delete,
  Get,
  Body,
  Patch,
  Param,
  NotFoundException,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBody,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiSecurity,
} from '@nestjs/swagger';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKeyGuard';
import { MeliSalePrice } from 'src/core/entitis/mercadolibre/products/get/MeliSalePrice';
import { GetMeliProductDetailService } from 'src/app/services/products/get/GetMeliProductDetailService';
import { MeliProductDescription } from 'src/core/entitis/mercadolibre/products/get/MeliProductDescription';
import { MeliProductDetail } from 'src/core/entitis/mercadolibre/products/get/MeliProductDetail';
import { MeliListingPrice } from 'src/core/entitis/mercadolibre/products/get/MeliListingPrice';

interface UpdateMeliProductPriceBody {
  price: number;
}

@ApiTags('MercadoLibre - Products')
@Controller('meli/products')
export class GetProductsDetailController {
  constructor(
    private readonly getMeliProductDetail: GetMeliProductDetailService,
  ) {}

  @Delete(':itemId')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('x-internal-api-key')
  @ApiOperation({
    summary: 'Elimina definitivamente una publicación',
    description:
      'Cierra la publicación y luego la marca como eliminada en Mercado Libre. Esta operación es irreversible y requiere la API key interna.',
  })
  @ApiParam({
    name: 'itemId',
    required: true,
    example: 'MLA1757293798',
    description: 'ID de la publicación de Mercado Libre que se eliminará.',
  })
  @ApiQuery({
    name: 'appKey',
    required: false,
    enum: ['default', 'promotions-engine-api'],
    example: 'default',
    description:
      'Aplicación/token de Mercado Libre utilizado para cerrar y eliminar.',
  })
  @ApiResponse({
    status: 200,
    description: 'Publicación eliminada o previamente eliminada.',
    schema: {
      example: {
        id: 'MLA1757293798',
        appKey: 'default',
        deleted: true,
        alreadyDeleted: false,
        closePerformed: true,
        status: 'closed',
        subStatus: ['deleted'],
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'API key interna ausente o inválida.',
  })
  @ApiResponse({
    status: 404,
    description: 'Publicación no encontrada.',
  })
  @ApiResponse({
    status: 403,
    description:
      'La aplicación/token seleccionado no está autorizado por Mercado Libre para modificar la publicación.',
  })
  @ApiResponse({
    status: 502,
    description:
      'Mercado Libre rechazó el cierre o la eliminación. La respuesta incluye meliStatus y meliResponse.',
  })
  async deleteProduct(
    @Param('itemId') itemId: string,
    @Query('appKey') appKey = 'default',
  ) {
    const result = await this.getMeliProductDetail.deleteProduct(
      itemId,
      appKey,
    );

    if (!result) {
      throw new NotFoundException(`Product with id ${itemId} not found`);
    }

    return result;
  }

  @Patch(':itemId/price')
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('x-internal-api-key')
  @ApiOperation({
    summary: 'Actualiza el precio de una publicación',
    description:
      'Actualiza el precio de una publicación de Mercado Libre usando PUT /items/:itemId. Requiere API key interna.',
  })
  @ApiParam({
    name: 'itemId',
    required: true,
    example: 'MLA1757293798',
    description: 'ID de la publicación de Mercado Libre.',
  })
  @ApiQuery({
    name: 'appKey',
    required: false,
    enum: ['default', 'promotions-engine-api'],
    example: 'default',
    description:
      'Aplicación/token de Mercado Libre utilizado para actualizar el precio.',
  })
  @ApiBody({
    schema: {
      example: {
        price: 943999,
      },
      type: 'object',
      required: ['price'],
      properties: {
        price: {
          type: 'number',
          example: 943999,
          description: 'Nuevo precio de la publicación.',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Precio actualizado.',
    schema: {
      example: {
        id: 'MLA1757293798',
        appKey: 'default',
        previousPrice: 943999,
        price: 950000,
        currency: 'ARS',
        status: 'active',
        lastUpdated: '2026-06-29T15:30:00.000Z',
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Precio inválido.',
  })
  @ApiResponse({
    status: 401,
    description: 'API key interna ausente o inválida.',
  })
  @ApiResponse({
    status: 403,
    description:
      'La aplicación/token seleccionado no está autorizado por Mercado Libre para modificar la publicación.',
  })
  @ApiResponse({
    status: 404,
    description: 'Publicación no encontrada.',
  })
  @ApiResponse({
    status: 502,
    description:
      'Mercado Libre rechazó la actualización. La respuesta incluye meliStatus y meliResponse.',
  })
  async updateProductPrice(
    @Param('itemId') itemId: string,
    @Body() body: UpdateMeliProductPriceBody,
    @Query('appKey') appKey = 'default',
  ) {
    const result = await this.getMeliProductDetail.updatePrice(
      itemId,
      Number(body.price),
      appKey,
    );

    if (!result) {
      throw new NotFoundException(`Product with id ${itemId} not found`);
    }

    return result;
  }

  @Get('bulk')
  @ApiOperation({
    summary: 'Obtener detalle de múltiples productos',
    description: `
Devuelve el mismo formato del detalle individual para múltiples items, en el orden pedido, con el token default.

**Un 200 significa que se consultaron todos los ids.** Un id falta en el array solo si Mercado Libre confirmó que no existe (404), así que \`[]\` es "ninguno existe", nunca "ML no respondió".

Los ids se consultan de a uno, varios en paralelo: Mercado Libre dio de baja el multiget (responde 410 desde el 22/12/2026).

Con \`includeDescription=false\` no se pide la descripción: es una llamada extra a Mercado Libre por item. El campo \`description\` no viene, igual que cuando el item no tiene descripción, así que quien lo usa tiene que saber que la salteó.
`,
  })
  @ApiQuery({
    name: 'ids',
    required: true,
    example: 'MLA1757293798,MLA1757293732',
    description: 'Lista de item IDs separados por coma.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Detalle de todos los ids que existen en Mercado Libre. Los omitidos no existen (404 de ML).',
    type: Object,
  })
  @ApiResponse({
    status: 502,
    description:
      'Mercado Libre no devolvió alguno de los ids (ni en lote ni de a uno). La respuesta trae unresolvedIds; no se devuelve una lista parcial. Reintentar.',
  })
  @ApiQuery({
    name: 'includeDescription',
    required: false,
    example: 'false',
    description:
      'Pedir la descripción de cada item. Por defecto true; cualquier valor distinto de "false" la pide.',
  })
  async getProductsBulk(
    @Query('ids') ids?: string,
    @Query('includeDescription') includeDescription?: string,
  ): Promise<MeliProductDetail[]> {
    const itemIds = (ids ?? '')
      .split(',')
      .map((itemId) => itemId.trim())
      .filter(Boolean);

    return this.getMeliProductDetail.getBulk(itemIds, {
      includeDescription: includeDescription !== 'false',
    });
  }

  @Get('sale-prices')
  @ApiOperation({
    summary: 'Precio que paga el comprador, para varias publicaciones',
    description: `
Lo que paga el comprador en Mercado Libre y, si hay una promoción, el precio tachado ("antes"), con el token default. Sale de \`/items/{id}/sale_price?context=channel_marketplace\`.

**\`/items\` (y \`/meli/products/bulk\`) no lo muestra:** trae el precio de lista aunque la publicación esté en una campaña de la Central de Promociones.

Mismo contrato que \`/meli/products/bulk\`: orden pedido, se omiten solo las que Mercado Libre confirma que no existen (404) y cualquier otra falla es un 502 con \`unresolvedIds\`. Se consultan de a una, varias en paralelo (\`MELI_ITEM_GET_CONCURRENCY\`).

Sin promoción, \`regularAmount\`, \`promotionId\`, \`promotionType\` y \`campaignId\` vienen en null y \`amount\` es el precio de lista.
`,
  })
  @ApiQuery({
    name: 'ids',
    required: true,
    example: 'MLA1454285061,MLA4193458564',
    description: 'Lista de item IDs separados por coma.',
  })
  @ApiResponse({
    status: 200,
    description:
      '[{ id, amount, regularAmount, currency, promotionId, promotionType, campaignId, referenceDate }]',
    type: Object,
  })
  @ApiResponse({
    status: 502,
    description:
      'Mercado Libre no devolvió alguno de los ids. La respuesta trae unresolvedIds; no se devuelve una lista parcial. Reintentar.',
  })
  async getSalePrices(@Query('ids') ids?: string): Promise<MeliSalePrice[]> {
    const itemIds = (ids ?? '')
      .split(',')
      .map((itemId) => itemId.trim())
      .filter(Boolean);

    return this.getMeliProductDetail.getSalePrices(itemIds);
  }

  @Get(':itemId')
  @ApiOperation({
    summary: 'Obtener detalle de producto por itemId',
    description:
      'Devuelve información resumida del producto desde Mercado Libre.',
  })
  @ApiParam({
    name: 'itemId',
    required: true,
    example: 'MLA1424563181',
    description: 'ID del item en Mercado Libre',
  })
  @ApiResponse({
    status: 200,
    description: 'Detalle del producto',
    type: Object,
  })
  @ApiResponse({
    status: 404,
    description: 'Producto no encontrado',
  })
  async getProduct(
    @Param('itemId') itemId: string,
  ): Promise<MeliProductDetail> {
    const product = await this.getMeliProductDetail.execute(itemId);

    if (!product) {
      throw new NotFoundException(`Product with id ${itemId} not found`);
    }

    return product;
  }

  // Descripción de un item: dato público en ML, la consume madre-api sin API key
  @Public()
  @Get(':itemId/description')
  @ApiOperation({
    summary: 'Obtener descripción cruda del producto por itemId',
    description:
      'Devuelve la respuesta original de Mercado Libre para /items/:itemId/description usando el token default.',
  })
  @ApiParam({
    name: 'itemId',
    required: true,
    example: 'MLA3121905058',
    description: 'ID del item en Mercado Libre',
  })
  @ApiResponse({
    status: 200,
    description: 'Descripción original del producto',
    type: Object,
  })
  @ApiResponse({
    status: 404,
    description: 'Descripción no encontrada',
  })
  async getProductDescription(
    @Param('itemId') itemId: string,
  ): Promise<MeliProductDescription> {
    const description = await this.getMeliProductDetail.getDescription(itemId);

    if (!description) {
      throw new NotFoundException(
        `Product description with id ${itemId} not found`,
      );
    }

    return description;
  }

  @Get(':itemId/commission')
  @ApiOperation({
    summary: 'Calcula la comisión del producto por itemId',
    description:
      'Consulta listing_prices en Mercado Libre usando el token default. Si enviás price/category_id/listing_type_id, usa esos valores; si no, los resuelve automáticamente desde el item.',
  })
  @ApiParam({
    name: 'itemId',
    required: true,
    example: 'MLA1757293798',
    description: 'ID del item en Mercado Libre',
  })
  @ApiQuery({
    name: 'price',
    required: false,
    example: 1019000,
    description: 'Precio del item. Si no se envía, se toma del item.',
  })
  @ApiQuery({
    name: 'category_id',
    required: false,
    example: 'MLA456045',
    description: 'Categoría del item. Si no se envía, se toma del item.',
  })
  @ApiQuery({
    name: 'listing_type_id',
    required: false,
    example: 'gold_special',
    description:
      'Tipo de publicación del item. Si no se envía, se toma del item.',
  })
  @ApiResponse({
    status: 200,
    description: 'Respuesta original de listing_prices',
    type: Object,
  })
  @ApiResponse({
    status: 404,
    description: 'No se pudo calcular la comisión para el producto',
  })
  async getProductCommission(
    @Param('itemId') itemId: string,
    @Query('price') price?: string,
    @Query('category_id') categoryId?: string,
    @Query('listing_type_id') listingTypeId?: string,
  ): Promise<MeliListingPrice[]> {
    const listingPrices = await this.getMeliProductDetail.getListingPrices(
      itemId,
      {
        price: price ? Number(price) : undefined,
        categoryId,
        listingTypeId,
      },
    );

    if (!listingPrices) {
      throw new NotFoundException(
        `Listing prices for product ${itemId} not found`,
      );
    }

    return listingPrices;
  }
}
