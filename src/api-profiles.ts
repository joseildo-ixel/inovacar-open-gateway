import { applyDecorators, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

/** Perfis de consumo. `anonimo` é usado quando nenhuma chave de API é enviada. */
export const KEY_PROFILES = ['pesquisador', 'instituicao_financeira', 'administrador'] as const;
export type ApiProfile = 'anonimo' | (typeof KEY_PROFILES)[number];

export interface ApiClient {
  /** id da chave (uuid) ou null para anônimo */
  id: string | null;
  profile: ApiProfile;
  label?: string;
}

export const ANONYMOUS_CLIENT: ApiClient = { id: null, profile: 'anonimo' };

/** Cotas por minuto. `geral` vale para consultas; `exportacao` para /imoveis/export|geojson|csv. */
export const QUOTAS: Record<ApiProfile, { geral: number; exportacao: number }> = {
  anonimo: { geral: 60, exportacao: 10 },
  pesquisador: { geral: 300, exportacao: 30 },
  instituicao_financeira: { geral: 1200, exportacao: 60 },
  administrador: { geral: 600, exportacao: 60 },
};

export const clientOf = (request: { apiClient?: ApiClient }): ApiClient =>
  request.apiClient ?? ANONYMOUS_CLIENT;

/**
 * Multiplicador de cota para testes de carga (LOAD_TEST_QUOTA_MULTIPLIER). Ignorado em
 * NODE_ENV=production: o rate limit nunca pode ser afrouxado por variável em produção.
 */
export const quotaMultiplier = (): number => {
  if (process.env.NODE_ENV === 'production') return 1;
  const configured = Number(process.env.LOAD_TEST_QUOTA_MULTIPLIER);
  return Number.isFinite(configured) && configured >= 1 ? configured : 1;
};

const profileFromContext = (context: ExecutionContext): ApiProfile =>
  clientOf(context.switchToHttp().getRequest<{ apiClient?: ApiClient }>()).profile;

export const generalLimit = (context: ExecutionContext): number =>
  QUOTAS[profileFromContext(context)].geral * quotaMultiplier();
export const exportLimit = (context: ExecutionContext): number =>
  QUOTAS[profileFromContext(context)].exportacao * quotaMultiplier();

/** Metadado que separa o contador de exportações do contador de consultas. */
export const QUOTA_BUCKET = 'inovacar:quota-bucket';

/** Rotas de exportação: uma única cota por cliente, somando todos os formatos e caminhos. */
export const ExportQuota = () =>
  applyDecorators(SetMetadata(QUOTA_BUCKET, 'exportacao'), Throttle({ default: { limit: exportLimit, ttl: 60000 } }));
