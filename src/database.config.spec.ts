import { ArgumentsHost, BadRequestException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { buildDatabaseOptions, DEFAULT_STATEMENT_TIMEOUT_MS } from './database.config';
import { DatabaseTimeoutFilter } from './db-timeout.filter';

describe('configuração do banco (S-06)', () => {
  it('aplica statement_timeout, query_timeout e limites de pool por padrão', () => {
    const options = buildDatabaseOptions({}) as { extra: Record<string, number>; ssl: unknown; synchronize: boolean };

    expect(options.extra.statement_timeout).toBe(DEFAULT_STATEMENT_TIMEOUT_MS);
    expect(options.extra.query_timeout).toBe(DEFAULT_STATEMENT_TIMEOUT_MS + 2_000);
    expect(options.extra.connectionTimeoutMillis).toBe(5_000);
    expect(options.extra.max).toBe(10);
    expect(options.ssl).toBe(false);
    expect(options.synchronize).toBe(false);
  });

  it('permite configurar o timeout e ignora valores inválidos', () => {
    expect(
      (buildDatabaseOptions({ DB_STATEMENT_TIMEOUT_MS: '3000' }) as { extra: Record<string, number> }).extra,
    ).toMatchObject({ statement_timeout: 3000, query_timeout: 5000 });
    for (const invalid of ['0', '-5', 'abc', '1.5', '']) {
      expect(
        (buildDatabaseOptions({ DB_STATEMENT_TIMEOUT_MS: invalid }) as { extra: Record<string, number> }).extra
          .statement_timeout,
      ).toBe(DEFAULT_STATEMENT_TIMEOUT_MS);
    }
  });

  it('mantém SSL verificado por padrão e permite relaxar explicitamente', () => {
    expect(buildDatabaseOptions({ DB_SSL: 'true' })).toMatchObject({ ssl: { rejectUnauthorized: true } });
    expect(
      buildDatabaseOptions({ DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' }),
    ).toMatchObject({ ssl: { rejectUnauthorized: false } });
  });
});

describe('DatabaseTimeoutFilter (S-06)', () => {
  const buildResponse = () => {
    const response = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
    const host = { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost;
    return { response, host };
  };

  it('responde 503 com Retry-After quando o PostgreSQL cancela a consulta (57014)', () => {
    const { response, host } = buildResponse();
    const error = new QueryFailedError('SELECT 1', [], Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }));

    new DatabaseTimeoutFilter().catch(error, host);

    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '5');
    expect(response.status).toHaveBeenCalledWith(503);
    expect(JSON.stringify(response.json.mock.calls[0][0])).not.toContain('SELECT 1');
  });

  it('trata o timeout do cliente pg (query_timeout) como 503', () => {
    const { response, host } = buildResponse();
    new DatabaseTimeoutFilter().catch(new QueryFailedError('x', [], new Error('Query read timeout')), host);
    expect(response.status).toHaveBeenCalledWith(503);
  });

  it('outros erros de banco viram 500 genérico, sem vazar a consulta SQL', () => {
    const { response, host } = buildResponse();
    const error = new QueryFailedError('SELECT segredo FROM tabela', [], Object.assign(new Error('relation "x" does not exist'), { code: '42P01' }));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    new DatabaseTimeoutFilter().catch(error, host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.setHeader).not.toHaveBeenCalled();
    expect(JSON.stringify(response.json.mock.calls[0][0])).not.toContain('segredo');
  });

  it('não é registrado para HttpException (400/404 continuam intactos)', () => {
    const catches = Reflect.getMetadata('__filterCatchExceptions__', DatabaseTimeoutFilter) as unknown[];
    expect(catches).toEqual([QueryFailedError]);
    expect(new BadRequestException()).not.toBeInstanceOf(QueryFailedError);
  });
});
