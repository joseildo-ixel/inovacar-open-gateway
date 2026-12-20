import { Controller, Get, INestApplication, Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import Redis from 'ioredis';
import request from 'supertest';
import { QueryFailedError } from 'typeorm';
import { DataSource } from 'typeorm';
import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';
import { ApiKeysService, CACHE_TTL_MS, FailedAuthLimiter, generateApiKey, hashApiKey, SharedFailedAuthLimiter } from './api-keys';
import { ApiProfile, ExportQuota, generalLimit, QUOTAS } from './api-profiles';
import { auditEvent, hashIp } from './audit';
import { BoundedMap } from './bounded-map';
import { clientNetwork } from './client-ip';
import { resolveCorsOrigin } from './cors';
import { DatabaseTimeoutFilter } from './db-timeout.filter';
import { adminClientConfig } from './db-client-config';
import { configureApp } from './main';
import { MemoryWindows, RedisThrottlerStorage } from './redis-throttler.storage';
import { RedisCacheService } from './redis.service';
import { resolveTrustProxy } from './trust-proxy';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn() }));

const row = (id: string, profile: ApiProfile, expiresAt: Date | null = null) => [{ id, label: id, profile, expiresAt }];

describe('memória limitada', () => {
  const map = () =>
    new BoundedMap<{ until: number; blocked?: boolean }>(3, (v, now) => v.until <= now, (v) => !!v.blocked);

  it('cheio, descarta uma entrada por vez, preservando as protegidas e as usadas há pouco', () => {
    const m = map();
    m.set('bloqueado', { until: 100, blocked: true }, 0);
    m.set('a', { until: 100 }, 0);
    m.set('b', { until: 100 }, 0);
    m.get('a', 1);
    m.set('c', { until: 100 }, 1);
    expect(m.size).toBe(3);
    expect(m.get('b', 1)).toBeUndefined();
    expect(m.get('bloqueado', 1)).toBeDefined();
    expect(m.get('a', 1)).toBeDefined();
  });

  it('descarta as vencidas antes de sacrificar entradas vivas', () => {
    const m = map();
    m.set('vencida', { until: 5 }, 0);
    m.set('a', { until: 100 }, 0);
    m.set('b', { until: 100 }, 0);
    m.set('c', { until: 100 }, 10);
    expect(['a', 'b', 'c'].every((k) => m.get(k, 10))).toBe(true);
  });

  it('nunca cresce além do máximo, mesmo com tudo protegido', () => {
    const windows = new MemoryWindows(5);
    for (let i = 0; i < 50; i += 1) {
      windows.increment(`ip${i}`, 1000, 0, 1000, 0);
    }
    expect(windows.size).toBe(5);
  });

  it('encher o limitador de falhas não libera um IP já bloqueado', () => {
    const limiter = new FailedAuthLimiter(2, 1000, 10);
    limiter.register('alvo', 0);
    limiter.register('alvo', 0);
    for (let i = 0; i < 100; i += 1) limiter.register(`outro${i}`, 0);
    expect(limiter.retryAfterSeconds('alvo', 1)).toBe(1);
  });

  it('contador local: bloqueio dura blockDuration e depois zera', () => {
    const windows = new MemoryWindows();
    expect(windows.increment('k', 1000, 1, 5000, 0)).toEqual({ hits: 1, pttl: 1000 });
    expect(windows.increment('k', 1000, 1, 5000, 10)).toEqual({ hits: 2, pttl: 5000 });
    expect(windows.increment('k', 1000, 1, 5000, 3000)).toEqual({ hits: 3, pttl: 2010 });
    expect(windows.increment('k', 1000, 1, 5000, 5010)).toEqual({ hits: 1, pttl: 1000 });
  });
});

describe('identidade do cliente e TRUST_PROXY', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:aaaa::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    [undefined, '0.0.0.0'],
  ])('%s vira %s', (ip, expected) => expect(clientNetwork(ip)).toBe(expected));

  it('auditoria usa a mesma identidade das cotas', () => {
    expect(hashIp('2001:db8::1')).toBe(hashIp('2001:db8::2'));
    expect(hashIp('::ffff:10.1.1.1')).toBe(hashIp('10.1.1.1'));
    expect(hashIp('10.1.1.1')).not.toBe(hashIp('10.1.1.2'));
  });

  it.each(['yes', '1.5', '-1', '11', '999', '1,2', '10.0.0.0/0', '::/0', '10.0.0.0/33', '10.0.0.0/8,', 'loopback;x', '10.0.0.0/8/1', '300.1.1.1'])(
    'recusa TRUST_PROXY=%s',
    (value) => expect(() => resolveTrustProxy(value)).toThrow('TRUST_PROXY'),
  );

  it.each(['10.0.0.0/8', 'uniquelocal', '192.168.0.1, fd00::/8, ::1', 'linklocal,loopback'])('aceita %s', (value) =>
    expect(resolveTrustProxy(value)).toBe(value),
  );
});

@Controller('t')
class QuotaController {
  @Get('consulta-a') a() { return {}; }
  @Get('consulta-b') b() { return {}; }
  @Get('export') @ExportQuota() e() { return {}; }
  @Get('geojson') @ExportQuota() g() { return {}; }
  @Get('csv') @ExportQuota() c() { return {}; }
}

describe('cotas reais de cada perfil', () => {
  let app: INestApplication;
  const keys = {
    pesquisador: generateApiKey(),
    instituicao_financeira: generateApiKey(),
    administrador: generateApiKey(),
  };
  const byHash = new Map(Object.entries(keys).map(([profile, key]) => [hashApiKey(key), row(profile, profile as ApiProfile)]));
  const query = jest.fn((_sql: string, [hash]: string[]) => Promise.resolve(byHash.get(hash) ?? []));

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: generalLimit }])],
      controllers: [QuotaController],
      providers: [ApiKeysService, { provide: DataSource, useValue: { query } }, { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.listen(0);
  });
  afterEach(() => app.close());

  const get = (path: string, key?: string) => {
    const req = request(app.getHttpServer()).get(`/t/${path}`);
    return key ? req.set('X-API-Key', key) : req;
  };

  it('mantém as cotas publicadas', () => {
    expect(QUOTAS).toEqual({
      anonimo: { geral: 60, exportacao: 10 },
      pesquisador: { geral: 300, exportacao: 30 },
      instituicao_financeira: { geral: 1200, exportacao: 60 },
      administrador: { geral: 600, exportacao: 60 },
    });
  });

  it.each(['anonimo', 'pesquisador', 'instituicao_financeira', 'administrador'] as const)(
    '%s: os três caminhos de exportação dividem uma cota; consultas têm a sua',
    async (profile) => {
      const key = profile === 'anonimo' ? undefined : keys[profile];
      const limit = QUOTAS[profile].exportacao;
      const routes = ['export', 'geojson', 'csv'];
      for (let i = 0; i < limit; i += 1) await get(routes[i % 3], key).expect(200);
      for (const route of routes) {
        const blocked = await get(route, key).expect(429);
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      }
      const consulta = await get('consulta-a', key).expect(200);
      expect(consulta.headers['x-ratelimit-limit']).toBe(String(QUOTAS[profile].geral));
      // as exportações não descontam da cota de consultas, e as consultas somam entre rotas
      expect(consulta.headers['x-ratelimit-remaining']).toBe(String(QUOTAS[profile].geral - 1));
      const outra = await get('consulta-b', key).expect(200);
      expect(outra.headers['x-ratelimit-remaining']).toBe(String(QUOTAS[profile].geral - 2));
    },
  );
});

describe('revogação, expiração e banco indisponível', () => {
  const key = generateApiKey();
  const query = jest.fn();
  const service = () => new ApiKeysService({ query } as never);
  const headers = { 'x-api-key': key };

  beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    query.mockReset();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('chave revogada deixa de valer em no máximo 5 s', async () => {
    const api = service();
    query.mockResolvedValueOnce(row('k', 'pesquisador')).mockResolvedValue([]);
    await expect(api.authenticate(headers, '1.1.1.1')).resolves.toMatchObject({ id: 'k' });
    jest.advanceTimersByTime(CACHE_TTL_MS - 1);
    await expect(api.authenticate(headers, '1.1.1.1')).resolves.toMatchObject({ id: 'k' });
    jest.advanceTimersByTime(1);
    await expect(api.authenticate(headers, '1.1.1.1')).rejects.toMatchObject({ status: 401 });
    expect(CACHE_TTL_MS).toBeLessThanOrEqual(5_000);
  });

  it('expiração vale mesmo com a chave no cache', async () => {
    const api = service();
    query.mockResolvedValue(row('k', 'pesquisador', new Date(1_000_000 + 2_000)));
    await api.authenticate(headers, '1.1.1.1');
    jest.advanceTimersByTime(2_000);
    await expect(api.authenticate(headers, '1.1.1.1')).rejects.toMatchObject({ status: 401 });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('banco fora: 503 sem perfil, e o log não traz chave nem hash', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    query.mockRejectedValue(Object.assign(new Error(`falha ${hashApiKey(key)}`), { code: 'ECONNREFUSED' }));
    await expect(service().authenticate(headers, '1.1.1.1')).rejects.toMatchObject({ status: 503 });
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain('ECONNREFUSED');
    expect(logged).not.toContain(hashApiKey(key));
    expect(logged).not.toContain(key);
  });
});

describe('falhas de autenticação compartilhadas entre réplicas', () => {
  const sharedStore = () => {
    const counters = new Map<string, number>();
    return {
      counters,
      reserve: jest.fn((k: string, _window: number, max: number) => {
        const current = counters.get(k) ?? 0;
        if (current >= max) return Promise.resolve({ hits: current + 1, pttl: 30_000 });
        counters.set(k, current + 1);
        return Promise.resolve({ hits: current + 1, pttl: 30_000 });
      }),
      release: jest.fn((k: string) => {
        counters.set(k, (counters.get(k) ?? 1) - 1);
        return Promise.resolve();
      }),
    };
  };

  it('20 falhas somadas em duas réplicas bloqueiam nas duas, sem IP na chave', async () => {
    const store = sharedStore();
    const [a, b] = [new SharedFailedAuthLimiter(store), new SharedFailedAuthLimiter(store)];
    for (let i = 0; i < 20; i += 1) await (i % 2 ? a : b).reserve('203.0.113.9');
    await expect(a.reserve('203.0.113.9')).resolves.toMatchObject({ retryAfter: 30 });
    await expect(b.reserve('203.0.113.9')).resolves.toMatchObject({ retryAfter: 30 });
    await expect(b.reserve('203.0.113.10')).resolves.toMatchObject({ retryAfter: 0 });
    expect([...store.counters.keys()].join()).not.toContain('203.0.113.9');
  });

  it('sem Redis, conta localmente e devolve a vaga de quem não falhou', async () => {
    const limiter = new SharedFailedAuthLimiter({ reserve: () => Promise.resolve(null), release: () => Promise.resolve() });
    for (let i = 0; i < 50; i += 1) await (await limiter.reserve('1.2.3.4')).release();
    for (let i = 0; i < 20; i += 1) await limiter.reserve('1.2.3.4');
    expect((await limiter.reserve('1.2.3.4')).retryAfter).toBeGreaterThan(0);
  });

  it('o bloqueio não atinge quem, no mesmo IP, acessa sem chave', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }])],
      controllers: [QuotaController],
      providers: [
        ApiKeysService,
        { provide: DataSource, useValue: { query: jest.fn().mockResolvedValue([]) } },
        { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const call = () => request(app.getHttpServer()).get('/t/consulta-a');
    for (let i = 0; i < 20; i += 1) await call().set('X-API-Key', generateApiKey()).expect(401);
    await call().set('X-API-Key', generateApiKey()).expect(429);
    await call().expect(200);
    expect(JSON.stringify(log.mock.calls)).toContain('AUTH_FALHA');
    expect(JSON.stringify(log.mock.calls)).not.toContain('inv_');
    jest.restoreAllMocks();
    await app.close();
  });
});

describe('Redis: desconexão, respostas inválidas e recuperação', () => {
  const clientWith = (status: string, evalMock: jest.Mock) =>
    ({ status, eval: evalMock, on: jest.fn(), quit: jest.fn().mockResolvedValue('OK'), disconnect: jest.fn() });

  beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('não enfileira comandos sem conexão e volta ao Redis quando ele retorna', async () => {
    const client = clientWith('reconnecting', jest.fn().mockResolvedValue([7, 1000]));
    jest.mocked(Redis).mockImplementation(() => client as never);
    const storage = new RedisThrottlerStorage();
    await expect(storage.increment('k', 1000, 5, 1000, 'default')).resolves.toMatchObject({ totalHits: 1 });
    expect(client.eval).not.toHaveBeenCalled();
    client.status = 'ready';
    jest.advanceTimersByTime(5_000);
    await expect(storage.increment('k', 1000, 5, 1000, 'default')).resolves.toMatchObject({ totalHits: 7 });
    await storage.onModuleDestroy();
    expect(client.quit).toHaveBeenCalled();
  });

  it.each([null, 'OK', [], ['1', '2']])('resposta inválida %p cai para a memória', async (reply) => {
    jest.mocked(Redis).mockImplementation(() => clientWith('ready', jest.fn().mockResolvedValue(reply)) as never);
    const storage = new RedisThrottlerStorage();
    await expect(storage.increment('k', 1000, 5, 1000, 'default')).resolves.toMatchObject({ totalHits: 1, isBlocked: false });
    await expect(storage.reserve('k', 1000, 5)).resolves.toBeNull();
  });

  it('o cache nunca desiste de reconectar, com recuo limitado', () => {
    const client = clientWith('reconnecting', jest.fn());
    jest.mocked(Redis).mockReset().mockImplementation(() => client as never);
    const cache = new RedisCacheService();
    cache.onModuleInit();
    const [options] = jest.mocked(Redis).mock.calls[0] as unknown as [{ retryStrategy: (n: number) => number | null }];
    for (const attempt of [1, 3, 100, 10_000]) {
      const delay = options.retryStrategy(attempt);
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(10_250);
    }
    return cache.onModuleDestroy().then(() => expect(client.disconnect).toHaveBeenCalled());
  });
});

describe('CORS, CSP e entradas inválidas', () => {
  it('resolve origem padrão, curinga e listas', () => {
    expect(resolveCorsOrigin(undefined)).toBe('http://localhost:3000');
    expect(resolveCorsOrigin('*')).toBe('*');
    expect(resolveCorsOrigin('https://a.gov.br/')).toBe('https://a.gov.br');
    expect(resolveCorsOrigin('https://a.gov.br, http://localhost:5173')).toEqual(['https://a.gov.br', 'http://localhost:5173']);
  });

  it.each(['true', 'a.gov.br', 'https://a.gov.br/portal', 'ftp://a', 'null', 'https://*.gov.br/x', 'https://a.gov.br,*'])(
    'recusa CORS_ORIGIN=%s',
    (value) => expect(() => resolveCorsOrigin(value)).toThrow('CORS_ORIGIN'),
  );

  it('preflight libera X-API-Key só para leitura; fontes restritas; inline apenas no Swagger', async () => {
    const previous = process.env.CORS_ORIGIN;
    process.env.CORS_ORIGIN = 'https://portal.example';
    const moduleRef = await Test.createTestingModule({ controllers: [QuotaController] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.init();
    try {
      const preflight = await request(app.getHttpServer())
        .options('/t/consulta-a')
        .set('Origin', 'https://portal.example')
        .set('Access-Control-Request-Method', 'GET')
        .set('Access-Control-Request-Headers', 'X-API-Key')
        .expect(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('https://portal.example');
      expect(preflight.headers['access-control-allow-headers']).toContain('X-API-Key');
      expect(preflight.headers['access-control-allow-methods']).toBe('GET,HEAD,OPTIONS');
      const csp = async (path: string) =>
        (await request(app.getHttpServer()).get(path)).headers['content-security-policy'];
      const portal = await csp('/t/consulta-a');
      for (const directive of [
        "default-src 'self'", "script-src 'self'", "script-src-attr 'none'", "object-src 'none'",
        "frame-ancestors 'self'", "base-uri 'self'", "form-action 'self'", "font-src 'self' data:", 'upgrade-insecure-requests',
      ]) {
        expect(portal).toContain(directive);
      }
      expect(await csp('/api/docs')).toContain("'unsafe-inline'");
      expect(await csp('/api/docs/')).toContain("'unsafe-inline'");
      expect(await csp('/api/docsqualquer')).not.toContain("'unsafe-inline'");
    } finally {
      await app.close();
      if (previous === undefined) delete process.env.CORS_ORIGIN;
      else process.env.CORS_ORIGIN = previous;
    }
  });

  it.each(['22021', '22007', '22008'])('erro de dado %s vira 400 sem detalhes', (code) => {
    const json = jest.fn();
    const response = { status: jest.fn(() => ({ json })) };
    new DatabaseTimeoutFilter().catch(
      new QueryFailedError('SELECT segredo', [], Object.assign(new Error('x'), { code })),
      { switchToHttp: () => ({ getResponse: () => response }) } as never,
    );
    expect(response.status).toHaveBeenCalledWith(400);
    expect(JSON.stringify(json.mock.calls)).not.toContain('segredo');
  });
});

describe('proteção dos logs de auditoria', () => {
  it('omite chave, e-mail, CPF, CNPJ e telefone digitados em filtros, sem estragar o código CAR', () => {
    const log = jest.fn();
    const code = 'PE-2610004-0421D88039B34EC39046266F49BF6C97';
    const key = generateApiKey();
    auditEvent({ log } as never, 'EXPORT_AUDIT', { ip: '10.0.0.1', path: '/x' }, {
      filtros: {
        busca: `${key} maria@exemplo.org 123.456.789-09 12.345.678/0001-95 (81) 99999-1234`,
        cod_imovel: code,
        municipio: 'x'.repeat(500),
      },
    });
    const line = log.mock.calls[0][0] as string;
    for (const secret of [key, 'maria@', '123.456', '12.345.678', '99999-1234', '10.0.0.1']) expect(line).not.toContain(secret);
    expect(line).toContain(code);
    expect(line).not.toContain('x'.repeat(121));
  });
});

describe('scripts administrativos', () => {
  it('recusa DATABASE_URL junto com DB_HOST e não imprime a senha', () => {
    const log = jest.fn();
    expect(() => adminClientConfig({ DATABASE_URL: 'postgres://u:s@h/db', DB_HOST: 'localhost' }, log)).toThrow('ambígua');
    adminClientConfig({ DATABASE_URL: 'postgres://dono:segredo@remoto.example:5432/db' }, log);
    adminClientConfig({ DB_HOST: 'localhost', DB_PASSWORD: 'segredo' }, log);
    expect(JSON.stringify(log.mock.calls)).toContain('remoto.example:5432/db');
    expect(JSON.stringify(log.mock.calls)).not.toContain('segredo');
  });
});
