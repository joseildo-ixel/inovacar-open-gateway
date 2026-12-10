import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ImoveisService } from './imoveis.service';

@ApiTags('CAR Open Gateway (Dados Abertos & Compliance)')
@Controller('api/v1')
export class ImoveisController {
  constructor(private readonly imoveisService: ImoveisService) {}

  @Get('health')
  @ApiOperation({ summary: 'Verifica disponibilidade do gateway e conexão com o banco' })
  health() {
    return { status: 'ok', service: 'InovaCAR Open Gateway', timestamp: new Date().toISOString() };
  }

  @Get('estatisticas')
  @ApiOperation({ summary: 'Indicadores consolidados de regularidade ambiental e perfil fundiário' })
  estatisticas() {
    return this.imoveisService.obterEstatisticas();
  }

  @Get('imoveis')
  @ApiOperation({
    summary: 'Consulta granular paginada de imóveis do CAR (evita download de bases estaduais completas)',
  })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis <= 4 módulos fiscais' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 10 })
  listar(
    @Query('municipio') municipio?: string,
    @Query('status') status?: string,
    @Query('pequenoProdutor') pequenoProdutor?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.imoveisService.listarGranular({
      municipio,
      status,
      pequenoProdutor: pequenoProdutor === 'true',
      page,
      limit,
    });
  }

  @Get('compliance/:codImovel')
  @ApiOperation({
    summary: 'Validação instantânea de conformidade ESG e elegibilidade para Crédito Verde / Pronaf',
  })
  @ApiParam({
    name: 'codImovel',
    example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
  })
  compliance(@Param('codImovel') codImovel: string) {
    return this.imoveisService.verificarComplianceCredito(codImovel);
  }
}