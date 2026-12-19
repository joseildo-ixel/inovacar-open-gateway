import { Test } from '@nestjs/testing';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';

type Operacao = {
  parameters?: Array<{ name: string; in: string }>;
  responses: Record<string, unknown>;
  security?: Array<Record<string, string[]>>;
  summary?: string;
};

describe('OpenAPI coerente com o código (e-PING: transparência e interoperabilidade)', () => {
  let documento: OpenAPIObject;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ImoveisController],
      providers: [{ provide: ImoveisService, useValue: {} }],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const config = new DocumentBuilder()
      .setTitle('t')
      .setVersion('1.0.0')
      .addApiKey({ type: 'apiKey', name: 'X-API-Key', in: 'header' }, 'api-key')
      .build();
    documento = SwaggerModule.createDocument(app, config);
    await app.close();
  });

  const operacao = (rota: string): Operacao =>
    (documento.paths[rota] as { get: Operacao }).get;
  const parametros = (rota: string) => (operacao(rota).parameters ?? []).map((p) => p.name);

  it('documenta todas as rotas públicas sob /api/v1 (versionamento por caminho)', () => {
    expect(Object.keys(documento.paths).sort()).toEqual([
      '/api/v1/compliance/{codImovel}',
      '/api/v1/dicionario',
      '/api/v1/estatisticas',
      '/api/v1/health',
      '/api/v1/imoveis',
      '/api/v1/imoveis/bbox',
      '/api/v1/imoveis/csv',
      '/api/v1/imoveis/export',
      '/api/v1/imoveis/geojson',
      '/api/v1/imoveis/{codImovel}/sobreposicoes',
    ]);
  });

  it('expõe o dicionário de dados e formatos abertos (GeoJSON e CSV)', () => {
    expect(operacao('/api/v1/dicionario').summary).toContain('Metadados');
    expect(parametros('/api/v1/imoveis/export')).toContain('format');
    expect(operacao('/api/v1/imoveis/geojson')).toBeDefined();
    expect(operacao('/api/v1/imoveis/csv')).toBeDefined();
  });

  it('documenta filtros pré-download e paginação por cursor nas consultas', () => {
    for (const rota of ['/api/v1/imoveis', '/api/v1/imoveis/bbox']) {
      expect(parametros(rota)).toEqual(expect.arrayContaining(['page', 'limit', 'cursor']));
    }
    expect(parametros('/api/v1/imoveis')).toEqual(
      expect.arrayContaining(['municipio', 'status', 'tipo', 'busca', 'minLon', 'maxLat']),
    );
    expect(parametros('/api/v1/imoveis/bbox')).toEqual(
      expect.arrayContaining(['minLon', 'minLat', 'maxLon', 'maxLat']),
    );
  });

  it('declara a chave de API opcional e as respostas 401/429 em todas as operações', () => {
    expect(documento.components?.securitySchemes?.['api-key']).toMatchObject({ type: 'apiKey', in: 'header', name: 'X-API-Key' });
    for (const rota of Object.keys(documento.paths)) {
      const op = operacao(rota);
      expect(op.security).toEqual([{ 'api-key': [] }]);
      expect(op.responses).toHaveProperty('401');
      expect(op.responses).toHaveProperty('429');
    }
  });

  it('o corpo das respostas de erro de entrada está documentado nas consultas', () => {
    for (const rota of ['/api/v1/imoveis', '/api/v1/imoveis/bbox', '/api/v1/imoveis/export']) {
      expect(operacao(rota).responses).toHaveProperty('400');
    }
  });
});
