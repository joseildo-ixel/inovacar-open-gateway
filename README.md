# InovaCAR Open Gateway — Desafio 3

API pública para consultas granulares dos dados abertos do Cadastro Ambiental Rural (CAR), com armazenamento espacial em PostgreSQL/PostGIS e documentação OpenAPI em `/api/docs`.

## Dados e origem

O conjunto publicado é proveniente da **Base Pública do SICAR / Serviço Florestal Brasileiro (SFB)**, no recorte municipal de **Palmares/PE**. São dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.

Os polígonos rurais e códigos CAR são dados geográficos detalhados que podem ser associados a outras fontes. Portanto, existe risco residual de reidentificação geográfica; a ausência de titularidade e identificadores diretos não elimina a possibilidade de associação com outras fontes. O parecer cadastral e o critério fundiário são preliminares e não substituem análise jurídica, ambiental ou bancária oficial nem garantem elegibilidade ao PRONAF.

## Requisitos

- Node.js 24 e npm
- Docker e Docker Compose

## Executar localmente

1. Instale as dependências:

   ```bash
   npm ci
   ```

2. Inicie PostgreSQL com PostGIS e Redis:

   ```bash
   docker compose up -d
   docker compose ps
   ```

3. Configure as variáveis de ambiente conforme necessário. Os valores abaixo são os padrões do projeto e correspondem ao `docker-compose.yml`:

   | Variável | Padrão | Uso |
   | --- | --- | --- |
   | `PORT` | `3000` | Porta HTTP da API |
   | `DB_HOST` | `localhost` | Host PostgreSQL |
   | `DB_PORT` | `5432` | Porta PostgreSQL |
   | `DB_USER` | `inovacar` | Usuário PostgreSQL |
   | `DB_PASSWORD` | `inovacar_secret_2026` | Senha PostgreSQL |
   | `DB_NAME` | `inovacar_db` | Banco PostgreSQL |
   | `REDIS_HOST` | `localhost` | Host Redis |
   | `REDIS_PORT` | `6379` | Porta Redis |

   Em PowerShell, para substituir valores localmente:

   ```powershell
   $env:DB_HOST = "localhost"
   $env:DB_PORT = "5432"
   $env:DB_USER = "inovacar"
   $env:DB_PASSWORD = "inovacar_secret_2026"
   $env:DB_NAME = "inovacar_db"
   $env:REDIS_HOST = "localhost"
   $env:REDIS_PORT = "6379"
   $env:PORT = "3000"
   ```

4. Inicie a API:

   ```bash
   npm run start:dev
   ```

   Na primeira inicialização, o serviço lê `data/PE_Palmares_AREA_IMOVEL_CSV.csv` e `data/PE_Palmares_AREA_IMOVEL-gpkg-.gpkg`, importa os registros e associa as geometrias a `cod_imovel`. A geometria é armazenada como `geometry(MultiPolygon, 4326)` e indexada por GIST. A tabela oficial `DICIONARIO` do GeoPackage alimenta o endpoint `/api/v1/dicionario`.

## API

Swagger interativo: [http://localhost:3000/api/docs](http://localhost:3000/api/docs)

| Método e rota | Descrição |
| --- | --- |
| `GET /` | Portal público |
| `GET /api/v1/health` | Estado do serviço |
| `GET /api/v1/estatisticas` | Indicadores agregados |
| `GET /api/v1/dicionario` | Metadados oficiais dos campos publicados |
| `GET /api/v1/imoveis?municipio=Palmares&status=AT&page=1&limit=20` | Consulta paginada; filtros `municipio`, `status` e `pequenoProdutor=true` (até 4 MF, critério fundiário preliminar; não determina elegibilidade ao PRONAF) |
| `GET /api/v1/imoveis/bbox?minLon=-35.9&minLat=-8.9&maxLon=-35.3&maxLat=-8.5` | Imóveis que intersectam a caixa delimitadora em longitude/latitude |
| `GET /api/v1/imoveis/geojson` | Exportação de até 500 imóveis em GeoJSON |
| `GET /api/v1/imoveis/csv` | Exportação de até 500 imóveis em CSV |
| `GET /api/v1/compliance/{codImovel}` | Parecer indicativo preliminar da situação cadastral no SICAR |

Exemplo de consulta espacial:

```bash
curl "http://localhost:3000/api/v1/imoveis/bbox?minLon=-35.9&minLat=-8.9&maxLon=-35.3&maxLat=-8.5"
```

O endpoint espacial usa `ST_Intersects` com `ST_MakeEnvelope` em EPSG:4326. Para validar diretamente no PostGIS:

```bash
docker compose exec -T db psql -U inovacar -d inovacar_db -c \
  "SELECT cod_imovel FROM imoveis_car WHERE ST_Intersects(geom, ST_MakeEnvelope(-35.9, -8.9, -35.3, -8.5, 4326));"
```

As consultas de compliance refletem somente os dados cadastrais públicos SICAR/SFB de Palmares/PE. Não constituem decisão de crédito ou validação de passivos ambientais. CPF e nome de proprietários não são disponibilizados pela base pública usada pelo projeto.

## Executar a API em Docker

Com PostgreSQL/PostGIS e Redis iniciados pelo Compose, construa e execute a imagem da API:

```bash
docker compose up -d
docker build -t inovacar-open-gateway .
docker run --rm -p 3000:3000 \
  -e DB_HOST=host.docker.internal \
  -e REDIS_HOST=host.docker.internal \
  inovacar-open-gateway
```

`host.docker.internal` é usado para a API alcançar as portas publicadas pelo Compose no host (Docker Desktop). Os demais parâmetros usam os padrões de desenvolvimento do projeto; substitua credenciais e configurações antes de qualquer implantação real.

## Testes e validação

Os comandos abaixo são executados localmente e também na CI:

```bash
npm run lint
npm run build
npm test
npm run test:e2e
```

## Licença

MIT. Consulte o arquivo [LICENSE](./LICENSE).
