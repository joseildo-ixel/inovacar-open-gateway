import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { assertCodImovel, hashedCacheKey, roundCoordinate } from './cache-key';
import { ExportQueryDto, PaginationQueryDto } from './imoveis.dto';

describe('chaves de cache limitadas (S-07)', () => {
  it('gera chave de tamanho fixo, com prefixo preservado para invalidação', () => {
    const curta = hashedCacheKey('imoveis', { busca: 'a' });
    const enorme = hashedCacheKey('imoveis', { busca: 'x'.repeat(100_000) });

    expect(curta).toMatch(/^imoveis:[0-9a-f]{32}$/);
    expect(enorme).toMatch(/^imoveis:[0-9a-f]{32}$/);
    expect(enorme.length).toBe(curta.length);
  });

  it('é determinística, independe da ordem das chaves e distingue valores', () => {
    expect(hashedCacheKey('bbox', { a: 1, b: 2 })).toBe(hashedCacheKey('bbox', { b: 2, a: 1 }));
    expect(hashedCacheKey('bbox', { a: 1 })).not.toBe(hashedCacheKey('bbox', { a: 2 }));
    expect(hashedCacheKey('bbox', { a: undefined })).toBe(hashedCacheKey('bbox', { a: null }));
  });

  it('colapsa bboxes que diferem menos de ~1 m na mesma chave', () => {
    const chave = (lon: number) => hashedCacheKey('bbox', { minLon: roundCoordinate(lon) });
    expect(chave(-35.600001)).toBe(chave(-35.6000049));
    expect(chave(-35.6)).not.toBe(chave(-35.601));
    expect(roundCoordinate(-35.123456789)).toBe(-35.12346);
  });

  describe('código do imóvel', () => {
    it('aceita códigos reais do SICAR e remove espaços', () => {
      expect(assertCodImovel(' PE-2610004-0421D88039B34EC39046266F49BF6C97 ')).toBe(
        'PE-2610004-0421D88039B34EC39046266F49BF6C97',
      );
    });

    it.each(['', '   ', 'a'.repeat(101), 'PE 1', "PE-1';DROP TABLE x;--", 'PE-1\nSET x', '../../etc/passwd', '%00'])(
      'rejeita %p',
      (valor) => {
        expect(() => assertCodImovel(valor)).toThrow(BadRequestException);
      },
    );
  });

  describe('limites de tamanho de filtros de texto', () => {
    const erros = async (cls: new () => object, dados: Record<string, unknown>) =>
      (await validate(plainToInstance(cls, dados))).map((e) => e.property);

    it('rejeita busca, municipio e codImovel gigantes', async () => {
      expect(await erros(PaginationQueryDto, { busca: 'x'.repeat(101) })).toContain('busca');
      expect(await erros(PaginationQueryDto, { municipio: 'x'.repeat(121) })).toContain('municipio');
      expect(await erros(PaginationQueryDto, { codImovel: 'x'.repeat(101) })).toContain('codImovel');
      expect(await erros(ExportQueryDto, { cod_imovel: 'x'.repeat(101) })).toContain('cod_imovel');
    });

    it('aceita valores normais', async () => {
      expect(await erros(PaginationQueryDto, { busca: 'PE-2610004', municipio: 'Palmares' })).toEqual([]);
    });
  });
});
