import { createHash } from 'crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * Chave de cache de tamanho fixo: `prefixo:` + SHA-256 truncado dos parâmetros normalizados.
 * O prefixo é preservado para `invalidateByPrefix`. Evita chaves com tamanho/cardinalidade
 * controlados pelo cliente (S-07).
 */
export function hashedCacheKey(prefix: string, parts: Record<string, unknown>): string {
  const canonical = JSON.stringify(Object.keys(parts).sort().map((key) => [key, parts[key] ?? null]));
  return `${prefix}:${createHash('sha256').update(canonical).digest('hex').slice(0, 32)}`;
}

/** Arredonda coordenadas a 5 casas decimais (~1 m), limitando a variação de chaves de cache. */
export const roundCoordinate = (value: number): number => Math.round(value * 1e5) / 1e5;

const COD_IMOVEL_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/** Valida o código do imóvel recebido em rota/consulta antes de usá-lo em banco ou chave de cache. */
export function assertCodImovel(value: string): string {
  const codigo = value.trim();
  if (!COD_IMOVEL_PATTERN.test(codigo)) {
    throw new BadRequestException('Código do imóvel inválido.');
  }
  return codigo;
}
