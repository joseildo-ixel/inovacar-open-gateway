import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

const migrationDirectory = path.resolve(process.cwd(), 'database', 'migrations');

export async function runMigrations(): Promise<void> {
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

  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', ['inovacar-schema-migrations']);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(255) PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    const migrations = (await readdir(migrationDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();

    for (const version of migrations) {
      const sql = await readFile(path.join(migrationDirectory, version), 'utf8');
      await client.query('BEGIN');
      try {
        const applied = await client.query(
          'SELECT 1 FROM schema_migrations WHERE version = $1',
          [version],
        );
        if (applied.rowCount === 0) {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }

    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['inovacar-schema-migrations']);
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  runMigrations().catch((error: unknown) => {
    console.error('Falha ao aplicar migrations do banco de dados.', error);
    process.exitCode = 1;
  });
}
