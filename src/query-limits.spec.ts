import { BadRequestException } from '@nestjs/common';
import {
  assertBboxArea,
  assertPageOffset,
  decodeCursor,
  encodeCursor,
  maxBboxAreaDeg2,
  maxPageOffset,
} from './query-limits';

describe('limites de consulta (S-04)', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  describe('bbox', () => {
    it('aceita uma bbox municipal', () => {
      expect(() => assertBboxArea(-35.6, -8.8, -35.5, -8.7)).not.toThrow();
    });

    it('rejeita a bbox do planeta e áreas acima do teto', () => {
      expect(() => assertBboxArea(-180, -90, 180, 90)).toThrow(BadRequestException);
      expect(() => assertBboxArea(-36, -9, -33, -7)).toThrow(/grande demais/);
    });

    it('permite ajustar o teto por MAX_BBOX_AREA_DEG2 e ignora valores inválidos', () => {
      process.env.MAX_BBOX_AREA_DEG2 = '100';
      expect(maxBboxAreaDeg2()).toBe(100);
      expect(() => assertBboxArea(-40, -10, -35, -5)).not.toThrow();
      process.env.MAX_BBOX_AREA_DEG2 = 'abc';
      expect(maxBboxAreaDeg2()).toBe(4);
    });
  });

  describe('OFFSET', () => {
    it('aceita páginas rasas e rejeita paginação profunda sugerindo cursor', () => {
      expect(() => assertPageOffset(1, 100)).not.toThrow();
      expect(() => assertPageOffset(100, 100)).not.toThrow();
      expect(() => assertPageOffset(500, 100)).toThrow(/cursor/);
    });

    it('permite ajustar por MAX_PAGE_OFFSET', () => {
      process.env.MAX_PAGE_OFFSET = '100';
      expect(maxPageOffset()).toBe(100);
      expect(() => assertPageOffset(3, 100)).toThrow(BadRequestException);
      delete process.env.MAX_PAGE_OFFSET;
      expect(maxPageOffset()).toBe(10_000);
    });
  });

  describe('cursor', () => {
    it('faz ida e volta de valores, inclusive nulos', () => {
      const token = encodeCursor(['2026-04-17', 'PE-1']);
      expect(decodeCursor(token, 2)).toEqual(['2026-04-17', 'PE-1']);
      expect(decodeCursor(encodeCursor([null, 'PE-2']), 2)).toEqual([null, 'PE-2']);
    });

    it.each([
      ['lixo', 'não-é-base64-json!!'],
      ['aridade errada', encodeCursor(['a'])],
      ['tipo errado', Buffer.from(JSON.stringify([1, 2])).toString('base64url')],
      ['objeto', Buffer.from(JSON.stringify({ a: 1 })).toString('base64url')],
      ['grande demais', 'a'.repeat(301)],
    ])('rejeita cursor inválido: %s', (_nome, token) => {
      expect(() => decodeCursor(token, 2)).toThrow(BadRequestException);
    });
  });
});
