-- S-11: dicionário de dados persistido, para a API não precisar ler o GeoPackage a cada boot.
-- O conteúdo é gravado por `npm run seed` (ou pelo seed automático) com o usuário dono do esquema.
CREATE TABLE IF NOT EXISTS dicionario_dados (
  id integer PRIMARY KEY,
  name_column text NOT NULL,
  type_column text NOT NULL,
  description text NOT NULL,
  character_set text NOT NULL,
  srid integer,
  created_date text
);
