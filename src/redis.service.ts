import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

@Injectable()
export class RedisCacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheService.name);
  private client: Redis | null = null;
  private connected = false;
  private hits = 0;
  private misses = 0;
  private errors = 0;

  onModuleInit() {
    try {
      const options = {
        maxRetriesPerRequest: 1,
        commandTimeout: 500, // Redis travado não pode pendurar as consultas: cai para o PostgreSQL
        retryStrategy: (times: number) => (times > 2 ? null : 500),
      };
      this.client = process.env.REDIS_URL
        ? new Redis(process.env.REDIS_URL, options)
        : new Redis({
            ...options,
            host: process.env.REDIS_HOST || 'localhost',
            port: Number(process.env.REDIS_PORT) || 6379,
          });

      this.client.on('connect', () => {
        this.connected = true;
        this.logger.log('Cache Redis conectado para consultas de alta escala.');
      });

      this.client.on('error', () => {
        this.connected = false;
        this.errors += 1;
      });
    } catch {
      this.logger.warn('Redis indisponível; operando diretamente via PostgreSQL.');
    }
  }

  async get<T>(key: string): Promise<T | null> {
    if (!this.client || !this.connected) {
      this.misses += 1;
      return null;
    }
    try {
      const data = await this.client.get(key);
      if (!data) {
        this.misses += 1;
        return null;
      }
      this.hits += 1;
      return JSON.parse(data) as T;
    } catch {
      this.errors += 1;
      this.misses += 1;
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds = 300): Promise<void> {
    if (!this.client || !this.connected) return;
    try {
      await this.client.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch {
      this.errors += 1;
    }
  }

  async invalidateByPrefix(prefix: string): Promise<void> {
    if (!this.client || !this.connected) return;
    try {
      let cursor = '0';
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await this.client.unlink(...keys);
        }
      } while (cursor !== '0');
    } catch {
      this.errors += 1;
      this.logger.warn(`Não foi possível invalidar chaves Redis com o prefixo ${prefix}.`);
    }
  }

  async ping(): Promise<boolean> {
    if (!this.client || !this.connected) return false;
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      this.errors += 1;
      return false;
    }
  }

  getStats(): { hits: number; misses: number; errors: number } {
    return { hits: this.hits, misses: this.misses, errors: this.errors };
  }

  async onModuleDestroy() {
    if (this.client) {
      await this.client.quit();
    }
  }
}