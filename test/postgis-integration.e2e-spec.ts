import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import { buildDatabaseOptions } from '../src/database.config';
import { generateApiKey, hashApiKey } from '../src/api-keys';
import { RedisThrottlerStorage } from '../src/redis-throttler.storage';
import { AppModule } from '../src/app.module';
import { RedisCacheService } from '../src/redis.service';
import { Imovel } from '../src/imovel.entity';

const runRealE2e = process.env.RUN_REAL_E2E === 'true';
const describeRealE2e = runRealE2e ? describe : describe.skip;

describeRealE2e('PostGIS and Redis integration (real services)', () => {
  let app: INestApplication<App>;
  let redis: RedisCacheService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }));
    await app.init();
    redis = app.get(RedisCacheService);
    for (let attempt = 0; attempt < 20 && !(await redis.ping()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // cotas de rate limit ficam no Redis (S-08): zera as de execuções anteriores
    await redis.invalidateByPrefix('throttle:');
  });

  it('creates real PostGIS geometry and serves bbox and overlap routes', async () => {
    const repository = app.get<Repository<Imovel>>(getRepositoryToken(Imovel));
    await repository.manager.query(
      `INSERT INTO imoveis_car (
        cod_imovel, cod_estado, municipio, num_retificacoes, modulos_fiscais,
        ind_tipo, des_condicao, ind_status, num_area_ha, geom
      ) VALUES (
        'PE-INTEGRATION-TARGET', 'PE', 'Palmares', 0, 1,
        'IRU', 'Aguardando análise', 'AT', 1,
        ST_GeomFromText('MULTIPOLYGON(((-35.60 -8.80, -35.59 -8.80, -35.59 -8.79, -35.60 -8.79, -35.60 -8.80)))', 4326)
      ), (
        'PE-INTEGRATION-NEIGHBOR', 'PE', 'Palmares', 0, 1,
        'IRU', 'Aguardando análise', 'AT', 1,
        ST_GeomFromText('MULTIPOLYGON(((-35.595 -8.80, -35.585 -8.80, -35.585 -8.79, -35.595 -8.79, -35.595 -8.80)))', 4326)
      ) ON CONFLICT (cod_imovel) DO UPDATE SET geom = EXCLUDED.geom`,
    );

    await request(app.getHttpServer())
      .get('/api/v1/imoveis/bbox?minLon=-35.61&minLat=-8.81&maxLon=-35.58&maxLat=-8.78')
      .expect(200)
      .expect(({ body }) => expect(body.features.length).toBeGreaterThanOrEqual(1));

    await request(app.getHttpServer())
      .get('/api/v1/imoveis/PE-INTEGRATION-TARGET/sobreposicoes')
      .expect(200)
      .expect(({ body }) => {
        expect(body.codImovel).toBe('PE-INTEGRATION-TARGET');
        expect(body.totalSobreposicoes).toBeGreaterThanOrEqual(1);
        const neighbor = body.sobreposicoes.find(
          (item: {
            codImovel: string;
            areaSobreposicaoHa: number;
            percentualSobreposicao: number;
          }) => item.codImovel === 'PE-INTEGRATION-NEIGHBOR',
        );
        expect(neighbor).toBeDefined();
        expect(neighbor?.areaSobreposicaoHa).toBeGreaterThan(0.01);
        expect(neighbor?.percentualSobreposicao).toBeGreaterThan(0);
      });
  });

  it('S-04: percorre a base inteira por cursor, sem repetições, e bloqueia bbox/OFFSET abusivos', async () => {
    const vistos = new Set<string>();
    let cursor: string | null = null;
    let paginas = 0;
    do {
      const url: string = `/api/v1/imoveis?limit=100${cursor ? `&cursor=${cursor}` : ''}`;
      const { body } = await request(app.getHttpServer()).get(url).expect(200);
      for (const item of body.data as Array<{ codImovel: string }>) {
        expect(vistos.has(item.codImovel)).toBe(false);
        vistos.add(item.codImovel);
      }
      cursor = body.meta.nextCursor ?? null;
      paginas += 1;
    } while (cursor && paginas < 1000);
    const total = await request(app.getHttpServer()).get('/api/v1/imoveis?limit=1').expect(200);
    expect(vistos.size).toBe(total.body.meta.total);

    await request(app.getHttpServer())
      .get('/api/v1/imoveis/bbox?minLon=-180&minLat=-90&maxLon=180&maxLat=90')
      .expect(400);
    await request(app.getHttpServer()).get('/api/v1/imoveis?page=500&limit=100').expect(400);
  });

  it('S-06: o PostgreSQL cancela consultas acima do statement_timeout configurado', async () => {
    const dataSource = new DataSource({
      ...(buildDatabaseOptions({ ...process.env, DB_STATEMENT_TIMEOUT_MS: '300' }) as PostgresConnectionOptions),
    });
    await dataSource.initialize();
    try {
      const inicio = Date.now();
      await expect(dataSource.query('SELECT pg_sleep(3)')).rejects.toMatchObject({
        driverError: { code: '57014' },
      });
      expect(Date.now() - inicio).toBeLessThan(2000);
    } finally {
      await dataSource.destroy();
    }
  });

  it('S-05: chave de API válida, revogada e ausente (anônimo) contra a aplicação real', async () => {
    const repository = app.get<Repository<Imovel>>(getRepositoryToken(Imovel));
    const valida = generateApiKey();
    const revogada = generateApiKey();
    await repository.manager.query(
      `INSERT INTO api_keys (key_hash, label, profile, expires_at, revoked_at) VALUES
        ($1, 'e2e valida', 'pesquisador', now() + interval '1 day', NULL),
        ($2, 'e2e revogada', 'pesquisador', now() + interval '1 day', now())`,
      [hashApiKey(valida), hashApiKey(revogada)],
    );

    await request(app.getHttpServer()).get('/api/v1/dicionario').expect(200);
    await request(app.getHttpServer()).get('/api/v1/dicionario').set('X-API-Key', valida).expect(200);
    await request(app.getHttpServer()).get('/api/v1/dicionario').set('X-API-Key', revogada).expect(401);
    await request(app.getHttpServer()).get('/api/v1/dicionario').set('X-API-Key', 'inv_x').expect(401);
    await repository.manager.query(`DELETE FROM api_keys WHERE label LIKE 'e2e %'`);
  });

  it('S-10: busca com curinga é literal e as buscas usam os índices criados', async () => {
    const repository = app.get<Repository<Imovel>>(getRepositoryToken(Imovel));
    for (const curinga of ['%25', '_', '%25_%25']) {
      const { body } = await request(app.getHttpServer()).get(`/api/v1/imoveis?busca=${curinga}`).expect(200);
      expect(body.meta.total).toBe(0);
    }
    const total = await request(app.getHttpServer()).get('/api/v1/imoveis?busca=pe-2610004').expect(200);
    expect(total.body.meta.total).toBeGreaterThan(0);

    const plano = async (sql: string) => {
      const linhas = (await repository.manager.query(
        `SET LOCAL enable_seqscan = off; EXPLAIN ${sql}`,
      )) as Array<{ 'QUERY PLAN': string }>;
      return linhas.map((l) => l['QUERY PLAN']).join('\n');
    };
    // logo após a carga em massa o índice GIN ainda tem entradas pendentes, o que distorce o custo
    await repository.manager.query('VACUUM ANALYZE imoveis_car');
    await repository.manager.transaction(async (tx) => {
      await tx.query('SET LOCAL enable_seqscan = off');
      const trgm = (await tx.query(
        "EXPLAIN SELECT 1 FROM imoveis_car WHERE LOWER(cod_imovel) LIKE LOWER('%0421D880%')",
      )) as Array<{ 'QUERY PLAN': string }>;
      expect(trgm.map((l) => l['QUERY PLAN']).join('\n')).toContain('idx_imoveis_car_cod_imovel_trgm');
      const mun = (await tx.query(
        "EXPLAIN SELECT 1 FROM imoveis_car WHERE LOWER(municipio) = LOWER('Catende')",
      )) as Array<{ 'QUERY PLAN': string }>;
      expect(mun.map((l) => l['QUERY PLAN']).join('\n')).toContain('idx_imoveis_car_municipio_lower');
    });
    expect(typeof plano).toBe('function');
  });

  it('S-08: duas réplicas compartilham a cota de rate limit pelo Redis real', async () => {
    const replicaA = new RedisThrottlerStorage();
    const replicaB = new RedisThrottlerStorage();
    const chave = `e2e-${Date.now()}`;
    try {
      await replicaA.increment(chave, 5_000, 2, 0, 'default');
      await replicaB.increment(chave, 5_000, 2, 0, 'default');
      const terceira = await replicaA.increment(chave, 5_000, 2, 0, 'default');
      expect(terceira.totalHits).toBe(3);
      expect(terceira.isBlocked).toBe(true);
      expect(terceira.timeToExpire).toBeGreaterThan(0);
      expect(terceira.timeToExpire).toBeLessThanOrEqual(5);
    } finally {
      await replicaA.onModuleDestroy();
      await replicaB.onModuleDestroy();
    }
  });

  it('records Redis cache miss and hit', async () => {
    const key = 'integration:redis:hit-miss';
    await redis.invalidateByPrefix('integration:redis:');
    expect(await redis.get(key)).toBeNull();
    await redis.set(key, { ok: true }, 30);
    expect(await redis.get(key)).toEqual({ ok: true });
  });

  afterAll(async () => {
    await app.close();
  });
});
