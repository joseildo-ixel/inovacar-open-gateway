import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AddressInfo, connect, createServer, Server, Socket } from 'node:net';
import request from 'supertest';
import { App } from 'supertest/types';
import { generateApiKey } from '../src/api-keys';
import { RedisCacheService } from '../src/redis.service';
import type * as AppModuleExports from '../src/app.module';
import type * as MainExports from '../src/main';

const describeRealE2e = process.env.RUN_REAL_E2E === 'true' ? describe : describe.skip;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const UNAVAILABLE = 'O serviço está temporariamente indisponível. Tente novamente em alguns instantes.';

/** Repassa conexões ao PostgreSQL real; cut() o torna inacessível para a API, restore() o devolve. */
class DatabaseProxy {
  private server!: Server;
  private readonly sockets = new Set<Socket>();
  port = 0;

  get open(): number {
    return this.sockets.size;
  }

  constructor(private readonly host: string, private readonly target: number) {}

  async restore(): Promise<void> {
    this.server = createServer((client) => {
      const upstream = connect(this.target, this.host);
      for (const socket of [client, upstream]) {
        this.sockets.add(socket);
        socket.on('error', () => socket.destroy()).on('close', () => this.sockets.delete(socket));
      }
      client.pipe(upstream).pipe(client);
      client.on('close', () => upstream.destroy());
    });
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async cut(): Promise<void> {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    await closed;
  }
}

describeRealE2e('PostgreSQL indisponível e recuperação (serviços reais)', () => {
  const original = { DB_HOST: process.env.DB_HOST, DB_PORT: process.env.DB_PORT };
  const proxy = new DatabaseProxy(process.env.DB_HOST || 'localhost', Number(process.env.DB_PORT) || 5432);
  let app: INestApplication<App>;
  let redis: RedisCacheService;
  const get = (path: string) => request(app.getHttpServer()).get(path);

  beforeAll(async () => {
    await proxy.restore();
    // 'localhost' para o certificado TLS de teste continuar valendo através do proxy
    process.env.DB_HOST = 'localhost';
    process.env.DB_PORT = String(proxy.port);
    // importado só agora: a configuração do banco é lida na carga do módulo
    // require tipado: o import() dinâmico relativo exigiria extensão de arquivo sob module=nodenext
    const { AppModule } = require('../src/app.module') as typeof AppModuleExports;
    const { configureApp } = require('../src/main') as typeof MainExports;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(nest);
    await nest.init();
    app = nest as unknown as INestApplication<App>;
    redis = nest.get(RedisCacheService);
    for (let attempt = 0; attempt < 20 && !(await redis.ping()); attempt += 1) await sleep(100);
    for (const prefix of ['throttle:', 'authfail:', 'imoveis:', 'imovel:']) await redis.invalidateByPrefix(prefix);
  }, 30_000);

  afterAll(async () => {
    await redis.invalidateByPrefix('throttle:');
    await app.close();
    await proxy.cut();
    Object.assign(process.env, original);
  });

  it('503 padronizado sem cache, cache e status seguem, e tudo volta sozinho', async () => {
    // termo único por execução: estas duas consultas certamente não estão em cache
    const semCache = `busca=sem-cache-${Date.now()}`;
    const cached = await get('/api/v1/imoveis?limit=2').expect(200);

    expect(proxy.open).toBeGreaterThan(0); // a API está mesmo falando com o banco pelo proxy
    await proxy.cut();
    await sleep(2500); // expira o cache curto da sondagem de prontidão

    const fromCache = await get('/api/v1/imoveis?limit=2').expect(200);
    expect(fromCache.headers['x-cache']).toBe('HIT');
    expect(fromCache.body.data).toEqual(cached.body.data);

    for (const path of [`/api/v1/imoveis?${semCache}`, `/api/v1/imoveis/export?format=csv&${semCache}`]) {
      const response = await get(path).expect(503);
      expect(response.headers['retry-after']).toBe('5');
      expect(response.body).toEqual({ statusCode: 503, error: 'Service Unavailable', message: UNAVAILABLE });
    }
    const withKey = await get('/api/v1/imoveis?limit=2').set('X-API-Key', generateApiKey()).expect(503);
    expect(withKey.headers['retry-after']).toBe('5');
    await get('/api/v1/imoveis?limit=abc').expect(400);
    const status = await get('/api/v1/health/status').expect(200);
    expect(status.body).toMatchObject({ status: 'degraded', database: 'down', redis: 'up' });
    await get('/api/v1/health/live').expect(200);
    await get('/api/v1/health/ready').expect(503);

    await proxy.restore();
    await sleep(2500);
    await get(`/api/v1/imoveis?${semCache}`).expect(200);
    await get('/api/v1/health/ready').expect(200);
  }, 60_000);
});
