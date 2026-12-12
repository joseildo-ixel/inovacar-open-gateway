import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';

describe('ImoveisController', () => {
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
    controller = new ImoveisController(service as unknown as ImoveisService);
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
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service.exportar.mockResolvedValue({ format: 'csv', body, total: 4 });

    await expect(controller.export(
      { format: 'csv', municipio: 'Palmares', status: 'AT' } as never,
      response as never,
      request as never,
    )).resolves.toBe(body);

    expect(service.exportar).toHaveBeenCalledWith({
      municipio: 'Palmares',
      status: 'AT',
      tipo: undefined,
      pequenoProdutor: undefined,
      format: 'csv',
    });
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'text/csv; charset=utf-8');
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="inovacar-export.csv"',
    );
    const audit = JSON.parse(log.mock.calls[0][0] as string);
    expect(audit).toMatchObject({
      evento: 'EXPORT_AUDIT',
      rota: request.path,
      total: 4,
      ipHash: createHash('sha256').update(request.ip).digest('hex').slice(0, 16),
    });
    expect(JSON.stringify(audit)).not.toContain(request.ip);
    log.mockRestore();
  });

  it('exports GeoJSON through dedicated routes and hashes a fallback IP', async () => {
    const body = '{"type":"FeatureCollection","features":[]}';
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    service.exportar.mockResolvedValue({ format: 'geojson', body, total: 0 });

    await expect(controller.exportGeoJson({} as never, response as never, {
      ip: undefined,
      path: '/api/v1/imoveis/geojson',
    } as never)).resolves.toBe(body);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', 'application/geo+json');
    expect(response.setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="inovacar-export.geojson"',
    );
    expect(JSON.parse(log.mock.calls[0][0] as string).ipHash).toBe(
      createHash('sha256').update('0.0.0.0').digest('hex').slice(0, 16),
    );

    service.exportar.mockResolvedValueOnce({ format: 'csv', body, total: 1 });
    await expect(controller.exportCsv({} as never, response as never, request as never)).resolves.toBe(body);
    expect(service.exportar).toHaveBeenLastCalledWith({
      municipio: undefined,
      status: undefined,
      tipo: undefined,
      pequenoProdutor: undefined,
      format: 'csv',
    });
    log.mockRestore();
  });

  it('delegates overlap and compliance lookups', () => {
    service.obterSobreposicoes.mockReturnValue({ totalSobreposicoes: 0 });
    service.verificarComplianceCredito.mockReturnValue({ codImovel: 'PE-1' });

    expect(controller.sobreposicoes('PE-1')).toEqual({ totalSobreposicoes: 0 });
    expect(controller.compliance('PE-1')).toEqual({ codImovel: 'PE-1' });
    expect(service.obterSobreposicoes).toHaveBeenCalledWith('PE-1');
    expect(service.verificarComplianceCredito).toHaveBeenCalledWith('PE-1');
  });
});
