import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Imovel } from './imovel.entity';

const toInt = ({ value }: { value: unknown }) => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : value;
};

export class PaginationQueryDto {
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(500)
  page = 1;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  cursor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  municipio?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  minLon?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  minLat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  maxLon?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  maxLat?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  codImovel?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['AT', 'PE', 'SU', 'CA'])
  status?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['AT', 'PE', 'SU', 'CA'])
  indStatus?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['IRU', 'AST', 'PCT'])
  tipo?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['IRU', 'AST', 'PCT'])
  indTipo?: string;

  @IsOptional()
  @IsIn(['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'])
  classificacaoFundiaria?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  pequenoProdutor?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  busca?: string;
}

export class BboxQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  minLon: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  minLat: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  maxLon: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  maxLat: number;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(500)
  page = 1;

  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(500)
  limit = 50;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  cursor?: string;
}

export class ExportQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  codImovel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  cod_imovel?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  busca?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  municipio?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  minLon?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  minLat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  maxLon?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  maxLat?: number;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['AT', 'PE', 'SU', 'CA'])
  indStatus?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['AT', 'PE', 'SU', 'CA'])
  status?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['IRU', 'AST', 'PCT'])
  indTipo?: string;

  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.toUpperCase() : value)
  @IsString()
  @IsIn(['IRU', 'AST', 'PCT'])
  tipo?: string;

  @IsOptional()
  @IsIn(['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'])
  classificacaoFundiaria?: string;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  pequenoProdutor?: boolean;

  @IsOptional()
  @IsIn(['geojson', 'csv'])
  format: 'geojson' | 'csv' = 'geojson';
}

export class HealthResponseDto {
  @ApiProperty({ example: 'ok' })
  status: string;

  @ApiProperty({ example: 'InovaCAR Open Gateway' })
  service: string;

  @ApiProperty({ example: '2026-12-10T23:21:07.622Z' })
  timestamp: string;

  @ApiProperty({ example: 'up', enum: ['up', 'down'] })
  database: 'up' | 'down';

  @ApiProperty({ example: 'up', enum: ['up', 'degraded'] })
  redis: 'up' | 'degraded';

  @ApiProperty({ example: { hits: 0, misses: 0, errors: 0 } })
  cacheStats: { hits: number; misses: number; errors: number };
}

export class EstatisticasResponseDto {
  @ApiProperty({ example: 1919 })
  totalImoveisIndexados: number;

  @ApiProperty({ example: 1200 })
  ativos: number;

  @ApiProperty({ example: 600 })
  pendentes: number;

  @ApiProperty({ example: 119 })
  outrosStatus: number;

  @ApiProperty({ example: 1500, description: 'Imóveis com até 4 módulos fiscais; não indica elegibilidade ao PRONAF.' })
  imoveisAte4ModulosFiscais: number;

  @ApiProperty({ example: 78.17, description: 'Percentual de imóveis com até 4 módulos fiscais; não indica elegibilidade ao PRONAF.' })
  percentualImoveisAte4ModulosFiscais: number;

  @ApiPropertyOptional({ example: 'POSTGRES_DB' })
  sourceCache?: string;
}

export class ImoveisMetaResponseDto {
  @ApiProperty({ example: 1919 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  limit: number;

  @ApiProperty({ example: 96 })
  totalPages: number;

  @ApiProperty({
    example: 'Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.',
    description: 'Canal público de privacidade e governança do projeto: https://github.com/joseildo-ixel/inovacar-open-gateway/security/advisories; mantenedor do piloto: https://github.com/joseildo-ixel. Na adoção institucional pelo órgão público (SFB/MGI), o contato será transferido ao Encarregado oficial do órgão, nos termos do art. 41 da LGPD. Logs de auditoria pseudonimizados via HMAC-SHA256 (não anônimos; há risco residual de correlação), com retenção de 30 dias configurável no coletor de logs da infraestrutura (stdout/Render/CloudWatch).',
  })
  lgpdNotice: string;
}

export class ImoveisListResponseDto {
  @ApiProperty({ type: ImoveisMetaResponseDto })
  meta: ImoveisMetaResponseDto;

  @ApiProperty({ type: () => Imovel, isArray: true })
  data: Imovel[];

  @ApiPropertyOptional({ example: 'POSTGIS_DB' })
  sourceCache?: string;

  @ApiPropertyOptional({ example: 12 })
  responseTimeMs?: number;

  @ApiPropertyOptional({ example: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)' })
  fonte?: string;

  @ApiPropertyOptional({ example: '2026-12' })
  dataCorte?: string;

  @ApiPropertyOptional({ example: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.' })
  nota?: string;
}

export class BboxResponseDto {
  @ApiProperty({ example: [ -35.6, -8.8, -35.5, -8.7 ], type: [Number] })
  bbox: number[];

  @ApiProperty({ example: 'FeatureCollection' })
  type: 'FeatureCollection';

  @ApiProperty({ isArray: true, type: Object })
  features: object[];

  @ApiProperty({ example: { total: 12, page: 1, limit: 50, totalPages: 1 } })
  meta: { total: number; page: number; limit: number; totalPages: number };

  @ApiProperty({ example: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)' })
  fonte: string;

  @ApiProperty({ example: '2026-12' })
  dataCorte: string;

  @ApiProperty({ example: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.' })
  nota: string;
}

export class DicionarioFieldResponseDto {
  @ApiProperty({ example: 1 })
  id: number;

  @ApiProperty({ example: 'cod_imovel' })
  name_column: string;

  @ApiProperty({ example: 'string' })
  type_column: string;

  @ApiProperty({ example: 'Número de inscrição no Cadastro Ambiental Rural (CAR).' })
  description: string;

  @ApiProperty({ example: 'utf-8' })
  character_set: string;

  @ApiProperty({ example: 4674, nullable: true })
  srid: number | null;

  @ApiProperty({ example: '2026-11-29 01:35:58', nullable: true })
  created_date: string | null;
}

export class ParecerIndicativoResponseDto {
  @ApiProperty({ example: true })
  cadastroAtivo: boolean;

  @ApiProperty({ example: 'ATIVO_NO_SICAR', enum: ['ATIVO_NO_SICAR', 'REQUER_VERIFICACAO_CADASTRAL'] })
  nivelRiscoCadastral: string;

  @ApiProperty({ example: 'Cadastro ativo no SICAR; condição informada: Aguardando análise. Consulte a instituição financeira para análise de crédito.' })
  recomendacao: string;
}

export class ComplianceResponseDto {
  @ApiProperty({ example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  codImovel: string;

  @ApiProperty({ example: 'Palmares/PE' })
  municipio: string;

  @ApiProperty({ example: 'AT' })
  statusCadastral: string;

  @ApiProperty({ example: 'Aguardando análise' })
  condicaoAnalise: string;

  @ApiProperty({ example: 'Até 4 módulos fiscais (critério fundiário preliminar)' })
  enquadramento: string;

  @ApiProperty({
    example: 'PEQUENA_PROPRIEDADE_ATE_4_MF',
    enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'],
    description: 'Critério de porte fundiário preliminar, sem determinar elegibilidade ao PRONAF.',
  })
  classificacaoFundiaria: string;

  @ApiProperty({
    example: 'O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF.',
  })
  criterioFundiario: string;

  @ApiProperty({ example: 1.2655 })
  areaHectares: number;

  @ApiProperty({ example: 0.0904 })
  modulosFiscais: number;

  @ApiProperty({ example: 'ATIVO_NO_SICAR', enum: ['ATIVO_NO_SICAR', 'REQUER_VERIFICACAO_CADASTRAL'] })
  classificacaoCadastral: string;

  @ApiProperty({ type: ParecerIndicativoResponseDto })
  parecerIndicativoPreliminar: ParecerIndicativoResponseDto;

  @ApiProperty({ example: 'Parecer indicativo preliminar da situação cadastral no SICAR e do critério fundiário; não representa decisão oficial.' })
  naturezaParecer: string;

  @ApiProperty({
    example: 'O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF. Não substitui análise jurídica, ambiental ou de crédito bancário, nem valida passivos de APP ou Reserva Legal.',
  })
  limites: string;

  @ApiProperty({ example: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)' })
  fonte: string;

  @ApiProperty({ example: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)' })
  fonteOficial: string;

  @ApiProperty({ example: '2026-12' })
  dataCorte: string;

  @ApiProperty({ example: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.' })
  nota: string;

  @ApiProperty({
    example: 'Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.',
    description: 'Canal público de privacidade e governança do projeto: https://github.com/joseildo-ixel/inovacar-open-gateway/security/advisories; mantenedor do piloto: https://github.com/joseildo-ixel. Na adoção institucional pelo órgão público (SFB/MGI), o contato será transferido ao Encarregado oficial do órgão, nos termos do art. 41 da LGPD. Logs de auditoria pseudonimizados via HMAC-SHA256 (não anônimos; há risco residual de correlação), com retenção de 30 dias configurável no coletor de logs da infraestrutura (stdout/Render/CloudWatch).',
  })
  dadosPessoais: string;

  @ApiProperty({ example: '2026-12-10T23:21:07.622Z' })
  consultadoEm: string;

  @ApiPropertyOptional({ example: 'POSTGRES_DB' })
  sourceCache?: string;
}

export class SobreposicaoResponseDto {
  @ApiProperty({ example: 'PE-2610004-0421D88039B34EC39046266F49BF6C98' })
  codImovel: string;

  @ApiProperty({ example: 0.125 })
  areaSobreposicaoHa: number;

  @ApiProperty({ example: 9.8765, description: 'Percentual em relação à área geográfica do imóvel consultado.' })
  percentualSobreposicao: number;
}

export class SobreposicoesResponseDto {
  @ApiProperty({ example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97' })
  codImovel: string;

  @ApiProperty({ type: SobreposicaoResponseDto, isArray: true })
  sobreposicoes: SobreposicaoResponseDto[];

  @ApiProperty({ example: 2 })
  totalSobreposicoes: number;

  @ApiProperty({
    example: 'Análise espacial indicativa baseada nos dados públicos do SICAR; não constitui validação de limites ou conclusão jurídica/ambiental.',
  })
  disclaimer: string;

  @ApiProperty({
    example: 'Dados públicos cadastrais e geográficos, tratados conforme a Lei nº 13.709/2018 (LGPD); a precisão depende da base de origem.',
    description: 'Canal público de privacidade e governança do projeto: https://github.com/joseildo-ixel/inovacar-open-gateway/security/advisories; mantenedor do piloto: https://github.com/joseildo-ixel. Na adoção institucional pelo órgão público (SFB/MGI), o contato será transferido ao Encarregado oficial do órgão, nos termos do art. 41 da LGPD. Logs de auditoria pseudonimizados via HMAC-SHA256 (não anônimos; há risco residual de correlação), com retenção de 30 dias configurável no coletor de logs da infraestrutura (stdout/Render/CloudWatch).',
  })
  lgpdNotice: string;

  @ApiPropertyOptional({ example: 'POSTGIS_DB', enum: ['POSTGIS_DB', 'REDIS_CACHE'] })
  sourceCache?: string;
}
