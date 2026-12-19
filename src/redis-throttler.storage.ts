import { Injectable, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import Redis from 'ioredis';

interface RedisLike {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
  quit(): Promise<unknown>;
}

// Janela fixa atômica: INCR + PEXPIRE na primeira batida; devolve [acertos, ms restantes].
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); pttl = tonumber(ARGV[1]) end
return {hits, pttl}
`;

/**
 * Armazenamento das cotas no Redis: o limite passa a valer para o conjunto de réplicas, não por
 * instância (S-08). Se o Redis estiver indisponível, degrada para memória local sem derrubar a API.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallback = new ThrottlerStorageService();
  private client: RedisLike | null = null;
  private skipRedisUntil = 0;

  protected createClient(): RedisLike {
    const options = {
      maxRetriesPerRequest: 1,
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
    client.on('error', () => undefined); // erros tratados em increment()
    return client as unknown as RedisLike;
  }

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string) {
    // Circuit breaker: após uma falha, não tenta o Redis por 5 s (sem somar latência a cada requisição).
    if (Date.now() < this.skipRedisUntil) {
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
    try {
      this.client ??= this.createClient();
      const [hits, pttl] = (await this.client.eval(
        INCREMENT_SCRIPT,
        1,
        `throttle:${throttlerName}:${key}`,
        ttl,
      )) as [number, number];
      const timeToExpire = Math.max(1, Math.ceil(pttl / 1000));
      const isBlocked = hits > limit;
      return {
        totalHits: hits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire: isBlocked ? timeToExpire : 0,
      };
    } catch {
      this.skipRedisUntil = Date.now() + 5_000;
      this.logger.warn('Redis indisponível para rate limit; usando contagem em memória desta instância.');
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  async onModuleDestroy() {
    this.fallback.onApplicationShutdown();
    await this.client?.quit().catch(() => undefined);
  }
}

@Module({ providers: [RedisThrottlerStorage], exports: [RedisThrottlerStorage] })
export class ThrottlerRedisModule {}
