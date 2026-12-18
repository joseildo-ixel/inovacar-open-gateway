import { Entity, Column, PrimaryColumn, Index } from 'typeorm';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export interface MultiPolygonGeometry {
  type: 'MultiPolygon';
  coordinates: number[][][][];
}

export interface PolygonGeometry {
  type: 'Polygon';
  coordinates: number[][][];
}

export type ImovelGeometry = PolygonGeometry | MultiPolygonGeometry;

@Entity('imoveis_car')
export class Imovel {
  @ApiProperty({
    description: 'Código único de registro do imóvel no SICAR',
    example: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
  })
  @PrimaryColumn({ name: 'cod_imovel', length: 100 })
  codImovel: string;

  @ApiProperty({ description: 'Sigla da Unidade da Federação', example: 'PE' })
  @Index()
  @Column({ name: 'cod_estado', length: 2 })
  codEstado: string;

  @ApiProperty({ description: 'Nome do município do imóvel', example: 'Palmares' })
  @Index()
  @Column({ name: 'municipio', length: 120 })
  municipio: string;

  @ApiProperty({ description: 'Data de inscrição inicial no CAR', example: '2019-10-10' })
  @Column({ name: 'dat_criacao', type: 'date', nullable: true })
  datCriacao: string | null;

  @ApiProperty({ description: 'Data da última retificação ou atualização', example: '2026-04-17' })
  @Column({ name: 'dat_atualizacao', type: 'date', nullable: true })
  datAtualizacao: string | null;

  @ApiProperty({ description: 'Quantidade de retificações realizadas pelo declarante', example: 0 })
  @Column({ name: 'num_retificacoes', type: 'int', default: 0 })
  numRetificacoes: number;

  @ApiProperty({
    description: 'Tamanho do imóvel em módulos fiscais; até 4 é apenas um critério fundiário preliminar e não determina elegibilidade à agricultura familiar ou ao PRONAF.',
    example: 0.0904,
  })
  @Index()
  @Column({ name: 'modulos_fiscais', type: 'decimal', precision: 12, scale: 4 })
  modulosFiscais: number;

  @ApiPropertyOptional({
    description: 'Critério de porte fundiário preliminar; não determina elegibilidade à agricultura familiar ou ao PRONAF.',
    enum: ['PEQUENA_PROPRIEDADE_ATE_4_MF', 'ACIMA_DE_4_MF'],
    example: 'PEQUENA_PROPRIEDADE_ATE_4_MF',
  })
  classificacaoFundiaria?: 'PEQUENA_PROPRIEDADE_ATE_4_MF' | 'ACIMA_DE_4_MF';

  @ApiProperty({ description: 'Tipo do imóvel (IRU = Imóvel Rural, AST = Assentamento, PCT = Povos Tradicionais)', example: 'IRU' })
  @Column({ name: 'ind_tipo', length: 10 })
  indTipo: string;

  @ApiProperty({ description: 'Condição atual na fila de análise estadual', example: 'Aguardando análise' })
  @Index()
  @Column({ name: 'des_condicao', length: 150 })
  desCondicao: string;

  @ApiProperty({ description: 'Status cadastral (AT = Ativo, PE = Pendente, SU = Suspenso, CA = Cancelado)', example: 'AT' })
  @Index()
  @Column({ name: 'ind_status', length: 5 })
  indStatus: string;

  @ApiProperty({ description: 'Área total georreferenciada do imóvel em hectares (ha)', example: 1.2655 })
  @Column({ name: 'num_area_ha', type: 'decimal', precision: 14, scale: 4 })
  numAreaHa: number;

  @ApiProperty({
    description: 'Geometria GeoJSON do imóvel, no sistema de referência EPSG:4326',
    type: 'object',
    additionalProperties: true,
    nullable: true,
    example: { type: 'MultiPolygon', coordinates: [] },
  })
  @Index('IDX_imoveis_car_geom', { type: 'gist' })
  @Column({
    name: 'geom',
    type: 'geometry',
    spatialFeatureType: 'MultiPolygon',
    srid: 4326,
    nullable: true,
  })
  geom: ImovelGeometry | null;
}