import { Client } from 'pg';
import { generateApiKey, hashApiKey } from './api-keys';
import { KEY_PROFILES } from './api-profiles';

/** Administração de chaves: `npm run apikey -- create --label "Banco X" --profile instituicao_financeira --days 90` */
export interface CliArgs {
  command: string;
  options: Record<string, string>;
}

export function parseArgs(argv: string[]): CliArgs {
  const [command = '', ...rest] = argv;
  const options: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    const value = rest[i + 1];
    if (!name?.startsWith('--') || value === undefined) {
      throw new Error(`Argumento inválido: ${name ?? ''}`);
    }
    options[name.slice(2)] = value;
  }
  return { command, options };
}

export async function run(argv: string[], client: Pick<Client, 'query'>, log: (message: string) => void = console.log) {
  const { command, options } = parseArgs(argv);
  if (command === 'create') {
    const label = options.label?.trim();
    if (!label || label.length > 120) throw new Error('--label é obrigatório (até 120 caracteres).');
    const profile = options.profile;
    if (!(KEY_PROFILES as readonly string[]).includes(profile)) {
      throw new Error(`--profile deve ser um de: ${KEY_PROFILES.join(', ')}.`);
    }
    const days = Number(options.days ?? 365);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('--days deve ser inteiro entre 1 e 3650.');
    const key = generateApiKey();
    const result = await client.query(
      `INSERT INTO api_keys (key_hash, label, profile, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(days => $4)) RETURNING id, expires_at`,
      [hashApiKey(key), label, profile, days],
    );
    log(`id: ${result.rows[0].id}`);
    log(`expira em: ${new Date(result.rows[0].expires_at).toISOString()}`);
    log('Chave (exibida UMA única vez; guarde em local seguro):');
    log(key);
    return;
  }
  if (command === 'revoke') {
    if (!options.id) throw new Error('--id é obrigatório.');
    const result = await client.query(
      'UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
      [options.id],
    );
    log(result.rowCount ? 'Chave revogada (vale em até 60 s em cada instância).' : 'Nenhuma chave ativa com esse id.');
    return;
  }
  if (command === 'list') {
    const result = await client.query(
      `SELECT id, label, profile, created_at, expires_at, revoked_at
         FROM api_keys ORDER BY created_at DESC`,
    );
    for (const row of result.rows) {
      log(`${row.id}  ${row.profile}  ${row.label}  expira=${row.expires_at?.toISOString?.() ?? '-'}  revogada=${row.revoked_at ? 'sim' : 'não'}`);
    }
    return;
  }
  throw new Error('Uso: apikey <create|revoke|list> [--label X --profile P --days N | --id UUID]');
}

if (require.main === module) {
  const client = new Client(
    process.env.DATABASE_URL
      ? { connectionString: process.env.DATABASE_URL }
      : {
          host: process.env.DB_HOST || 'localhost',
          port: Number(process.env.DB_PORT) || 5432,
          user: process.env.DB_USER || 'inovacar',
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME || 'inovacar_db',
          ssl: process.env.DB_SSL === 'true'
            ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' }
            : false,
        },
  );
  client
    .connect()
    .then(() => run(process.argv.slice(2), client))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    })
    .finally(() => void client.end());
}
