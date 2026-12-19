/**
 * Resolve a configuração `trust proxy` do Express a partir de TRUST_PROXY.
 *
 * Padrão: false (não confia em X-Forwarded-For). Isso evita que um cliente
 * forje o IP e contorne o rate limit quando a API está exposta sem proxy.
 * Use um número de saltos (ex.: 1) somente quando houver exatamente esse
 * número de proxies/balanceadores confiáveis na frente da aplicação.
 */
export function resolveTrustProxy(raw: string | undefined): boolean | number | string {
  const value = raw?.trim();
  if (!value || value.toLowerCase() === 'false' || value === '0') {
    return false;
  }
  if (value.toLowerCase() === 'true') {
    throw new Error(
      'TRUST_PROXY=true confia em qualquer X-Forwarded-For e permite forjar o IP; use o número de saltos (ex.: 1) ou uma lista de sub-redes confiáveis.',
    );
  }
  if (/^\d+$/.test(value)) {
    return Number(value);
  }
  return value;
}
