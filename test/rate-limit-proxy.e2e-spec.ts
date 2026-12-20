import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AddressInfo, connect, createServer, Server, Socket } from 'node:net';
import Redis from 'ioredis';
import request from 'supertest';
import { ApiKeyThrottlerGuard } from '../src/api-key-throttler.guard';
import { ApiKeysService } from '../src/api-keys';
import { generalLimit } from '../src/api-profiles';
import { ImoveisController } from '../src/imoveis.controller';
import { ImoveisService } from '../src/imoveis.service';
import { configureApp } from '../src/main';
import { RedisThrottlerStorage, ThrottlerRedisModule } from '../src/redis-throttler.storage';

const describeRealRedis = process.env.RUN_REAL_E2E === 'true' ? describe : describe.skip;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const REDIS_HOST = process.env.REDIS_HOST || 'localhost';
const REDIS_PORT = Number(process.env.REDIS_PORT) || 6379;

/** Faixas publicadas em https://www.cloudflare.com/ips (conferidas em 2026-12-20). */
const CLOUDFLARE = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32',
];
const TRUSTED_LIST = ['loopback', 'linklocal', 'uniquelocal', ...CLOUDFLARE].join(', ');

const EDGES = ['172.68.10.1', '172.68.20.2', '162.158.30.3'];
/** Ordem das bordas que reproduz, número a número, as medições de produção. */
const OBSERVED_ORDER = [0, 1, 2, 0, 0, 2];
const CLIENT = '198.51.100.23';

/**
 * Cadeias simuladas. O socket do teste (loopback) faz o papel do balanceador que entrega a conexão.
 * Duas entradas: cliente, borda. Três entradas: cliente, borda, proxy interno.
 */
const twoEntries = (i: number, client = CLIENT) => `${client}, ${EDGES[OBSERVED_ORDER[i]]}`;
const threeEntries = (i: number, client = CLIENT) => `${client}, ${EDGES[0]}, 10.20.0.${OBSERVED_ORDER[i] + 1}`;

const apps: NestExpressApplication[] = [];

async function createApp(trustProxy: string): Promise<NestExpressApplication> {
  process.env.TRUST_PROXY = trustProxy;
  const moduleRef = await Test.createTestingModule({
    imports: [
      ThrottlerModule.forRootAsync({
        imports: [ThrottlerRedisModule],
        inject: [RedisThrottlerStorage],
        useFactory: (storage: RedisThrottlerStorage) => ({
          throttlers: [{ ttl: 60_000, limit: generalLimit }],
          storage,
        }),
      }),
    ],
    controllers: [ImoveisController],
    providers: [
      { provide: ImoveisService, useValue: { obterHealth: () => Promise.resolve({ status: 'ok' }) } },
      { provide: ApiKeysService, useValue: { authenticate: () => Promise.resolve({ id: null, profile: 'anonimo' }) } },
      { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  apps.push(app);
  await sleep(100); // conexão com o Redis, como no intervalo entre o boot e a primeira requisição
  return app;
}

const health = (app: NestExpressApplication, forwarded: string) =>
  request(app.getHttpServer()).get('/api/v1/health').set('X-Forwarded-For', forwarded);

async function remaining(app: NestExpressApplication, chain: (i: number) => string): Promise<number[]> {
  const values: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const response = await health(app, chain(i)).expect(200);
    values.push(Number(response.headers['x-ratelimit-remaining']));
  }
  return values;
}

describeRealRedis('Cotas atrás de proxies simulados (Redis real)', () => {
  const original = { TRUST_PROXY: process.env.TRUST_PROXY, AUDIT_IP_SALT: process.env.AUDIT_IP_SALT };
  const admin = new Redis({ host: REDIS_HOST, port: REDIS_PORT, lazyConnect: true });
  const flush = async () => {
    const keys = await admin.keys('throttle:*');
    if (keys.length) await admin.del(...keys);
  };

  beforeAll(async () => {
    process.env.AUDIT_IP_SALT = 'sal-de-teste';
    await admin.connect();
  });
  beforeEach(flush);
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });
  afterAll(async () => {
    await flush();
    await admin.quit();
    for (const [name, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('reproduz a produção: TRUST_PROXY=1 com a borda alternando cria três contadores', async () => {
    const app = await createApp('1');
    expect(await remaining(app, twoEntries)).toEqual([59, 59, 59, 58, 57, 58]);
    expect(await admin.keys('throttle:*')).toHaveLength(3);
  });

  it('com um salto a menos, visitantes diferentes dividem a mesma cota', async () => {
    const app = await createApp('1');
    await health(app, `198.51.100.1, ${EDGES[0]}`).expect('X-RateLimit-Remaining', '59');
    await health(app, `198.51.100.2, ${EDGES[0]}`).expect('X-RateLimit-Remaining', '58');
  });

  it.each([
    ['2', 'duas entradas', twoEntries],
    ['3', 'três entradas', threeEntries],
    [TRUSTED_LIST, 'duas entradas', twoEntries],
    [TRUSTED_LIST, 'três entradas', threeEntries],
  ])('TRUST_PROXY=%.20s com %s: contagem estável e visitantes separados', async (trust, _name, chain) => {
    const app = await createApp(trust);
    expect(await remaining(app, chain)).toEqual([59, 58, 57, 56, 55, 54]);
    await health(app, chain(0, '198.51.100.99')).expect('X-RateLimit-Remaining', '59');
    // um X-Forwarded-For forjado fica à esquerda do endereço real e não abre cota nova
    await health(app, `203.0.113.7, ${chain(1)}`).expect('X-RateLimit-Remaining', '53');
  });

  it('TRUST_PROXY=2 ainda oscila se a cadeia tiver três entradas', async () => {
    const app = await createApp('2');
    await health(app, threeEntries(0)).expect('X-RateLimit-Remaining', '59');
    await health(app, threeEntries(0, '198.51.100.99')).expect('X-RateLimit-Remaining', '58');
  });

  it('um salto a mais que o real deixa o cliente forjar a identidade', async () => {
    const app = await createApp('3');
    await health(app, `203.0.113.1, ${twoEntries(0)}`).expect('X-RateLimit-Remaining', '59');
    await health(app, `203.0.113.2, ${twoEntries(0)}`).expect('X-RateLimit-Remaining', '59');
  });

  it('duas instâncias somam na mesma cota e devolvem 429 com Retry-After', async () => {
    const [a, b] = [await createApp('2'), await createApp('2')];
    const responses = await Promise.all(
      Array.from({ length: 70 }, (_, i) => health(i % 2 ? a : b, twoEntries(0))),
    );
    const allowed = responses.filter((r) => r.status === 200);
    const blocked = responses.filter((r) => r.status === 429);
    expect(allowed).toHaveLength(60);
    expect(blocked).toHaveLength(10);
    // cada incremento atômico devolve uma posição diferente
    const positions = allowed.map((r) => Number(r.headers['x-ratelimit-remaining'])).sort((x, y) => x - y);
    expect(positions).toEqual(Array.from({ length: 60 }, (_, i) => i));
    for (const response of allowed) expect(response.headers['x-ratelimit-limit']).toBe('60');
    for (const response of blocked) expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
  });
});

/** Proxy TCP até o Redis real: pode atrasar cada resposta, cair e voltar. */
class RedisProxy {
  private server!: Server;
  private readonly sockets = new Set<Socket>();
  port = 0;
  delayMs = 0;

  async start(): Promise<void> {
    this.server = createServer((client) => {
      this.sockets.add(client);
      const upstream = connect(REDIS_PORT, REDIS_HOST);
      this.sockets.add(client).add(upstream);
      client.on('error', () => client.destroy()).on('close', () => upstream.destroy());
      upstream.on('error', () => upstream.destroy()).on('close', () => client.destroy());
      client.pipe(upstream);
      upstream.on('data', (data) => {
        setTimeout(() => {
          if (!client.destroyed) client.write(data);
        }, this.delayMs);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await closed;
  }
}

describeRealRedis('Armazenamento das cotas: janela, queda e reconexão (Redis real)', () => {
  const originalUrl = process.env.REDIS_URL;
  const proxy = new RedisProxy();
  const admin = new Redis({ host: REDIS_HOST, port: REDIS_PORT, lazyConnect: true });
  const storages: RedisThrottlerStorage[] = [];
  const createStorage = async (startupMs: number) => {
    const storage = new RedisThrottlerStorage();
    storages.push(storage);
    (storage as { onModuleInit?: () => void }).onModuleInit?.();
    await sleep(startupMs);
    return storage;
  };
  const hit = async (storage: RedisThrottlerStorage, key: string, ttl = 60_000) =>
    (await storage.increment(key, ttl, 60, 0, 'default')).totalHits;

  beforeAll(async () => {
    await admin.connect();
    await proxy.start();
    process.env.REDIS_URL = `redis://127.0.0.1:${proxy.port}`;
  });
  beforeEach(async () => {
    proxy.delayMs = 0;
    const keys = await admin.keys('throttle:*');
    if (keys.length) await admin.del(...keys);
  });
  afterEach(async () => {
    await Promise.all(storages.splice(0).map((storage) => storage.onModuleDestroy()));
  });
  afterAll(async () => {
    await proxy.stop();
    await admin.quit();
    if (originalUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalUrl;
  });

  it('a primeira requisição já conta no Redis com 150 ms de latência por resposta', async () => {
    proxy.delayMs = 150; // abaixo do commandTimeout de 250 ms, mas não somada ao aperto de mão
    const [a, b] = [await createStorage(800), await createStorage(800)];
    expect(await hit(a, 'partida')).toBe(1);
    expect(await hit(b, 'partida')).toBe(2);
  });

  it('a janela é fixa e a cota renova ao expirar', async () => {
    const storage = await createStorage(100);
    expect(await hit(storage, 'janela', 500)).toBe(1);
    await sleep(200);
    expect(await hit(storage, 'janela', 500)).toBe(2);
    expect(await admin.pttl('throttle:default:janela')).toBeLessThanOrEqual(300);
    await sleep(450);
    expect(await hit(storage, 'janela', 500)).toBe(1);
  });

  it('Redis fora conta em memória; ao voltar, retoma o contador compartilhado', async () => {
    const storage = await createStorage(100);
    expect([await hit(storage, 'queda'), await hit(storage, 'queda')]).toEqual([1, 2]);

    await proxy.stop();
    await sleep(100);
    expect([await hit(storage, 'queda'), await hit(storage, 'queda')]).toEqual([1, 2]);

    await proxy.start();
    await sleep(5_500); // fim do circuit breaker e da reconexão
    expect(await hit(storage, 'queda')).toBe(3);
  }, 20_000);
});
