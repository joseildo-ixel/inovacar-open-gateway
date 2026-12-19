import { ExecutionContext, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ApiKeysService } from './api-keys';
import { ApiClient, clientOf } from './api-profiles';
import { IS_MONITORING } from './monitoring';

type RequestLike = { headers: Record<string, unknown>; ip?: string; apiClient?: ApiClient };

/**
 * Autentica a chave de API opcional (cabeçalho X-API-Key) e aplica a cota do perfil.
 * Anônimos continuam funcionando e são limitados por IP; clientes com chave, por chave.
 */
@Injectable()
export class ApiKeyThrottlerGuard extends ThrottlerGuard {
  @Inject(ApiKeysService)
  private readonly apiKeys!: ApiKeysService;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_MONITORING, [context.getHandler(), context.getClass()])) {
      return true; // monitoramento: sem consulta ao banco e com limite próprio
    }
    const { req, res } = this.getRequestResponse(context) as { req: RequestLike; res: Record<string, unknown> };
    const ip = req.ip ?? '0.0.0.0';
    const retryAfter = this.apiKeys.failedAuth.retryAfterSeconds(ip);
    if (retryAfter > 0) {
      this.setResponseHeader(res, 'Retry-After', retryAfter);
      throw new HttpException('Muitas tentativas com chave de API inválida.', HttpStatus.TOO_MANY_REQUESTS);
    }
    req.apiClient = await this.apiKeys.authenticate(req.headers, ip);
    return super.canActivate(context);
  }

  protected getTracker(req: Record<string, any>): Promise<string> {
    const client = clientOf(req as RequestLike);
    return Promise.resolve(client.id ? `key:${client.id}` : `ip:${req.ip ?? '0.0.0.0'}`);
  }
}
