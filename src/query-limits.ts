import { BadRequestException } from '@nestjs/common';

/** Maior deslocamento (OFFSET) aceito na paginação por `page`. Acima disso, use `cursor`. */
export const maxPageOffset = (): number => {
  const configured = Number(process.env.MAX_PAGE_OFFSET);
  return Number.isInteger(configured) && configured > 0 ? configured : 10_000;
};

/** Maior área de bbox (em graus², aproximação planar) aceita por consulta. */
export const maxBboxAreaDeg2 = (): number => {
  const configured = Number(process.env.MAX_BBOX_AREA_DEG2);
  return Number.isFinite(configured) && configured > 0 ? configured : 4;
};

export function assertBboxArea(minLon: number, minLat: number, maxLon: number, maxLat: number): void {
  const area = (maxLon - minLon) * (maxLat - minLat);
  const limit = maxBboxAreaDeg2();
  if (area > limit) {
    throw new BadRequestException(
      `A bbox é grande demais (${area.toFixed(2)} graus²; máximo ${limit}). Reduza a área ou combine com filtros como municipio.`,
    );
  }
}

export function assertPageOffset(page: number, limit: number): void {
  const offset = (page - 1) * limit;
  const maximum = maxPageOffset();
  if (offset > maximum) {
    throw new BadRequestException(
      `Paginação profunda não suportada (deslocamento ${offset} > ${maximum}). Use o parâmetro cursor com o valor de meta.nextCursor.`,
    );
  }
}

/** Cursor opaco (keyset): base64url de um array JSON com os valores de ordenação do último item. */
export function encodeCursor(values: Array<string | null>): string {
  return Buffer.from(JSON.stringify(values), 'utf8').toString('base64url');
}

export function decodeCursor(token: string, expectedLength: number): Array<string | null> {
  const invalid = () => new BadRequestException('Cursor inválido.');
  if (token.length > 300) throw invalid();
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (
      !Array.isArray(parsed) ||
      parsed.length !== expectedLength ||
      !parsed.every((value) => value === null || typeof value === 'string')
    ) {
      throw invalid();
    }
    return parsed as Array<string | null>;
  } catch {
    throw invalid();
  }
}
