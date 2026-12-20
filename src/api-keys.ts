import { createHash, randomBytes } from 'crypto';
import { Injectable, Logger, Optional, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ANONYMOUS_CLIENT, ApiClient, ApiProfile, KEY_PROFILES } from './api-profiles';
import { hashIp } from './audit';
import { BoundedMap } from './bounded-map';
import { RedisThrottlerStorage } from './redis-throttler.storage';

export const API_KEY_HEADER = 'x-api-key';
const KEY_PATTERN = /^inv_[A-Za-z0-9_-]{43}$/;

/** Gera uma chave com 256 bits de entropia. Só o hash é persistido. */
export const generateApiKey = (): string => `inv_${randomBytes(32).toString('base64url')}`;

/** SHA-256 é suficiente: chaves aleatórias de 256 bits não sofrem ataque de dicionário. */
export const hashApiKey = (key: string): string => createHash('sha256').update(key).digest('hex');

interface CacheEntry {
  client: ApiClient | null;
  expiresAt: number | null;
  cachedUntil: number;
}

/** Janela máxima em que uma chave revogada ainda é aceita por uma instância. */
export const CACHE_TTL_MS = 5_000;
const NEGATIVE_CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 5_000;
const MAX_FAILURES = 20;
const FAILURE_WINDOW_MS = 60_000;

/** Limita tentativas de autenticação inválidas por IP, protegendo o banco de enumeração de chaves. */
export class FailedAuthLimiter {
  private readonly failures: BoundedMap<{ count: number; resetAt: number }>;

  constructor(
    private readonly maxFailures = MAX_FAILURES,
    private readonly windowMs = FAILURE_WINDOW_MS,
    maxEntries = CACHE_MAX_ENTRIES,
  ) {
    this.failures = new BoundedMap(
      maxEntries,
      (entry, now) => entry.resetAt <= now,
      (entry) => entry.count >= maxFailures,
    );
  }

  retryAfterSeconds(ip: string, now = Date.now()): number {
    const entry = this.failures.get(ip, now);
    if (!entry || entry.count < this.maxFailures) return 0;
    return Math.ceil((entry.resetAt - now) / 1000);
  }

  register(ip: string, now = Date.now()): void {
    const entry = this.failures.get(ip, now);
    if (!entry) {
      this.failures.set(ip, { count: 1, resetAt: now + this.windowMs }, now);
    } else {
      entry.count += 1;
    }
  }
}

/**
 * A mesma política (20 falhas em 60 s), com o contador no Redis para valer entre réplicas. A chave
 * guarda o HMAC do IP, não o IP. Sem Redis, cada instância conta em memória.
 */
export class SharedFailedAuthLimiter {
  private readonly local = new FailedAuthLimiter();

  constructor(private readonly store?: Pick<RedisThrottlerStorage, 'peek' | 'hit'>) {}

  async retryAfterSeconds(ip: string): Promise<number> {
    const shared = await this.store?.peek(this.key(ip));
    if (!shared) return this.local.retryAfterSeconds(ip);
    return shared.hits >= MAX_FAILURES ? Math.max(1, Math.ceil(shared.pttl / 1000)) : 0;
  }

  async register(ip: string): Promise<void> {
    if (!(await this.store?.hit(this.key(ip), FAILURE_WINDOW_MS))) this.local.register(ip);
  }

  private key(ip: string): string {
    return `authfail:${hashIp(ip)}`;
  }
}

@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  private readonly cache = new BoundedMap<CacheEntry>(
    CACHE_MAX_ENTRIES,
    (entry, now) => entry.cachedUntil <= now,
    (entry) => entry.client !== null,
  );
  readonly failedAuth: SharedFailedAuthLimiter;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() store?: RedisThrottlerStorage,
  ) {
    this.failedAuth = new SharedFailedAuthLimiter(store);
  }

  /**
   * Resolve o cliente da requisição. Sem cabeçalho: anônimo. Cabeçalho presente porém
   * malformado, desconhecido, expirado ou revogado: 401 (nunca cai silenciosamente para anônimo).
   * Banco indisponível para uma chave fora do cache: 503, sem conceder nenhum perfil.
   */
  async authenticate(headers: Record<string, unknown>, ip: string): Promise<ApiClient> {
    const raw = headers[API_KEY_HEADER];
    if (raw === undefined) return ANONYMOUS_CLIENT;
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!KEY_PATTERN.test(key)) {
      await this.failedAuth.register(ip);
      throw new UnauthorizedException('Chave de API inválida.');
    }
    const client = await this.lookup(hashApiKey(key));
    if (!client) {
      await this.failedAuth.register(ip);
      throw new UnauthorizedException('Chave de API inválida, expirada ou revogada.');
    }
    return client;
  }

  private async lookup(hash: string, now = Date.now()): Promise<ApiClient | null> {
    const cached = this.cache.get(hash, now);
    if (cached) {
      return cached.expiresAt !== null && cached.expiresAt <= now ? null : cached.client;
    }
    let rows: Array<{ id: string; label: string; profile: string; expiresAt: Date | null }>;
    try {
      rows = await this.dataSource.query(
        `SELECT id, label, profile, expires_at AS "expiresAt"
           FROM api_keys
          WHERE key_hash = $1 AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > now())`,
        [hash],
      );
    } catch (error) {
      // só o código: o erro do TypeORM carrega os parâmetros da consulta
      this.logger.error(`Falha ao validar chave de API (${(error as { code?: string }).code ?? 'sem código'}).`);
      throw new ServiceUnavailableException('Não foi possível validar a chave de API agora.');
    }
    const row = rows[0];
    const client: ApiClient | null =
      row && (KEY_PROFILES as readonly string[]).includes(row.profile)
        ? { id: row.id, label: row.label, profile: row.profile as ApiProfile }
        : null;
    this.cache.set(
      hash,
      {
        client,
        expiresAt: row?.expiresAt ? new Date(row.expiresAt).getTime() : null,
        cachedUntil: now + (client ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
      },
      now,
    );
    return client;
  }
}
