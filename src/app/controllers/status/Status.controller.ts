import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { buildStatusConfig } from './statusConfig';

const STARTED_AT = new Date().toISOString();

/** Protegido por el guard global (x-internal-api-key), como el resto */
@ApiTags('Status')
@ApiSecurity('x-internal-api-key')
@Controller('status')
export class StatusController {
  @ApiOperation({
    summary:
      'Configuración que la app está usando. Requiere x-internal-api-key.',
    description:
      'Valores reales (defaults incluidos): concurrencia y límite de la cola de cambios, seller por appKey, URLs y timeouts. ' +
      'Sin secretos: de las claves solo dice si están cargadas.',
  })
  @Get()
  status() {
    return {
      status: 'ok',
      service: 'mercadolibre-api',
      startedAt: STARTED_AT,
      config: buildStatusConfig(),
    };
  }
}
