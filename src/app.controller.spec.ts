import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ImoveisController } from './imoveis.controller';
import { ImoveisService } from './imoveis.service';
import { Imovel } from './imovel.entity';
import { RedisCacheService } from './redis.service';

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
          },
        },
        {
          provide: RedisCacheService,
          useValue: {
            get: jest.fn().mockResolvedValue(null),
            set: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    controller = module.get<ImoveisController>(ImoveisController);
  });

  it('deve retornar health check ativo', () => {
    const res = controller.health();
    expect(res.status).toBe('ok');
  });

  it('deve retornar parecer cadastral preliminar para imóvel ativo', async () => {
    const res = await controller.compliance('PE-2610004-0421D88039B34EC39046266F49BF6C97');
    expect(res.parecerIndicativoPreliminar.cadastroAtivo).toBe(true);
    expect(res.enquadramento).toContain('Pequena Propriedade');
    expect(res.limites).toContain('Não substitui análise de crédito bancário');
    expect(res.fonteOficial).toBe('SICAR/SFB - Palmares/PE');
    expect(res.dadosPessoais).toContain('não contém CPF ou nome');
  });
});