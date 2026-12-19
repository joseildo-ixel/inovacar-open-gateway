import { Controller, Get, INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Throttle, ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';
import { ApiKeysService, FailedAuthLimiter, generateApiKey, hashApiKey } from './api-keys';
import { exportLimit, generalLimit, QUOTAS } from './api-profiles';
import { parseArgs, run } from './apikey-cli';

describe('chaves de API: geração e hash (S-05)', () => {
  it('gera chaves únicas com 256 bits e prefixo identificável', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a).toMatch(/^inv_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it('armazena apenas hash SHA-256 irreversível, determinístico e diferente da chave', () => {
    const key = generateApiKey();
    expect(hashApiKey(key)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashApiKey(key)).toBe(hashApiKey(key));
    expect(hashApiKey(key)).not.toContain(key.slice(4, 20));
  });
});

describe('FailedAuthLimiter', () => {
  it('bloqueia após o limite de falhas e libera ao fim da janela', () => {
    const limiter = new FailedAuthLimiter(3, 1000);
    for (let i = 0; i < 3; i += 1) limiter.register('1.1.1.1', 0);
    expect(limiter.retryAfterSeconds('1.1.1.1', 500)).toBe(1);
    expect(limiter.retryAfterSeconds('2.2.2.2', 500)).toBe(0);
    expect(limiter.retryAfterSeconds('1.1.1.1', 1001)).toBe(0);
  });
});

@Controller('t')
class TestController {
  @Get('consulta')
  consulta() {
    return { ok: true };
  }

  @Get('export')
  @Throttle({ default: { limit: exportLimit, ttl: 60000 } })
  exportar() {
    return { ok: true };
  }
}

describe('autorização e cotas por perfil (S-05)', () => {
  let app: INestApplication;
  const quotasOriginais = JSON.parse(JSON.stringify(QUOTAS)) as typeof QUOTAS;
  const pesquisadorKey = generateApiKey();
  const bancoKey = generateApiKey();
  const revogadaKey = generateApiKey();
  const expiradaKey = generateApiKey();
  const desconhecidaKey = generateApiKey();
  const query = jest.fn();

  const linhasPorHash: Record<string, unknown[]> = {
    [hashApiKey(pesquisadorKey)]: [{ id: 'id-pesq', label: 'Univ', profile: 'pesquisador', expiresAt: null }],
    [hashApiKey(bancoKey)]: [{ id: 'id-banco', label: 'Banco', profile: 'instituicao_financeira', expiresAt: null }],
    // revogada/expirada: a consulta SQL já as exclui, então não retorna linhas
    [hashApiKey(revogadaKey)]: [],
    [hashApiKey(expiradaKey)]: [],
  };

  beforeAll(() => {
    QUOTAS.anonimo = { geral: 3, exportacao: 1 };
    QUOTAS.pesquisador = { geral: 6, exportacao: 2 };
    QUOTAS.instituicao_financeira = { geral: 12, exportacao: 4 };
  });

  afterAll(() => {
    Object.assign(QUOTAS, quotasOriginais);
  });

  beforeEach(async () => {
    query.mockReset();
    query.mockImplementation((_sql: string, [hash]: [string]) => Promise.resolve(linhasPorHash[hash] ?? []));
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: generalLimit }])],
      controllers: [TestController],
      providers: [
        ApiKeysService,
        { provide: DataSource, useValue: { query } },
        { provide: APP_GUARD, useClass: ApiKeyThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(() => app.close());

  const get = (path: string, key?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return key ? req.set('X-API-Key', key) : req;
  };

  it('anônimo continua com acesso, limitado pela cota anônima, com 429 e Retry-After', async () => {
    for (let i = 0; i < 3; i += 1) await get('/t/consulta').expect(200);
    const bloqueada = await get('/t/consulta').expect(429);
    expect(Number(bloqueada.headers['retry-after'])).toBeGreaterThan(0);
    expect(query).not.toHaveBeenCalled();
  });

  it('chave de pesquisador recebe cota maior que a anônima', async () => {
    for (let i = 0; i < 6; i += 1) await get('/t/consulta', pesquisadorKey).expect(200);
    await get('/t/consulta', pesquisadorKey).expect(429);
  });

  it('instituição financeira tem cota maior que pesquisador, em consulta e exportação', async () => {
    for (let i = 0; i < 12; i += 1) await get('/t/consulta', bancoKey).expect(200);
    await get('/t/consulta', bancoKey).expect(429);
    for (let i = 0; i < 4; i += 1) await get('/t/export', bancoKey).expect(200);
    await get('/t/export', bancoKey).expect(429);
  });

  it('exportação anônima usa a cota de exportação, menor que a de consulta', async () => {
    await get('/t/export').expect(200);
    await get('/t/export').expect(429);
    await get('/t/consulta').expect(200);
  });

  it('a cota da chave é independente da cota anônima do mesmo IP', async () => {
    for (let i = 0; i < 3; i += 1) await get('/t/consulta').expect(200);
    await get('/t/consulta').expect(429);
    await get('/t/consulta', pesquisadorKey).expect(200);
  });

  it('X-Forwarded-For forjado não cria novas cotas (S-02) nem para anônimos nem para chaves', async () => {
    for (let i = 0; i < 3; i += 1) await get('/t/consulta').set('X-Forwarded-For', `10.0.0.${i}`).expect(200);
    await get('/t/consulta').set('X-Forwarded-For', '10.9.9.9').expect(429);
  });

  it.each([
    ['malformada', 'inv_curta'],
    ['sem prefixo', 'x'.repeat(47)],
    ['desconhecida', desconhecidaKey],
    ['revogada', revogadaKey],
    ['expirada', expiradaKey],
  ])('chave %s responde 401 e não cai para acesso anônimo', async (_nome, chave) => {
    const resposta = await get('/t/consulta', chave).expect(401);
    expect(JSON.stringify(resposta.body)).not.toContain(chave);
  });

  it('chaves malformadas nem chegam a consultar o banco', async () => {
    await get('/t/consulta', 'inv_curta').expect(401);
    expect(query).not.toHaveBeenCalled();
  });

  it('consulta do banco é cacheada por chave (não consulta a cada requisição)', async () => {
    await get('/t/consulta', pesquisadorKey).expect(200);
    await get('/t/consulta', pesquisadorKey).expect(200);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('o banco recebe apenas o hash, nunca a chave em claro', async () => {
    await get('/t/consulta', pesquisadorKey).expect(200);
    const [, params] = query.mock.calls[0] as [string, string[]];
    expect(params).toEqual([hashApiKey(pesquisadorKey)]);
    expect(JSON.stringify(query.mock.calls)).not.toContain(pesquisadorKey);
  });

  it('excesso de chaves inválidas pelo mesmo IP gera 429 antes de consultar o banco', async () => {
    for (let i = 0; i < 20; i += 1) await get('/t/consulta', generateApiKey()).expect(401);
    query.mockClear();
    const resposta = await get('/t/consulta', generateApiKey()).expect(429);
    expect(Number(resposta.headers['retry-after'])).toBeGreaterThan(0);
    expect(query).not.toHaveBeenCalled();
  });
});

describe('CLI de chaves', () => {
  const client = { query: jest.fn() };
  const out: string[] = [];
  const log = (m: string) => out.push(m);

  beforeEach(() => {
    client.query.mockReset();
    out.length = 0;
  });

  it('cria chave: grava só o hash e exibe a chave uma vez', async () => {
    client.query.mockResolvedValue({ rows: [{ id: 'uuid-1', expires_at: new Date('2027-01-01') }] });

    await run(['create', '--label', 'Banco X', '--profile', 'instituicao_financeira', '--days', '90'], client, log);

    const [sql, params] = client.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('INSERT INTO api_keys');
    const exibida = out.find((l) => l.startsWith('inv_')) as string;
    expect(params[0]).toBe(hashApiKey(exibida));
    expect(JSON.stringify(params)).not.toContain(exibida);
    expect(params.slice(1)).toEqual(['Banco X', 'instituicao_financeira', 90]);
  });

  it('valida perfil, rótulo e validade', async () => {
    await expect(run(['create', '--label', 'x', '--profile', 'anonimo'], client, log)).rejects.toThrow('--profile');
    await expect(run(['create', '--profile', 'pesquisador'], client, log)).rejects.toThrow('--label');
    await expect(
      run(['create', '--label', 'x', '--profile', 'pesquisador', '--days', '0'], client, log),
    ).rejects.toThrow('--days');
    expect(client.query).not.toHaveBeenCalled();
  });

  it('revoga e lista chaves; comando desconhecido falha', async () => {
    client.query.mockResolvedValueOnce({ rowCount: 1 });
    await run(['revoke', '--id', 'uuid-1'], client, log);
    expect(out[0]).toContain('revogada');
    client.query.mockResolvedValueOnce({
      rows: [{ id: 'u', label: 'L', profile: 'pesquisador', expires_at: null, revoked_at: null }],
    });
    await run(['list'], client, log);
    expect(out[1]).toContain('pesquisador');
    await expect(run(['nada'], client, log)).rejects.toThrow('Uso:');
    expect(() => parseArgs(['create', '--label'])).toThrow('Argumento inválido');
  });
});
