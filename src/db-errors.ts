/** Falhas de rede do Node ao falar com o banco. */
const NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE',
]);
/** SQLSTATE de servidor saindo, entrando ou sem conexões (a classe 08 é tratada à parte). */
const SERVER_STATES = new Set(['57P01', '57P02', '57P03', '53300']);
/** Erros do node-postgres e do pool que chegam sem código. */
const DRIVER_MESSAGES = /Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Query read timeout/i;

type ErrorLike = { code?: unknown; message?: unknown; driverError?: ErrorLike };

/**
 * Verdadeiro só para indisponibilidade temporária do PostgreSQL. Erros de SQL, de permissão, de
 * dados e de programação continuam sendo o que são (500 ou 400), para não se esconderem num 503.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message, driverError } = error as ErrorLike;
  if (typeof code === 'string' && (NETWORK_CODES.has(code) || SERVER_STATES.has(code) || /^08[0-9A-Z]{3}$/.test(code))) {
    return true;
  }
  if (typeof message === 'string' && DRIVER_MESSAGES.test(message)) return true;
  return driverError !== undefined && driverError !== error && isDatabaseUnavailable(driverError);
}

export const SERVICE_UNAVAILABLE_MESSAGE =
  'O serviço está temporariamente indisponível. Tente novamente em alguns instantes.';
