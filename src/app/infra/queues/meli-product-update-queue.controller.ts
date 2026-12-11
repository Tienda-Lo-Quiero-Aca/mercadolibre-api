import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { InternalApiKeyGuard } from 'src/app/guards/InternalApiKeyGuard';
import {
  BULK_UPDATE_MAX_ITEMS,
  parseBulkUpdateRequest,
} from './meli-product-update-request';
import type { BulkUpdateMeliProductsBody } from './meli-product-update-request';
import { MeliProductUpdateQueueService } from './meli-product-update-queue.service';

@ApiTags('MercadoLibre - Products')
@Controller('meli/products')
export class MeliProductUpdateQueueController {
  constructor(private readonly queueService: MeliProductUpdateQueueService) {}

  @Post('bulk/update')
  @HttpCode(202)
  @UseGuards(InternalApiKeyGuard)
  @ApiSecurity('x-internal-api-key')
  @ApiOperation({
    summary: 'Encola cambios de precio, estado y stock de publicaciones',
    description: `
Recibe de 1 a ${BULK_UPDATE_MAX_ITEMS} publicaciones con los campos a cambiar (\`price\`, \`status\`, \`availableQuantity\`; al menos uno), las encola en BullMQ y responde enseguida. Cada publicación se escribe con un solo \`PUT /items/:id\` en Mercado Libre.

- **Gana el cambio más nuevo:** si llegan dos cambios del mismo campo para la misma publicación, se aplica el último que llegó y el anterior se descarta, aunque todavía estuviera en la cola. Campos distintos no se pisan: un precio y después un stock se aplican los dos.
- **Límite de Mercado Libre:** hay una cola por \`appKey\`, con un máximo de llamadas por segundo. Ante un \`429\` se pausa la cola de ese \`appKey\` lo que indica \`Retry-After\` y el job vuelve a la cola sin gastar intentos.
- **Reintentos:** 5 intentos con espera exponencial desde 10 s, solo para errores de red, 5xx, 401 y 409. Un 400, 403 o 404 de Mercado Libre no se reintenta.
- Si un ítem es inválido se responde \`400\` con el detalle y no se encola ninguno. Un \`itemId\` repetido en el mismo pedido se unifica y gana el que está más abajo.
- El avance se ve en Bull Board (\`/admin/queues\`), colas \`meli-product-update-<appKey>\`.
`,
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['items'],
      properties: {
        appKey: {
          type: 'string',
          enum: ['default', 'promotions-engine-api'],
          default: 'default',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: BULK_UPDATE_MAX_ITEMS,
          items: {
            type: 'object',
            required: ['itemId'],
            properties: {
              itemId: { type: 'string', example: 'MLA1757293798' },
              price: { type: 'number', example: 943999 },
              status: {
                type: 'string',
                enum: ['active', 'paused', 'closed'],
              },
              availableQuantity: { type: 'integer', minimum: 0, example: 3 },
            },
          },
        },
      },
      example: {
        appKey: 'promotions-engine-api',
        items: [
          { itemId: 'MLA1757293798', price: 943999 },
          { itemId: 'MLA1496032965', status: 'paused', availableQuantity: 0 },
        ],
      },
    },
  })
  @ApiResponse({
    status: 202,
    description: 'Cambios encolados.',
    schema: {
      example: {
        batchId: '1a895bad-d2f8-4d83-8f98-9112105c456b',
        queued: 2,
        appKey: 'promotions-engine-api',
        jobs: [
          {
            itemId: 'MLA1757293798',
            jobId: '1a895bad-d2f8-4d83-8f98-9112105c456b-MLA1757293798',
            changes: { price: 943999 },
          },
        ],
      },
    },
  })
  @ApiResponse({
    status: 400,
    description:
      'Payload inválido. Trae errors con index, itemId y message de cada ítem rechazado; no se encoló nada.',
  })
  @ApiResponse({
    status: 401,
    description: 'API key interna ausente o inválida.',
  })
  async enqueueBulkUpdate(@Body() body: BulkUpdateMeliProductsBody) {
    return this.queueService.enqueueBulkUpdate(parseBulkUpdateRequest(body));
  }
}
