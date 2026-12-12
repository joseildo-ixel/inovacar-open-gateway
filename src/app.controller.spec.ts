import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';
import { Imovel } from './imovel.entity';
import { RedisCacheService } from './redis.service';
import { StreamableFile } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PortalController } from './portal.controller';

describe('ImoveisController (InovaCAR Open Gateway)', () => {
  let controller: ImoveisController;

  const mockImovelAtivo: Partial<Imovel> = {
    codImovel: 'PE-2610004-0421D88039B34EC39046266F49BF6C97',
    codEstado: 'PE',
    municipio: 'Palmares',
    modulosFiscais: 0.0904,
    indStatus: 'AT',
    desCondicao: 'Aguardando análise',
    numAreaHa: 1.2655,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ImoveisController],
      providers: [
        ImoveisService,
        {
          provide: getRepositoryToken(Imovel),
          useValue: {
            count: jest.fn().mockResolvedValue(1919),
            findOne: jest.fn().mockResolvedValue(mockImovelAtivo),
            query: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
          },
        },
        {
          provide: RedisCacheService,
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn().mockResolvedValue(undefined),
            ping: jest.fn().mockResolvedValue(true),
            getStats: jest.fn().mockReturnValue({ hits: 0, misses: 0, errors: 0 }),
          },
        },
      ],
    }).compile();

    controller = module.get<ImoveisController>(ImoveisController);
  });

  describe('Root and portal controllers', () => {
    it('serves the root greeting through the app service', () => {
      const controller = new AppController(new AppService());

      expect(controller.getHello()).toBe('Hello World!');
    });

    it('returns the static portal as an HTML stream', () => {
      const response = new PortalController().getPortal();

      expect(response).toBeInstanceOf(StreamableFile);
      response.getStream().destroy();
    });
  });

  it('deve retornar health check ativo', async () => {
    const res = await controller.health();
    expect(res.status).toBe('ok');
    expect(res.database).toBe('up');
    expect(res.redis).toBe('up');
  });

  it('deve retornar parecer cadastral preliminar para imóvel ativo', async () => {
    const res = await controller.compliance('PE-2610004-0421D88039B34EC39046266F49BF6C97');
    expect(res.parecerIndicativoPreliminar.cadastroAtivo).toBe(true);
    expect(res.enquadramento).toContain('Até 4 módulos fiscais');
    expect(res.classificacaoFundiaria).toBe('PEQUENA_PROPRIEDADE_ATE_4_MF');
    expect(res.criterioFundiario).toContain('nem garante elegibilidade automática ao PRONAF');
    expect(res.condicaoAnalise).toBe('Aguardando análise');
    expect(res.limites).toContain('Não substitui análise jurídica, ambiental ou de crédito bancário');
    expect(res.classificacaoCadastral).toBe('ATIVO_NO_SICAR');
    expect(res.parecerIndicativoPreliminar.nivelRiscoCadastral).toBe('ATIVO_NO_SICAR');
    expect(res.fonteOficial).toBe('SICAR/MGI (Base Pública Municipal - Palmares/PE)');
    expect(res.dataCorte).toBe('2026-12');
    expect(res.dadosPessoais).toContain('sem titularidade, CPF/CNPJ ou endereço residencial');
  });
});