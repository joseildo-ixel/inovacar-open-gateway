import { createHash } from 'crypto';
import {
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { API_KEY_HEADER, ApiKeysService } from './api-keys';
import { ApiClient, clientOf, QUOTA_BUCKET } from './api-profiles';
import { auditEvent, hashIp } from './audit';
import { clientNetwork } from './client-ip';
import { IS_MONITORING } from './monitoring';

type RequestLike = { headers: Record<string, unknown>; ip?: string; path?: string; apiClient?: ApiClient };

/**
 * Autentica a chave de API opcional (cabeçalho X-API-Key) e aplica a cota do perfil.
 * Anônimos continuam funcionando e são limitados por IP; clientes com chave, por chave.
 * Há dois contadores por cliente: consultas (todas as rotas) e exportações (todos os formatos).
 */
@Injectable()
export class ApiKeyThrottlerGuard extends ThrottlerGuard {
  private readonly auditLogger = new Logger(ApiKeyThrottlerGuard.name);

  @Inject(ApiKeysService)
  private readonly apiKeys!: ApiKeysService;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_MONITORING, [context.getHandler(), context.getClass()])) {
      return true; // monitoramento: sem consulta ao banco e com limite próprio
    }
    const { req, res } = this.getRequestResponse(context) as { req: RequestLike; res: Record<string, unknown> };
    const ip = clientNetwork(req.ip);
    // O bloqueio por falhas só atinge quem envia chave: quem divide o IP com o autor das
    // tentativas continua com o acesso anônimo.
    if (req.headers[API_KEY_HEADER] !== undefined) {
      const retryAfter = await this.apiKeys.failedAuth.retryAfterSeconds(ip);
      if (retryAfter > 0) {
        this.setResponseHeader(res, 'Retry-After', retryAfter);
        throw new HttpException('Muitas tentativas com chave de API inválida.', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    try {
      req.apiClient = await this.apiKeys.authenticate(req.headers, ip);
    } catch (error) {
      if (error instanceof UnauthorizedException) auditEvent(this.auditLogger, 'AUTH_FALHA', req, {});
      if (error instanceof ServiceUnavailableException) this.setResponseHeader(res, 'Retry-After', 5);
      throw error;
    }
    return super.canActivate(context);
  }

  protected getTracker(req: Record<string, any>): Promise<string> {
    const client = clientOf(req as RequestLike);
    // HMAC do IP: a chave do contador não permite recuperar o endereço sem o sal
    return Promise.resolve(client.id ? `key:${client.id}` : `ip:${hashIp((req as RequestLike).ip)}`);
  }

  /** O padrão do @nestjs/throttler gera um contador por rota; aqui é um por grupo de cota. */
  protected generateKey(context: ExecutionContext, tracker: string, name: string): string {
    const bucket = this.reflector.getAllAndOverride<string>(QUOTA_BUCKET, [context.getHandler(), context.getClass()]);
    return createHash('sha256').update(`${bucket ?? 'consulta'}-${name}-${tracker}`).digest('hex');
  }
}
