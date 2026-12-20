import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';

const QUERY_CANCELED = '57014'; // PostgreSQL: query_canceled (statement_timeout)

/** Dados inválidos vindos do cliente: byte nulo em texto ou data impossível (ex.: cursor forjado). */
const INVALID_INPUT = ['22021', '22007', '22008'];

const isTimeout = (error: QueryFailedError): boolean => {
  const driverError = error.driverError as { code?: string; message?: string } | undefined;
  return driverError?.code === QUERY_CANCELED || /query read timeout/i.test(driverError?.message ?? '');
};

/** Converte consultas canceladas por timeout em 503 com Retry-After, sem vazar detalhes do banco. */
@Catch(QueryFailedError)
export class DatabaseTimeoutFilter implements ExceptionFilter {
  private readonly logger = new Logger(DatabaseTimeoutFilter.name);

  catch(exception: QueryFailedError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (INVALID_INPUT.includes((exception.driverError as { code?: string } | undefined)?.code ?? '')) {
      response.status(HttpStatus.BAD_REQUEST).json({ statusCode: HttpStatus.BAD_REQUEST, message: 'Parâmetro inválido.' });
      return;
    }
    if (!isTimeout(exception)) {
      this.logger.error('Falha de consulta ao banco.', exception.stack);
      response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        message: 'Internal server error',
      });
      return;
    }
    this.logger.warn('Consulta cancelada por statement_timeout.');
    response.setHeader('Retry-After', '5');
    response.status(HttpStatus.SERVICE_UNAVAILABLE).json({
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      message: 'A consulta excedeu o tempo máximo. Reduza a área ou aplique mais filtros e tente novamente.',
    });
  }
}
