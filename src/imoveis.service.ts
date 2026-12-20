import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import csv = require('csv-parser');
import initSqlJs = require('sql.js');
import { Imovel } from './imovel.entity';
import { DicionarioFieldResponseDto, SobreposicaoResponseDto } from './imoveis.dto';
import { RedisCacheService } from './redis.service';
import { assertCodImovel, hashedCacheKey, roundCoordinate } from './cache-key';
import { assertBboxArea, assertPageOffset, decodeCursor, encodeCursor } from './query-limits';

interface GeoPackageGeometry {
  codImovel: string;
  wkbHex: string;
}

interface GeoPackageData {
  geometries: GeoPackageGeometry[];
  dicionario: DicionarioFieldResponseDto[];
  srid: number;
}

type ClassificacaoFundiaria = 'PEQUENA_PROPRIEDADE_ATE_4_MF' | 'ACIMA_DE_4_MF';

interface FiltrosImoveis {
  codImovel?: string;
  cod_imovel?: string;
  municipio?: string;
  minLon?: number | string;
  minLat?: number | string;
  maxLon?: number | string;
  maxLat?: number | string;
  status?: string;
  indStatus?: string;
  tipo?: string;
  indTipo?: string;
  busca?: string;
  pequenoProdutor?: boolean;
  classificacaoFundiaria?: string;
}

const MAX_SOBREPOSICOES = 100;

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

const classificarFundiariamente = (modulosFiscais: number): ClassificacaoFundiaria =>
  modulosFiscais <= 4 ? 'PEQUENA_PROPRIEDADE_ATE_4_MF' : 'ACIMA_DE_4_MF';

@Injectable()
export class ImoveisService implements OnModuleInit {
  private readonly logger = new Logger(ImoveisService.name);
  private dicionario: DicionarioFieldResponseDto[] = [];

  constructor(
    @InjectRepository(Imovel)
    private readonly imovelRepo: Repository<Imovel>,
    private readonly cache: RedisCacheService,
  ) {}

  async onModuleInit() {
    await this.carregarDicionario();
    if (process.env.AUTO_SEED_ON_BOOT?.trim().toLowerCase() !== 'false' && (await this.precisaSeed())) {
      await this.seedNoBoot();
    }
  }

  /** Com usuário somente leitura (S-13) o boot não pode gravar: avisa e segue servindo. */
  private async seedNoBoot(): Promise<void> {
    try {
      await this.executarSeed();
    } catch (error) {
      // 42501: sem privilégio; 25006: transação somente leitura
      const code = (error as { code?: string }).code;
      if (code !== '42501' && code !== '25006') throw error;
      this.logger.warn('Seed pendente e usuário sem permissão de escrita: execute `npm run seed` com o dono do banco.');
    }
  }

  async executarSeed(): Promise<void> {
    const geoPackage = await this.lerGeoPackage();
    if (!geoPackage) {
      return;
    }

    this.dicionario = geoPackage.dicionario;
    await this.salvarDicionario(geoPackage.dicionario);

    const count = await this.imovelRepo.count();
    if (count === 0) {
      await this.importarCsvPalmares();
    } else {
      this.logger.log(`Base CAR pronta com ${count} imóveis indexados.`);
    }

    await this.importarGeometrias(geoPackage.geometries, geoPackage.srid);
  }

  /**
   * O GeoPackage só é lido (inteiro, em memória) quando há algo a importar (S-11). Com o
   * dicionário no banco e a base completa, o boot não toca no arquivo nem grava nada, o que
   * permite à API rodar com um usuário somente leitura (S-13).
   */
  private async precisaSeed(): Promise<boolean> {
    if (this.dicionario.length === 0) return true;
    const rows = (await this.imovelRepo.manager.query(
      `SELECT NOT EXISTS (SELECT 1 FROM imoveis_car)
           OR EXISTS (SELECT 1 FROM imoveis_car WHERE geom IS NULL) AS incompleta`,
    )) as Array<{ incompleta: boolean }>;
    return rows[0]?.incompleta !== false;
  }

  private async carregarDicionario(): Promise<void> {
    try {
      const rows = (await this.imovelRepo.manager.query(
        `SELECT id, name_column, type_column, description, character_set, srid, created_date
           FROM dicionario_dados ORDER BY id`,
      )) as DicionarioFieldResponseDto[];
      if (rows.length > 0) this.dicionario = rows;
    } catch {
      this.logger.warn('Tabela dicionario_dados indisponível (migration 004 não aplicada?).');
    }
  }

  private async salvarDicionario(campos: DicionarioFieldResponseDto[]): Promise<void> {
    try {
      await this.imovelRepo.manager.query(
        `INSERT INTO dicionario_dados
           (id, name_column, type_column, description, character_set, srid, created_date)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS campo(
           id integer, name_column text, type_column text, description text,
           character_set text, srid integer, created_date text)
         ON CONFLICT (id) DO UPDATE SET
           name_column = EXCLUDED.name_column, type_column = EXCLUDED.type_column,
           description = EXCLUDED.description, character_set = EXCLUDED.character_set,
           srid = EXCLUDED.srid, created_date = EXCLUDED.created_date`,
        [JSON.stringify(campos)],
      );
    } catch {
      this.logger.warn('Não foi possível persistir o dicionário de dados (migration 004 ou permissão de escrita).');
    }
  }

  private async lerGeoPackage(): Promise<GeoPackageData | null> {
    const filePath = path.join(process.cwd(), 'data', 'PE_Palmares_AREA_IMOVEL-gpkg-.gpkg');
    if (!fs.existsSync(filePath)) {
      this.logger.warn(`GeoPackage oficial não encontrado em ${filePath}; ingestão ignorada.`);
      return null;
    }

    const SQL = await initSqlJs({
      locateFile: (file) => path.join(path.dirname(require.resolve('sql.js')), file),
    });
    const database = new SQL.Database(fs.readFileSync(filePath));

    try {
      const dictionaryResult = database.exec(
        'SELECT id, name_column, type_column, description, character_set, srid, created_date FROM DICIONARIO ORDER BY id',
      )[0];
      if (!dictionaryResult) {
        throw new Error('A tabela DICIONARIO não foi encontrada no GeoPackage.');
      }

      const dicionario = dictionaryResult.values.map((row) => ({
        id: Number(row[0]),
        name_column: String(row[1] ?? ''),
        type_column: String(row[2] ?? ''),
        description: String(row[3] ?? ''),
        character_set: String(row[4] ?? ''),
        srid: row[5] === null ? null : Number(row[5]),
        created_date: row[6] === null ? null : String(row[6]),
      }));

      const geometryMetadata = database.exec(
        "SELECT srs_id FROM gpkg_geometry_columns WHERE table_name = 'AREA_IMOVEL' AND column_name = 'the_geom'",
      )[0]?.values[0];
      const srid = Number(geometryMetadata?.[0]);
      if (srid !== 4326 && srid !== 4674) {
        throw new Error(`SRID de geometria ausente ou não suportado no GeoPackage: ${srid}`);
      }

      const geometries: GeoPackageGeometry[] = [];
      const statement = database.prepare(
        'SELECT cod_imovel, the_geom FROM AREA_IMOVEL WHERE cod_imovel IS NOT NULL AND the_geom IS NOT NULL',
      );
      try {
        while (statement.step()) {
          const row = statement.getAsObject();
          const geometry = row.the_geom;
          if (typeof row.cod_imovel !== 'string' || !(geometry instanceof Uint8Array)) {
            throw new Error('Registro inválido em AREA_IMOVEL: código ou geometria ausente.');
          }
          geometries.push({
            codImovel: row.cod_imovel,
            wkbHex: Buffer.from(this.extrairWkb(geometry)).toString('hex'),
          });
        }
      } finally {
        statement.free();
      }

      return { geometries, dicionario, srid };
    } finally {
      database.close();
    }
  }

  private extrairWkb(geometry: Uint8Array): Uint8Array {
    if (geometry.length < 8 || geometry[0] !== 0x47 || geometry[1] !== 0x50) {
      throw new Error('Cabeçalho de geometria GeoPackage inválido.');
    }
    const envelopeBytes: Record<number, number> = { 0: 0, 1: 32, 2: 48, 3: 48, 4: 64 };
    const envelopeIndicator = (geometry[3] >> 1) & 0x07;
    const envelopeLength = envelopeBytes[envelopeIndicator];
    if (envelopeLength === undefined || geometry.length <= 8 + envelopeLength) {
      throw new Error(`Envelope de geometria GeoPackage inválido: ${envelopeIndicator}`);
    }
    return geometry.subarray(8 + envelopeLength);
  }

  private async importarCsvPalmares(): Promise<void> {
    const filePath = path.join(process.cwd(), 'data', 'PE_Palmares_AREA_IMOVEL_CSV.csv');
    if (!fs.existsSync(filePath)) {
      this.logger.warn(`Arquivo CSV não encontrado em ${filePath}`);
      return;
    }

    const registros: Imovel[] = [];
    const parseDecimal = (val: string) => (val ? parseFloat(val.replace(',', '.')) || 0 : 0);
    const parseDate = (val: string) => (val && val.trim().length >= 10 ? val.trim().substring(0, 10) : null);

    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(filePath, { encoding: 'utf8' })
        .pipe(
          csv({
            separator: ';',
            mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '').trim(),
          }),
        )
        .on('data', (row) => {
          const codImovel = row.cod_imovel?.trim();
          if (!codImovel) return;

          const imovel = this.imovelRepo.create({
            codImovel,
            codEstado: row.cod_estado?.trim() || 'PE',
            municipio: row.municipio?.trim() || 'Palmares',
            datCriacao: parseDate(row.dat_criaca),
            datAtualizacao: parseDate(row.dat_atuali),
            numRetificacoes: parseInt(row.num_retific, 10) || 0,
            modulosFiscais: parseDecimal(row.mod_fiscal),
            indTipo: row.ind_tipo?.trim() || 'IRU',
            desCondicao: row.des_condic?.trim() || 'Não informado',
            indStatus: row.ind_status?.trim() || 'PE',
            numAreaHa: parseDecimal(row.num_area),
          });
          registros.push(imovel);
        })
        .on('end', resolve)
        .on('error', reject);
    });

    if (registros.length > 0) {
      await this.imovelRepo.save(registros, { chunk: 500 });
    }
    this.logger.log(`Importação concluída: ${registros.length} imóveis reais de Palmares/PE carregados!`);
  }

  private async importarGeometrias(geometrias: GeoPackageGeometry[], srid: number): Promise<void> {
    const chunkSize = 500;
    for (let start = 0; start < geometrias.length; start += chunkSize) {
      const chunk = geometrias.slice(start, start + chunkSize);
      const values: string[] = [];
      const parameters: string[] = [];

      chunk.forEach((geometry, index) => {
        const codeParameter = index * 2 + 1;
        const wkbParameter = codeParameter + 1;
        values.push(`($${codeParameter}, $${wkbParameter})`);
        parameters.push(geometry.codImovel, geometry.wkbHex);
      });

      const geometryExpression = srid === 4674
        ? 'ST_Transform(ST_SetSRID(ST_GeomFromWKB(decode(source.wkb_hex, \'hex\')), 4674), 4326)'
        : `ST_GeomFromWKB(decode(source.wkb_hex, 'hex'), $${parameters.length + 1}::integer)`;
      const queryParameters = srid === 4674 ? parameters : [...parameters, srid];

      await this.imovelRepo.manager.query(
        `UPDATE "imoveis_car" AS imovel
         SET "geom" = ${geometryExpression}
         FROM (VALUES ${values.join(', ')}) AS source(cod_imovel, wkb_hex)
         WHERE imovel."cod_imovel" = source.cod_imovel AND imovel."geom" IS NULL`,
        queryParameters,
      );
    }
    for (const prefix of ['bbox:', 'imoveis:', 'estatisticas:', 'compliance:', 'sobreposicoes:']) {
      await this.cache.invalidateByPrefix(prefix);
    }
    this.logger.log(`Geometrias PostGIS importadas/atualizadas: ${geometrias.length}.`);
  }

  async obterDicionario(): Promise<DicionarioFieldResponseDto[]> {
    if (this.dicionario.length === 0) await this.carregarDicionario();
    return this.dicionario;
  }

  async listarPorBbox(filtros: {
    minLon?: number | string;
    minLat?: number | string;
    maxLon?: number | string;
    maxLat?: number | string;
    page?: number;
    limit?: number;
    cursor?: string;
  }) {
    const startedAt = Date.now();
    const minLon = this.parseCoordinate(filtros.minLon, 'minLon', -180, 180);
    const minLat = this.parseCoordinate(filtros.minLat, 'minLat', -90, 90);
    const maxLon = this.parseCoordinate(filtros.maxLon, 'maxLon', -180, 180);
    const maxLat = this.parseCoordinate(filtros.maxLat, 'maxLat', -90, 90);
    if (minLon >= maxLon || minLat >= maxLat) {
      throw new BadRequestException('A bbox precisa ter minLon < maxLon e minLat < maxLat.');
    }
    assertBboxArea(minLon, minLat, maxLon, maxLat);

    const page = Math.min(500, Math.max(1, Number(filtros.page) || 1));
    const limit = Math.min(500, Math.max(1, Number(filtros.limit) || 50));
    const cursor = filtros.cursor ? decodeCursor(filtros.cursor, 1) : null;
    if (!cursor) assertPageOffset(page, limit);
    const cacheKey = hashedCacheKey('bbox', {
      minLon, minLat, maxLon, maxLat, page, limit, cursor: filtros.cursor,
    });
    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_CACHE', responseTimeMs: Date.now() - startedAt };
    }

    const qb = this.imovelRepo.createQueryBuilder('i');
    qb
      .where(
        'ST_Intersects(i.geom, ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, :srid))',
        { minLon, minLat, maxLon, maxLat, srid: 4326 },
      )
      .orderBy('i.codImovel', 'ASC');
    if (cursor) {
      qb.andWhere('i.codImovel > :cursorCod', { cursorCod: cursor[0] });
    }

    // Paginação por cursor (keyset) dispensa COUNT e OFFSET: busca limit + 1 para saber se há mais.
    const total = cursor ? null : await qb.clone().getCount();
    const pageQuery = qb.clone().addSelect('ST_AsGeoJSON(i.geom)::json', 'geometry');
    const { entities: fetched, raw: fetchedRaw } = await (cursor
      ? pageQuery.take(limit + 1)
      : pageQuery.skip((page - 1) * limit).take(limit)
    ).getRawAndEntities();
    const hasMore = cursor ? fetched.length > limit : page * limit < (total ?? 0);
    const items = fetched.slice(0, limit);
    const raw = fetchedRaw.slice(0, limit);
    const nextCursor = hasMore && items.length > 0
      ? encodeCursor([items[items.length - 1].codImovel])
      : null;

    const features = items.map((item, index) => ({
      type: 'Feature',
      geometry: raw[index]?.geometry ?? null,
      properties: {
        codImovel: item.codImovel,
        codEstado: item.codEstado,
        municipio: item.municipio,
        datCriacao: item.datCriacao,
        datAtualizacao: item.datAtualizacao,
        numRetificacoes: item.numRetificacoes,
        modulosFiscais: Number(item.modulosFiscais),
        indTipo: item.indTipo,
        desCondicao: item.desCondicao,
        indStatus: item.indStatus,
        numAreaHa: Number(item.numAreaHa),
        classificacaoFundiaria: classificarFundiariamente(Number(item.modulosFiscais)),
        classificacaoCadastral: item.indStatus === 'AT'
          ? 'ATIVO_NO_SICAR'
          : 'REQUER_VERIFICACAO_CADASTRAL',
      },
    }));

    const response = {
      type: 'FeatureCollection',
      bbox: [minLon, minLat, maxLon, maxLat],
      features,
      meta: cursor
        ? { limit, hasMore, nextCursor }
        : { total, page, limit, totalPages: Math.ceil((total ?? 0) / limit), nextCursor },
      fonte: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)',
      dataCorte: '2026-12',
      nota: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.',
    };
    await this.cache.set(cacheKey, response, 120);
    return { ...response, sourceCache: 'POSTGIS_DB', responseTimeMs: Date.now() - startedAt };
  }

  private parseCoordinate(value: number | string | undefined, name: string, min: number, max: number): number {
    if (value === undefined || (typeof value === 'string' && value.trim() === '')) {
      throw new BadRequestException(`O parâmetro ${name} é obrigatório.`);
    }
    const coordinate = Number(value);
    if (!Number.isFinite(coordinate) || coordinate < min || coordinate > max) {
      throw new BadRequestException(`O parâmetro ${name} precisa estar entre ${min} e ${max}.`);
    }
    return roundCoordinate(coordinate);
  }

  async listarGranular(filtros: {
    codImovel?: string;
    municipio?: string;
    minLon?: number | string;
    minLat?: number | string;
    maxLon?: number | string;
    maxLat?: number | string;
    status?: string;
    indStatus?: string;
    tipo?: string;
    indTipo?: string;
    busca?: string;
    pequenoProdutor?: boolean;
    classificacaoFundiaria?: string;
    page?: number;
    limit?: number;
    cursor?: string;
  }) {
    const startedAt = Date.now();
    const page = Math.min(500, Math.max(1, Number(filtros.page) || 1));
    const limit = Math.min(100, Math.max(1, Number(filtros.limit) || 50));
    const cursor = filtros.cursor ? decodeCursor(filtros.cursor, 2) : null;
    if (!cursor) assertPageOffset(page, limit);
    const cacheKey = hashedCacheKey('imoveis', {
      municipio: filtros.municipio?.toLowerCase(),
      status: (filtros.status ?? filtros.indStatus)?.toUpperCase(),
      tipo: (filtros.tipo ?? filtros.indTipo)?.toUpperCase(),
      codImovel: filtros.codImovel?.trim(),
      busca: filtros.busca?.trim().toLowerCase(),
      pequenoProdutor: Boolean(filtros.pequenoProdutor),
      classificacaoFundiaria: filtros.classificacaoFundiaria,
      bbox: [filtros.minLon, filtros.minLat, filtros.maxLon, filtros.maxLat]
        .map((coordinate) => (coordinate === undefined ? null : roundCoordinate(Number(coordinate)))),
      page,
      limit,
      cursor: filtros.cursor,
    });

    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_CACHE', responseTimeMs: Date.now() - startedAt };
    }

    const qb = this.imovelRepo.createQueryBuilder('i');

    this.aplicarFiltros(qb, filtros);

    // Ordenação estável: datAtualizacao DESC (nulos por último), depois codImovel ASC.
    if (cursor) {
      const [cursorData, cursorCod] = cursor;
      if (cursorData === null) {
        qb.andWhere('(i.datAtualizacao IS NULL AND i.codImovel > :cursorCod)', { cursorCod });
      } else {
        qb.andWhere(
          '(i.datAtualizacao < :cursorData OR i.datAtualizacao IS NULL OR (i.datAtualizacao = :cursorData AND i.codImovel > :cursorCod))',
          { cursorData, cursorCod },
        );
      }
    }
    const total = cursor ? null : await qb.clone().getCount();
    const pageQuery = qb
      .clone()
      .addSelect('ST_AsGeoJSON(i.geom)::json', 'geometry')
      .orderBy('i.datAtualizacao', 'DESC', 'NULLS LAST')
      .addOrderBy('i.codImovel', 'ASC');
    const { entities: fetched, raw: fetchedRaw } = await (cursor
      ? pageQuery.take(limit + 1)
      : pageQuery.skip((page - 1) * limit).take(limit)
    ).getRawAndEntities();
    const hasMore = cursor ? fetched.length > limit : page * limit < (total ?? 0);
    const items = fetched.slice(0, limit);
    const raw = fetchedRaw.slice(0, limit);
    const ultimo = items[items.length - 1];
    const nextCursor = hasMore && ultimo
      ? encodeCursor([ultimo.datAtualizacao ? String(ultimo.datAtualizacao).slice(0, 10) : null, ultimo.codImovel])
      : null;

    const geometriesByCodImovel = new Map<string, (typeof items)[number]['geom']>();
    for (const row of raw) {
      const codImovel = row.i_cod_imovel ?? row.cod_imovel;
      if (typeof codImovel === 'string') {
        geometriesByCodImovel.set(codImovel, row.geometry ?? null);
      }
    }

    const response = {
      meta: {
        ...(cursor
          ? { limit, hasMore, nextCursor }
          : { total, page, limit, totalPages: Math.ceil((total ?? 0) / limit), nextCursor }),
        lgpdNotice: 'Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.',
      },
      data: items.map((item) => Object.assign(new Imovel(), item, {
        geom: geometriesByCodImovel.get(item.codImovel) ?? null,
        numAreaHa: Number(item.numAreaHa),
        modulosFiscais: Number(item.modulosFiscais),
        classificacaoFundiaria: classificarFundiariamente(Number(item.modulosFiscais)),
      })),
      fonte: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)',
      dataCorte: '2026-12',
      nota: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.',
    };

    await this.cache.set(cacheKey, response, 120);
    return { ...response, sourceCache: 'POSTGIS_DB', responseTimeMs: Date.now() - startedAt };
  }

  async verificarComplianceCredito(codImovel: string) {
    const codigo = assertCodImovel(codImovel);
    const cacheKey = `compliance:v2:${codigo}`;
    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_CACHE' };
    }

    const imovel = await this.imovelRepo.findOne({ where: { codImovel: codigo } });
    if (!imovel) {
      throw new NotFoundException(`Imóvel CAR ${codigo} não encontrado na base.`);
    }

    const cadastroAtivo = imovel.indStatus === 'AT';
    const classificacaoFundiaria = classificarFundiariamente(Number(imovel.modulosFiscais));
    const criterioFundiario =
      'O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF.';

    const result = {
      codImovel: imovel.codImovel,
      municipio: `${imovel.municipio}/${imovel.codEstado}`,
      statusCadastral: imovel.indStatus,
      condicaoAnalise: imovel.desCondicao,
      enquadramento: classificacaoFundiaria === 'PEQUENA_PROPRIEDADE_ATE_4_MF'
        ? 'Até 4 módulos fiscais (critério fundiário preliminar)'
        : 'Acima de 4 módulos fiscais',
      classificacaoFundiaria,
      criterioFundiario,
      areaHectares: Number(imovel.numAreaHa),
      modulosFiscais: Number(imovel.modulosFiscais),
      classificacaoCadastral: imovel.indStatus === 'AT'
        ? 'ATIVO_NO_SICAR'
        : 'REQUER_VERIFICACAO_CADASTRAL',
      parecerIndicativoPreliminar: {
        cadastroAtivo,
        nivelRiscoCadastral: imovel.indStatus === 'AT'
          ? 'ATIVO_NO_SICAR'
          : 'REQUER_VERIFICACAO_CADASTRAL',
        recomendacao: cadastroAtivo
          ? `Cadastro ativo no SICAR; condição informada: ${imovel.desCondicao}. Consulte a instituição financeira para análise de crédito.`
          : 'Cadastro pendente ou suspenso; verifique a situação cadastral junto ao SICAR.',
      },
      naturezaParecer: 'Parecer indicativo preliminar da situação cadastral no SICAR e do critério fundiário; não representa decisão oficial.',
      limites: `${criterioFundiario} Não substitui análise jurídica, ambiental ou de crédito bancário, nem valida passivos de APP ou Reserva Legal.`,
      fonte: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)',
      fonteOficial: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)',
      dataCorte: '2026-12',
      nota: criterioFundiario,
      dadosPessoais: 'Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.',
      consultadoEm: new Date().toISOString(),
    };

    await this.cache.set(cacheKey, result, 300);
    return { ...result, sourceCache: 'POSTGIS_DB' };
  }

  async obterSobreposicoes(codImovel: string) {
    const codigo = assertCodImovel(codImovel);
    const cacheKey = `sobreposicoes:v1:${codigo}`;
    const cached = await this.cache.get<{
      codImovel: string;
      sobreposicoes: SobreposicaoResponseDto[];
      totalSobreposicoes: number;
      disclaimer: string;
      lgpdNotice: string;
    }>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_CACHE' };
    }

    const imovel = await this.imovelRepo.findOne({ where: { codImovel: codigo } });
    if (!imovel) {
      throw new NotFoundException(`Imóvel CAR ${codigo} não encontrado na base.`);
    }

    const sobreposicoes = await this.consultarSobreposicoes(codigo);
    const result = {
      codImovel: codigo,
      sobreposicoes,
      totalSobreposicoes: sobreposicoes.length,
      disclaimer: 'Análise espacial indicativa baseada nos dados públicos do SICAR; não constitui validação de limites ou conclusão jurídica/ambiental.',
      lgpdNotice: 'Dados públicos cadastrais e geográficos, tratados conforme a Lei nº 13.709/2018 (LGPD); a precisão depende da base de origem.',
    };

    await this.cache.set(cacheKey, result, 300);
    return { ...result, sourceCache: 'POSTGIS_DB' };
  }

  private async consultarSobreposicoes(codImovel: string): Promise<SobreposicaoResponseDto[]> {
    // `b.geom && a.geom` usa o índice GiST antes de qualquer função (S-03);
    // ST_MakeValid/ST_Intersection só rodam nos candidatos que passam pelo filtro de bbox.
    const rows = await this.imovelRepo.manager.query(
      `WITH alvo AS (
         SELECT cod_imovel, geom, ST_MakeValid(geom) AS geom_valida,
           ST_Area(ST_MakeValid(geom)::geography) AS area_m2
         FROM imoveis_car
         WHERE cod_imovel = $1 AND geom IS NOT NULL
       ),
       candidatos AS (
         SELECT b.cod_imovel, a.area_m2, a.geom_valida AS a_geom,
           ST_MakeValid(b.geom) AS b_geom
         FROM alvo a
         JOIN imoveis_car b
           ON b.geom && a.geom
          AND b.cod_imovel <> a.cod_imovel
       ),
       areas AS (
         SELECT cod_imovel, area_m2,
           ST_Area(ST_Intersection(a_geom, b_geom)::geography) AS area_intersecao_m2
         FROM candidatos
         WHERE ST_Intersects(a_geom, b_geom)
       )
       SELECT
         cod_imovel AS "codImovel",
         ROUND((area_intersecao_m2 / 10000.0)::numeric, 4) AS "areaSobreposicaoHa",
         ROUND((area_intersecao_m2 / NULLIF(area_m2, 0) * 100)::numeric, 4)
           AS "percentualSobreposicao"
       FROM areas
       WHERE ROUND((area_intersecao_m2 / 10000.0)::numeric, 4) > 0.01
       ORDER BY "areaSobreposicaoHa" DESC, cod_imovel ASC
       LIMIT ${MAX_SOBREPOSICOES}`,
      [codImovel],
    ) as Array<{
      codImovel: string;
      areaSobreposicaoHa: string | number;
      percentualSobreposicao: string | number;
    }>;

    return rows.map((row) => ({
      codImovel: row.codImovel,
      areaSobreposicaoHa: Number(row.areaSobreposicaoHa),
      percentualSobreposicao: Number(row.percentualSobreposicao),
    }));
  }

  async obterHealth() {
    let database: 'up' | 'down' = 'down';
    try {
      await this.imovelRepo.query('SELECT 1');
      database = 'up';
    } catch (error) {
      this.logger.error('Health check do PostgreSQL falhou.', error instanceof Error ? error.stack : undefined);
    }

    const redisUp = typeof this.cache.ping === 'function' ? await this.cache.ping() : false;
    return {
      status: database === 'up' && redisUp ? 'ok' : 'degraded',
      service: 'InovaCAR Open Gateway',
      timestamp: new Date().toISOString(),
      database,
      redis: redisUp ? 'up' : 'degraded',
      cacheStats: typeof this.cache.getStats === 'function'
        ? this.cache.getStats()
        : { hits: 0, misses: 0, errors: 0 },
    };
  }

  async exportar(filtros: {
    codImovel?: string;
    cod_imovel?: string;
    municipio?: string;
    minLon?: number | string;
    minLat?: number | string;
    maxLon?: number | string;
    maxLat?: number | string;
    status?: string;
    indStatus?: string;
    tipo?: string;
    indTipo?: string;
    busca?: string;
    pequenoProdutor?: boolean;
    classificacaoFundiaria?: string;
    format?: 'geojson' | 'csv';
  }): Promise<{
    format: 'geojson' | 'csv';
    body: string;
    total: number;
    totalCount: number;
  }> {
    const qb = this.imovelRepo.createQueryBuilder('i');
    const codImovel = (filtros.codImovel ?? filtros.cod_imovel)?.trim();
    const hasCodImovel = Boolean(codImovel);
    if (hasCodImovel) {
      qb.where('i.codImovel = :codImovel', { codImovel });
    }
    this.aplicarFiltros(qb, filtros, hasCodImovel);

    qb.orderBy('i.codImovel', 'ASC').take(hasCodImovel ? 1 : 500);
    if (filtros.format === 'csv') {
      const items = await qb.getMany();
      if (hasCodImovel && items.length === 0) {
        throw new NotFoundException(`Imóvel com código ${codImovel} não encontrado.`);
      }

      const totalCount = !hasCodImovel && items.length === 500
        ? await qb.clone().getCount()
        : items.length;
      const headers = [
        'codImovel', 'codEstado', 'municipio', 'datCriacao', 'datAtualizacao',
        'numRetificacoes', 'modulosFiscais', 'indTipo', 'desCondicao',
        'indStatus', 'numAreaHa', 'classificacaoFundiaria', 'classificacaoCadastral',
      ];
      const escapeCsv = (value: unknown) => {
        let text = '';
        if (typeof value === 'string') {
          text = /^\s*[=+\-@]/.test(value) ? `'${value}` : value;
        }
        else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
          text = `${value}`;
        } else if (typeof value === 'object' && value !== null) {
          text = JSON.stringify(value) ?? '';
        }
        return `"${text.replace(/"/g, '""')}"`;
      };
      const rows = items.map((item) => [
        item.codImovel,
        item.codEstado,
        item.municipio,
        item.datCriacao,
        item.datAtualizacao,
        item.numRetificacoes,
        Number(item.modulosFiscais),
        item.indTipo,
        item.desCondicao,
        item.indStatus,
        Number(item.numAreaHa),
        classificarFundiariamente(Number(item.modulosFiscais)),
        item.indStatus === 'AT'
          ? 'ATIVO_NO_SICAR'
          : 'REQUER_VERIFICACAO_CADASTRAL',
      ].map(escapeCsv).join(','));
      return {
        format: 'csv',
        body: `\uFEFF${headers.join(',')}\r\n${rows.join('\r\n')}`,
        total: items.length,
        totalCount,
      };
    }

    const { entities, raw } = await qb
      .addSelect('ST_AsGeoJSON(i.geom)::json', 'geometry')
      .getRawAndEntities();
    if (hasCodImovel && entities.length === 0) {
      throw new NotFoundException(`Imóvel com código ${codImovel} não encontrado.`);
    }
    const totalCount = !hasCodImovel && entities.length === 500
      ? await qb.clone().getCount()
      : entities.length;
    const features = entities.map((item, index) => ({
        type: 'Feature',
        geometry: raw[index]?.geometry ?? null,
        properties: {
          codImovel: item.codImovel,
          municipio: item.municipio,
          codEstado: item.codEstado,
          indStatus: item.indStatus,
          indTipo: item.indTipo,
          desCondicao: item.desCondicao,
          numAreaHa: Number(item.numAreaHa),
          modulosFiscais: Number(item.modulosFiscais),
          classificacaoFundiaria: classificarFundiariamente(Number(item.modulosFiscais)),
          classificacaoCadastral: item.indStatus === 'AT'
            ? 'ATIVO_NO_SICAR'
            : 'REQUER_VERIFICACAO_CADASTRAL',
        },
      }));

    return {
      format: 'geojson',
      body: JSON.stringify({
        type: 'FeatureCollection',
        features,
        meta: { total: features.length, limit: 500 },
        fonte: 'SICAR/MGI (Base Pública Municipal - Palmares/PE)',
        dataCorte: '2026-12',
        nota: 'Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial.',
      }),
      total: features.length,
      totalCount,
    };
  }

  private aplicarFiltros(
    qb: SelectQueryBuilder<Imovel>,
    filtros: FiltrosImoveis,
    codImovelAplicado = false,
  ) {
    const codImovel = (filtros.codImovel ?? filtros.cod_imovel)?.trim();
    if (filtros.municipio) {
      qb.andWhere('LOWER(i.municipio) = LOWER(:municipio)', { municipio: filtros.municipio });
    }
    const hasBbox = [filtros.minLon, filtros.minLat, filtros.maxLon, filtros.maxLat]
      .some((coordinate) => coordinate !== undefined);
    if (hasBbox) {
      const minLon = this.parseCoordinate(filtros.minLon, 'minLon', -180, 180);
      const minLat = this.parseCoordinate(filtros.minLat, 'minLat', -90, 90);
      const maxLon = this.parseCoordinate(filtros.maxLon, 'maxLon', -180, 180);
      const maxLat = this.parseCoordinate(filtros.maxLat, 'maxLat', -90, 90);
      if (minLon >= maxLon || minLat >= maxLat) {
        throw new BadRequestException('A bbox precisa ter minLon < maxLon e minLat < maxLat.');
      }
      assertBboxArea(minLon, minLat, maxLon, maxLat);
      qb.andWhere(
        'ST_Intersects(i.geom, ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))',
        { minLon, minLat, maxLon, maxLat },
      );
    }
    const status = filtros.status ?? filtros.indStatus;
    if (status) {
      qb.andWhere('i.indStatus = :status', { status: status.toUpperCase() });
    }
    const tipo = filtros.tipo ?? filtros.indTipo;
    if (tipo) {
      qb.andWhere('i.indTipo = :tipo', { tipo: tipo.toUpperCase() });
    }
    if (!codImovelAplicado && codImovel) {
      qb.andWhere('i.codImovel = :codImovel', { codImovel });
    } else if (!codImovelAplicado && filtros.busca?.trim()) {
      // Curingas digitados pelo usuário (%, _, \) são literais; só os % de contorno são curingas.
      qb.andWhere("LOWER(i.codImovel) LIKE LOWER(:busca) ESCAPE '\\'", {
        busca: `%${escapeLike(filtros.busca.trim())}%`,
      });
    }
    if (filtros.pequenoProdutor ||
      filtros.classificacaoFundiaria === 'PEQUENA_PROPRIEDADE_ATE_4_MF') {
      qb.andWhere('i.modulosFiscais <= :maxModulos', { maxModulos: 4 });
    }
    if (filtros.classificacaoFundiaria === 'ACIMA_DE_4_MF') {
      qb.andWhere('i.modulosFiscais > :maxModulos', { maxModulos: 4 });
    }
  }

  async obterEstatisticas() {
    const cacheKey = 'estatisticas:geral';
    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_CACHE' };
    }

    const total = await this.imovelRepo.count();
    const ativos = await this.imovelRepo.count({ where: { indStatus: 'AT' } });
    const pendentes = await this.imovelRepo.count({ where: { indStatus: 'PE' } });
    const pequenos = await this.imovelRepo
      .createQueryBuilder('i')
      .where('i.modulosFiscais <= 4')
      .getCount();

    const stats = {
      totalImoveisIndexados: total,
      ativos: ativos,
      pendentes: pendentes,
      outrosStatus: total - ativos - pendentes,
      imoveisAte4ModulosFiscais: pequenos,
      percentualImoveisAte4ModulosFiscais: total > 0 ? Number(((pequenos / total) * 100).toFixed(2)) : 0,
    };

    await this.cache.set(cacheKey, stats, 300);
    return { ...stats, sourceCache: 'POSTGIS_DB' };
  }
}