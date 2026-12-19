import { createHmac, randomBytes } from 'crypto';
import type { Logger } from '@nestjs/common';
import { ApiClient, clientOf } from './api-profiles';

let processSalt: string | undefined;

/**
 * Sal do HMAC de IPs. Em produção, AUDIT_IP_SALT é obrigatório (validado no bootstrap).
 * Fora de produção, sem a variável, usa um sal aleatório por processo: nunca um valor
 * público e fixo, que permitiria reverter o hash de IPv4 por força bruta (S-15).
 */
export function auditSalt(): string {
  const configured = process.env.AUDIT_IP_SALT?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') return '';
  processSalt ??= randomBytes(32).toString('hex');
  return processSalt;
}

export const hashIp = (ip: string | undefined): string =>
  createHmac('sha256', auditSalt()).update(ip || '0.0.0.0').digest('hex').slice(0, 16);

type RequestLike = { ip?: string; path?: string; apiClient?: ApiClient };

/**
 * Registra um evento de auditoria estruturado, sem IP em claro, sem chave de API e sem
 * dados pessoais. Retenção: definida no coletor de logs (ver docs/seguranca/LGPD.md).
 */
export function auditEvent(
  logger: Logger,
  evento: string,
  request: RequestLike | undefined,
  detalhes: Record<string, unknown>,
): void {
  const client = clientOf(request ?? {});
  logger.log(JSON.stringify({
    evento,
    rota: request?.path,
    ...detalhes,
    perfil: client.profile,
    chaveId: client.id,
    ipHash: hashIp(request?.ip),
  }));
}
