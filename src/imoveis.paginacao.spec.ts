import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Imovel } from './imovel.entity';
import { ImoveisService } from './imoveis.service';
import { encodeCursor } from './query-limits';
import { RedisCacheService } from './redis.service';

describe('ImoveisService limites e paginação por cursor (S-04)', () => {
  let service: ImoveisService;
  let module: TestingModule;
  const entidades = (codigos: string[]) =>
    codigos.map((codImovel) => Object.assign(new Imovel(), {
      codImovel,
      datAtualizacao: '2026-04-17',
      modulosFiscais: 1,
      numAreaHa: 1,
    }));

  const queryBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    clone: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(0),
    getRawAndEntities: jest.fn().mockResolvedValue({ entities: [], raw: [] }),
  };
  const repository = { createQueryBuilder: jest.fn(() => queryBuilder) };
  const cache = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    module = await Test.createTestingModule({
      providers: [
        ImoveisService,
        { provide: getRepositoryToken(Imovel), useValue: repository },
        { provide: RedisCacheService, useValue: cache },
      ],
    }).compile();
    service = module.get(ImoveisService);
  });

  afterEach(() => module.close());

  const bboxPequena = { minLon: -35.6, minLat: -8.8, maxLon: -35.5, maxLat: -8.7 };

  it('rejeita bbox do planeta em /imoveis/bbox sem consultar o banco', async () => {
    await expect(
      service.listarPorBbox({ minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 }),
    ).rejects.toThrow(/grande demais/);
    expect(repository.createQueryBuilder).not.toHaveBeenCalled();
  });

  it('rejeita bbox gigante usada como filtro em /imoveis', async () => {
    await expect(
      service.listarGranular({ minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejeita OFFSET profundo e manda usar cursor', async () => {
    await expect(service.listarGranular({ page: 500, limit: 100 })).rejects.toThrow(/cursor/);
    await expect(service.listarPorBbox({ ...bboxPequena, page: 500, limit: 500 })).rejects.toThrow(/cursor/);
  });

  it('rejeita cursor adulterado', async () => {
    await expect(service.listarGranular({ cursor: 'xxx' })).rejects.toThrow('Cursor inválido');
    await expect(service.listarPorBbox({ ...bboxPequena, cursor: 'xxx' })).rejects.toThrow('Cursor inválido');
  });

  it('modo page devolve nextCursor e mantém total/page/totalPages', async () => {
    queryBuilder.getCount.mockResolvedValue(3);
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: entidades(['A', 'B']),
      raw: [{ i_cod_imovel: 'A' }, { i_cod_imovel: 'B' }],
    });

    const result = await service.listarGranular({ page: 1, limit: 2 });

    expect(result.meta).toMatchObject({ total: 3, page: 1, limit: 2, totalPages: 2 });
    expect(result.meta.nextCursor).toBe(encodeCursor(['2026-04-17', 'B']));
    expect(queryBuilder.skip).toHaveBeenCalledWith(0);
  });

  it('modo cursor não usa COUNT nem OFFSET, busca limit+1 e aplica keyset', async () => {
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: entidades(['C', 'D', 'E']),
      raw: [{ i_cod_imovel: 'C' }, { i_cod_imovel: 'D' }, { i_cod_imovel: 'E' }],
    });

    const result = await service.listarGranular({ limit: 2, cursor: encodeCursor(['2026-04-17', 'B']) });

    expect(queryBuilder.getCount).not.toHaveBeenCalled();
    expect(queryBuilder.skip).not.toHaveBeenCalled();
    expect(queryBuilder.take).toHaveBeenCalledWith(3);
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('i.datAtualizacao = :cursorData AND i.codImovel > :cursorCod'),
      { cursorData: '2026-04-17', cursorCod: 'B' },
    );
    expect(result.data.map((item) => item.codImovel)).toEqual(['C', 'D']);
    expect(result.meta).toMatchObject({ limit: 2, hasMore: true, nextCursor: encodeCursor(['2026-04-17', 'D']) });
    expect(result.meta).not.toHaveProperty('total');
  });

  it('cursor sobre registros sem data só continua entre os nulos', async () => {
    await service.listarGranular({ cursor: encodeCursor([null, 'Z']) });

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      '(i.datAtualizacao IS NULL AND i.codImovel > :cursorCod)',
      { cursorCod: 'Z' },
    );
  });

  it('última página por cursor não devolve nextCursor', async () => {
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: entidades(['F']),
      raw: [{ i_cod_imovel: 'F' }],
    });

    const result = await service.listarGranular({ limit: 2, cursor: encodeCursor(['2026-04-17', 'E']) });

    expect(result.meta).toMatchObject({ hasMore: false, nextCursor: null });
  });

  it('bbox por cursor filtra por codImovel > cursor sem COUNT', async () => {
    queryBuilder.getRawAndEntities.mockResolvedValue({
      entities: entidades(['B', 'C']),
      raw: [{ geometry: null }, { geometry: null }],
    });

    const result = await service.listarPorBbox({ ...bboxPequena, limit: 1, cursor: encodeCursor(['A']) });

    expect(queryBuilder.getCount).not.toHaveBeenCalled();
    expect(queryBuilder.andWhere).toHaveBeenCalledWith('i.codImovel > :cursorCod', { cursorCod: 'A' });
    expect(result.features).toHaveLength(1);
    expect(result.meta).toMatchObject({ hasMore: true, nextCursor: encodeCursor(['B']) });
  });

  it('S-10: curingas digitados em busca são literais (não varrem a tabela inteira)', async () => {
    await service.listarGranular({ busca: '%_\\x' });

    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      "LOWER(i.codImovel) LIKE LOWER(:busca) ESCAPE '\\'",
      { busca: '%\\%\\_\\\\x%' },
    );
  });
});
