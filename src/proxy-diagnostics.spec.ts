import { DIAGNOSTIC_LIMIT, ProxyDiagnostics } from './proxy-diagnostics';

describe('ProxyDiagnostics', () => {
  const original = process.env.RATE_LIMIT_DIAGNOSTICS;
  afterEach(() => {
    if (original === undefined) delete process.env.RATE_LIMIT_DIAGNOSTICS;
    else process.env.RATE_LIMIT_DIAGNOSTICS = original;
  });

  const addresses = ['198.51.100.23', '172.68.10.1', '10.20.0.5', '127.0.0.1', '2001:db8:abcd:12::9'];
  const request = (forwarded?: string, cf?: string) => ({
    headers: {
      ...(forwarded ? { 'x-forwarded-for': forwarded } : {}),
      ...(cf ? { 'cf-connecting-ip': cf } : {}),
      'x-api-key': 'inv_segredo',
      authorization: 'Bearer token-secreto',
      cookie: 'sessao=cookie-secreto',
      'user-agent': 'agente-identificavel',
    },
    ip: '10.20.0.5',
    socket: { remoteAddress: '127.0.0.1' },
  });
  const run = (req: ReturnType<typeof request>, times = 1) => {
    const log = jest.fn();
    const diagnostics = new ProxyDiagnostics({ log });
    for (let i = 0; i < times; i += 1) diagnostics.record(req, '1');
    return log;
  };

  it.each([undefined, '', 'false', '1'])('fica desligado com RATE_LIMIT_DIAGNOSTICS=%p', (value) => {
    if (value === undefined) delete process.env.RATE_LIMIT_DIAGNOSTICS;
    else process.env.RATE_LIMIT_DIAGNOSTICS = value;
    expect(run(request('198.51.100.23'))).not.toHaveBeenCalled();
  });

  it('indica quantos saltos chegam ao cliente, sem registrar endereços nem chaves', () => {
    process.env.RATE_LIMIT_DIAGNOSTICS = 'true';
    const line = run(request('198.51.100.23, 172.68.10.1, 10.20.0.5', '198.51.100.23')).mock.calls[0][0] as string;
    const event = JSON.parse(line);

    expect(event).toMatchObject({ evento: 'DIAG_PROXY', xffEntradas: 3, saltosAteCfConnectingIp: 3 });
    expect(event.cadeia.map((entry: { rede: string }) => entry.rede)).toEqual(['privada', 'publica', 'publica']);
    expect(event.identidadeUsada).toBe(event.cadeia[0].hash);
    for (const secret of [...addresses, 'inv_segredo', 'token-secreto', 'cookie-secreto', 'agente-identificavel']) {
      expect(line).not.toContain(secret);
    }
    expect(Object.keys(event).sort()).toEqual([
      'amostra', 'cadeia', 'cfConnectingIp', 'evento', 'identidadeUsada', 'saltosAteCfConnectingIp', 'socket', 'trustProxy', 'xffEntradas',
    ]);
  });

  it('usa a mesma identidade das cotas para IPv6 (/64) e tolera entradas inválidas', () => {
    process.env.RATE_LIMIT_DIAGNOSTICS = 'true';
    const line = run(request('lixo, 2001:db8:abcd:12::9', '2001:db8:abcd:12::1')).mock.calls[0][0] as string;
    const event = JSON.parse(line);

    expect(event.saltosAteCfConnectingIp).toBe(1);
    expect(event.cadeia[1]).toMatchObject({ rede: 'invalida', familia: null });
    expect(line).not.toContain('2001:db8');
    expect(line).not.toContain('lixo');
  });

  it('sem cabeçalhos de proxy, informa a ausência', () => {
    process.env.RATE_LIMIT_DIAGNOSTICS = 'true';
    const event = JSON.parse(run(request()).mock.calls[0][0] as string);
    expect(event).toMatchObject({ xffEntradas: 0, cadeia: [], cfConnectingIp: null, saltosAteCfConnectingIp: null });
  });

  it('para depois do limite de linhas por processo', () => {
    process.env.RATE_LIMIT_DIAGNOSTICS = 'true';
    expect(run(request('198.51.100.23'), DIAGNOSTIC_LIMIT + 50)).toHaveBeenCalledTimes(DIAGNOSTIC_LIMIT);
  });
});
