import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { generateApiKey, SharedFailedAuthLimiter } from '../src/api-keys';
import { run } from '../src/apikey-cli';
import { AppModule } from '../src/app.module';
import { adminClientConfig } from '../src/db-client-config';
import { configureApp } from '../src/main';
import { RedisThrottlerStorage } from '../src/redis-throttler.storage';
import { RedisCacheService } from '../src/redis.service';
import { runMigrations } from '../src/run-migrations';

const describeRealE2e = process.env.RUN_REAL_E2E === 'true' ? describe : describe.skip;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Endurecimento verificado com PostgreSQL e Redis reais. */
describeRealE2e('Endurecimento (serviços reais)', () => {
  let app: INestApplication<App>;
  let redis: RedisCacheService;
  let db: Client;
  const get = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(nest);
    await nest.init();
    app = nest as unknown as INestApplication<App>;
    redis = nest.get(RedisCacheService);
    for (let attempt = 0; attempt < 20 && !(await redis.ping()); attempt += 1) await sleep(100);
    db = new Client(adminClientConfig(process.env, () => undefined));
    await db.connect();
  });

  beforeEach(() => redis.invalidateByPrefix('throttle:'));

  afterAll(async () => {
    await db.query(`DELETE FROM api_keys WHERE label LIKE 'hard-e2e %'`);
    await redis.invalidateByPrefix('throttle:');
    await redis.invalidateByPrefix('authfail:');
    await db.end();
    await app.close();
  });

  it('a cota de exportação é uma só para export, geojson e csv', async () => {
    const routes = ['export', 'geojson', 'csv'];
    for (let i = 0; i < 10; i += 1) await get(`/api/v1/imoveis/${routes[i % 3]}`).expect(200);
    for (const route of routes) {
      const blocked = await get(`/api/v1/imoveis/${route}`).expect(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    }
    await get('/api/v1/dicionario').expect(200);
  });

  it('chave revogada pela CLI é recusada em no máximo 5 s', async () => {
    const lines: string[] = [];
    await run(['create', '--label', 'hard-e2e revogacao', '--profile', 'pesquisador', '--days', '1'], db, (m) => lines.push(m));
    const id = lines[0].replace('id: ', '');
    const key = lines.find((line) => line.startsWith('inv_')) as string;
    await get('/api/v1/dicionario').set('X-API-Key', key).expect(200);
    await run(['revoke', '--id', id], db, () => undefined);
    await sleep(5_100);
    await get('/api/v1/dicionario').set('X-API-Key', key).expect(401);
  }, 15_000);

  it('falhas de autenticação somam entre réplicas no Redis real, com expiração', async () => {
    const stores = [new RedisThrottlerStorage(), new RedisThrottlerStorage()];
    const [a, b] = stores.map((store) => new SharedFailedAuthLimiter(store));
    const ip = `198.51.100.${Date.now() % 250}`;
    try {
      const slots = await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? a : b).reserve(ip)));
      const refused = slots.filter((slot) => slot.retryAfter > 0);
      expect(slots.length - refused.length).toBe(20);
      expect(Math.max(...refused.map((slot) => slot.retryAfter))).toBeLessThanOrEqual(60);
      await slots.find((slot) => slot.retryAfter === 0)?.release();
      expect((await a.reserve(ip)).retryAfter).toBe(0);
      expect((await b.reserve(ip)).retryAfter).toBeGreaterThan(0);
    } finally {
      await Promise.all(stores.map((store) => store.onModuleDestroy()));
    }
  });

  it('o script Redis aplica blockDuration e depois zera o contador', async () => {
    const store = new RedisThrottlerStorage();
    const key = `bloqueio-${generateApiKey()}`;
    try {
      await store.increment(key, 200, 1, 1_000, 'default');
      const blocked = await store.increment(key, 200, 1, 1_000, 'default');
      expect(blocked.isBlocked).toBe(true);
      await sleep(400); // a janela original já venceu; o bloqueio continua
      expect((await store.increment(key, 200, 1, 1_000, 'default')).isBlocked).toBe(true);
      await sleep(800);
      expect((await store.increment(key, 200, 1, 1_000, 'default')).totalHits).toBe(1);
    } finally {
      await store.onModuleDestroy();
    }
  });

  it('busca com byte nulo e cursor com data impossível respondem 400, não 500', async () => {
    await get('/api/v1/imoveis?busca=%00').expect(400);
    const cursor = Buffer.from(JSON.stringify(['2026-13-45', 'x'])).toString('base64url');
    await get(`/api/v1/imoveis?cursor=${cursor}`).expect(400);
  });

  it('aplicar as migrations de novo não altera o registro', async () => {
    const count = async () => (await db.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n as number;
    await runMigrations();
    const first = await count();
    await runMigrations();
    expect(await count()).toBe(first);
    expect(first).toBe(4);
  });
});
