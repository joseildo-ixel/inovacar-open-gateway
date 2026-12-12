# InovaCAR Open Gateway — Desafio 3

## Demo ao Vivo em Produção — ConsultaCAR Palmares

Ambiente publicado no plano gratuito da nuvem, com Render para a aplicação, Neon PostgreSQL/PostGIS para dados espaciais e Render Redis para cache:

- **Portal Web & Mapa Interativo** — 1.919 imóveis rurais reais de Palmares/PE: https://consultacar-palmares.onrender.com/
- **Documentação Interativa OpenAPI / Swagger**: https://consultacar-palmares.onrender.com/api/docs
- **Health Check** — PostgreSQL/PostGIS + Redis: https://consultacar-palmares.onrender.com/api/v1/health

> Por estar hospedado no plano gratuito do Render, a primeira requisição após um período de inatividade pode levar cerca de **30 a 50 segundos** para despertar a instância. Após a ativação, as consultas subsequentes utilizam cache em memória no Redis, com respostas geralmente inferiores a **20 ms**.

## Resumo Executivo

**Problema:** acessar dados espaciais do CAR/SICAR de forma granular exige lidar com bases extensas e ferramentas especializadas. **Solução:** este gateway oferece consultas por imóvel, filtros, recortes espaciais e parecer cadastral indicativo por uma API pública. **Impacto:** Palmares/PE, com 1.919 imóveis, funciona como piloto escalável para demonstrar acesso direto aos dados do Desafio 3 do InovaCAR.
Palmares/PE foi selecionado como município-piloto por ser polo regional da Mata Sul pernambucana, possuir uma malha fundiária diversificada com 1.919 imóveis rurais na base pública do SICAR/SFB e representar fielmente a realidade dos pequenos e médios produtores do Nordeste antes da expansão estadual.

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

3. Crie seu arquivo local de configuração a partir do exemplo:

   ```powershell
   Copy-Item .env.example .env
   ```

   Revise os valores de banco de dados para corresponder ao serviço PostgreSQL em uso. O exemplo contém valores ilustrativos; não compartilhe nem publique seu `.env`.

   | Variável | Valor ilustrativo | Uso |
   | --- | --- | --- |
   | `PORT` | `3000` | Porta HTTP da API |
   | `DB_HOST` | `localhost` | Host PostgreSQL |
   | `DB_PORT` | `5432` | Porta PostgreSQL |
   | `DB_USER` | `postgres` | Usuário PostgreSQL |
   | `DB_PASSWORD` | `alterar_senha_local` | Senha PostgreSQL; substitua por uma senha local |
   | `DB_NAME` | `inovacar` | Banco PostgreSQL |
   | `REDIS_HOST` | `localhost` | Host Redis |
   | `REDIS_PORT` | `6379` | Porta Redis |
   | `CORS_ORIGIN` | `*` | Origem permitida pelo CORS |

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

Exemplos de resposta para o mesmo imóvel público de Palmares. O campo `geom` foi omitido da listagem para manter o exemplo compacto; tempos, timestamp e origem do cache variam entre consultas.

```bash
curl "http://localhost:3000/api/v1/imoveis?busca=PE-2610004-0421D88039B34EC39046266F49BF6C97&page=1&limit=1"
```

```json
{
  "meta": {
    "total": 1,
    "page": 1,
    "limit": 1,
    "totalPages": 1,
    "lgpdNotice": "Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos."
  },
  "data": [
    {
      "codImovel": "PE-2610004-0421D88039B34EC39046266F49BF6C97",
      "codEstado": "PE",
      "municipio": "Palmares",
      "datCriacao": "2019-10-10",
      "datAtualizacao": "2026-04-17",
      "numRetificacoes": 0,
      "modulosFiscais": 0.0904,
      "classificacaoFundiaria": "PEQUENA_PROPRIEDADE_ATE_4_MF",
      "indTipo": "IRU",
      "desCondicao": "Aguardando análise",
      "indStatus": "AT",
      "numAreaHa": 1.2655
    }
  ],
  "sourceCache": "POSTGIS_DB",
  "responseTimeMs": 12,
  "fonte": "SICAR/MGI (Base Pública Municipal - Palmares/PE)",
  "dataCorte": "2026-12",
  "nota": "Dado estritamente informativo/cadastral e não substitui análise jurídica ou ambiental oficial."
}
```

```bash
curl "http://localhost:3000/api/v1/compliance/PE-2610004-0421D88039B34EC39046266F49BF6C97"
```

```json
{
  "codImovel": "PE-2610004-0421D88039B34EC39046266F49BF6C97",
  "municipio": "Palmares/PE",
  "statusCadastral": "AT",
  "condicaoAnalise": "Aguardando análise",
  "enquadramento": "Até 4 módulos fiscais (critério fundiário preliminar)",
  "classificacaoFundiaria": "PEQUENA_PROPRIEDADE_ATE_4_MF",
  "criterioFundiario": "O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF.",
  "areaHectares": 1.2655,
  "modulosFiscais": 0.0904,
  "classificacaoCadastral": "ATIVO_NO_SICAR",
  "parecerIndicativoPreliminar": {
    "cadastroAtivo": true,
    "nivelRiscoCadastral": "ATIVO_NO_SICAR",
    "recomendacao": "Cadastro ativo no SICAR; condição informada: Aguardando análise. Consulte a instituição financeira para análise de crédito."
  },
  "naturezaParecer": "Parecer indicativo preliminar da situação cadastral no SICAR e do critério fundiário; não representa decisão oficial.",
  "limites": "O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF. Não substitui análise jurídica, ambiental ou de crédito bancário, nem valida passivos de APP ou Reserva Legal.",
  "fonte": "SICAR/MGI (Base Pública Municipal - Palmares/PE)",
  "fonteOficial": "SICAR/MGI (Base Pública Municipal - Palmares/PE)",
  "dataCorte": "2026-12",
  "nota": "O limite de até 4 módulos fiscais é apenas critério fundiário preliminar associado à Lei nº 11.326/2006; não comprova os demais requisitos nem garante elegibilidade automática ao PRONAF.",
  "dadosPessoais": "Dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.",
  "consultadoEm": "2026-12-11T12:00:00.000Z",
  "sourceCache": "POSTGIS_DB"
}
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
