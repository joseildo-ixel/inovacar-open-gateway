import { isIP } from 'node:net';

/** Acima disso, o número de saltos quase certamente é um erro de configuração. */
const MAX_HOPS = 10;
const NAMED_RANGES = ['loopback', 'linklocal', 'uniquelocal'];
/** Prefixos mais curtos cobririam boa parte da internet: equivaleriam a confiar em qualquer um. */
const MIN_PREFIX: Record<number, number> = { 4: 8, 6: 7 };

const isTrustedRange = (entry: string): boolean => {
  if (NAMED_RANGES.includes(entry)) return true;
  const [address, prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  return /^\d{1,3}$/.test(prefix) && bits >= MIN_PREFIX[version] && bits <= (version === 4 ? 32 : 128);
};

/**
 * Resolve a configuração `trust proxy` do Express a partir de TRUST_PROXY.
 *
 * Valores aceitos: vazio, `false` ou `0` (padrão: não confia em X-Forwarded-For); um número de
 * saltos de 1 a 10; ou uma lista separada por vírgulas de IPs, sub-redes CIDR (IPv4 /8 a /32,
 * IPv6 /7 a /128) e dos nomes `loopback`, `linklocal`, `uniquelocal`. Qualquer outro valor impede
 * a inicialização. Use um número somente quando houver exatamente essa quantidade de proxies
 * confiáveis em todos os caminhos de rede até a aplicação.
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
    const hops = Number(value);
    if (hops < 1 || hops > MAX_HOPS) {
      throw new Error(`TRUST_PROXY inválido: o número de saltos deve estar entre 1 e ${MAX_HOPS}.`);
    }
    return hops;
  }
  const invalid = value.split(',').map((entry) => entry.trim()).find((entry) => !isTrustedRange(entry));
  if (invalid !== undefined) {
    throw new Error(
      `TRUST_PROXY inválido em "${invalid.slice(0, 60)}": use false, um número de saltos ou uma lista de IPs/sub-redes (ex.: "loopback, 10.0.0.0/8").`,
    );
  }
  return value;
}
