import { createHash } from 'crypto';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, tap } from 'rxjs';

/** Respostas públicas e idempotentes: navegadores, CDN e proxies podem reutilizá-las (S-09). */
export const CACHE_CONTROL_PUBLIC = 'public, max-age=60, stale-while-revalidate=300';
export const CACHE_CONTROL_NO_STORE = 'no-store';

// Campos que mudam a cada resposta sem que o dado mude (tempo de resposta, origem do cache).
const VOLATILE_FIELDS = /"(?:responseTimeMs|sourceCache)":(?:"[^"]*"|\d+),?/g;

/**
 * ETag estável: ignora campos voláteis, para que a mesma consulta devolva o mesmo validador
 * (e `If-None-Match` resulte em 304, poupando banda) mesmo vinda do Redis ou do PostGIS.
 */
export function stableEtag(body: string | Buffer): string {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : body;
  const normalized = text.replace(VOLATILE_FIELDS, '').replace(/,\}/g, '}');
  return `W/"${createHash('sha1').update(normalized).digest('base64url')}"`;
}

const CACHE_CONTROL_KEY = 'inovacar:cache-control';

/** Define o Cache-Control de uma rota; aplicado apenas em respostas bem-sucedidas. */
export const CacheControl = (value: string) => SetMetadata(CACHE_CONTROL_KEY, value);

@Injectable()
export class CacheControlInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const value = this.reflector.get<string | undefined>(CACHE_CONTROL_KEY, context.getHandler());
    return next.handle().pipe(
      tap(() => {
        if (value) context.switchToHttp().getResponse<{ setHeader: (k: string, v: string) => void }>().setHeader('Cache-Control', value);
      }),
    );
  }
}
