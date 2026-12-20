import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { catchError, Observable, throwError } from 'rxjs';
import { QueryFailedError } from 'typeorm';
import { isDatabaseUnavailable, SERVICE_UNAVAILABLE_MESSAGE } from './db-errors';

/**
 * Banco fora do ar vira 503 com Retry-After. Consulta lenta continua com o DatabaseTimeoutFilter;
 * erros de SQL ou de programação continuam 500. Não repete a consulta: quem decide é o cliente.
 */
@Injectable()
export class DatabaseUnavailableInterceptor implements NestInterceptor {
  private readonly logger = new Logger(DatabaseUnavailableInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        const slowQuery = error instanceof QueryFailedError && /query read timeout/i.test(error.message);
        if (error instanceof HttpException || slowQuery || !isDatabaseUnavailable(error)) {
          return throwError(() => error);
        }
        // só o código: a mensagem do driver traz host e porta
        this.logger.warn(`Banco de dados indisponível (${(error as { code?: string }).code ?? 'sem código'}).`);
        context.switchToHttp().getResponse<{ setHeader(n: string, v: string): void }>().setHeader('Retry-After', '5');
        return throwError(() => new ServiceUnavailableException(SERVICE_UNAVAILABLE_MESSAGE));
      }),
    );
  }
}
