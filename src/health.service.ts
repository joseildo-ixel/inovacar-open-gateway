import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Imovel } from './imovel.entity';
import { RedisCacheService } from './redis.service';

export const DATABASE_PROBE_TIMEOUT_MS = 2_000;
export const REDIS_PROBE_TIMEOUT_MS = 500;
/** Sondagens dentro desta janela reaproveitam o mesmo resultado. */
export const READINESS_CACHE_MS = 1_000;

export interface Readiness {
  status: 'ready' | 'not_ready';
  checks: { database: 'up' | 'down'; redis: 'up' | 'degraded' };
}

const within = (probe: Promise<boolean>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    void probe
      .then(resolve, () => resolve(false))
      .finally(() => clearTimeout(timer));
  });

/**
 * Prontidão para o monitoramento. Só o PostgreSQL é essencial: sem Redis a API atende direto pelo
 * banco e conta as cotas em memória. Não importa quantas sondagens cheguem, há no máximo uma
 * consulta de saúde pendente no banco, para que um banco travado não esgote o pool.
 */
@Injectable()
export class HealthService {
  private databaseProbe: Promise<boolean> | null = null;
  private last: { at: number; result: Promise<Readiness> } | null = null;

  constructor(
    @InjectRepository(Imovel) private readonly repository: Repository<Imovel>,
    private readonly redis: RedisCacheService,
  ) {}

  readiness(): Promise<Readiness> {
    if (!this.last || Date.now() - this.last.at >= READINESS_CACHE_MS) {
      this.last = { at: Date.now(), result: this.check() };
    }
    return this.last.result;
  }

  /** Situação mostrada pelo portal: reaproveita a sondagem com timeout e cache curto da prontidão. */
  async status() {
    const { checks } = await this.readiness();
    return {
      status: checks.database === 'up' && checks.redis === 'up' ? 'ok' : 'degraded',
      ...checks,
      cacheStats: this.redis.getStats(),
    };
  }

  private async check(): Promise<Readiness> {
    const [database, redis] = await Promise.all([
      within(this.probeDatabase(), DATABASE_PROBE_TIMEOUT_MS),
      within(this.redis.ping(), REDIS_PROBE_TIMEOUT_MS),
    ]);
    return {
      status: database ? 'ready' : 'not_ready',
      checks: { database: database ? 'up' : 'down', redis: redis ? 'up' : 'degraded' },
    };
  }

  private probeDatabase(): Promise<boolean> {
    // Lê no máximo uma linha da tabela principal: confirma conexão, esquema e permissão.
    this.databaseProbe ??= this.repository
      .query('SELECT 1 FROM imoveis_car LIMIT 1')
      .then(() => true, () => false)
      .finally(() => {
        this.databaseProbe = null;
      });
    return this.databaseProbe;
  }
}
