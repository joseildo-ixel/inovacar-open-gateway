-- S-10: índices que sustentam os filtros `busca` (contém, sem diferenciar maiúsculas)
-- e `municipio` (igualdade sem diferenciar maiúsculas). pg_trgm é extensão "trusted" (PostgreSQL 13+).
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_imoveis_car_cod_imovel_trgm
  ON imoveis_car USING GIN (LOWER(cod_imovel) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_municipio_lower
  ON imoveis_car (LOWER(municipio));
