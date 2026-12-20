import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CACHE_CONTROL_NO_STORE, CACHE_CONTROL_PUBLIC, stableEtag } from './http-cache';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';

describe('cache HTTP (S-09)', () => {
  describe('stableEtag', () => {
    it('ignora campos voláteis (tempo de resposta e origem do cache)', () => {
      const a = JSON.stringify({ data: [1], sourceCache: 'POSTGIS_DB', responseTimeMs: 120 });
      const b = JSON.stringify({ data: [1], sourceCache: 'REDIS_CACHE', responseTimeMs: 3 });
      expect(stableEtag(a)).toBe(stableEtag(b));
      expect(stableEtag(a)).toMatch(/^W\/"[A-Za-z0-9_-]+"$/);
    });

    it('muda quando o conteúdo muda', () => {
      expect(stableEtag(JSON.stringify({ data: [1], responseTimeMs: 1 })))
        .not.toBe(stableEtag(JSON.stringify({ data: [2], responseTimeMs: 1 })));
    });

    it('aceita Buffer', () => {
      expect(stableEtag(Buffer.from('{"a":1}'))).toBe(stableEtag('{"a":1}'));
    });
  });

  describe('cabeçalhos nas rotas', () => {
    let app: INestApplication;
    let tempo = 100;
    const service = {
      obterHealth: jest.fn().mockResolvedValue({ status: 'ok' }),
      obterDicionario: jest.fn().mockReturnValue([]),
      obterEstatisticas: jest.fn().mockResolvedValue({ total: 1 }),
      listarGranular: jest.fn().mockImplementation(() =>
        Promise.resolve({ meta: { total: 1 }, data: [], sourceCache: 'POSTGIS_DB', responseTimeMs: (tempo += 7) })),
      listarPorBbox: jest.fn().mockResolvedValue({ features: [], sourceCache: 'REDIS_CACHE' }),
      obterSobreposicoes: jest.fn().mockResolvedValue({ sobreposicoes: [] }),
      verificarComplianceCredito: jest.fn().mockResolvedValue({ codImovel: 'PE-1' }),
      exportar: jest.fn().mockResolvedValue({ format: 'csv', body: 'a', total: 1, totalCount: 1 }),
    };

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        controllers: [ImoveisController],
        providers: [{ provide: ImoveisService, useValue: service }],
      }).compile();
      app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
      (app.getHttpAdapter().getInstance() as { set: (k: string, v: unknown) => void }).set('etag', stableEtag);
      await app.init();
    });

    afterAll(() => app.close());

    it.each([
      '/api/v1/dicionario',
      '/api/v1/estatisticas',
      '/api/v1/imoveis',
      '/api/v1/imoveis/bbox?minLon=-35.6&minLat=-8.8&maxLon=-35.5&maxLat=-8.7',
      '/api/v1/imoveis/csv',
      '/api/v1/imoveis/PE-1/sobreposicoes',
      '/api/v1/compliance/PE-1',
    ])('%s é cacheável por proxies/CDN', async (rota) => {
      const resposta = await request(app.getHttpServer()).get(rota).expect(200);
      expect(resposta.headers['cache-control']).toBe(CACHE_CONTROL_PUBLIC);
    });

    it('/health nunca é cacheado', async () => {
      const resposta = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
      expect(resposta.headers['cache-control']).toBe(CACHE_CONTROL_NO_STORE);
    });

    it('requisição inválida (400) não recebe cabeçalho de cache público', async () => {
      const resposta = await request(app.getHttpServer()).get('/api/v1/imoveis?limit=9999').expect(400);
      expect(resposta.headers['cache-control'] ?? '').not.toContain('public');
    });

    it('revalidação com If-None-Match devolve 304 sem corpo, mesmo com responseTimeMs diferente', async () => {
      const primeira = await request(app.getHttpServer()).get('/api/v1/imoveis').expect(200);
      const etag = primeira.headers.etag as string;
      expect(etag).toBeDefined();

      const segunda = await request(app.getHttpServer()).get('/api/v1/imoveis').set('If-None-Match', etag).expect(304);
      expect(segunda.text).toBe('');
    });
  });
});
