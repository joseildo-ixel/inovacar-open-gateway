import { createHash } from 'crypto';
import {
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ApiKeysService, TooManyFailuresException } from './api-keys';
import { ApiClient, clientOf, QUOTA_BUCKET } from './api-profiles';
import { auditEvent, hashIp } from './audit';
import { clientNetwork } from './client-ip';
import { IS_MONITORING } from './monitoring';
import { ProxyDiagnostics } from './proxy-diagnostics';

type RequestLike = { headers: Record<string, unknown>; ip?: string; path?: string; apiClient?: ApiClient };

/**
 * Autentica a chave de API opcional (cabeçalho X-API-Key) e aplica a cota do perfil.
 * Anônimos continuam funcionando e são limitados por IP; clientes com chave, por chave.
 * Há dois contadores por cliente: consultas (todas as rotas) e exportações (todos os formatos).
 */
@Injectable()
export class ApiKeyThrottlerGuard extends ThrottlerGuard {
  private readonly auditLogger = new Logger(ApiKeyThrottlerGuard.name);
  private readonly proxyDiagnostics = new ProxyDiagnostics(this.auditLogger);

  @Inject(ApiKeysService)
  private readonly apiKeys!: ApiKeysService;

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_MONITORING, [context.getHandler(), context.getClass()])) {
      return true; // monitoramento: sem consulta ao banco e com limite próprio
    }
    const { req, res } = this.getRequestResponse(context) as { req: RequestLike; res: Record<string, unknown> };
    this.proxyDiagnostics.record(req);
    const ip = clientNetwork(req.ip);
    // Falhas de chave só atingem quem envia chave: quem divide o IP com o autor das tentativas
    // continua com o acesso anônimo.
    try {
      req.apiClient = await this.apiKeys.authenticate(req.headers, ip);
    } catch (error) {
      if (error instanceof UnauthorizedException) auditEvent(this.auditLogger, 'AUTH_FALHA', req, {});
      if (error instanceof TooManyFailuresException) this.setResponseHeader(res, 'Retry-After', error.retryAfter);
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
