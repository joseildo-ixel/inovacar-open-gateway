import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { ApiKeyThrottlerGuard } from '../src/api-key-throttler.guard';
import { ApiKeysService } from '../src/api-keys';
import { HealthController } from '../src/health.controller';
import { HealthService, READINESS_CACHE_MS } from '../src/health.service';
import { Imovel } from '../src/imovel.entity';
import { ImoveisController } from '../src/imoveis.controller';
import { ImoveisService } from '../src/imoveis.service';
import { RedisCacheService } from '../src/redis.service';

/** Rotas de monitoramento com o guard de cotas real; banco e Redis simulados. */
describe('Monitoramento (e2e)', () => {
  let app: INestApplication<App>;
  const repository = { query: jest.fn() };
  const redis = { ping: jest.fn() };
  const apiKeys = { authenticate: jest.fn(), failedAuth: { retryAfterSeconds: () => 0 } };
  const gatewayHealth = { status: 'ok', database: 'up', redis: 'up', cacheStats: { hits: 0, misses: 0, errors: 0 } };
  const imoveis = { obterHealth: jest.fn().mockResolvedValue(gatewayHealth) };
  const get = (path: string) => request(app.getHttpServer()).get(path);
  const never = () => new Promise<never>(() => undefined);
  const expireCache = () => new Promise((resolve) => setTimeout(resolve, READINESS_CACHE_MS + 50));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 3 }])],
      controllers: [HealthController, ImoveisController],
      providers: [
        HealthService,
        { provide: ImoveisService, useValue: imoveis },
        { provide: getRepositoryToken(Imovel), useValue: repository },
        { provide: RedisCacheService, useValue: redis },
        { provide: ApiKeysService, useValue: apiKeys },
        { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(() => app.close());

  beforeEach(async () => {
    await expireCache();
    repository.query.mockReset().mockResolvedValue([]);
    redis.ping.mockReset().mockResolvedValue(true);
    apiKeys.authenticate.mockReset().mockResolvedValue({ id: null, profile: 'anonimo' });
  });

  it('sistema saudável: live e ready respondem 200 sem cache', async () => {
    await get('/api/v1/health/live').expect(200, { status: 'ok' }).expect('Cache-Control', 'no-store');
    await get('/api/v1/health/ready')
      .expect(200, { status: 'ready', checks: { database: 'up', redis: 'up' } })
      .expect('Cache-Control', 'no-store');
  });

  it('banco indisponível: ready 503 sem detalhes; live segue 200', async () => {
    repository.query.mockRejectedValue(new Error('ECONNREFUSED db.interno:5432 senha'));
    const response = await get('/api/v1/health/ready').expect(503);
    expect(response.body).toEqual({ status: 'not_ready', checks: { database: 'down', redis: 'up' } });
    await get('/api/v1/health/live').expect(200);
  });

  it('Redis indisponível: ready 200 degradado', async () => {
    redis.ping.mockResolvedValue(false);
    await get('/api/v1/health/ready').expect(200, { status: 'ready', checks: { database: 'up', redis: 'degraded' } });
  });

  it('dependências travadas: ready responde 503 dentro do timeout', async () => {
    let release!: (rows: unknown[]) => void;
    repository.query.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    redis.ping.mockImplementation(never);
    const start = Date.now();
    await get('/api/v1/health/ready').expect(503, { status: 'not_ready', checks: { database: 'down', redis: 'degraded' } });
    expect(Date.now() - start).toBeLessThan(3_500);
    release([]); // a consulta pendente termina, como faria o query_timeout em produção
  });

  it('não consome a cota dos usuários nem autentica chave', async () => {
    for (let i = 0; i < 10; i += 1) {
      await get('/api/v1/health/live').set('X-API-Key', 'qualquer').expect(200);
      await get('/api/v1/health/ready').expect(200);
    }
    expect(apiKeys.authenticate).not.toHaveBeenCalled();
    const first = await get('/api/v1/health').expect(200);
    expect(first.headers['x-ratelimit-remaining']).toBe('2');
  });

  it('mantém o contrato e a cota de GET /api/v1/health', async () => {
    // a cota de 3/min já foi usada uma vez no teste anterior
    await get('/api/v1/health').expect(200, gatewayHealth);
    await get('/api/v1/health').expect(200);
    await get('/api/v1/health').expect(429);
    await get('/api/v1/health/live').expect(200);
    await get('/api/v1/health/ready').expect(200);
  });
});
