import { Client } from 'pg';
import { runMigrations } from './run-migrations';

jest.mock('pg', () => ({ Client: jest.fn() }));

describe('database migration runner', () => {
  const originalEnvironment = {
    databaseUrl: process.env.DATABASE_URL,
    dbHost: process.env.DB_HOST,
    dbPort: process.env.DB_PORT,
    dbUser: process.env.DB_USER,
    dbPassword: process.env.DB_PASSWORD,
    dbName: process.env.DB_NAME,
    dbSsl: process.env.DB_SSL,
    dbSslRejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED,
  };
  let appliedVersions: Set<string>;
  let client: {
    connect: jest.Mock;
    end: jest.Mock;
    query: jest.Mock;
  };
  let executedMigrations: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.DATABASE_URL;
    delete process.env.DB_HOST; // o CI define DB_HOST no job; com DATABASE_URL seria ambíguo
    delete process.env.DB_SSL;
    appliedVersions = new Set<string>();
    executedMigrations = [];
    client = {
      connect: jest.fn().mockResolvedValue(undefined),
      end: jest.fn().mockResolvedValue(undefined),
      query: jest.fn(async (sql: string, parameters?: string[]) => {
        if (sql.includes('SELECT 1 FROM schema_migrations')) {
          return { rowCount: appliedVersions.has(parameters?.[0] ?? '') ? 1 : 0 };
        }
        if (sql.includes('INSERT INTO schema_migrations')) {
          appliedVersions.add(parameters?.[0] ?? '');
          return { rowCount: 1 };
        }
        if (sql.includes('CREATE EXTENSION IF NOT EXISTS postgis')) {
          executedMigrations.push(sql);
        }
        return { rowCount: 0 };
      }),
    };
    (Client as unknown as jest.Mock).mockImplementation(() => client);
  });

  afterEach(() => {
    const variables: Array<[string, string | undefined]> = [
      ['DATABASE_URL', originalEnvironment.databaseUrl],
      ['DB_HOST', originalEnvironment.dbHost],
      ['DB_PORT', originalEnvironment.dbPort],
      ['DB_USER', originalEnvironment.dbUser],
      ['DB_PASSWORD', originalEnvironment.dbPassword],
      ['DB_NAME', originalEnvironment.dbName],
      ['DB_SSL', originalEnvironment.dbSsl],
      ['DB_SSL_REJECT_UNAUTHORIZED', originalEnvironment.dbSslRejectUnauthorized],
    ];
    for (const [name, value] of variables) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('applies ordered pending SQL migrations transactionally and records each version', async () => {
    process.env.DB_HOST = 'db.test';
    process.env.DB_PORT = '5433';
    process.env.DB_USER = 'migration_user';
    process.env.DB_PASSWORD = 'migration_password';
    process.env.DB_NAME = 'migration_db';

    await runMigrations();

    expect(Client).toHaveBeenCalledWith({
      host: 'db.test',
      port: 5433,
      user: 'migration_user',
      password: 'migration_password',
      database: 'migration_db',
      ssl: false,
    });
    expect(client.query).toHaveBeenCalledWith('BEGIN');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.query).toHaveBeenCalledWith(
      'INSERT INTO schema_migrations (version) VALUES ($1)',
      ['001-initial-schema.sql'],
    );
    expect(executedMigrations).toHaveLength(1);
    expect(client.end).toHaveBeenCalledTimes(1);
  });

  it('uses DATABASE_URL and skips already-recorded migration files', async () => {
    process.env.DATABASE_URL = 'postgres://migration:test@db.test/migrations';
    process.env.DB_SSL = 'true';
    process.env.DB_SSL_REJECT_UNAUTHORIZED = 'false';
    appliedVersions.add('001-initial-schema.sql');

    await runMigrations();

    expect(Client).toHaveBeenCalledWith({ connectionString: process.env.DATABASE_URL });
    expect(executedMigrations).toHaveLength(0);
    expect(client.query).toHaveBeenCalledWith('COMMIT');
  });

  it('rolls back a failed migration and always closes the database connection', async () => {
    const migrationError = new Error('migration failed');
    client.query.mockImplementation(async (sql: string, parameters?: string[]) => {
      if (sql.includes('SELECT 1 FROM schema_migrations')) {
        return { rowCount: appliedVersions.has(parameters?.[0] ?? '') ? 1 : 0 };
      }
      if (sql.includes('CREATE EXTENSION IF NOT EXISTS postgis')) {
        throw migrationError;
      }
      return { rowCount: 0 };
    });

    await expect(runMigrations()).rejects.toBe(migrationError);

    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.end).toHaveBeenCalledTimes(1);
  });
});
