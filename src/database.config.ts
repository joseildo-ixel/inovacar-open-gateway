import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { Imovel } from './imovel.entity';

const positiveInt = (raw: string | undefined, fallback: number): number => {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** Tempo máximo de uma consulta no PostgreSQL (ms). Protege o pool contra consultas lentas (S-06). */
export const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;

/**
 * TLS com o banco. Valores não reconhecidos impedem a inicialização (senão "require" ou "1"
 * desligariam o TLS em silêncio). Em produção o certificado é sempre verificado; para uma
 * autoridade própria, informe o arquivo em NODE_EXTRA_CA_CERTS.
 */
export function databaseSsl(env: NodeJS.ProcessEnv): false | { rejectUnauthorized: boolean } {
  const flag = (name: string, fallback: boolean): boolean => {
    const value = env[name]?.trim().toLowerCase();
    if (!value) return fallback;
    if (value !== 'true' && value !== 'false') throw new Error(`${name} inválido: use true ou false.`);
    return value === 'true';
  };
  if (!flag('DB_SSL', false)) return false;
  const rejectUnauthorized = flag('DB_SSL_REJECT_UNAUTHORIZED', true);
  if (!rejectUnauthorized && env.NODE_ENV === 'production') {
    throw new Error(
      'DB_SSL_REJECT_UNAUTHORIZED=false não é permitido em produção. Remova a variável; para autoridade própria, use NODE_EXTRA_CA_CERTS.',
    );
  }
  return { rejectUnauthorized };
}

export function buildDatabaseOptions(env: NodeJS.ProcessEnv = process.env): TypeOrmModuleOptions {
  const statementTimeout = positiveInt(env.DB_STATEMENT_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS);
  return {
    type: 'postgres',
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT) || 5432,
    username: env.DB_USER || 'inovacar',
    password: env.DB_PASSWORD,
    database: env.DB_NAME || 'inovacar_db',
    ssl: databaseSsl(env),
    entities: [Imovel],
    synchronize: env.DB_SYNCHRONIZE === 'true',
    extra: {
      // Cancelamento no servidor (statement_timeout) e no cliente (query_timeout, com folga).
      statement_timeout: statementTimeout,
      query_timeout: statementTimeout + 2_000,
      idle_in_transaction_session_timeout: 30_000,
      connectionTimeoutMillis: positiveInt(env.DB_CONNECTION_TIMEOUT_MS, 5_000),
      max: positiveInt(env.DB_POOL_MAX, 10),
    },
  };
}
