import express from 'express';
import request from 'supertest';
import { resolveTrustProxy } from './trust-proxy';

describe('resolveTrustProxy (S-02)', () => {
  it.each([undefined, '', '  ', 'false', 'FALSE', '0'])('desliga a confiança em proxy para %p', (value) => {
    expect(resolveTrustProxy(value)).toBe(false);
  });

  it('aceita número de saltos e listas de sub-redes', () => {
    expect(resolveTrustProxy('1')).toBe(1);
    expect(resolveTrustProxy('2')).toBe(2);
    expect(resolveTrustProxy('loopback, 10.0.0.0/8')).toBe('loopback, 10.0.0.0/8');
  });

  it('rejeita TRUST_PROXY=true, que permitiria forjar o IP', () => {
    expect(() => resolveTrustProxy('true')).toThrow(/forjar o IP/);
  });

  const ipSeenBy = async (trustProxy: boolean | number | string) => {
    const app = express();
    app.set('trust proxy', trustProxy);
    app.get('/ip', (req, res) => res.json({ ip: req.ip }));
    const response = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.77');
    return (response.body as { ip: string }).ip;
  };

  it('com a configuração padrão, X-Forwarded-For forjado não altera o IP do cliente', async () => {
    expect(await ipSeenBy(resolveTrustProxy(undefined))).not.toBe('203.0.113.77');
  });

  it('documenta a falha anterior: trust proxy=1 sem proxy real aceitava o IP forjado', async () => {
    expect(await ipSeenBy(1)).toBe('203.0.113.77');
  });
});
