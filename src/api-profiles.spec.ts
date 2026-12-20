import type { ExecutionContext } from '@nestjs/common';
import { ANONYMOUS_CLIENT, ApiClient, exportLimit, generalLimit, QUOTAS, quotaMultiplier } from './api-profiles';

const contexto = (apiClient?: ApiClient) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ apiClient }) }) }) as unknown as ExecutionContext;

describe('cotas por perfil (S-05)', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it('anônimo é o perfil padrão e tem a menor cota; perfis com chave têm cotas maiores', () => {
    expect(generalLimit(contexto())).toBe(QUOTAS.anonimo.geral);
    expect(generalLimit(contexto(ANONYMOUS_CLIENT))).toBe(60);
    expect(generalLimit(contexto({ id: 'a', profile: 'pesquisador' }))).toBeGreaterThan(QUOTAS.anonimo.geral);
    expect(generalLimit(contexto({ id: 'b', profile: 'instituicao_financeira' })))
      .toBeGreaterThan(generalLimit(contexto({ id: 'a', profile: 'pesquisador' })));
    expect(exportLimit(contexto())).toBe(10);
    expect(exportLimit(contexto({ id: 'b', profile: 'instituicao_financeira' }))).toBeGreaterThan(10);
  });

  it('multiplicador de teste de carga funciona fora de produção', () => {
    process.env.NODE_ENV = 'test';
    process.env.LOAD_TEST_QUOTA_MULTIPLIER = '1000';
    expect(quotaMultiplier()).toBe(1000);
    expect(generalLimit(contexto())).toBe(60_000);
  });

  it('multiplicador é IGNORADO em produção: a cota nunca é afrouxada por variável', () => {
    process.env.NODE_ENV = 'production';
    process.env.LOAD_TEST_QUOTA_MULTIPLIER = '1000';
    expect(quotaMultiplier()).toBe(1);
    expect(generalLimit(contexto())).toBe(60);
    expect(exportLimit(contexto())).toBe(10);
  });

  it.each(['0', '-3', 'abc', '0.5', ''])('multiplicador inválido %p vale 1', (valor) => {
    process.env.NODE_ENV = 'test';
    process.env.LOAD_TEST_QUOTA_MULTIPLIER = valor;
    expect(quotaMultiplier()).toBe(1);
  });
});
