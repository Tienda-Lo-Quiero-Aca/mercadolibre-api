import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from 'src/app/guards/Public.decorator';
import { buildHealthConfig } from './healthConfig';

const STARTED_AT = new Date().toISOString();

@ApiTags('Health')
@Controller('health')
export class HealthController {
  @ApiOperation({
    summary: 'Estado del servicio y configuración en uso. No requiere API key.',
    description:
      'Devuelve los valores que la app está usando de verdad (defaults incluidos): concurrencia y límite de la cola de cambios, ' +
      'seller por appKey, URLs y timeouts. Sin secretos: de las claves solo dice si están cargadas.',
  })
  // Público a propósito, para chequearlo rápido: no devuelve secretos
  @Public()
  @Get()
  check() {
    return {
      status: 'ok',
      service: 'mercadolibre-api',
      startedAt: STARTED_AT,
      config: buildHealthConfig(),
    };
  }
}
