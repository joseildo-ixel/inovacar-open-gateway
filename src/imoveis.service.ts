import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import * as fs from 'fs';
import * as path from 'path';
import csv = require('csv-parser');
import { Imovel } from './imovel.entity';
import { RedisCacheService } from './redis.service';

@Injectable()
export class ImoveisService implements OnModuleInit {
  private readonly logger = new Logger(ImoveisService.name);

  constructor(
    @InjectRepository(Imovel)
    private readonly imovelRepo: Repository<Imovel>,
    private readonly cache: RedisCacheService,
  ) {}

  async onModuleInit() {
    const count = await this.imovelRepo.count();
    if (count === 0) {
      await this.importarCsvPalmares();
    } else {
      this.logger.log(`Base CAR pronta com ${count} imóveis indexados.`);
    }
  }

  private async importarCsvPalmares(): Promise<void> {
    const filePath = path.join(process.cwd(), 'data', 'PE_Palmares_AREA_IMOVEL_CSV.csv');
    if (!fs.existsSync(filePath)) {
      this.logger.warn(`Arquivo CSV não encontrado em ${filePath}`);
      return;
    }

    const registros: Imovel[] = [];
    const parseDecimal = (val: string) => (val ? parseFloat(val.replace(',', '.')) || 0 : 0);
    const parseDate = (val: string) => (val && val.trim().length >= 10 ? val.trim().substring(0, 10) : null);

    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(filePath, { encoding: 'utf8' })
        .pipe(
          csv({
            separator: ';',
            mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '').trim(),
          }),
        )
        .on('data', (row) => {
          const codImovel = row.cod_imovel?.trim();
          if (!codImovel) return;

          const imovel = this.imovelRepo.create({
            codImovel,
            codEstado: row.cod_estado?.trim() || 'PE',
            municipio: row.municipio?.trim() || 'Palmares',
            datCriacao: parseDate(row.dat_criaca),
            datAtualizacao: parseDate(row.dat_atuali),
            numRetificacoes: parseInt(row.num_retific, 10) || 0,
            modulosFiscais: parseDecimal(row.mod_fiscal),
            indTipo: row.ind_tipo?.trim() || 'IRU',
            desCondicao: row.des_condic?.trim() || 'Não informado',
            indStatus: row.ind_status?.trim() || 'PE',
            numAreaHa: parseDecimal(row.num_area),
          });
          registros.push(imovel);
        })
        .on('end', resolve)
        .on('error', reject);
    });

    if (registros.length > 0) {
      await this.imovelRepo.save(registros, { chunk: 500 });
    }
    this.logger.log(`Importação concluída: ${registros.length} imóveis reais de Palmares/PE carregados!`);
  }

  async listarGranular(filtros: {
    municipio?: string;
    status?: string;
    pequenoProdutor?: boolean;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(filtros.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filtros.limit) || 20));
    const cacheKey = `imoveis:${filtros.municipio || 'all'}:${filtros.status || 'all'}:${Boolean(filtros.pequenoProdutor)}:${page}:${limit}`;

    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_HIT' };
    }

    const qb = this.imovelRepo.createQueryBuilder('i');

    if (filtros.municipio) {
      qb.andWhere('LOWER(i.municipio) = LOWER(:municipio)', { municipio: filtros.municipio });
    }
    if (filtros.status) {
      qb.andWhere('i.indStatus = :status', { status: filtros.status.toUpperCase() });
    }
    if (filtros.pequenoProdutor) {
      qb.andWhere('i.modulosFiscais <= :maxModulos', { maxModulos: 4 });
    }

    const [items, total] = await qb
      .orderBy('i.datAtualizacao', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    const response = {
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        lgpdNotice: 'Dados pessoais de proprietários anonimizados conforme Lei nº 13.709/2018 (LGPD).',
      },
      data: items,
    };

    await this.cache.set(cacheKey, response, 120);
    return { ...response, sourceCache: 'POSTGRES_DB' };
  }

  async verificarComplianceCredito(codImovel: string) {
    const cacheKey = `compliance:${codImovel.trim()}`;
    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_HIT' };
    }

    const imovel = await this.imovelRepo.findOne({ where: { codImovel: codImovel.trim() } });
    if (!imovel) {
      throw new NotFoundException(`Imóvel CAR ${codImovel} não encontrado na base.`);
    }

    const elegivelCreditoVerde = imovel.indStatus === 'AT';
    const agricultorFamiliar = Number(imovel.modulosFiscais) <= 4;

    const result = {
      codImovel: imovel.codImovel,
      municipio: `${imovel.municipio}/${imovel.codEstado}`,
      statusCadastral: imovel.indStatus,
      condicaoAnalise: imovel.desCondicao,
      enquadramento: agricultorFamiliar ? 'Pequena Propriedade (<= 4 Módulos Fiscais)' : 'Média/Grande Propriedade',
      areaHectares: Number(imovel.numAreaHa),
      modulosFiscais: Number(imovel.modulosFiscais),
      parecerEsgBancario: {
        elegivelPronafCreditoRural: elegivelCreditoVerde,
        nivelRiscoAmbiental: elegivelCreditoVerde ? 'BAIXO' : 'ALTO_PENDENCIA_CADASTRAL',
        recomendacao: elegivelCreditoVerde
          ? 'Cadastro ativo no SICAR. Apto para prosseguir com análise de crédito rural sustentável.'
          : 'Cadastro pendente ou suspenso. Necessária retificação via Módulo MIR antes da contratação.',
      },
      consultadoEm: new Date().toISOString(),
    };

    await this.cache.set(cacheKey, result, 300);
    return { ...result, sourceCache: 'POSTGRES_DB' };
  }

  async obterEstatisticas() {
    const cacheKey = 'estatisticas:geral';
    const cached = await this.cache.get<Record<string, unknown>>(cacheKey);
    if (cached) {
      return { ...cached, sourceCache: 'REDIS_HIT' };
    }

    const total = await this.imovelRepo.count();
    const ativos = await this.imovelRepo.count({ where: { indStatus: 'AT' } });
    const pendentes = await this.imovelRepo.count({ where: { indStatus: 'PE' } });
    const pequenos = await this.imovelRepo
      .createQueryBuilder('i')
      .where('i.modulosFiscais <= 4')
      .getCount();

    const stats = {
      totalImoveisIndexados: total,
      ativos: ativos,
      pendentes: pendentes,
      outrosStatus: total - ativos - pendentes,
      pequenosProdutoresAte4Modulos: pequenos,
      percentualAgriculturaFamiliar: total > 0 ? Number(((pequenos / total) * 100).toFixed(2)) : 0,
    };

    await this.cache.set(cacheKey, stats, 300);
    return { ...stats, sourceCache: 'POSTGRES_DB' };
  }
}