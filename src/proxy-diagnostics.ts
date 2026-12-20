import { BlockList, isIP } from 'node:net';
import type { Logger } from '@nestjs/common';
import { hashIp } from './audit';
import { clientNetwork } from './client-ip';

/** Linhas por processo: o bastante para medir a cadeia, sem encher o log. */
export const DIAGNOSTIC_LIMIT = 100;
const MAX_ENTRIES = 10;

const privateRanges = new BlockList();
for (const [address, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) {
  privateRanges.addSubnet(address, prefix, 'ipv4');
}
privateRanges.addAddress('::1', 'ipv6');
privateRanges.addSubnet('fc00::', 7, 'ipv6');
privateRanges.addSubnet('fe80::', 10, 'ipv6');

export interface ProxyRequest {
  headers: Record<string, unknown>;
  ip?: string;
  socket?: { remoteAddress?: string };
}

const describeAddress = (address: string | undefined) => {
  const version = isIP(address ?? '');
  if (!version) return { rede: 'invalida', familia: null, hash: hashIp(address) };
  return {
    rede: privateRanges.check(address as string, version === 4 ? 'ipv4' : 'ipv6') ? 'privada' : 'publica',
    familia: `ipv${version}`,
    hash: hashIp(address),
  };
};

/**
 * Diagnóstico da cadeia de proxies, para escolher TRUST_PROXY com base em medição. Desligado por
 * padrão (RATE_LIMIT_DIAGNOSTICS=true liga). Registra só HMACs e classes de rede, nunca endereços.
 *
 * `posicao` conta X-Forwarded-For da direita para a esquerda, como o número de saltos do Express:
 * `saltosAteCfConnectingIp` é o TRUST_PROXY que faria `req.ip` ser o cliente visto pelo Cloudflare.
 */
export class ProxyDiagnostics {
  private logged = 0;

  constructor(private readonly logger: Pick<Logger, 'log'>) {}

  record(req: ProxyRequest, trustProxy: string | undefined = process.env.TRUST_PROXY): void {
    if (process.env.RATE_LIMIT_DIAGNOSTICS !== 'true' || this.logged >= DIAGNOSTIC_LIMIT) return;
    this.logged += 1;
    const forwarded = req.headers['x-forwarded-for'];
    const entries = typeof forwarded === 'string' ? forwarded.split(',').map((entry) => entry.trim()) : [];
    const header = req.headers['cf-connecting-ip'];
    const cloudflare = typeof header === 'string' && isIP(header.trim()) ? clientNetwork(header.trim()) : null;
    const chain = entries.slice(-MAX_ENTRIES).reverse().map((address, index) => ({
      posicao: index + 1,
      ...describeAddress(address),
      igualCfConnectingIp: cloudflare !== null && clientNetwork(address) === cloudflare,
    }));
    this.logger.log(JSON.stringify({
      evento: 'DIAG_PROXY',
      amostra: this.logged,
      trustProxy: trustProxy?.trim() || 'false',
      socket: describeAddress(req.socket?.remoteAddress),
      xffEntradas: entries.length,
      cadeia: chain,
      cfConnectingIp: cloudflare === null ? null : hashIp(cloudflare),
      saltosAteCfConnectingIp: chain.find((entry) => entry.igualCfConnectingIp)?.posicao ?? null,
      identidadeUsada: hashIp(req.ip),
    }));
  }
}
