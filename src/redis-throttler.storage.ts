import { Global, Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import Redis from 'ioredis';
import { BoundedMap } from './bounded-map';

interface RedisLike {
  status?: string;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  quit(): Promise<unknown>;
  disconnect?(): void;
}

export interface CounterState {
  hits: number;
  /** ms até o contador zerar */
  pttl: number;
}

// Janela fixa atômica: INCR + PEXPIRE na primeira batida. Ao ultrapassar o limite (ARGV[2]), a
// chave passa a viver por blockDuration (ARGV[3]): o bloqueio dura isso e depois zera.
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if hits == tonumber(ARGV[2]) + 1 and tonumber(ARGV[3]) > 0 then redis.call('PEXPIRE', KEYS[1], ARGV[3]) end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); pttl = tonumber(ARGV[1]) end
return {hits, pttl}
`;

// Vaga atômica em um contador com teto (ARGV[2]): conta e devolve a nova posição; cheio, devolve
// teto+1 sem contar. Usado para falhas de autenticação, reservadas antes de consultar o banco.
const RESERVE_SCRIPT = `
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n >= tonumber(ARGV[2]) then return {n + 1, redis.call('PTTL', KEYS[1])} end
n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {n, redis.call('PTTL', KEYS[1])}
`;

const RELEASE_SCRIPT = `
local n = tonumber(redis.call('GET', KEYS[1]) or '0')
if n > 0 then n = redis.call('DECR', KEYS[1]) end
if n == 0 then redis.call('DEL', KEYS[1]) end
return {n, redis.call('PTTL', KEYS[1])}
`;

/** Teto de contadores locais usados quando o Redis está fora. */
const MAX_LOCAL_COUNTERS = 10_000;

/** Contadores locais com a mesma semântica do script acima. */
export class MemoryWindows {
  private readonly windows: BoundedMap<{ hits: number; expiresAt: number; blocked: boolean }>;

  constructor(maxEntries = MAX_LOCAL_COUNTERS) {
    this.windows = new BoundedMap(
      maxEntries,
      (window, now) => window.expiresAt <= now,
      (window) => window.blocked,
    );
  }

  get size(): number {
    return this.windows.size;
  }

  increment(key: string, ttl: number, limit: number, blockDuration: number, now = Date.now()): CounterState {
    let window = this.windows.get(key, now);
    if (!window) {
      window = { hits: 0, expiresAt: now + ttl, blocked: false };
      this.windows.set(key, window, now);
    }
    window.hits += 1;
    if (window.hits === limit + 1 && blockDuration > 0) window.expiresAt = now + blockDuration;
    window.blocked = window.hits > limit;
    return { hits: window.hits, pttl: window.expiresAt - now };
  }

  clear(): void {
    this.windows.clear();
  }
}

/**
 * Armazenamento das cotas no Redis: o limite passa a valer para o conjunto de réplicas, não por
 * instância (S-08). Se o Redis estiver indisponível, degrada para memória local sem derrubar a API.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallback = new MemoryWindows();
  private client: RedisLike | null = null;
  private skipRedisUntil = 0;

  /**
   * Conecta já na inicialização: criado só na primeira requisição, o cliente ainda estaria no aperto
   * de mão quando o commandTimeout vencesse, e a cota começaria em memória para depois mudar ao Redis.
   */
  onModuleInit(): void {
    try {
      this.client ??= this.createClient();
    } catch {
      this.logger.warn('Não foi possível criar o cliente Redis do rate limit; nova tentativa na primeira requisição.');
    }
  }

  protected createClient(): RedisLike {
    const options = {
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 250, // limita a espera por comando; evita latência alta se o Redis cair
      retryStrategy: (times: number) => Math.min(times * 500, 5_000),
    };
    const client = process.env.REDIS_URL
      ? new Redis(process.env.REDIS_URL, options)
      : new Redis({
          ...options,
          host: process.env.REDIS_HOST || 'localhost',
          port: Number(process.env.REDIS_PORT) || 6379,
        });
    client.on('error', () => undefined); // erros tratados em run()
    return client as unknown as RedisLike;
  }

  /** Executa um script que devolve [acertos, ms restantes]; null se o Redis não puder responder. */
  private async run(script: string, key: string, ...args: number[]): Promise<CounterState | null> {
    // Circuit breaker: após uma falha, não tenta o Redis por 5 s (sem somar latência a cada requisição).
    if (Date.now() < this.skipRedisUntil) return null;
    try {
      this.client ??= this.createClient();
      // Sem conexão não enfileira comandos: a fila cresceria enquanto o Redis estivesse fora.
      if (['reconnecting', 'close', 'end'].includes(this.client.status ?? '')) {
        throw new Error('Redis desconectado');
      }
      const reply = await this.client.eval(script, 1, key, ...args);
      const [hits, pttl] = Array.isArray(reply) ? (reply as unknown[]) : [];
      if (typeof hits !== 'number' || typeof pttl !== 'number') throw new Error('Resposta inválida do Redis');
      return { hits, pttl };
    } catch {
      this.skipRedisUntil = Date.now() + 5_000;
      this.logger.warn('Redis indisponível para rate limit; usando contagem em memória desta instância.');
      return null;
    }
  }

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string) {
    const redisKey = `throttle:${throttlerName}:${key}`;
    const { hits, pttl } =
      (await this.run(INCREMENT_SCRIPT, redisKey, ttl, limit, blockDuration)) ??
      this.fallback.increment(redisKey, ttl, limit, blockDuration);
    const timeToExpire = Math.max(1, Math.ceil(pttl / 1000));
    const isBlocked = hits > limit;
    return {
      totalHits: hits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire: isBlocked ? timeToExpire : 0,
    };
  }

  /** Ocupa uma vaga (hits <= max) ou informa que não há (hits > max). null = Redis indisponível. */
  reserve(key: string, windowMs: number, max: number): Promise<CounterState | null> {
    return this.run(RESERVE_SCRIPT, key, windowMs, max);
  }

  /** Devolve uma vaga que não virou falha. */
  async release(key: string): Promise<void> {
    await this.run(RELEASE_SCRIPT, key);
  }

  async onModuleDestroy() {
    this.fallback.clear();
    const client = this.client;
    if (!client) return;
    if (client.status && client.status !== 'ready') client.disconnect?.();
    else await client.quit().catch(() => client.disconnect?.());
  }
}

// global: o ApiKeysService usa o mesmo cliente para contar falhas de autenticação
@Global()
@Module({ providers: [RedisThrottlerStorage], exports: [RedisThrottlerStorage] })
export class ThrottlerRedisModule {}
