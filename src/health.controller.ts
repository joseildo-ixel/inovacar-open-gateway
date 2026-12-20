import { Controller, Get, Header, HttpStatus, Res, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { HealthService } from './health.service';
import { Monitoring, MonitoringRateGuard } from './monitoring';

@ApiTags('Monitoramento')
@ApiTooManyRequestsResponse({ description: 'Limite próprio de monitoramento excedido (independente das cotas dos usuários).' })
@Monitoring()
@UseGuards(MonitoringRateGuard)
@Controller('api/v1/health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get('live')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Processo em execução (não consulta banco nem Redis)' })
  @ApiOkResponse({ schema: { example: { status: 'ok' } } })
  live() {
    return { status: 'ok' };
  }

  @Get('status')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Situação exibida pelo portal; não consome a cota de consultas do cidadão' })
  @ApiOkResponse({ schema: { example: { status: 'ok', database: 'up', redis: 'up', cacheStats: { hits: 0, misses: 0, errors: 0 } } } })
  status() {
    return this.health.status();
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Prontidão para atender: exige o banco; Redis fora apenas degrada' })
  @ApiOkResponse({ schema: { example: { status: 'ready', checks: { database: 'up', redis: 'up' } } } })
  @ApiServiceUnavailableResponse({ schema: { example: { status: 'not_ready', checks: { database: 'down', redis: 'up' } } } })
  async ready(@Res({ passthrough: true }) response: Response) {
    const readiness = await this.health.readiness();
    if (readiness.status !== 'ready') response.status(HttpStatus.SERVICE_UNAVAILABLE);
    return readiness;
  }
}
