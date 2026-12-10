import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Imovel } from './imovel.entity';

export class HealthResponseDto {
  @ApiProperty({ example: 'ok' })
  status: string;

  @ApiProperty({ example: 'InovaCAR Open Gateway' })
  service: string;

  @ApiProperty({ example: '2026-12-10T23:21:07.622Z' })
  timestamp: string;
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

  @ApiProperty({ example: 1500 })
  pequenosProdutoresAte4Modulos: number;

  @ApiProperty({ example: 78.17 })
  percentualAgriculturaFamiliar: number;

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

  @ApiProperty({ example: 'A base pública não contém CPF ou nome de proprietários.' })
  lgpdNotice: string;
}

export class ImoveisListResponseDto {
  @ApiProperty({ type: ImoveisMetaResponseDto })
  meta: ImoveisMetaResponseDto;

  @ApiProperty({ type: () => Imovel, isArray: true })
  data: Imovel[];

  @ApiPropertyOptional({ example: 'POSTGRES_DB' })
  sourceCache?: string;
}

export class BboxResponseDto {
  @ApiProperty({ example: [ -35.6, -8.8, -35.5, -8.7 ], type: [Number] })
  bbox: number[];

  @ApiProperty({ example: 12 })
  total: number;

  @ApiProperty({ type: () => Imovel, isArray: true })
  data: Imovel[];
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

  @ApiProperty({ example: 'BAIXO' })
  nivelRiscoCadastral: string;

  @ApiProperty({ example: 'Cadastro ativo no SICAR; consulte a instituição financeira para análise de crédito.' })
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

  @ApiProperty({ example: 'Pequena Propriedade (<= 4 Módulos Fiscais)' })
  enquadramento: string;

  @ApiProperty({ example: 1.2655 })
  areaHectares: number;

  @ApiProperty({ example: 0.0904 })
  modulosFiscais: number;

  @ApiProperty({ type: ParecerIndicativoResponseDto })
  parecerIndicativoPreliminar: ParecerIndicativoResponseDto;

  @ApiProperty({ example: 'Parecer indicativo preliminar de situação cadastral no SICAR.' })
  naturezaParecer: string;

  @ApiProperty({
    example: 'Não substitui análise de crédito bancário nem validação de passivos de APP ou Reserva Legal.',
  })
  limites: string;

  @ApiProperty({ example: 'SICAR/SFB - Palmares/PE' })
  fonteOficial: string;

  @ApiProperty({ example: 'A base pública não contém CPF ou nome de proprietários.' })
  dadosPessoais: string;

  @ApiProperty({ example: '2026-12-10T23:21:07.622Z' })
  consultadoEm: string;

  @ApiPropertyOptional({ example: 'POSTGRES_DB' })
  sourceCache?: string;
}
