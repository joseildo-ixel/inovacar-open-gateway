import type { ClientConfig } from 'pg';
import { databaseSsl } from './database.config';

/**
 * Conexão dos scripts administrativos (migrations, usuário de leitura e chaves). Recusa
 * DATABASE_URL junto com DB_HOST: uma variável esquecida no terminal poderia mandar o comando
 * para outro banco (ex.: produção). Informa o alvo, sem usuário nem senha.
 */
export function adminClientConfig(
  env: NodeJS.ProcessEnv = process.env,
  log: (message: string) => void = console.log,
): ClientConfig {
  if (env.DATABASE_URL) {
    if (env.DB_HOST) {
      throw new Error('Configuração ambígua: defina DATABASE_URL ou DB_HOST/DB_*, não os dois.');
    }
    if (/[?&]sslmode=no-verify/i.test(env.DATABASE_URL)) {
      throw new Error('DATABASE_URL com sslmode=no-verify não é aceito: o certificado do banco precisa ser verificado.');
    }
    log(`Banco de destino: ${describeUrl(env.DATABASE_URL)}`);
    // sslmode da URL tem precedência; sem ele, DB_SSL vale também aqui
    return { connectionString: env.DATABASE_URL, ...(env.DB_SSL ? { ssl: databaseSsl(env) } : {}) };
  }
  const config = {
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT) || 5432,
    user: env.DB_USER || 'inovacar',
    password: env.DB_PASSWORD,
    database: env.DB_NAME || 'inovacar_db',
    ssl: databaseSsl(env),
  };
  log(`Banco de destino: ${config.host}:${config.port}/${config.database}`);
  return config;
}

const describeUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname}`;
  } catch {
    return 'definido por DATABASE_URL';
  }
};
