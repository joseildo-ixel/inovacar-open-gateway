-- Chaves de API opcionais (S-05). Apenas o hash SHA-256 da chave é armazenado;
-- a chave em claro é exibida uma única vez na criação (npm run apikey -- create).
CREATE TABLE IF NOT EXISTS api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash char(64) NOT NULL UNIQUE,
  label varchar(120) NOT NULL,
  profile varchar(30) NOT NULL
    CHECK (profile IN ('pesquisador', 'instituicao_financeira', 'administrador')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
