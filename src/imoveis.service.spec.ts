import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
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
    clone: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue([]),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const repository = {
    count: jest.fn().mockResolvedValue(1),
    create: jest.fn((values: Partial<Imovel>) => Object.assign(new Imovel(), values)),
    save: jest.fn().mockResolvedValue([]),
    manager: { query: jest.fn().mockResolvedValue([]) },
    createQueryBuilder: jest.fn(() => queryBuilder),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    module = await Test.createTestingModule({
      providers: [
        ImoveisService,
        { provide: getRepositoryToken(Imovel), useValue: repository },
        {
          provide: RedisCacheService,
          useValue: { get: jest.fn().mockResolvedValue(null), set: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();
    service = module.get(ImoveisService);
  });

  afterEach(async () => {
    await module.close();
  });

  it('imports official GeoPackage dictionary and matching PostGIS geometries', async () => {
    repository.count.mockResolvedValue(0);

    await service.onModuleInit();

    expect(repository.create).toHaveBeenCalledTimes(1919);
    expect(repository.save).toHaveBeenCalled();
    expect(service.obterDicionario()).toHaveLength(13);
    expect(repository.manager.query).toHaveBeenCalledTimes(4);
    expect(repository.manager.query.mock.calls[0][0]).toContain('ST_GeomFromWKB');
    const importedCodes = repository.manager.query.mock.calls.flatMap((call) =>
      call[1].filter((_: unknown, index: number) => index % 2 === 0 && index < call[1].length - 1),
    );
    expect(importedCodes).toContain('PE-2610004-0421D88039B34EC39046266F49BF6C97');
  });

  it('uses PostGIS intersection against an EPSG:4326 envelope', async () => {
    await service.listarPorBbox({
      minLon: '-35.6',
      minLat: '-8.8',
      maxLon: '-35.5',
      maxLat: '-8.7',
    });

    expect(queryBuilder.where).toHaveBeenCalledWith(
      expect.stringContaining('ST_Intersects(i.geom, ST_MakeEnvelope'),
      { minLon: -35.6, minLat: -8.8, maxLon: -35.5, maxLat: -8.7, srid: 4326 },
    );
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
});
