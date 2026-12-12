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
    createQueryBuilder: jest.fn(() => queryBuilder),
  };
  const cacheService = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
    invalidateByPrefix: jest.fn().mockResolvedValue(undefined),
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
      expect(repository.manager.query).not.toHaveBeenCalled();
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
    expect(service.obterDicionario()).toHaveLength(13);
    expect(repository.manager.query).toHaveBeenCalledTimes(4);
    expect(cacheService.invalidateByPrefix.mock.calls).toContainEqual(['bbox:']);
    expect(repository.manager.query.mock.calls[0][0]).toContain('ST_GeomFromWKB');
    const importedCodes = repository.manager.query.mock.calls.flatMap((call) =>
      call[1].filter((_: unknown, index: number) => index % 2 === 0 && index < call[1].length - 1),
    );
    expect(importedCodes).toContain('PE-2610004-0421D88039B34EC39046266F49BF6C97');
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
      expect.stringContaining('ST_Intersects(a.geom, b.geom)'),
      ['PE-TARGET'],
    );
    const sql = repository.manager.query.mock.calls[0][0] as string;
    expect(sql).toContain('ST_Area(ST_Intersection(a.geom, b.geom)::geography)');
    expect(sql).toContain('area_sobreposicao_ha > 0.01');
    expect(sql).toContain('ORDER BY area_sobreposicao_ha DESC');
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
});
