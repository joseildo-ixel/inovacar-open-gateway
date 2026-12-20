import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { BoundedMap } from './bounded-map';
import { clientNetwork } from './client-ip';

/** Marca rotas de monitoramento: ficam fora da autenticação por chave e das cotas dos usuários. */
export const IS_MONITORING = 'inovacar:monitoring';
export const Monitoring = () => SetMetadata(IS_MONITORING, true);

/** Bem acima de qualquer monitor (o do Render faz poucas sondagens por minuto). */
export const MONITORING_LIMIT_PER_MINUTE = 600;
const MAX_TRACKED_IPS = 10_000;

/** Limite próprio por IP, em memória, para não depender do Redis que está sendo monitorado. */
@Injectable()
export class MonitoringRateGuard implements CanActivate {
  private readonly windows = new BoundedMap<{ hits: number; resetAt: number }>(
    MAX_TRACKED_IPS,
    (window, now) => window.resetAt <= now,
    (window) => window.hits > MONITORING_LIMIT_PER_MINUTE,
  );

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const ip = clientNetwork(http.getRequest<{ ip?: string }>().ip);
    const now = Date.now();
    // um contador por rota: o portal (status) não esgota o limite de live e ready
    const bucket = `${context.getHandler?.()?.name ?? ''}|${ip}`;
    let window = this.windows.get(bucket, now);
    if (!window) {
      window = { hits: 0, resetAt: now + 60_000 };
      this.windows.set(bucket, window, now);
    }
    window.hits += 1;
    if (window.hits > MONITORING_LIMIT_PER_MINUTE) {
      http
        .getResponse<{ setHeader(name: string, value: number): void }>()
        .setHeader('Retry-After', Math.ceil((window.resetAt - now) / 1000));
      throw new HttpException('Muitas sondagens de saúde.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
