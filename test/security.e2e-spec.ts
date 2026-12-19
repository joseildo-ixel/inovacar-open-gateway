import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { App } from 'supertest/types';
import { Repository } from 'typeorm';
import { generateApiKey, hashApiKey } from '../src/api-keys';
import { AppModule } from '../src/app.module';
import { Imovel } from '../src/imovel.entity';
import { configureApp } from '../src/main';
import { RedisCacheService } from '../src/redis.service';

const runRealE2e = process.env.RUN_REAL_E2E === 'true';
const describeRealE2e = runRealE2e ? describe : describe.skip;

/**
 * Testes de segurança contra a aplicação real (PostGIS + Redis), com a mesma configuração
 * de produção (`configureApp`: helmet, CORS, validação). Mapeados em docs/seguranca/AUDITORIA.md.
 */
describeRealE2e('Segurança (aplicação real)', () => {
  let app: INestApplication<App>;
  let repository: Repository<Imovel>;
  let redis: RedisCacheService;
  const bancoKey = generateApiKey();
  const pesquisadorKey = generateApiKey();
  let totalInicial = 0;

  const get = (path: string, key: string | null = bancoKey) => {
    const req = request(app.getHttpServer()).get(path);
    return key ? req.set('X-API-Key', key) : req;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const nest = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(nest);
    await nest.init();
    app = nest as unknown as INestApplication<App>;
    repository = nest.get<Repository<Imovel>>(getRepositoryToken(Imovel));
    redis = nest.get(RedisCacheService);
    for (let attempt = 0; attempt < 20 && !(await redis.ping()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await redis.invalidateByPrefix('throttle:');
    await repository.manager.query(
      `INSERT INTO api_keys (key_hash, label, profile, expires_at) VALUES
        ($1, 'sec-e2e banco', 'instituicao_financeira', now() + interval '1 day'),
        ($2, 'sec-e2e pesquisador', 'pesquisador', now() + interval '1 day')`,
      [hashApiKey(bancoKey), hashApiKey(pesquisadorKey)],
    );
    totalInicial = await repository.count();
  });

  afterAll(async () => {
    await repository.manager.query(`DELETE FROM api_keys WHERE label LIKE 'sec-e2e %'`);
    await redis.invalidateByPrefix('throttle:');
    await app.close();
  });

  describe('cabeçalhos HTTP (A05 configuração insegura)', () => {
    it('envia CSP, HSTS, nosniff, referrer-policy e anti-framing; não revela o framework', async () => {
      const { headers } = await get('/api/v1/health').expect(200);
      expect(headers['content-security-policy']).toContain("default-src 'self'");
      expect(headers['content-security-policy']).not.toContain('unsafe-inline');
      expect(headers['content-security-policy']).not.toContain('unpkg');
      expect(headers['content-security-policy']).toContain("frame-ancestors 'self'");
      expect(headers['strict-transport-security']).toMatch(/max-age=\d+/);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBeDefined();
      expect(headers['x-powered-by']).toBeUndefined();
    });

    it('CORS só libera a origem configurada', async () => {
      const permitida = await get('/api/v1/health').set('Origin', 'http://localhost:3000');
      expect(permitida.headers['access-control-allow-origin']).toBe('http://localhost:3000');
      const negada = await get('/api/v1/health').set('Origin', 'https://evil.example');
      expect(negada.headers['access-control-allow-origin']).not.toBe('https://evil.example');
      expect(negada.headers['access-control-allow-origin']).not.toBe('*');
    });

    it('erros não vazam stack trace, SQL nem caminhos de arquivo', async () => {
      const respostas = [
        await get('/api/v1/compliance/PE-INEXISTENTE-000').expect(404),
        await get('/api/v1/imoveis?limit=abc').expect(400),
        await get('/api/v1/rota-que-nao-existe').expect(404),
      ];
      for (const { text } of respostas) {
        expect(text).not.toMatch(/\bat \S+ \(|node_modules|SELECT |imoveis_car|\.ts:\d+|QueryFailedError/);
      }
    });
  });

  describe('injeção (A03): SQL em filtros, ordenação, funções espaciais e caminhos', () => {
    const payloads = [
      "' OR '1'='1",
      "'; DROP TABLE imoveis_car; --",
      "1) UNION SELECT cod_imovel FROM imoveis_car --",
      "x' AND (SELECT pg_sleep(5)) IS NULL --",
      '${jndi:ldap://evil/a}',
      '{{7*7}}',
      '../../etc/passwd',
      '%00',
      '\\',
    ];

    it.each(payloads)('busca/municipio/codImovel com %p nunca causa erro 500 nem acesso indevido', async (payload) => {
      const inicio = Date.now();
      for (const campo of ['busca', 'municipio', 'codImovel']) {
        const resposta = await get(`/api/v1/imoveis?${campo}=${encodeURIComponent(payload)}`);
        expect([200, 400]).toContain(resposta.status);
        if (resposta.status === 200) expect(resposta.body.meta.total).toBe(0);
      }
      expect(Date.now() - inicio).toBeLessThan(4000); // pg_sleep não foi executado
    });

    it.each(payloads)('parâmetro de caminho %p é rejeitado ou não encontrado, nunca interpretado', async (payload) => {
      for (const rota of ['compliance', 'imoveis']) {
        const caminho = rota === 'imoveis'
          ? `/api/v1/imoveis/${encodeURIComponent(payload)}/sobreposicoes`
          : `/api/v1/compliance/${encodeURIComponent(payload)}`;
        const { status } = await get(caminho);
        expect([400, 404]).toContain(status);
      }
    });

    it('enums, formato, coordenadas e cursor fora do domínio são rejeitados (400)', async () => {
      for (const consulta of [
        'status=AT%27%20OR%201=1',
        'tipo=XXX',
        'indStatus=ZZ',
        'classificacaoFundiaria=qualquer',
        'format=exe',
        'minLon=abc&minLat=0&maxLon=1&maxLat=1',
        'minLon=-181&minLat=0&maxLon=1&maxLat=1',
        'minLon=1&minLat=0&maxLon=0&maxLat=1',
        "cursor=%27%3BDROP%20TABLE%20x%3B--",
        'limit=101',
        'page=0',
        'campoInexistente=1',
      ]) {
        const { status } = await get(`/api/v1/imoveis?${consulta}`);
        expect(status).toBe(400);
      }
      await get('/api/v1/imoveis/export?format=exe').expect(400);
    });

    it('após todas as tentativas a tabela continua íntegra', async () => {
      expect(await repository.count()).toBe(totalInicial);
    });
  });

  describe('limites de consulta (B: proteção da infraestrutura)', () => {
    it('bbox do planeta, de um estado inteiro e filtros-bbox gigantes retornam 400', async () => {
      await get('/api/v1/imoveis/bbox?minLon=-180&minLat=-90&maxLon=180&maxLat=90').expect(400);
      await get('/api/v1/imoveis/bbox?minLon=-45&minLat=-12&maxLon=-34&maxLat=-7').expect(400);
      await get('/api/v1/imoveis?minLon=-180&minLat=-90&maxLon=180&maxLat=90').expect(400);
      await get('/api/v1/imoveis/export?minLon=-180&minLat=-90&maxLon=180&maxLat=90').expect(400);
    });

    it('bbox municipal é aceita, paginada e limitada', async () => {
      const { body } = await get('/api/v1/imoveis/bbox?minLon=-35.6&minLat=-8.8&maxLon=-35.5&maxLat=-8.7&limit=5').expect(200);
      expect(body.features.length).toBeLessThanOrEqual(5);
    });

    it('paginação profunda por OFFSET é recusada e o cursor é o caminho', async () => {
      const profunda = await get('/api/v1/imoveis?page=500&limit=100').expect(400);
      expect(profunda.body.message).toContain('cursor');
      const { body } = await get('/api/v1/imoveis?limit=2').expect(200);
      expect(body.meta.nextCursor).toEqual(expect.any(String));
      await get(`/api/v1/imoveis?limit=2&cursor=${body.meta.nextCursor}`).expect(200);
    });

    it('exportação é limitada a 500 registros e informa truncamento', async () => {
      const resposta = await get('/api/v1/imoveis/csv').expect(200);
      const linhas = resposta.text.trim().split(/\r?\n/).length - 1;
      expect(linhas).toBeLessThanOrEqual(500);
      expect(['true', 'false']).toContain(resposta.headers['x-truncated']);
    });

    it('sobreposições respondem rápido (índice GiST) e com no máximo 100 resultados', async () => {
      const [{ cod_imovel: codigo }] = (await repository.manager.query(
        'SELECT cod_imovel FROM imoveis_car WHERE geom IS NOT NULL ORDER BY num_area_ha DESC LIMIT 1',
      )) as Array<{ cod_imovel: string }>;
      const inicio = Date.now();
      const { body } = await get(`/api/v1/imoveis/${codigo}/sobreposicoes`).expect(200);
      expect(Date.now() - inicio).toBeLessThan(5000);
      expect(body.sobreposicoes.length).toBeLessThanOrEqual(100);
    });
  });

  describe('autenticação e autorização por perfil (A01/A02/A04)', () => {
    it('sem chave: acesso anônimo; chave inválida: 401; chave válida: 200', async () => {
      await get('/api/v1/dicionario', null).expect(200);
      await get('/api/v1/dicionario', 'inv_chave-falsa').expect(401);
      await get('/api/v1/dicionario', generateApiKey()).expect(401);
      await get('/api/v1/dicionario', pesquisadorKey).expect(200);
    });

    it('chave revogada deixa de funcionar assim que o cache local expira', async () => {
      const revogada = generateApiKey();
      await repository.manager.query(
        `INSERT INTO api_keys (key_hash, label, profile, revoked_at) VALUES ($1, 'sec-e2e revogada', 'pesquisador', now())`,
        [hashApiKey(revogada)],
      );
      await get('/api/v1/dicionario', revogada).expect(401);
    });

    it('dados pessoais não existem nas respostas (minimização LGPD)', async () => {
      const { text } = await get('/api/v1/imoveis?limit=50').expect(200);
      expect(text).not.toMatch(/"(cpf|cnpj|nome|titular|proprietario|email|telefone|endereco)"/i);
      expect(text).not.toMatch(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/);
    });
  });

  describe('rate limit por perfil, com 429 e Retry-After (B)', () => {
    it('anônimo é limitado a 60/min; pesquisador com chave tem cota maior', async () => {
      await redis.invalidateByPrefix('throttle:');
      let ultimoAnonimo = 0;
      let bloqueada;
      for (let i = 0; i < 62 && ultimoAnonimo !== 429; i += 1) {
        bloqueada = await get('/api/v1/dicionario', null);
        ultimoAnonimo = bloqueada.status;
      }
      expect(ultimoAnonimo).toBe(429);
      expect(Number(bloqueada?.headers['retry-after'])).toBeGreaterThan(0);
      expect(bloqueada?.headers['retry-after']).toBeDefined();

      // mesma rota, mesma máquina, com chave: segue funcionando (cota própria da chave)
      await get('/api/v1/dicionario', pesquisadorKey).expect(200);
    });

    it('exportação anônima tem cota menor (10/min) que a das consultas', async () => {
      await redis.invalidateByPrefix('throttle:');
      const status: number[] = [];
      for (let i = 0; i < 12; i += 1) status.push((await get('/api/v1/imoveis/csv?municipio=Palmares', null)).status);
      expect(status.filter((s) => s === 200)).toHaveLength(10);
      expect(status.slice(10)).toEqual([429, 429]);
    });

    it('X-Forwarded-For forjado não zera a cota (S-02)', async () => {
      await redis.invalidateByPrefix('throttle:');
      const resultados: number[] = [];
      for (let i = 0; i < 12; i += 1) {
        resultados.push((await get('/api/v1/imoveis/csv?municipio=Palmares', null).set('X-Forwarded-For', `198.51.100.${i}`)).status);
      }
      expect(resultados.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
    });
  });
});
