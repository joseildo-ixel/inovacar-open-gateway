import { BadRequestException, Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Imovel } from './imovel.entity';
import { ImoveisService } from './imoveis.service';
import { RedisCacheService } from './redis.service';

describe('ImoveisService spatial data', () => {
  let service: ImoveisService;
  let module: TestingModule;

  const queryBuilder = {
    where: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    clone: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    getCount: jest.fn().mockResolvedValue(0),
    getRawAndEntities: jest.fn().mockResolvedValue({ entities: [], raw: [] }),
  };
  const repository = {
    count: jest.fn().mockResolvedValue(1),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((values: Partial<Imovel>) => Object.assign(new Imovel(), values)),
    save: jest.fn().mockResolvedValue([]),
    manager: { query: jest.fn().mockResolvedValue([]) },
    query: undefined as jest.Mock | undefined, // só os testes de saúde a definem
    createQueryBuilder: jest.fn(() => queryBuilder),
  };
  const cacheService = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    invalidateByPrefix: jest.fn().mockResolvedValue(undefined),
    ping: undefined as jest.Mock | undefined, // só os testes de saúde as definem
    getStats: undefined as jest.Mock | undefined,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    module = await Test.createTestingModule({
      providers: [
        ImoveisService,
        { provide: getRepositoryToken(Imovel), useValue: repository },
        { provide: RedisCacheService, useValue: cacheService },
      ],
    }).compile();
    service = module.get(ImoveisService);
  });

  afterEach(async () => {
    await module.close();
    jest.restoreAllMocks();
  });

  it('skips ingestion and warns when the GeoPackage is missing', async () => {
    const workingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'inovacar-no-gpkg-'));
    const cwd = jest.spyOn(process, 'cwd').mockReturnValue(workingDirectory);
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      await expect(service.onModuleInit()).resolves.toBeUndefined();

      expect(warning).toHaveBeenCalledWith(expect.stringContaining('ingestão ignorada'));
      expect(repository.count).not.toHaveBeenCalled();
      // só a tentativa de ler o dicionário persistido; nenhuma escrita
      expect(repository.manager.query).toHaveBeenCalledTimes(1);
      expect(repository.manager.query.mock.calls[0][0]).toContain('FROM dicionario_dados');
    } finally {
      cwd.mockRestore();
      fs.rmSync(workingDirectory, { recursive: true, force: true });
    }
  });

  it('imports official GeoPackage dictionary and matching PostGIS geometries', async () => {
    repository.count.mockResolvedValue(0);

    await service.onModuleInit();

    expect(repository.create).toHaveBeenCalledTimes(1919);
    expect(repository.save).toHaveBeenCalled();
    expect(await service.obterDicionario()).toHaveLength(13);
    const consultas = repository.manager.query.mock.calls.map((call) => String(call[0]));
    expect(consultas.filter((sql) => sql.includes('INSERT INTO dicionario_dados'))).toHaveLength(1);
    expect(cacheService.invalidateByPrefix.mock.calls).toContainEqual(['bbox:']);
    expect(cacheService.invalidateByPrefix.mock.calls).toContainEqual(['sobreposicoes:']);
    const importacoes = repository.manager.query.mock.calls.filter((call) =>
      String(call[0]).includes('ST_GeomFromWKB'),
    );
    expect(importacoes).toHaveLength(4);
    const importedCodes = importacoes.flatMap((call) =>
      call[1].filter((_: unknown, index: number) => index % 2 === 0 && index < call[1].length - 1),
    );
    expect(importedCodes).toContain('PE-2610004-0421D88039B34EC39046266F49BF6C97');
  });

  describe('boot sem dependência do GeoPackage (S-11) e sem escrita (S-13)', () => {
    const campo = { id: 1, name_column: 'cod_imovel', type_column: 'TEXT', description: 'Código', character_set: 'UTF-8', srid: null, created_date: null };
    const banco = (incompleta: boolean) => async (sql: string) =>
      sql.includes('FROM dicionario_dados') ? [campo] : sql.includes('AS incompleta') ? [{ incompleta }] : [];

    afterEach(() => repository.manager.query.mockReset().mockResolvedValue([]));

    it('com base completa, não lê o arquivo nem grava nada', async () => {
      repository.manager.query.mockImplementation(banco(false));
      const leitura = jest.spyOn(service as never, 'lerGeoPackage');

      await service.onModuleInit();

      expect(leitura).not.toHaveBeenCalled();
      expect(repository.save).not.toHaveBeenCalled();
      expect(await service.obterDicionario()).toEqual([campo]);
      for (const [sql] of repository.manager.query.mock.calls) expect(sql).toMatch(/^\s*SELECT/);
    });

    it('com base incompleta, volta a executar o seed', async () => {
      repository.manager.query.mockImplementation(banco(true));
      const leitura = jest.spyOn(service as never, 'lerGeoPackage').mockResolvedValue(null as never);

      await service.onModuleInit();

      expect(leitura).toHaveBeenCalledTimes(1);
    });

    it.each(['42501', '25006'])('não derruba o boot quando o banco recusa a escrita (%s)', async (code) => {
      jest.spyOn(service, 'executarSeed').mockRejectedValue(Object.assign(new Error('negado'), { code }));

      await expect(service.onModuleInit()).resolves.toBeUndefined();
    });

    it('propaga qualquer outra falha do seed', async () => {
      jest.spyOn(service, 'executarSeed').mockRejectedValue(new Error('arquivo corrompido'));

      await expect(service.onModuleInit()).rejects.toThrow('arquivo corrompido');
    });

    it('serve o dicionário persistido mesmo com o seed automático desligado', async () => {
      repository.manager.query.mockImplementation(banco(false));
      process.env.AUTO_SEED_ON_BOOT = 'false';
      try {
        await service.onModuleInit();
        expect(await service.obterDicionario()).toEqual([campo]);
      } finally {
        delete process.env.AUTO_SEED_ON_BOOT;
      }
    });
  });

  it('uses PostGIS intersection against an EPSG:4326 envelope', async () => {
    const geometry = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
    const item = Object.assign(new Imovel(), {
      codImovel: 'PE-TEST',
      indStatus: 'AT',
      desCondicao: 'Aguardando análise',
      numAreaHa: 1,
      modulosFiscais: 0.5,
    });
    queryBuilder.getCount.mockResolvedValue(1);
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: [item],
      raw: [{ geometry }],
    });

    const response = await service.listarPorBbox({
      minLon: '-35.6',
      minLat: '-8.8',
      maxLon: '-35.5',
      maxLat: '-8.7',
      limit: 500,
    });

    expect(queryBuilder.where).toHaveBeenCalledWith(
      expect.stringContaining('ST_Intersects(i.geom, ST_MakeEnvelope'),
      { minLon: -35.6, minLat: -8.8, maxLon: -35.5, maxLat: -8.7, srid: 4326 },
    );
    expect(queryBuilder.addSelect).toHaveBeenCalledWith('ST_AsGeoJSON(i.geom)::json', 'geometry');
    expect(queryBuilder.take).toHaveBeenCalledWith(500);
    expect(repository.manager.query).not.toHaveBeenCalled();
    expect(response.features[0].geometry).toEqual(geometry);
  });

  it('rejects invalid bounding boxes before querying PostGIS', async () => {
    await expect(
      service.listarPorBbox({
        minLon: '-35.5',
        minLat: '-8.8',
        maxLon: '-35.6',
        maxLat: '-8.7',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(queryBuilder.where).not.toHaveBeenCalled();
  });

  it('calculates and caches spatial overlap area and target-property percentage', async () => {
    repository.findOne.mockResolvedValue({ codImovel: 'PE-TARGET' });
    repository.manager.query.mockResolvedValue([{
      codImovel: 'PE-OTHER',
      areaSobreposicaoHa: '0.1250',
      percentualSobreposicao: '9.8765',
    }]);

    const result = await service.obterSobreposicoes('PE-TARGET');

    expect(repository.manager.query).toHaveBeenCalledWith(
      expect.stringContaining('ST_Intersects(a_geom, b_geom)'),
      ['PE-TARGET'],
    );
    const sql = repository.manager.query.mock.calls[0][0] as string;
    expect(sql).toContain('ST_MakeValid(geom)');
    expect(sql).toContain('ST_Intersection(a_geom, b_geom)');
    expect(sql).toContain('ST_Area(ST_Intersection(a_geom, b_geom)::geography) AS area_intersecao_m2');
    expect(sql).toContain('> 0.01');
    expect(sql).toContain('ORDER BY "areaSobreposicaoHa" DESC');
    expect(sql.match(/ST_Intersection/g)).toHaveLength(1);
    expect(result.sobreposicoes).toEqual([{
      codImovel: 'PE-OTHER',
      areaSobreposicaoHa: 0.125,
      percentualSobreposicao: 9.8765,
    }]);
    expect(result.totalSobreposicoes).toBe(1);
    expect(result.disclaimer).toContain('indicativa');
    expect(cacheService.set).toHaveBeenCalledWith(
      'sobreposicoes:v1:PE-TARGET',
      expect.objectContaining({ totalSobreposicoes: 1 }),
      300,
    );
  });

  it('S-03: pré-filtra candidatos pelo índice GiST (&&) e limita o número de sobreposições', async () => {
    repository.findOne.mockResolvedValue({ codImovel: 'PE-TARGET' });
    repository.manager.query.mockResolvedValue([]);

    await service.obterSobreposicoes('PE-TARGET');

    const sql = repository.manager.query.mock.calls[0][0] as string;
    expect(sql).toContain('b.geom && a.geom');
    // Nenhuma função envolvendo a coluna geom dentro do JOIN: impediria o uso do índice.
    const joinClause = sql.slice(sql.indexOf('JOIN imoveis_car b'), sql.indexOf('areas AS'));
    expect(joinClause).not.toMatch(/ST_\w+\(\s*b\.geom/);
    // Sem varredura da tabela inteira aplicando ST_MakeValid em todos os candidatos.
    expect(sql).not.toMatch(/FROM imoveis_car\s+WHERE geom IS NOT NULL\s*\)/);
    expect(sql).toMatch(/LIMIT 100$/);
  });

  it('returns 404 for an unknown property without querying PostGIS', async () => {
    repository.findOne.mockResolvedValue(null);

    await expect(service.obterSobreposicoes('PE-UNKNOWN')).rejects.toThrow('não encontrado');
    expect(repository.manager.query).not.toHaveBeenCalled();
  });

  it('exports GeoJSON geometry in the limited query without issuing per-record queries', async () => {
    const geometry = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
    const item = Object.assign(new Imovel(), {
      codImovel: 'PE-TEST',
      indStatus: 'AT',
      desCondicao: 'Aguardando análise',
      numAreaHa: 1,
      modulosFiscais: 0.5,
    });
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: [item],
      raw: [{ geometry }],
    });

    const result = await service.exportar({ format: 'geojson' });
    const featureCollection = JSON.parse(result.body);

    expect(queryBuilder.addSelect).toHaveBeenCalledWith('ST_AsGeoJSON(i.geom)::json', 'geometry');
    expect(queryBuilder.take).toHaveBeenCalledWith(500);
    expect(repository.manager.query).not.toHaveBeenCalled();
    expect(featureCollection.features[0].geometry).toEqual(geometry);
    expect(featureCollection.features[0].properties.classificacaoFundiaria)
      .toBe('PEQUENA_PROPRIEDADE_ATE_4_MF');
    expect(featureCollection.features[0].properties.classificacaoCadastral)
      .toBe('ATIVO_NO_SICAR');
    expect(featureCollection.features[0].properties.desCondicao).toBe('Aguardando análise');
  });

  it('applies listing filters, pagination, and preliminary property classification', async () => {
    const item = Object.assign(new Imovel(), {
      codImovel: 'PE-FILTERED',
      numAreaHa: '20.75',
      modulosFiscais: '4',
      indStatus: 'AT',
    });
    const geometry = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
    queryBuilder.getCount.mockResolvedValueOnce(21);
    queryBuilder.getRawAndEntities.mockResolvedValueOnce({
      entities: [item],
      raw: [{ i_cod_imovel: item.codImovel, geometry }],
    });

    const result = await service.listarGranular({
      municipio: 'Palmares',
      status: 'at',
      tipo: 'iru',
      busca: 'FILTERED',
      pequenoProdutor: true,
      page: 3,
      limit: 10,
    });

    expect(queryBuilder.andWhere.mock.calls).toEqual([
      ['LOWER(i.municipio) = LOWER(:municipio)', { municipio: 'Palmares' }],
      ['i.indStatus = :status', { status: 'AT' }],
      ['i.indTipo = :tipo', { tipo: 'IRU' }],
      ["LOWER(i.codImovel) LIKE LOWER(:busca) ESCAPE '\\'", { busca: '%FILTERED%' }],
      ['i.modulosFiscais <= :maxModulos', { maxModulos: 4 }],
    ]);
    expect(queryBuilder.skip).toHaveBeenCalledWith(20);
    expect(queryBuilder.take).toHaveBeenCalledWith(10);
    expect(queryBuilder.addSelect).toHaveBeenCalledWith('ST_AsGeoJSON(i.geom)::json', 'geometry');
    expect(queryBuilder.orderBy).toHaveBeenCalledWith('i.datAtualizacao', 'DESC', 'NULLS LAST');
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('i.codImovel', 'ASC');
    expect(result.meta).toMatchObject({ total: 21, page: 3, limit: 10, totalPages: 3 });
    expect(result.data[0].geom).toEqual(geometry);
    expect(result.data[0].numAreaHa).toBe(20.75);
    expect(result.data[0].modulosFiscais).toBe(4);
    expect(result.data[0].classificacaoFundiaria).toBe('PEQUENA_PROPRIEDADE_ATE_4_MF');
    expect(result.sourceCache).toBe('POSTGIS_DB');
    expect(cacheService.set).toHaveBeenCalledWith(
      expect.stringMatching(/^imoveis:[0-9a-f]{32}$/),
      expect.any(Object),
      120,
    );
  });

  it('associates each listing geometry with its CAR code rather than raw row order', async () => {
    const firstItem = Object.assign(new Imovel(), { codImovel: 'PE-FIRST' });
    const secondItem = Object.assign(new Imovel(), { codImovel: 'PE-SECOND' });
    const firstGeometry = {
      type: 'Polygon',
      coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
    };
    const secondGeometry = {
      type: 'MultiPolygon',
      coordinates: [[[[2, 2], [3, 2], [3, 3], [2, 2]]]],
    };
    queryBuilder.getCount.mockResolvedValueOnce(2);
    queryBuilder.getRawAndEntities.mockResolvedValueOnce({
      entities: [firstItem, secondItem],
      raw: [
        { i_cod_imovel: secondItem.codImovel, geometry: secondGeometry },
        { i_cod_imovel: firstItem.codImovel, geometry: firstGeometry },
      ],
    });

    const result = await service.listarGranular({});

    expect(result.data).toEqual([
      expect.objectContaining({ codImovel: firstItem.codImovel, geom: firstGeometry }),
      expect.objectContaining({ codImovel: secondItem.codImovel, geom: secondGeometry }),
    ]);
  });

  it('serves cached listings without querying the repository', async () => {
    const cached = { meta: { total: 1 }, data: [] };
    cacheService.get.mockResolvedValueOnce(cached);

    const result = await service.listarGranular({ page: 2 });

    expect(result).toMatchObject({ ...cached, sourceCache: 'REDIS_CACHE' });
    expect(repository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('returns a preliminary PRONAF-related assessment without implying eligibility', async () => {
    repository.findOne.mockResolvedValueOnce(Object.assign(new Imovel(), {
      codImovel: 'PE-SMALL',
      codEstado: 'PE',
      municipio: 'Palmares',
      indStatus: 'AT',
      desCondicao: 'Aguardando análise',
      numAreaHa: '12.5',
      modulosFiscais: '4',
    }));

    const result = await service.verificarComplianceCredito(' PE-SMALL ');

    expect(result.classificacaoFundiaria).toBe('PEQUENA_PROPRIEDADE_ATE_4_MF');
    expect(result.parecerIndicativoPreliminar.cadastroAtivo).toBe(true);
    expect(result.parecerIndicativoPreliminar.recomendacao).toContain('Consulte a instituição financeira');
    expect(result.criterioFundiario).toContain('garante elegibilidade automática ao PRONAF');
    expect(cacheService.set).toHaveBeenCalledWith(
      'compliance:v2:PE-SMALL',
      expect.objectContaining({ modulosFiscais: 4 }),
      300,
    );
  });

  it('marks non-active properties above four fiscal modules for verification', async () => {
    repository.findOne.mockResolvedValueOnce(Object.assign(new Imovel(), {
      codImovel: 'PE-LARGE',
      codEstado: 'PE',
      municipio: 'Palmares',
      indStatus: 'PE',
      desCondicao: 'Pendente',
      numAreaHa: 500,
      modulosFiscais: 4.01,
    }));

    const result = await service.verificarComplianceCredito('PE-LARGE');

    expect(result.classificacaoFundiaria).toBe('ACIMA_DE_4_MF');
    expect(result.classificacaoCadastral).toBe('REQUER_VERIFICACAO_CADASTRAL');
    expect(result.parecerIndicativoPreliminar.cadastroAtivo).toBe(false);
    expect(result.parecerIndicativoPreliminar.recomendacao).toContain('verifique a situação cadastral');
  });

  it('returns cached compliance assessments and reports missing properties', async () => {
    cacheService.get.mockResolvedValueOnce({ codImovel: 'PE-CACHED' });
    await expect(service.verificarComplianceCredito(' PE-CACHED ')).resolves.toMatchObject({
      codImovel: 'PE-CACHED',
      sourceCache: 'REDIS_CACHE',
    });
    expect(repository.findOne).not.toHaveBeenCalled();

    await expect(service.verificarComplianceCredito('PE-MISSING')).rejects.toThrow('não encontrado');
  });

  it('exports filtered CSV rows with escaped values and both cadastral classifications', async () => {
    const item = Object.assign(new Imovel(), {
      codImovel: 'PE,"ONE"',
      codEstado: 'PE',
      municipio: 'Palmares',
      datCriacao: null,
      datAtualizacao: null,
      numRetificacoes: 2,
      modulosFiscais: 4.5,
      indTipo: 'IRU',
      desCondicao: 'Aguardando "análise"',
      indStatus: 'PE',
      numAreaHa: 12.25,
    });
    queryBuilder.getMany.mockResolvedValueOnce([item]);

    const result = await service.exportar({
      municipio: 'Palmares',
      status: 'pe',
      tipo: 'iru',
      pequenoProdutor: true,
      format: 'csv',
    });

    expect(queryBuilder.andWhere.mock.calls).toEqual([
      ['LOWER(i.municipio) = LOWER(:municipio)', { municipio: 'Palmares' }],
      ['i.indStatus = :status', { status: 'PE' }],
      ['i.indTipo = :tipo', { tipo: 'IRU' }],
      ['i.modulosFiscais <= :maxModulos', { maxModulos: 4 }],
    ]);
    expect(result.format).toBe('csv');
    expect(result.total).toBe(1);
    expect(result.body).toContain('"PE,""ONE"""');
    expect(result.body).toContain('"Aguardando ""análise"""');
    expect(result.body).toContain('"ACIMA_DE_4_MF","REQUER_VERIFICACAO_CADASTRAL"');
  });

  it('exports only the exact requested property in CSV without the default 500-row limit', async () => {
    const item = Object.assign(new Imovel(), {
      codImovel: 'PE-EXACT',
      codEstado: 'PE',
      municipio: 'Palmares',
    });
    queryBuilder.getMany.mockResolvedValueOnce([item]);

    const result = await service.exportar({ cod_imovel: '  PE-EXACT  ', format: 'csv' });
    const rows = result.body.replace(/^\uFEFF/, '').trimEnd().split('\r\n');

    expect(queryBuilder.where).toHaveBeenCalledWith(
      'i.codImovel = :codImovel',
      { codImovel: 'PE-EXACT' },
    );
    expect(queryBuilder.take).toHaveBeenCalledWith(1);
    expect(queryBuilder.clone).not.toHaveBeenCalled();
    expect(result.total).toBe(1);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain('"PE-EXACT"');
  });

  it('exports only the exact requested property in GeoJSON with the active filters', async () => {
    const codImovel = 'PE-2610004-0421D88039B34EC39046266F49BF6C97';
    const item = Object.assign(new Imovel(), {
      codImovel,
      codEstado: 'PE',
      municipio: 'Palmares',
      modulosFiscais: 0.0904,
      indStatus: 'AT',
      indTipo: 'IRU',
    });
    queryBuilder.getRawAndEntities.mockResolvedValueOnce({
      entities: [item],
      raw: [{ geometry: null }],
    });

    const result = await service.exportar({
      codImovel,
      status: 'AT',
      tipo: 'IRU',
      classificacaoFundiaria: 'PEQUENA_PROPRIEDADE_ATE_4_MF',
      format: 'geojson',
    });
    const featureCollection = JSON.parse(result.body);

    expect(queryBuilder.where).toHaveBeenCalledWith(
      'i.codImovel = :codImovel',
      { codImovel },
    );
    expect(queryBuilder.andWhere.mock.calls).toEqual([
      ['i.indStatus = :status', { status: 'AT' }],
      ['i.indTipo = :tipo', { tipo: 'IRU' }],
      ['i.modulosFiscais <= :maxModulos', { maxModulos: 4 }],
    ]);
    expect(queryBuilder.take).toHaveBeenCalledWith(1);
    expect(result.total).toBe(1);
    expect(featureCollection.features).toHaveLength(1);
    expect(featureCollection.features[0].properties.codImovel).toBe(codImovel);
  });

  it('applies validated PostGIS bounding boxes to listing and export queries', async () => {
    const bbox = { minLon: -35.6, minLat: -8.8, maxLon: -35.5, maxLat: -8.7 };
    queryBuilder.getMany.mockResolvedValueOnce([]);

    await service.exportar({ ...bbox, format: 'csv' });

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      'ST_Intersects(i.geom, ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))',
      bbox,
    );
    await service.listarGranular(bbox);
    expect(queryBuilder.andWhere).toHaveBeenLastCalledWith(
      'ST_Intersects(i.geom, ST_MakeEnvelope(:minLon, :minLat, :maxLon, :maxLat, 4326))',
      bbox,
    );

    await expect(service.listarGranular({
      minLon: bbox.minLon,
      minLat: bbox.minLat,
      maxLon: bbox.minLon,
      maxLat: bbox.maxLat,
    })).rejects.toThrow('A bbox precisa ter minLon < maxLon');
  });

  it('returns 404 when an exact CSV export code does not exist', async () => {
    queryBuilder.getMany.mockResolvedValueOnce([]);

    await expect(service.exportar({ cod_imovel: 'PE-MISSING', format: 'csv' }))
      .rejects.toThrow('não encontrado');

    expect(queryBuilder.where).toHaveBeenCalledWith(
      'i.codImovel = :codImovel',
      { codImovel: 'PE-MISSING' },
    );
    expect(queryBuilder.take).toHaveBeenCalledWith(1);
  });

  it('prefixes CSV output with a UTF-8 BOM and neutralizes formula-leading text cells', async () => {
    queryBuilder.getMany.mockResolvedValueOnce([
      Object.assign(new Imovel(), {
        codImovel: '=1+1',
        codEstado: '+1+1',
        municipio: '\t=1+1',
        datCriacao: '-1+1',
        datAtualizacao: '  =1+1',
        numRetificacoes: '\r=1+1',
        indTipo: '\n+1+1',
        desCondicao: '@SUM(A1)',
      }),
      Object.assign(new Imovel(), {
        codImovel: 'PE-CSV-ESCAPING',
        municipio: 'Sitio "A", Palmares',
      }),
    ]);

    const result = await service.exportar({ format: 'csv' });

    expect(result.body.charCodeAt(0)).toBe(0xfeff);
    expect(result.body).toContain("\"'=1+1\"");
    expect(result.body).toContain("\"'+1+1\"");
    expect(result.body).toContain("\"'\t=1+1\"");
    expect(result.body).toContain("\"'-1+1\"");
    expect(result.body).toContain("\"'  =1+1\"");
    expect(result.body).toContain(",\"'\r=1+1\"");
    expect(result.body).toContain("\"'\n+1+1\"");
    expect(result.body).toContain("\"'@SUM(A1)\"");
    expect(result.body).toContain("\"Sitio \"\"A\"\", Palmares\"");
  });

  it('counts matching records when an export reaches the 500-record cap', async () => {
    queryBuilder.getMany.mockResolvedValueOnce(
      Array.from({ length: 500 }, (_, index) =>
        Object.assign(new Imovel(), { codImovel: `PE-${index}` }),
      ),
    );
    queryBuilder.getCount.mockResolvedValueOnce(734);

    const result = await service.exportar({ format: 'csv' });

    expect(queryBuilder.clone).toHaveBeenCalled();
    expect(result).toMatchObject({ total: 500, totalCount: 734 });
  });

  it('degrades health status when PostgreSQL is unavailable and logs the error', async () => {
    const databaseError = new Error('connection failed');
    repository.query = jest.fn().mockRejectedValue(databaseError);
    cacheService.ping = jest.fn().mockResolvedValue(false);
    cacheService.getStats = jest.fn().mockReturnValue({ hits: 2, misses: 3, errors: 1 });
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const result = await service.obterHealth();

    expect(result).toMatchObject({
      status: 'degraded',
      database: 'down',
      redis: 'degraded',
      cacheStats: { hits: 2, misses: 3, errors: 1 },
    });
    expect(errorLog).toHaveBeenCalledWith('Health check do PostgreSQL falhou.', databaseError.stack);
  });

  it('returns zero percentage for an empty database and serves cached statistics', async () => {
    repository.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    queryBuilder.getCount.mockResolvedValueOnce(0);

    const stats = await service.obterEstatisticas();

    expect(stats).toMatchObject({
      totalImoveisIndexados: 0,
      percentualImoveisAte4ModulosFiscais: 0,
      sourceCache: 'POSTGIS_DB',
    });
    cacheService.get.mockResolvedValueOnce(stats);
    await expect(service.obterEstatisticas()).resolves.toMatchObject({ sourceCache: 'REDIS_CACHE' });
    expect(repository.count).toHaveBeenCalledTimes(3);
  });

  it('propagates cache failures rather than returning an unverified result', async () => {
    const cacheError = new Error('cache unavailable');
    cacheService.get.mockRejectedValueOnce(cacheError);

    await expect(service.listarGranular({})).rejects.toBe(cacheError);
    expect(repository.createQueryBuilder).not.toHaveBeenCalled();
  });
});
