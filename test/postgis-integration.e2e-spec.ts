import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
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
