import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import { auditEvent, auditSalt, hashIp } from './audit';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';

describe('auditoria e pseudonimização de IP (S-15, S-16)', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
    jest.restoreAllMocks();
  });

  describe('sal do HMAC', () => {
    it('usa AUDIT_IP_SALT quando definido', () => {
      process.env.AUDIT_IP_SALT = 'meu-sal';
      expect(hashIp('1.2.3.4')).toBe(createHmac('sha256', 'meu-sal').update('1.2.3.4').digest('hex').slice(0, 16));
    });

    it('fora de produção e sem variável, usa sal aleatório estável no processo e nunca o valor público antigo', () => {
      delete process.env.AUDIT_IP_SALT;
      process.env.NODE_ENV = 'test';
      const salt = auditSalt();
      expect(salt).toMatch(/^[0-9a-f]{64}$/);
      expect(auditSalt()).toBe(salt);
      expect(salt).not.toBe('inovacar-piloto-audit-salt');
      expect(hashIp('1.2.3.4')).not.toBe(
        createHmac('sha256', 'inovacar-piloto-audit-salt').update('1.2.3.4').digest('hex').slice(0, 16),
      );
    });

    it('em produção sem sal não inventa um (o bootstrap já recusa iniciar)', () => {
      delete process.env.AUDIT_IP_SALT;
      process.env.NODE_ENV = 'production';
      expect(auditSalt()).toBe('');
    });
  });

  it('auditEvent não registra IP em claro e inclui perfil e id da chave (nunca a chave)', () => {
    process.env.AUDIT_IP_SALT = 'sal';
    const logger = new Logger('teste');
    const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);

    auditEvent(
      logger,
      'CONSULTA_AUDIT',
      { ip: '203.0.113.9', path: '/x', apiClient: { id: 'id-1', profile: 'pesquisador', label: 'Univ' } },
      { consulta: 'compliance' },
    );

    const texto = log.mock.calls[0][0] as string;
    expect(texto).not.toContain('203.0.113.9');
    expect(JSON.parse(texto)).toMatchObject({
      evento: 'CONSULTA_AUDIT',
      rota: '/x',
      consulta: 'compliance',
      perfil: 'pesquisador',
      chaveId: 'id-1',
    });
  });

  it('requisições anônimas são registradas com perfil anonimo e chaveId nulo', () => {
    const logger = new Logger('teste');
    const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
    auditEvent(logger, 'X', { ip: '1.1.1.1', path: '/p' }, {});
    expect(JSON.parse(log.mock.calls[0][0] as string)).toMatchObject({ perfil: 'anonimo', chaveId: null });
  });

  describe('consultas por código geram trilha de auditoria', () => {
    it('compliance e sobreposições registram evento com o código consultado', async () => {
      const service = { verificarComplianceCredito: jest.fn().mockResolvedValue({}), obterSobreposicoes: jest.fn().mockResolvedValue({}) };
      const moduleRef = await Test.createTestingModule({
        controllers: [ImoveisController],
        providers: [{ provide: ImoveisService, useValue: service }],
      }).compile();
      const controller = moduleRef.get(ImoveisController);
      const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const request = { ip: '198.51.100.7', path: '/api/v1/compliance/PE-1' };

      await controller.compliance('PE-1', request as never);
      await controller.sobreposicoes('PE-2', request as never);

      const eventos = log.mock.calls.map(([texto]) => JSON.parse(texto as string));
      expect(eventos).toEqual([
        expect.objectContaining({ evento: 'CONSULTA_AUDIT', consulta: 'compliance', codImovel: 'PE-1' }),
        expect.objectContaining({ evento: 'CONSULTA_AUDIT', consulta: 'sobreposicoes', codImovel: 'PE-2' }),
      ]);
      expect(JSON.stringify(eventos)).not.toContain('198.51.100.7');
    });
  });
});
