import { Logger } from '@nestjs/common';
import { RedisThrottlerStorage } from './redis-throttler.storage';

/** Redis falso mínimo: contador compartilhado entre "instâncias" que usem o mesmo objeto. */
const criarRedisFalso = () => {
  const contadores = new Map<string, number>();
  return {
    contadores,
    eval: jest.fn((_script: string, _n: number, key: string, ttl: number) => {
      const hits = (contadores.get(key) ?? 0) + 1;
      contadores.set(key, hits);
      return Promise.resolve([hits, ttl]);
    }),
    quit: jest.fn().mockResolvedValue('OK'),
  };
};

class StorageComClienteFalso extends RedisThrottlerStorage {
  constructor(private readonly falso: ReturnType<typeof criarRedisFalso>) {
    super();
  }

  protected createClient() {
    return this.falso;
  }
}

describe('RedisThrottlerStorage (S-08)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('conta acertos e bloqueia ao passar do limite, informando o tempo restante', async () => {
    const storage = new StorageComClienteFalso(criarRedisFalso());
    const resultados = [];
    for (let i = 0; i < 4; i += 1) resultados.push(await storage.increment('ip:1', 60_000, 3, 0, 'default'));

    expect(resultados.map((r) => r.totalHits)).toEqual([1, 2, 3, 4]);
    expect(resultados.map((r) => r.isBlocked)).toEqual([false, false, false, true]);
    expect(resultados[3].timeToExpire).toBe(60);
    expect(resultados[3].timeToBlockExpire).toBe(60);
    expect(resultados[0].timeToBlockExpire).toBe(0);
    await storage.onModuleDestroy();
  });

  it('duas instâncias da API compartilham a mesma cota (não é mais por réplica)', async () => {
    const redis = criarRedisFalso();
    const replicaA = new StorageComClienteFalso(redis);
    const replicaB = new StorageComClienteFalso(redis);

    await replicaA.increment('ip:9', 60_000, 2, 0, 'default');
    await replicaB.increment('ip:9', 60_000, 2, 0, 'default');
    const terceira = await replicaA.increment('ip:9', 60_000, 2, 0, 'default');

    expect(terceira.isBlocked).toBe(true);
    await replicaA.onModuleDestroy();
    await replicaB.onModuleDestroy();
  });

  it('separa as cotas por nome do limitador e por chave', async () => {
    const redis = criarRedisFalso();
    const storage = new StorageComClienteFalso(redis);
    await storage.increment('k', 1000, 1, 0, 'default');
    await storage.increment('k', 1000, 1, 0, 'outro');
    await storage.increment('k2', 1000, 1, 0, 'default');
    expect([...redis.contadores.keys()].sort()).toEqual([
      'throttle:default:k',
      'throttle:default:k2',
      'throttle:outro:k',
    ]);
    await storage.onModuleDestroy();
  });

  it('se o Redis falhar, continua limitando em memória local em vez de derrubar a API', async () => {
    const redis = criarRedisFalso();
    redis.eval.mockRejectedValue(new Error('connection is closed'));
    const aviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const storage = new StorageComClienteFalso(redis);

    const a = await storage.increment('ip:2', 60_000, 1, 0, 'default');
    const b = await storage.increment('ip:2', 60_000, 1, 0, 'default');

    expect(a.isBlocked).toBe(false);
    expect(b.isBlocked).toBe(true);
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining('em memória'));
    // circuit breaker: a segunda chamada nem tentou o Redis
    expect(redis.eval).toHaveBeenCalledTimes(1);
    await storage.onModuleDestroy();
  });

  it('cria o cliente na inicialização e o reaproveita na primeira requisição', async () => {
    const redis = criarRedisFalso();
    const storage = new StorageComClienteFalso(redis);
    const criar = jest.spyOn(storage as unknown as { createClient(): unknown }, 'createClient');

    storage.onModuleInit();
    expect(criar).toHaveBeenCalledTimes(1);
    await storage.increment('k', 1000, 1, 0, 'default');
    expect(criar).toHaveBeenCalledTimes(1);
    await storage.onModuleDestroy();
  });

  it('configuração de Redis inválida não derruba a inicialização', async () => {
    const storage = new StorageComClienteFalso(criarRedisFalso());
    jest.spyOn(storage as unknown as { createClient(): unknown }, 'createClient').mockImplementation(() => {
      throw new Error('URL inválida');
    });
    const aviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    expect(() => storage.onModuleInit()).not.toThrow();
    expect((await storage.increment('k', 1000, 1, 0, 'default')).totalHits).toBe(1);
    expect(aviso).toHaveBeenCalled();
    await storage.onModuleDestroy();
  });
});
