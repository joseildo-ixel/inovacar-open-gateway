import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ImoveisService } from './imoveis.service';
import {
  BboxResponseDto,
  ComplianceResponseDto,
  DicionarioFieldResponseDto,
  EstatisticasResponseDto,
  HealthResponseDto,
  ImoveisListResponseDto,
} from './imoveis.dto';

@ApiTags('CAR Open Gateway (Dados Abertos & Compliance)')
@Controller('api/v1')
export class ImoveisController {
  constructor(private readonly imoveisService: ImoveisService) {}

  @Get('health')
  @ApiOperation({ summary: 'Verifica disponibilidade do gateway e conexão com o banco' })
  @ApiOkResponse({ type: HealthResponseDto })
  health() {
    return { status: 'ok', service: 'InovaCAR Open Gateway', timestamp: new Date().toISOString() };
  }

  @Get('estatisticas')
  @ApiOperation({ summary: 'Indicadores consolidados de regularidade ambiental e perfil fundiário' })
  @ApiOkResponse({ type: EstatisticasResponseDto })
  estatisticas() {
    return this.imoveisService.obterEstatisticas();
  }

  @Get('dicionario')
  @ApiOperation({ summary: 'Metadados oficiais dos campos publicados no GeoPackage do SICAR' })
  @ApiOkResponse({ type: DicionarioFieldResponseDto, isArray: true })
  dicionario() {
    return this.imoveisService.obterDicionario();
  }

  @Get('imoveis')
  @ApiOperation({
    summary: 'Consulta granular paginada de imóveis do CAR (evita download de bases estaduais completas)',
  })
  @ApiOkResponse({ type: ImoveisListResponseDto })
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

  @Get('imoveis/bbox')
  @ApiOperation({ summary: 'Lista imóveis que intersectam uma caixa delimitadora em longitude/latitude' })
  @ApiOkResponse({ type: BboxResponseDto })
  @ApiQuery({ name: 'minLon', required: true, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: true, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: true, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: true, type: Number, example: -8.7 })
  bbox(
    @Query('minLon') minLon?: string,
    @Query('minLat') minLat?: string,
    @Query('maxLon') maxLon?: string,
    @Query('maxLat') maxLat?: string,
  ) {
    return this.imoveisService.listarPorBbox({ minLon, minLat, maxLon, maxLat });
  }

  @Get('compliance/:codImovel')
  @ApiOperation({
    summary: 'Parecer indicativo preliminar da situação cadastral do imóvel no SICAR',
    description:
      'Não substitui análise de crédito bancário nem validação de passivos de APP ou Reserva Legal. A base pública não contém CPF ou nome de proprietários.',
  })
  @ApiOkResponse({ type: ComplianceResponseDto })
  @ApiParam({
    name: 'codImovel',
    example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
  })
  compliance(@Param('codImovel') codImovel: string) {
    return this.imoveisService.verificarComplianceCredito(codImovel);
  }
}