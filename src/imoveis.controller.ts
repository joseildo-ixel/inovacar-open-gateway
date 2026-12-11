import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ImoveisService } from './imoveis.service';
import {
  BboxResponseDto,
  ComplianceResponseDto,
  DicionarioFieldResponseDto,
  EstatisticasResponseDto,
  BboxQueryDto,
  ExportQueryDto,
  HealthResponseDto,
  ImoveisListResponseDto,
  PaginationQueryDto,
} from './imoveis.dto';

@ApiTags('CAR Open Gateway (Dados Abertos & Compliance)')
@Controller('api/v1')
export class ImoveisController {
  constructor(private readonly imoveisService: ImoveisService) {}

  @Get('health')
  @ApiOperation({ summary: 'Verifica disponibilidade do gateway e conexão com o banco' })
  @ApiOkResponse({ type: HealthResponseDto })
  async health() {
    return this.imoveisService.obterHealth();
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
  @ApiQuery({ name: 'tipo', required: false, example: 'IRU' })
  @ApiQuery({ name: 'busca', required: false, example: 'PE-2610004' })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis <= 4 módulos fiscais' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  listar(
    @Query() query: PaginationQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.imoveisService.listarGranular(query).then((result) => {
      response.setHeader('X-Cache', result.sourceCache === 'REDIS_CACHE' ? 'HIT' : 'MISS');
      return result;
    });
  }

  @Get('imoveis/bbox')
  @ApiOperation({ summary: 'Lista imóveis que intersectam uma caixa delimitadora em longitude/latitude' })
  @ApiOkResponse({ type: BboxResponseDto })
  @ApiQuery({ name: 'minLon', required: true, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: true, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: true, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: true, type: Number, example: -8.7 })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  bbox(
    @Query() query: BboxQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.imoveisService.listarPorBbox(query).then((result) => {
      response.setHeader('X-Cache', result.sourceCache === 'REDIS_CACHE' ? 'HIT' : 'MISS');
      return result;
    });
  }

  @Get('imoveis/export')
  @ApiOperation({ summary: 'Exportação aberta de até 500 imóveis em GeoJSON ou CSV' })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'tipo', required: false, example: 'IRU' })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean })
  @ApiQuery({ name: 'format', required: false, enum: ['geojson', 'csv'], example: 'geojson' })
  async export(
    @Query() query: ExportQueryDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const exportResult = await this.imoveisService.exportar(query);
    if (exportResult.format === 'csv') {
      response.setHeader('Content-Type', 'text/csv; charset=utf-8');
      response.setHeader('Content-Disposition', 'attachment; filename="inovacar-export.csv"');
      return exportResult.body;
    }
    response.setHeader('Content-Type', 'application/geo+json');
    response.setHeader('Content-Disposition', 'attachment; filename="inovacar-export.geojson"');
    return exportResult.body;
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