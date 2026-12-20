import { createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';

describe('ImoveisController', () => {
  const originalAuditSalt = process.env.AUDIT_IP_SALT;
  const originalNodeEnv = process.env.NODE_ENV;
  let controller: ImoveisController;
  const service = {
    obterHealth: jest.fn(),
    obterEstatisticas: jest.fn(),
    obterDicionario: jest.fn(),
    listarGranular: jest.fn(),
    listarPorBbox: jest.fn(),
    exportar: jest.fn(),
    obterSobreposicoes: jest.fn(),
    verificarComplianceCredito: jest.fn(),
  };
  const response = { setHeader: jest.fn() };
  const request = { ip: '203.0.113.8', path: '/api/v1/imoveis/csv' };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NODE_ENV = 'test';
    controller = new ImoveisController(service as unknown as ImoveisService);
  });

  afterEach(() => {
    if (originalAuditSalt === undefined) delete process.env.AUDIT_IP_SALT;
    else process.env.AUDIT_IP_SALT = originalAuditSalt;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    jest.restoreAllMocks();
  });

  it('delegates health, statistics, and dictionary requests', async () => {
    service.obterHealth.mockResolvedValue({ status: 'ok' });
    service.obterEstatisticas.mockResolvedValue({ ativos: 1 });
    service.obterDicionario.mockReturnValue([{ name_column: 'cod_imovel' }]);

    await expect(controller.health()).resolves.toEqual({ status: 'ok' });
    await expect(controller.estatisticas()).resolves.toEqual({ ativos: 1 });
    expect(controller.dicionario()).toEqual([{ name_column: 'cod_imovel' }]);
  });

  it('sets the correct cache headers for listing and bbox responses', async () => {
    const query = { municipio: 'Palmares' };
    service.listarGranular.mockResolvedValueOnce({ sourceCache: 'REDIS_CACHE' });
    service.listarPorBbox.mockResolvedValueOnce({ sourceCache: 'POSTGIS_DB' });

    await expect(controller.listar(query as never, response as never)).resolves.toEqual({
      sourceCache: 'REDIS_CACHE',
    });
    await expect(controller.bbox(query as never, response as never)).resolves.toEqual({
      sourceCache: 'POSTGIS_DB',
    });

    expect(service.listarGranular).toHaveBeenCalledWith(query);
    expect(service.listarPorBbox).toHaveBeenCalledWith(query);
    expect(response.setHeader).toHaveBeenNthCalledWith(1, 'X-Cache', 'HIT');
    expect(response.setHeader).toHaveBeenNthCalledWith(2, 'X-Cache', 'MISS');
  });

  it('propagates listing errors without creating a cache-shaped response', async () => {
    const error = new Error('database unavailable');
    service.listarGranular.mockRejectedValueOnce(error);

    await expect(controller.listar({} as never, response as never)).rejects.toBe(error);
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('exports CSV with content headers and a hashed-IP audit log', async () => {
    const body = 'csv content';
    process.env.AUDIT_IP_SALT = 'test-audit-salt';
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service.exportar.mockResolvedValueOnce({ format: 'csv', body, total: 4 });

    await expect(controller.export(
      { format: 'csv', municipio: 'Palmares', status: 'AT' } as never,
      response as never,
      request as never,
    )).resolves.toBe(body);

    expect(service.exportar).toHaveBeenCalledWith({
      cod_imovel: undefined,
      busca: undefined,
      municipio: 'Palmares',
      status: 'AT',
      tipo: undefined,
      pequenoProdutor: undefined,
      classificacaoFundiaria: undefined,
      format: 'csv',
    });
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv; charset=utf-8');
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="inovacar-export.csv"',
    );
    expect(response.setHeader).toHaveBeenCalledWith('X-Truncated', 'false');
    expect(response.setHeader).not.toHaveBeenCalledWith('X-Total-Count', expect.anything());
    const audit = JSON.parse(log.mock.calls[0][0] as string);
    expect(audit).toMatchObject({
      evento: 'EXPORT_AUDIT',
      rota: request.path,
      total: 4,
      ipHash: createHmac('sha256', process.env.AUDIT_IP_SALT as string)
        .update(request.ip)
        .digest('hex')
        .slice(0, 16),
    });
    expect(JSON.stringify(audit)).not.toContain(request.ip);
  });

  it('exports GeoJSON through dedicated routes and hashes a fallback IP', async () => {
    const body = '{"type":"FeatureCollection","features":[]}';
    delete process.env.AUDIT_IP_SALT;
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service.exportar.mockResolvedValueOnce({ format: 'geojson', body, total: 0 });

    await expect(controller.exportGeoJson({} as never, response as never, {
      ip: undefined,
      path: '/api/v1/imoveis/geojson',
    } as never)).resolves.toBe(body);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/geo+json');
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="inovacar-export.geojson"',
    );
    const fallbackHash = JSON.parse(log.mock.calls[0][0] as string).ipHash as string;
    expect(fallbackHash).toMatch(/^[0-9a-f]{16}$/);
    // S-15: sem AUDIT_IP_SALT fora de produção o sal é aleatório, nunca o valor público antigo.
    expect(fallbackHash).not.toBe(
      createHmac('sha256', 'inovacar-piloto-audit-salt').update('0.0.0.0').digest('hex').slice(0, 16),
    );

    service.exportar.mockResolvedValueOnce({ format: 'csv', body, total: 1 });
    await expect(controller.exportCsv({} as never, response as never, request as never)).resolves.toBe(body);
    expect(service.exportar).toHaveBeenLastCalledWith({
      cod_imovel: undefined,
      busca: undefined,
      municipio: undefined,
      status: undefined,
      tipo: undefined,
      pequenoProdutor: undefined,
      classificacaoFundiaria: undefined,
      format: 'csv',
    });
  });

  it('passes codImovel and active filters through the CSV export route', async () => {
    const codImovel = ' PE-2610004-0421D88039B34EC39046266F97 ';
    service.exportar.mockResolvedValueOnce({ format: 'csv', body: 'csv', total: 1 });

    await expect(controller.exportCsv(
      {
        codImovel,
        indStatus: 'AT',
        indTipo: 'IRU',
        classificacaoFundiaria: 'PEQUENA_PROPRIEDADE_ATE_4_MF',
      } as never,
      response as never,
      request as never,
    )).resolves.toBe('csv');

    expect(service.exportar).toHaveBeenCalledWith({
      cod_imovel: codImovel,
      busca: undefined,
      municipio: undefined,
      status: 'AT',
      tipo: 'IRU',
      pequenoProdutor: undefined,
      classificacaoFundiaria: 'PEQUENA_PROPRIEDADE_ATE_4_MF',
      format: 'csv',
    });
  });

  it('marks exports at the 500-record limit and reports the total count', async () => {
    service.exportar.mockResolvedValueOnce({
      format: 'geojson',
      body: '{"type":"FeatureCollection","features":[]}',
      total: 500,
      totalCount: 734,
    });

    await controller.exportGeoJson({} as never, response as never, request as never);

    expect(response.setHeader).toHaveBeenCalledWith('X-Truncated', 'true');
    expect(response.setHeader).toHaveBeenCalledWith('X-Total-Count', '734');
  });

  it('S-21: exatamente 500 registros sem excedente não é marcado como truncado', async () => {
    service.exportar.mockResolvedValueOnce({
      format: 'geojson',
      body: '{"type":"FeatureCollection","features":[]}',
      total: 500,
      totalCount: 500,
    });

    await controller.exportGeoJson({} as never, response as never, request as never);

    expect(response.setHeader).toHaveBeenCalledWith('X-Truncated', 'false');
    expect(response.setHeader).not.toHaveBeenCalledWith('X-Total-Count', expect.anything());
  });

  it('delegates overlap and compliance lookups', () => {
    service.obterSobreposicoes.mockReturnValue({ totalSobreposicoes: 0 });
    service.verificarComplianceCredito.mockReturnValue({ codImovel: 'PE-1' });

    expect(controller.sobreposicoes('PE-1')).toEqual({ totalSobreposicoes: 0 });
    expect(controller.compliance('PE-1')).toEqual({ codImovel: 'PE-1' });
    expect(service.obterSobreposicoes).toHaveBeenCalledWith('PE-1');
    expect(service.verificarComplianceCredito).toHaveBeenCalledWith('PE-1');
  });

  it('does not expose prohibited personal-data keys or columns in listing and exports', async () => {
    const prohibitedFields = new Set([
      'cpf',
      'cnpj',
      'nomeproprietario',
      'nome_proprietario',
      'endereco',
      'telefone',
      'email',
    ]);
    const findProhibitedKeys = (value: unknown): string[] => {
      if (Array.isArray(value)) return value.flatMap(findProhibitedKeys);
      if (typeof value !== 'object' || value === null) return [];
      return Object.entries(value).flatMap(([key, child]) => [
        ...(prohibitedFields.has(key.toLowerCase()) ? [key] : []),
        ...findProhibitedKeys(child),
      ]);
    };

    service.listarGranular.mockResolvedValueOnce({
      meta: { total: 1, page: 1, limit: 1, totalPages: 1 },
      data: [{ codImovel: 'PE-1', municipio: 'Palmares' }],
    });
    const listed = await controller.listar({} as never, response as never);
    expect(findProhibitedKeys(listed)).toEqual([]);

    const geoJsonBody = JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: { codImovel: 'PE-1', municipio: 'Palmares' } }],
    });
    service.exportar.mockResolvedValueOnce({ format: 'geojson', body: geoJsonBody, total: 1 });
    const geoJson = await controller.exportGeoJson(
      {} as never,
      response as never,
      request as never,
    ) as string;
    expect(findProhibitedKeys(JSON.parse(geoJson))).toEqual([]);

    const csvBody = 'codImovel,municipio,modulosFiscais\r\nPE-1,Palmares,1\r\n';
    service.exportar.mockResolvedValueOnce({ format: 'csv', body: csvBody, total: 1 });
    const csv = await controller.exportCsv(
      {} as never,
      response as never,
      request as never,
    ) as string;
    const headers = csv.split('\r\n', 1)[0].split(',').map((header) => header.trim().toLowerCase());
    expect(headers.filter((header) => prohibitedFields.has(header))).toEqual([]);
  });
});
