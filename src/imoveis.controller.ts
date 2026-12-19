import { Controller, Get, Logger, Param, Query, Req, Res, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import type { Request } from 'express';
import {
  ApiBadRequestResponse,
  ApiInternalServerErrorResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiSecurity,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { exportLimit } from './api-profiles';
import { auditEvent } from './audit';
import {
  CACHE_CONTROL_NO_STORE,
  CACHE_CONTROL_PUBLIC,
  CacheControl,
  CacheControlInterceptor,
} from './http-cache';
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
  SobreposicoesResponseDto,
} from './imoveis.dto';

@ApiTags('CAR Open Gateway (Dados Abertos & Compliance)')
@ApiSecurity('api-key')
@ApiUnauthorizedResponse({ description: 'Chave de API enviada em X-API-Key é inválida, expirada ou revogada. Sem o cabeçalho o acesso anônimo é permitido.' })
@ApiTooManyRequestsResponse({ description: 'Cota por minuto excedida para o perfil. Veja o cabeçalho Retry-After (segundos).' })
@UseInterceptors(CacheControlInterceptor)
@Controller('api/v1')
export class ImoveisController {
  private readonly logger = new Logger(ImoveisController.name);

  constructor(private readonly imoveisService: ImoveisService) {}

  @Get('health')
  @CacheControl(CACHE_CONTROL_NO_STORE)
  @ApiOperation({ summary: 'Verifica disponibilidade do gateway e conexão com o banco' })
  @ApiOkResponse({ type: HealthResponseDto })
  async health() {
    return this.imoveisService.obterHealth();
  }

  @Get('estatisticas')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({ summary: 'Indicadores consolidados de regularidade ambiental e perfil fundiário' })
  @ApiOkResponse({ type: EstatisticasResponseDto })
  estatisticas() {
    return this.imoveisService.obterEstatisticas();
  }

  @Get('dicionario')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({ summary: 'Metadados oficiais dos campos publicados no GeoPackage do SICAR' })
  @ApiOkResponse({ type: DicionarioFieldResponseDto, isArray: true })
  dicionario() {
    return this.imoveisService.obterDicionario();
  }

  @Get('imoveis')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({
    summary: 'Consulta granular paginada de imóveis do CAR (evita download de bases estaduais completas)',
  })
  @ApiOkResponse({ type: ImoveisListResponseDto })
  @ApiBadRequestResponse({ description: 'Parâmetros de filtro ou paginação inválidos.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao consultar imóveis.' })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'minLon', required: false, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: false, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: false, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: false, type: Number, example: -8.7 })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'indStatus', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'tipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'indTipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'codImovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'busca', required: false, example: 'PE-2610004' })
  @ApiQuery({ name: 'classificacaoFundiaria', required: false, enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'] })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis com até 4 módulos fiscais; critério fundiário preliminar, não determina elegibilidade ao PRONAF.' })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 50 })
  @ApiQuery({ name: 'cursor', required: false, description: 'Cursor opaco de meta.nextCursor para paginação sem OFFSET; recomendado para percorrer muitos registros. Sem cursor, page é limitado a um deslocamento máximo.' })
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
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({ summary: 'Lista imóveis que intersectam uma caixa delimitadora em longitude/latitude' })
  @ApiOkResponse({ type: BboxResponseDto })
  @ApiBadRequestResponse({ description: 'Parâmetros de bounding box inválidos' })
  @ApiQuery({ name: 'minLon', required: true, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: true, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: true, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: true, type: Number, example: -8.7 })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  @ApiQuery({ name: 'cursor', required: false, description: 'Cursor opaco de meta.nextCursor para paginação sem OFFSET; recomendado para percorrer muitos registros. Sem cursor, page é limitado a um deslocamento máximo.' })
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
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @Throttle({ default: { limit: exportLimit, ttl: 60000 } })
  @ApiOperation({ summary: 'Exportação aberta de até 500 imóveis em GeoJSON ou CSV' })
  @ApiBadRequestResponse({ description: 'Parâmetros de filtro ou formato inválidos.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao exportar imóveis.' })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'minLon', required: false, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: false, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: false, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: false, type: Number, example: -8.7 })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'indStatus', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'tipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'indTipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'codImovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'cod_imovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'busca', required: false, example: 'PE-2610004' })
  @ApiQuery({ name: 'classificacaoFundiaria', required: false, enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'] })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis com até 4 módulos fiscais; critério fundiário preliminar, não determina elegibilidade ao PRONAF.' })
  @ApiQuery({ name: 'format', required: false, enum: ['geojson', 'csv'], example: 'geojson' })
  async export(
    @Query() query: ExportQueryDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request: Request,
  ) {
    return this.responderExport(query, query.format, response, request);
  }

  @Get('imoveis/geojson')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @Throttle({ default: { limit: exportLimit, ttl: 60000 } })
  @ApiOperation({ summary: 'Exporta até 500 imóveis no formato GeoJSON' })
  @ApiOkResponse({ description: 'Arquivo de exportação GeoJSON (FeatureCollection).' })
  @ApiBadRequestResponse({ description: 'Parâmetros de filtro inválidos.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao exportar imóveis.' })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'minLon', required: false, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: false, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: false, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: false, type: Number, example: -8.7 })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'indStatus', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'tipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'indTipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'codImovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'cod_imovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'busca', required: false, example: 'PE-2610004' })
  @ApiQuery({ name: 'classificacaoFundiaria', required: false, enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'] })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis com até 4 módulos fiscais; critério fundiário preliminar, não determina elegibilidade ao PRONAF.' })
  exportGeoJson(
    @Query() query: ExportQueryDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request: Request,
  ) {
    return this.responderExport(query, 'geojson', response, request);
  }

  @Get('imoveis/csv')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @Throttle({ default: { limit: exportLimit, ttl: 60000 } })
  @ApiOperation({ summary: 'Exporta até 500 imóveis no formato CSV' })
  @ApiOkResponse({ description: 'Arquivo de exportação CSV.' })
  @ApiBadRequestResponse({ description: 'Parâmetros de filtro inválidos.' })
  @ApiNotFoundResponse({ description: 'Imóvel não encontrado na base pública.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao exportar imóveis.' })
  @ApiQuery({ name: 'municipio', required: false, example: 'Palmares' })
  @ApiQuery({ name: 'minLon', required: false, type: Number, example: -35.6 })
  @ApiQuery({ name: 'minLat', required: false, type: Number, example: -8.8 })
  @ApiQuery({ name: 'maxLon', required: false, type: Number, example: -35.5 })
  @ApiQuery({ name: 'maxLat', required: false, type: Number, example: -8.7 })
  @ApiQuery({ name: 'status', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'indStatus', required: false, enum: ['AT', 'PE', 'SU', 'CA'] })
  @ApiQuery({ name: 'tipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'indTipo', required: false, enum: ['IRU', 'AST', 'PCT'] })
  @ApiQuery({ name: 'codImovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'cod_imovel', required: false, example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  @ApiQuery({ name: 'busca', required: false, example: 'PE-2610004' })
  @ApiQuery({ name: 'classificacaoFundiaria', required: false, enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'] })
  @ApiQuery({ name: 'pequenoProdutor', required: false, type: Boolean, description: 'Filtra imóveis com até 4 módulos fiscais; critério fundiário preliminar, não determina elegibilidade ao PRONAF.' })
  exportCsv(
    @Query() query: ExportQueryDto,
    @Res({ passthrough: true }) response: Response,
    @Req() request: Request,
  ) {
    return this.responderExport(query, 'csv', response, request);
  }

  @Get('imoveis/:codImovel/sobreposicoes')
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({
    summary: 'Identifica sobreposições espaciais indicativas com outros imóveis',
    description:
      'Calcula a área geográfica de interseção em hectares e seu percentual em relação ao imóvel consultado. Resultados dependem da precisão dos dados públicos do SICAR e não determinam limites legais nem constituem conclusão jurídica ou ambiental. Dados tratados conforme a LGPD.',
  })
  @ApiOkResponse({ type: SobreposicoesResponseDto })
  @ApiBadRequestResponse({ description: 'Código do imóvel inválido.' })
  @ApiNotFoundResponse({ description: 'Imóvel não encontrado na base pública.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao consultar sobreposições.' })
  @ApiParam({
    name: 'codImovel',
    example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
    description: 'Código do imóvel no SICAR.',
  })
  sobreposicoes(@Param('codImovel') codImovel: string, @Req() request?: Request) {
    auditEvent(this.logger, 'CONSULTA_AUDIT', request, { consulta: 'sobreposicoes', codImovel });
    return this.imoveisService.obterSobreposicoes(codImovel);
  }

  private async responderExport(
    query: ExportQueryDto,
    format: 'geojson' | 'csv',
    response: Response,
    request: Request,
  ) {
    const exportResult = await this.imoveisService.exportar({
      cod_imovel: query.codImovel ?? query.cod_imovel,
      busca: query.busca,
      municipio: query.municipio,
      minLon: query.minLon,
      minLat: query.minLat,
      maxLon: query.maxLon,
      maxLat: query.maxLat,
      status: query.status ?? query.indStatus,
      tipo: query.tipo ?? query.indTipo,
      pequenoProdutor: query.pequenoProdutor,
      classificacaoFundiaria: query.classificacaoFundiaria,
      format,
    });
    const filters = {
      cod_imovel: query.codImovel ?? query.cod_imovel,
      busca: query.busca,
      municipio: query.municipio,
      minLon: query.minLon,
      minLat: query.minLat,
      maxLon: query.maxLon,
      maxLat: query.maxLat,
      status: query.status ?? query.indStatus,
      tipo: query.tipo ?? query.indTipo,
      pequenoProdutor: query.pequenoProdutor,
      classificacaoFundiaria: query.classificacaoFundiaria,
      format,
    };
    auditEvent(this.logger, 'EXPORT_AUDIT', request, {
      filtros: filters,
      total: exportResult.total ?? 0,
    });
    // Truncado somente se existem mais registros do que os devolvidos (exatamente 500 não é truncamento).
    const truncated = (exportResult.totalCount ?? exportResult.total) > exportResult.total;
    response.setHeader('X-Truncated', String(truncated));
    if (truncated) {
      response.setHeader('X-Total-Count', String(exportResult.totalCount ?? exportResult.total));
    }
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
  @CacheControl(CACHE_CONTROL_PUBLIC)
  @ApiOperation({
    summary: 'Parecer indicativo preliminar da situação cadastral do imóvel no SICAR',
    description:
      'O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006 e não garante elegibilidade automática ao PRONAF. Não substitui análise jurídica, ambiental ou de crédito bancário, nem valida passivos de APP ou Reserva Legal.',
  })
  @ApiOkResponse({ type: ComplianceResponseDto })
  @ApiBadRequestResponse({ description: 'Código do imóvel inválido.' })
  @ApiNotFoundResponse({ description: 'Imóvel não encontrado na base pública.' })
  @ApiInternalServerErrorResponse({ description: 'Erro interno ao consultar o parecer cadastral.' })
  @ApiParam({
    name: 'codImovel',
    example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
  })
  compliance(@Param('codImovel') codImovel: string, @Req() request?: Request) {
    auditEvent(this.logger, 'CONSULTA_AUDIT', request, { consulta: 'compliance', codImovel });
    return this.imoveisService.verificarComplianceCredito(codImovel);
  }
}