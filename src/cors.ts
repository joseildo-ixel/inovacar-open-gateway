const DEFAULT_ORIGIN = 'http://localhost:3000';

const toOrigin = (value: string): string => {
  const candidate = value.trim().replace(/\/$/, ''); // o navegador envia a origem sem barra final
  let url: URL | undefined;
  try {
    url = new URL(candidate);
  } catch {
    url = undefined;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== candidate.toLowerCase()) {
    throw new Error(
      'CORS_ORIGIN inválido: use "*" ou origens completas separadas por vírgula (ex.: https://portal.exemplo.gov.br), sem caminho.',
    );
  }
  return url.origin;
};

/**
 * Origens liberadas para navegadores. `*` abre a leitura para qualquer site (os dados são
 * públicos e não há cookies). CORS não é autenticação: clientes fora do navegador o ignoram.
 */
export function resolveCorsOrigin(raw: string | undefined): string | string[] {
  const value = raw?.trim();
  if (!value) return DEFAULT_ORIGIN;
  if (value === '*') return '*';
  const origins = value.split(',').map(toOrigin);
  return origins.length === 1 ? origins[0] : origins;
}
