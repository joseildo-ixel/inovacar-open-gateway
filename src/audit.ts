import { createHmac, randomBytes } from 'crypto';
import type { Logger } from '@nestjs/common';
import { ApiClient, clientOf } from './api-profiles';
import { clientNetwork } from './client-ip';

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
  createHmac('sha256', auditSalt()).update(clientNetwork(ip)).digest('hex').slice(0, 16);

const MAX_LOGGED_TEXT = 120;
// corta antes das expressões regulares: o caminho da rota chega aqui sem validação de tamanho
const MAX_SCANNED_TEXT = 1_000;
// O que um usuário pode colar por engano num filtro de texto livre e não deve ir para o log.
const SENSITIVE_PATTERNS = [
  /inv_[A-Za-z0-9_-]{16,}/g, // chave de API
  /[^\s@"']+@[^\s@"']+\.[^\s@"']+/g, // e-mail
  /(?<![A-Za-z0-9])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![A-Za-z0-9])/g, // CNPJ
  /(?<![A-Za-z0-9])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![A-Za-z0-9])/g, // CPF
  /(?<![A-Za-z0-9])\(?\d{2}\)? ?9?\d{4}-?\d{4}(?![A-Za-z0-9])/g, // telefone
];

const redact = (_key: string, value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  return SENSITIVE_PATTERNS.reduce((text, pattern) => text.replace(pattern, '[omitido]'), value.slice(0, MAX_SCANNED_TEXT))
    .slice(0, MAX_LOGGED_TEXT);
};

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
  }, redact));
}
