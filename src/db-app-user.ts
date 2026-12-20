import { Client } from 'pg';

/**
 * Cria (ou atualiza) o usuário de banco somente leitura usado pela API (S-13).
 * Executar com o usuário dono do esquema, depois das migrations:
 *   APP_DB_USER=inovacar_api APP_DB_PASSWORD=... npm run db:app-user
 * Migrations, seed e a CLI de chaves continuam usando o dono (DB_USER).
 */
const TABELAS_LEITURA = ['imoveis_car', 'api_keys', 'dicionario_dados'];

export async function createReadOnlyUser(
  client: Pick<Client, 'query'>,
  env: NodeJS.ProcessEnv = process.env,
  log: (message: string) => void = console.log,
): Promise<void> {
  const user = env.APP_DB_USER?.trim() ?? '';
  const password = env.APP_DB_PASSWORD ?? '';
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user)) {
    throw new Error('APP_DB_USER é obrigatório (letras minúsculas, números e _).');
  }
  if (password.length < 16) throw new Error('APP_DB_PASSWORD deve ter ao menos 16 caracteres.');

  const atual = await client.query('SELECT current_user AS dono, current_database() AS banco');
  const { dono, banco } = atual.rows[0] as { dono: string; banco: string };
  if (user === dono || user === env.DB_USER) {
    throw new Error('APP_DB_USER precisa ser diferente do usuário dono do banco.');
  }
  const existente = await client.query(
    'SELECT rolsuper OR rolcreaterole OR rolcreatedb AS privilegiado FROM pg_roles WHERE rolname = $1',
    [user],
  );
  if (existente.rows[0]?.privilegiado) {
    throw new Error('O usuário informado já existe com privilégios administrativos; escolha outro nome.');
  }

  // Identificadores e a senha são escapados pelo próprio PostgreSQL (format %I / %L).
  const executar = async (modelo: string, ...valores: string[]) => {
    const marcadores = valores.map((_, i) => `$${i + 2}::text`).join(', ');
    const sql = await client.query(`SELECT format($1, ${marcadores}) AS ddl`, [modelo, ...valores]);
    await client.query((sql.rows[0] as { ddl: string }).ddl);
  };

  await client.query('BEGIN');
  try {
    await executar(`${existente.rows.length ? 'ALTER' : 'CREATE'} ROLE %I LOGIN PASSWORD %L`, user, password);
    await executar('ALTER ROLE %I SET default_transaction_read_only = on', user);
    await executar('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', user);
    await executar('GRANT CONNECT ON DATABASE %I TO %I', banco, user);
    await executar('GRANT USAGE ON SCHEMA public TO %I', user);
    for (const tabela of TABELAS_LEITURA) {
      await executar('GRANT SELECT ON public.%I TO %I', tabela, user);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  log(`Usuário somente leitura "${user}" pronto (SELECT em ${TABELAS_LEITURA.join(', ')}).`);
}

if (require.main === module) {
  const client = new Client({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 5432,
    user: process.env.DB_USER || 'inovacar',
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME || 'inovacar_db',
    ssl: process.env.DB_SSL === 'true'
      ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' }
      : false,
  });
  client
    .connect()
    .then(() => createReadOnlyUser(client))
    .catch((error: unknown) => {
      // só a mensagem: o objeto de erro do pg pode carregar o SQL, que contém a senha
      console.error(error instanceof Error ? error.message : 'Falha ao criar o usuário.');
      process.exitCode = 1;
    })
    .finally(() => void client.end());
}
