import { createReadOnlyUser } from './db-app-user';

const env = { DB_USER: 'dono', APP_DB_USER: 'inovacar_api', APP_DB_PASSWORD: 'x'.repeat(24) };

const cliente = (role?: { privilegiado: boolean }, falhaEm?: string) => {
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    if (falhaEm && sql.startsWith(falhaEm)) throw new Error('falhou');
    if (sql.includes('current_user')) return { rows: [{ dono: 'dono', banco: 'inovacar_db' }] };
    if (sql.includes('pg_roles')) return { rows: role ? [role] : [] };
    if (sql.startsWith('SELECT format')) return { rows: [{ ddl: String(params?.[0]) }] };
    return { rows: [] };
  });
  return { query, sql: () => query.mock.calls.map((c) => c[0]) };
};

describe('usuário somente leitura (S-13)', () => {
  it('cria o papel, concede apenas SELECT e não registra a senha', async () => {
    const c = cliente();
    const log = jest.fn();
    await createReadOnlyUser(c as never, env, log);
    const sql = c.sql().join('\n');
    expect(sql).toContain('CREATE ROLE %I LOGIN PASSWORD %L');
    expect(sql).toContain('default_transaction_read_only = on');
    expect(sql).toContain('GRANT SELECT ON public.%I TO %I');
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)/);
    expect(sql).not.toContain(env.APP_DB_PASSWORD);
    expect(log.mock.calls.join()).not.toContain(env.APP_DB_PASSWORD);
  });

  it('atualiza a senha se o papel já existe sem privilégios', async () => {
    const c = cliente({ privilegiado: false });
    await createReadOnlyUser(c as never, env, jest.fn());
    expect(c.sql().join('\n')).toContain('ALTER ROLE %I LOGIN PASSWORD %L');
  });

  it.each([
    [{ ...env, APP_DB_USER: '' }],
    [{ ...env, APP_DB_USER: 'a"; DROP' }],
    [{ ...env, APP_DB_PASSWORD: 'curta' }],
    [{ ...env, APP_DB_USER: 'dono' }],
  ])('recusa configuração insegura', async (invalido) => {
    await expect(createReadOnlyUser(cliente() as never, invalido, jest.fn())).rejects.toThrow();
  });

  it('não rebaixa nem reutiliza um papel administrativo', async () => {
    await expect(createReadOnlyUser(cliente({ privilegiado: true }) as never, env, jest.fn()))
      .rejects.toThrow('privilégios administrativos');
  });

  it('desfaz a transação se uma concessão falhar', async () => {
    const c = cliente(undefined, 'GRANT');
    await expect(createReadOnlyUser(c as never, env, jest.fn())).rejects.toThrow('falhou');
    expect(c.sql()).toContain('ROLLBACK');
  });
});
