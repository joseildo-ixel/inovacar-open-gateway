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
    // não repete valores com "@": poderiam carregar usuário e senha
    const shown = candidate.includes('@') ? '(omitido)' : candidate.slice(0, 80);
    throw new Error(
      `CORS_ORIGIN inválido em "${shown}": use "*" ou origens completas separadas por vírgula (ex.: https://portal.exemplo.gov.br), sem caminho.`,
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

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** Configurações válidas, mas suspeitas em produção: avisam sem impedir a inicialização. */
export function productionWarnings(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const warnings: string[] = [];
  const origins = [resolveCorsOrigin(env.CORS_ORIGIN)].flat();
  if (origins.some((origin) => LOCAL_ORIGIN.test(origin))) {
    warnings.push('CORS_ORIGIN aponta para endereço local: navegadores em outros domínios serão recusados.');
  } else if (origins.some((origin) => origin.startsWith('http://'))) {
    warnings.push('CORS_ORIGIN tem origem sem HTTPS.');
  }
  if (!env.TRUST_PROXY?.trim()) {
    warnings.push('TRUST_PROXY não definido: atrás de um proxy, todos os visitantes dividem a mesma cota.');
  }
  return warnings;
}
