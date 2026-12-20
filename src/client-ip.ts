import { normalizeIp } from '@nestjs/throttler/dist/ip';

/**
 * Identidade de rede do cliente, a mesma para cotas, falhas de autenticação, monitoramento e
 * auditoria. IPv4 fica como está (inclusive quando chega como ::ffff:a.b.c.d); IPv6 é agrupado em
 * /64, o bloco que um único assinante costuma controlar (senão bastaria trocar de endereço dentro
 * do bloco para ganhar uma cota nova). `ip` deve ser o `req.ip` já resolvido pelo `trust proxy`.
 */
export const clientNetwork = (ip: string | undefined): string => normalizeIp(ip || '0.0.0.0');
