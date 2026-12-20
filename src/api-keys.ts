import { createHash, randomBytes } from 'crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ANONYMOUS_CLIENT, ApiClient, ApiProfile, KEY_PROFILES } from './api-profiles';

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

const CACHE_TTL_MS = 60_000;
const NEGATIVE_CACHE_TTL_MS = 30_000;
const CACHE_MAX_ENTRIES = 5_000;

/** Limita tentativas de autenticação inválidas por IP, protegendo o banco de enumeração de chaves. */
export class FailedAuthLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly maxFailures = 20, private readonly windowMs = 60_000) {}

  retryAfterSeconds(ip: string, now = Date.now()): number {
    const entry = this.failures.get(ip);
    if (!entry || entry.resetAt <= now || entry.count < this.maxFailures) return 0;
    return Math.ceil((entry.resetAt - now) / 1000);
  }

  register(ip: string, now = Date.now()): void {
    if (this.failures.size >= CACHE_MAX_ENTRIES) this.failures.clear();
    const entry = this.failures.get(ip);
    if (!entry || entry.resetAt <= now) {
      this.failures.set(ip, { count: 1, resetAt: now + this.windowMs });
    } else {
      entry.count += 1;
    }
  }
}

@Injectable()
export class ApiKeysService {
  private readonly cache = new Map<string, CacheEntry>();
  readonly failedAuth = new FailedAuthLimiter();

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Resolve o cliente da requisição. Sem cabeçalho: anônimo. Cabeçalho presente porém
   * malformado, desconhecido, expirado ou revogado: 401 (nunca cai silenciosamente para anônimo).
   */
  async authenticate(headers: Record<string, unknown>, ip: string): Promise<ApiClient> {
    const raw = headers[API_KEY_HEADER];
    if (raw === undefined) return ANONYMOUS_CLIENT;
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!KEY_PATTERN.test(key)) {
      this.failedAuth.register(ip);
      throw new UnauthorizedException('Chave de API inválida.');
    }
    const client = await this.lookup(hashApiKey(key));
    if (!client) {
      this.failedAuth.register(ip);
      throw new UnauthorizedException('Chave de API inválida, expirada ou revogada.');
    }
    return client;
  }

  private async lookup(hash: string, now = Date.now()): Promise<ApiClient | null> {
    const cached = this.cache.get(hash);
    if (cached && cached.cachedUntil > now) {
      return cached.expiresAt !== null && cached.expiresAt <= now ? null : cached.client;
    }
    const rows = (await this.dataSource.query(
      `SELECT id, label, profile, expires_at AS "expiresAt"
         FROM api_keys
        WHERE key_hash = $1 AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())`,
      [hash],
    )) as Array<{ id: string; label: string; profile: string; expiresAt: Date | null }>;
    const row = rows[0];
    const client: ApiClient | null =
      row && (KEY_PROFILES as readonly string[]).includes(row.profile)
        ? { id: row.id, label: row.label, profile: row.profile as ApiProfile }
        : null;
    if (this.cache.size >= CACHE_MAX_ENTRIES) this.cache.clear();
    this.cache.set(hash, {
      client,
      expiresAt: row?.expiresAt ? new Date(row.expiresAt).getTime() : null,
      cachedUntil: now + (client ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS),
    });
    return client;
  }
}
