import { Controller, Get, INestApplication, Logger, Module, UseInterceptors } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { DataSource, QueryFailedError } from 'typeorm';
import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';
import { ApiKeysService, generateApiKey } from './api-keys';
import { productionWarnings, resolveCorsOrigin } from './cors';
import { adminClientConfig } from './db-client-config';
import { isDatabaseUnavailable } from './db-errors';
import { databaseSsl } from './database.config';
import { DatabaseUnavailableInterceptor } from './db-unavailable.interceptor';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { Imovel } from './imovel.entity';
import { MONITORING_LIMIT_PER_MINUTE } from './monitoring';
import { RedisCacheService } from './redis.service';
import { resolveTrustProxy } from './trust-proxy';

const withCode = (code: string, message = 'falha em db.interno:5432') => Object.assign(new Error(message), { code });

describe('classificação de indisponibilidade do banco', () => {
  it.each([
    withCode('ECONNREFUSED'),
    withCode('ENOTFOUND'),
    withCode('08006'),
    withCode('57P01'),
    withCode('57P03'),
    withCode('53300'),
    new Error('Connection terminated unexpectedly'),
    new Error('timeout exceeded when trying to connect'),
    new QueryFailedError('x', [], withCode('57P01')),
  ])('reconhece %s', (error) => expect(isDatabaseUnavailable(error)).toBe(true));

  it.each([
    new TypeError("Cannot read properties of undefined (reading 'x')"),
    new QueryFailedError('x', [], withCode('42P01', 'relation does not exist')),
    new QueryFailedError('x', [], withCode('42501', 'permission denied')),
    new QueryFailedError('x', [], withCode('57014', 'canceling statement')),
    withCode('28P01', 'password authentication failed'),
    null,
    'ECONNREFUSED',
  ])('não mascara %s', (error) => expect(isDatabaseUnavailable(error)).toBe(false));
});

let failure: Error;

@Controller('t')
@UseInterceptors(DatabaseUnavailableInterceptor)
class FailingController {
  @Get() get() { throw failure; }
}

describe('respostas com o banco fora', () => {
  let app: INestApplication;
  const query = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [FailingController],
      providers: [ApiKeysService, { provide: DataSource, useValue: { query } }, { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
  });
  afterAll(() => app.close());
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('503 padronizado, com Retry-After e sem detalhes internos', async () => {
    failure = withCode('ECONNREFUSED', 'connect ECONNREFUSED 10.0.0.5:5432');
    const response = await request(app.getHttpServer()).get('/t').expect(503);
    expect(response.headers['retry-after']).toBe('5');
    expect(response.body).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'O serviço está temporariamente indisponível. Tente novamente em alguns instantes.',
    });
  });

  it('erro de programação continua 500', async () => {
    failure = new TypeError('bug');
    await request(app.getHttpServer()).get('/t').expect(500);
  });

  it('na validação de chave: 503 para indisponibilidade, 500 para erro de SQL, sem perfil nos dois', async () => {
    failure = new Error('não deve chegar aqui');
    query.mockRejectedValueOnce(withCode('57P01'));
    const down = await request(app.getHttpServer()).get('/t').set('X-API-Key', generateApiKey()).expect(503);
    expect(down.headers['retry-after']).toBe('5');
    query.mockRejectedValueOnce(withCode('42P01'));
    await request(app.getHttpServer()).get('/t').set('X-API-Key', generateApiKey()).expect(500);
  });
});

describe('concorrência de chaves inválidas', () => {
  const setup = () => {
    const query = jest.fn(() => new Promise<unknown[]>((resolve) => setTimeout(() => resolve([]), 20)));
    return { query, api: new ApiKeysService({ query } as never) };
  };
  const attempt = (api: ApiKeysService, key: string, ip = '203.0.113.5') =>
    api.authenticate({ 'x-api-key': key }, ip).then(
      () => 200,
      (error: { status: number }) => error.status,
    );
  const count = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;

  it('100 chaves distintas simultâneas: só 20 chegam ao banco', async () => {
    const { api, query } = setup();
    const statuses = await Promise.all(Array.from({ length: 100 }, () => attempt(api, generateApiKey())));
    expect([count(statuses, 401), count(statuses, 429)]).toEqual([20, 80]);
    expect(query).toHaveBeenCalledTimes(20);
  });

  it('100 vezes a mesma chave inválida: uma consulta e o mesmo limite', async () => {
    const { api, query } = setup();
    const key = generateApiKey();
    const statuses = await Promise.all(Array.from({ length: 100 }, () => attempt(api, key)));
    expect([count(statuses, 401), count(statuses, 429)]).toEqual([20, 80]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('chaves malformadas simultâneas respeitam o limite, e outro IP não é afetado', async () => {
    const { api } = setup();
    const statuses = await Promise.all(Array.from({ length: 50 }, () => attempt(api, 'curta')));
    expect([count(statuses, 401), count(statuses, 429)]).toEqual([20, 30]);
    expect(await attempt(api, 'curta', '203.0.113.6')).toBe(401);
  });

  it('chave válida: 200 simultâneas passam com uma consulta, sem gastar vagas', async () => {
    const query = jest.fn().mockResolvedValue([{ id: 'k', label: 'k', profile: 'pesquisador', expiresAt: null }]);
    const api = new ApiKeysService({ query } as never);
    const key = generateApiKey();
    const statuses = await Promise.all(Array.from({ length: 200 }, () => attempt(api, key)));
    expect(count(statuses, 200)).toBe(200);
    expect(query).toHaveBeenCalledTimes(1);
    expect((await api.failedAuth.reserve('203.0.113.5')).retryAfter).toBe(0);
  });

  it('com o IP bloqueado, a chave válida já em cache continua aceita', async () => {
    const key = generateApiKey();
    const query = jest.fn().mockResolvedValueOnce([{ id: 'k', label: 'k', profile: 'pesquisador', expiresAt: null }]).mockResolvedValue([]);
    const api = new ApiKeysService({ query } as never);
    expect(await attempt(api, key)).toBe(200);
    for (let i = 0; i < 21; i += 1) await attempt(api, generateApiKey());
    expect(await attempt(api, generateApiKey())).toBe(429);
    expect(await attempt(api, key)).toBe(200);
  });
});

describe('status do portal fora das cotas do cidadão', () => {
  let app: INestApplication;
  const repository = { query: jest.fn().mockResolvedValue([]) };
  const redis = { ping: jest.fn().mockResolvedValue(true), getStats: () => ({ hits: 1, misses: 2, errors: 0 }) };

  @Module({})
  class Empty {}

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [Empty, ThrottlerModule.forRoot([{ ttl: 60000, limit: 1 }])],
      controllers: [HealthController],
      providers: [
        HealthService,
        { provide: getRepositoryToken(Imovel), useValue: repository },
        { provide: RedisCacheService, useValue: redis },
        { provide: ApiKeysService, useValue: {} },
        { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
  });
  afterAll(() => app.close());

  it('não consome cota, tem limite próprio e não bloqueia live nem ready', async () => {
    const get = (path: string) => request(app.getHttpServer()).get(`/api/v1/health/${path}`);
    const first = await get('status').expect(200);
    expect(first.body).toEqual({ status: 'ok', database: 'up', redis: 'up', cacheStats: { hits: 1, misses: 2, errors: 0 } });
    expect(first.headers['x-ratelimit-remaining']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');
    for (let i = 1; i < MONITORING_LIMIT_PER_MINUTE; i += 1) await get('status').expect(200);
    const blocked = await get('status').expect(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    await get('live').expect(200);
    await get('ready').expect(200);
    // a sondagem do banco é compartilhada: centenas de pedidos, pouquíssimas consultas
    expect(repository.query.mock.calls.length).toBeLessThan(30);
  }, 60_000);
});

describe('TLS com o banco', () => {
  it('liga, desliga e verifica certificados por padrão', () => {
    expect(databaseSsl({})).toBe(false);
    expect(databaseSsl({ DB_SSL: 'false' })).toBe(false);
    expect(databaseSsl({ DB_SSL: ' TRUE ' })).toEqual({ rejectUnauthorized: true });
    expect(databaseSsl({ DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' })).toEqual({ rejectUnauthorized: false });
  });

  it.each(['require', '1', 'yes'])('recusa DB_SSL=%s em vez de desligar o TLS em silêncio', (value) =>
    expect(() => databaseSsl({ DB_SSL: value })).toThrow('DB_SSL inválido'),
  );

  it('produção não aceita certificado sem verificação, na API nem nos scripts', () => {
    const env = { NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false', DB_HOST: 'h' };
    expect(() => databaseSsl(env)).toThrow('não é permitido em produção');
    expect(() => adminClientConfig(env, jest.fn())).toThrow('não é permitido em produção');
    expect(() => adminClientConfig({ DATABASE_URL: 'postgres://u:s@h/db?sslmode=no-verify' }, jest.fn())).toThrow('no-verify');
  });
});

describe('mensagens e avisos de configuração', () => {
  it('apontam o trecho errado sem repetir credenciais', () => {
    expect(() => resolveTrustProxy('10.0.0.0/8, abc')).toThrow('"abc"');
    expect(() => resolveCorsOrigin('https://ok.gov.br, portal')).toThrow('"portal"');
    expect(() => resolveCorsOrigin('https://admin:senha@x.gov.br')).toThrow('(omitido)');
  });

  it('avisa em produção, sem impedir a inicialização; fora dela fica em silêncio', () => {
    expect(productionWarnings({ NODE_ENV: 'development' })).toEqual([]);
    expect(productionWarnings({ NODE_ENV: 'production' })).toHaveLength(2);
    expect(productionWarnings({ NODE_ENV: 'production', CORS_ORIGIN: 'http://a.gov.br', TRUST_PROXY: '1' })).toEqual([
      'CORS_ORIGIN tem origem sem HTTPS.',
    ]);
    expect(productionWarnings({ NODE_ENV: 'production', CORS_ORIGIN: 'https://a.gov.br', TRUST_PROXY: '1' })).toEqual([]);
  });
});
