CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE IF NOT EXISTS imoveis_car (
  cod_imovel varchar(100) PRIMARY KEY,
  cod_estado varchar(2) NOT NULL,
  municipio varchar(120) NOT NULL,
  dat_criacao date,
  dat_atualizacao date,
  num_retificacoes integer NOT NULL DEFAULT 0,
  modulos_fiscais decimal(12, 4) NOT NULL,
  ind_tipo varchar(10) NOT NULL,
  des_condicao varchar(150) NOT NULL,
  ind_status varchar(5) NOT NULL,
  num_area_ha decimal(14, 4) NOT NULL,
  geom geometry(MultiPolygon, 4326)
);

CREATE INDEX IF NOT EXISTS idx_imoveis_car_cod_estado ON imoveis_car (cod_estado);
CREATE INDEX IF NOT EXISTS idx_imoveis_car_municipio ON imoveis_car (municipio);
CREATE INDEX IF NOT EXISTS idx_imoveis_car_modulos_fiscais ON imoveis_car (modulos_fiscais);
CREATE INDEX IF NOT EXISTS idx_imoveis_car_des_condicao ON imoveis_car (des_condicao);
CREATE INDEX IF NOT EXISTS idx_imoveis_car_ind_status ON imoveis_car (ind_status);
CREATE INDEX IF NOT EXISTS "IDX_imoveis_car_geom" ON imoveis_car USING GIST (geom);
