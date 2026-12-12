import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { ImoveisController } from './../src/imoveis.controller';
import { ImoveisService } from './../src/imoveis.service';
import { PortalController } from './../src/portal.controller';

describe('InovaCAR API (e2e)', () => {
  let app: INestApplication<App>;
  const service = {
    obterEstatisticas: jest.fn().mockResolvedValue({ totalImoveisIndexados: 1919 }),
    obterDicionario: jest.fn().mockReturnValue([
      { id: 1, name_column: 'cod_imovel', type_column: 'string', description: 'Código CAR' },
    ]),
    obterHealth: jest.fn().mockResolvedValue({
      status: 'ok',
      database: 'up',
      redis: 'up',
      cacheStats: { hits: 0, misses: 0, errors: 0 },
    }),
    listarGranular: jest.fn().mockResolvedValue({ meta: { total: 0 }, data: [], sourceCache: 'POSTGIS_DB', responseTimeMs: 1 }),
    listarPorBbox: jest.fn().mockResolvedValue({
      type: 'FeatureCollection',
      bbox: [-35.6, -8.8, -35.5, -8.7],
      features: [],
      meta: { total: 0, page: 1, limit: 50, totalPages: 0 },
      sourceCache: 'POSTGIS_DB',
      responseTimeMs: 1,
    }),
    exportar: jest.fn().mockImplementation(({ format = 'geojson' }) => ({
      format,
      body: format === 'csv'
        ? 'codImovel,codEstado\r\n'
        : '{"type":"FeatureCollection","features":[]}',
    })),
    verificarComplianceCredito: jest.fn(),
    obterSobreposicoes: jest.fn().mockResolvedValue({
      codImovel: 'PE-TARGET',
      sobreposicoes: [{
        codImovel: 'PE-OTHER',
        areaSobreposicaoHa: 0.125,
        percentualSobreposicao: 9.8765,
      }],
      totalSobreposicoes: 1,
      disclaimer: 'Análise espacial indicativa.',
      lgpdNotice: 'Dados tratados conforme a LGPD.',
      sourceCache: 'POSTGIS_DB',
    }),
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [ImoveisController, PortalController],
      providers: [{ provide: ImoveisService, useValue: service }],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('GET / serves the public portal', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('content-type', /html/);
  });

  it('GET /api/v1/health returns the gateway status', () => {
    return request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('ok'));
  });

  it('GET /api/v1/estatisticas returns the service response', () => {
    return request(app.getHttpServer())
      .get('/api/v1/estatisticas')
      .expect(200)
      .expect(({ body }) => expect(body.totalImoveisIndexados).toBe(1919));
  });

  it('GET /api/v1/dicionario returns the GeoPackage dictionary response', () => {
    return request(app.getHttpServer())
      .get('/api/v1/dicionario')
      .expect(200)
      .expect(({ body }) => expect(body[0].name_column).toBe('cod_imovel'));
  });

  it('GET /api/v1/imoveis/bbox passes the requested coordinates to the service', () => {
    return request(app.getHttpServer())
      .get('/api/v1/imoveis/bbox?minLon=-35.6&minLat=-8.8&maxLon=-35.5&maxLat=-8.7')
      .expect(200)
      .expect(({ body }) => expect(body.bbox).toEqual([-35.6, -8.8, -35.5, -8.7]));
  });

  it('GET /api/v1/imoveis/:codImovel/sobreposicoes returns spatial overlaps', () => {
    return request(app.getHttpServer())
      .get('/api/v1/imoveis/PE-TARGET/sobreposicoes')
      .expect(200)
      .expect(({ body }) => {
        expect(body.codImovel).toBe('PE-TARGET');
        expect(body.sobreposicoes[0].areaSobreposicaoHa).toBe(0.125);
        expect(body.lgpdNotice).toContain('LGPD');
      });
  });

  it('GET /api/v1/imoveis/geojson exports GeoJSON while retaining the legacy export route', () => {
    return request(app.getHttpServer())
      .get('/api/v1/imoveis/geojson')
      .expect(200)
      .expect('content-type', /application\/geo\+json/)
      .expect(({ body }) => expect(body.type).toBe('FeatureCollection'));
  });

  it('GET /api/v1/imoveis/csv exports CSV', () => {
    return request(app.getHttpServer())
      .get('/api/v1/imoveis/csv')
      .expect(200)
      .expect('content-type', /text\/csv/)
      .expect(({ text }) => expect(text).toContain('codImovel,codEstado'));
  });

  afterAll(async () => {
    await app.close();
  });
});
