import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';

/** Marca rotas de monitoramento: ficam fora da autenticação por chave e das cotas dos usuários. */
export const IS_MONITORING = 'inovacar:monitoring';
export const Monitoring = () => SetMetadata(IS_MONITORING, true);

/** Bem acima de qualquer monitor (o do Render faz poucas sondagens por minuto). */
export const MONITORING_LIMIT_PER_MINUTE = 600;
const MAX_TRACKED_IPS = 10_000;

/** Limite próprio por IP, em memória, para não depender do Redis que está sendo monitorado. */
@Injectable()
export class MonitoringRateGuard implements CanActivate {
  private readonly windows = new Map<string, { hits: number; resetAt: number }>();

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const ip = http.getRequest<{ ip?: string }>().ip ?? '0.0.0.0';
    const now = Date.now();
    let window = this.windows.get(ip);
    if (!window || now >= window.resetAt) {
      if (this.windows.size >= MAX_TRACKED_IPS) this.windows.clear();
      window = { hits: 0, resetAt: now + 60_000 };
      this.windows.set(ip, window);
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
