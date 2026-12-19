import type { ExecutionContext } from '@nestjs/common';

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

const profileFromContext = (context: ExecutionContext): ApiProfile =>
  clientOf(context.switchToHttp().getRequest<{ apiClient?: ApiClient }>()).profile;

export const generalLimit = (context: ExecutionContext): number => QUOTAS[profileFromContext(context)].geral;
export const exportLimit = (context: ExecutionContext): number => QUOTAS[profileFromContext(context)].exportacao;
