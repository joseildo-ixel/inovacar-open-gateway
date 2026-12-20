import { createHash, randomBytes } from 'crypto';
import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ANONYMOUS_CLIENT, ApiClient, ApiProfile, KEY_PROFILES } from './api-profiles';
import { hashIp } from './audit';
import { BoundedMap } from './bounded-map';
import { isDatabaseUnavailable } from './db-errors';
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

  /** Ocupa uma vaga de falha, se houver. Síncrono, portanto atômico nesta instância. */
  reserve(ip: string, now = Date.now()): number {
    const retryAfter = this.retryAfterSeconds(ip, now);
    if (retryAfter === 0) this.register(ip, now);
    return retryAfter;
  }

  /** Devolve a vaga de uma tentativa que não falhou. */
  release(ip: string, now = Date.now()): void {
    const entry = this.failures.get(ip, now);
    if (entry && entry.count > 0) entry.count -= 1;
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

export interface FailureSlot {
  /** 0 = vaga obtida; senão, segundos até poder tentar de novo */
  retryAfter: number;
  /** chamar quando a tentativa não for uma falha */
  release: () => Promise<void>;
}

/**
 * A mesma política (20 falhas em 60 s), com o contador no Redis para valer entre réplicas. A chave
 * guarda o HMAC do IP, não o IP. A vaga é ocupada ANTES de consultar o banco, para que rajadas
 * simultâneas não ultrapassem o limite. Sem Redis, cada instância conta em memória.
 */
export class SharedFailedAuthLimiter {
  private readonly local = new FailedAuthLimiter();

  constructor(private readonly store?: Pick<RedisThrottlerStorage, 'reserve' | 'release'>) {}

  async reserve(ip: string): Promise<FailureSlot> {
    const key = `authfail:${hashIp(ip)}`;
    const store = this.store;
    const shared = await store?.reserve(key, FAILURE_WINDOW_MS, MAX_FAILURES);
    if (store && shared) {
      const full = shared.hits > MAX_FAILURES;
      return {
        retryAfter: full ? Math.max(1, Math.ceil(shared.pttl / 1000)) : 0,
        release: () => (full ? Promise.resolve() : store.release(key)),
      };
    }
    const retryAfter = this.local.reserve(ip);
    return {
      retryAfter,
      release: () => {
        if (retryAfter === 0) this.local.release(ip);
        return Promise.resolve();
      },
    };
  }
}

export class TooManyFailuresException extends HttpException {
  constructor(readonly retryAfter: number) {
    super('Muitas tentativas com chave de API inválida.', HttpStatus.TOO_MANY_REQUESTS);
  }
}

type Verification = { client: ApiClient | null } | { retryAfter: number };

const REJECTED = 'Chave de API inválida, expirada ou revogada.';

@Injectable()
export class ApiKeysService {
  private readonly logger = new Logger(ApiKeysService.name);
  private readonly cache = new BoundedMap<CacheEntry>(
    CACHE_MAX_ENTRIES,
    (entry, now) => entry.cachedUntil <= now,
    (entry) => entry.client !== null,
  );
  /** Uma verificação por chave e origem em andamento: rajadas da mesma chave consultam o banco uma vez. */
  private readonly inFlight = new Map<string, Promise<Verification>>();
  readonly failedAuth: SharedFailedAuthLimiter;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() store?: RedisThrottlerStorage,
  ) {
    this.failedAuth = new SharedFailedAuthLimiter(store);
  }

  /**
   * Resolve o cliente da requisição. Sem cabeçalho: anônimo. Cabeçalho presente porém
   * malformado, desconhecido, expirado ou revogado: 401 (nunca cai silenciosamente para anônimo);
   * depois de 20 falhas na janela, 429. Banco indisponível para uma chave fora do cache: 503.
   */
  async authenticate(headers: Record<string, unknown>, ip: string): Promise<ApiClient> {
    const raw = headers[API_KEY_HEADER];
    if (raw === undefined) return ANONYMOUS_CLIENT;
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!KEY_PATTERN.test(key)) return this.reject(ip, 'Chave de API inválida.');

    const hash = hashApiKey(key);
    const now = Date.now();
    const cached = this.cache.get(hash, now);
    if (cached) {
      const valid = cached.client && (cached.expiresAt === null || cached.expiresAt > now);
      return valid ? (cached.client as ApiClient) : this.reject(ip, REJECTED);
    }

    const flightKey = `${hash}|${ip}`;
    let flight = this.inFlight.get(flightKey);
    const leader = !flight;
    if (!flight) {
      flight = this.verify(hash, ip).finally(() => this.inFlight.delete(flightKey));
      this.inFlight.set(flightKey, flight);
    }
    const result = await flight;
    if ('retryAfter' in result) throw new TooManyFailuresException(result.retryAfter);
    if (result.client) return result.client;
    if (leader) throw new UnauthorizedException(REJECTED); // a vaga da verificação já conta a falha
    return this.reject(ip, REJECTED);
  }

  private async reject(ip: string, message: string): Promise<never> {
    const { retryAfter } = await this.failedAuth.reserve(ip);
    if (retryAfter > 0) throw new TooManyFailuresException(retryAfter);
    throw new UnauthorizedException(message);
  }

  private async verify(hash: string, ip: string): Promise<Verification> {
    const slot = await this.failedAuth.reserve(ip);
    if (slot.retryAfter > 0) return { retryAfter: slot.retryAfter };
    let client: ApiClient | null;
    try {
      client = await this.lookup(hash);
    } catch (error) {
      await slot.release(); // falha do banco não é tentativa inválida
      throw error;
    }
    if (client) await slot.release();
    return { client };
  }

  private async lookup(hash: string, now = Date.now()): Promise<ApiClient | null> {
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
      if (!isDatabaseUnavailable(error)) throw error;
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
