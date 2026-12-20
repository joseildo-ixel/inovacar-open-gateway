# InovaCAR Open Gateway — Desafio 3

## Demo ao Vivo em Produção — ConsultaCAR Palmares

Ambiente publicado no plano gratuito da nuvem, com Render para a aplicação, Neon PostgreSQL/PostGIS para dados espaciais e Render Redis para cache:

- **Portal Web & Mapa Interativo** — 1.919 imóveis rurais reais de Palmares/PE: https://consultacar-palmares.onrender.com/
- **Documentação Interativa OpenAPI / Swagger**: https://consultacar-palmares.onrender.com/api/docs
- **Health Check** — PostgreSQL/PostGIS + Redis: https://consultacar-palmares.onrender.com/api/v1/health

> **Disponibilidade e Performance:** O ambiente de demonstração conta com monitoramento contínuo de disponibilidade (`/api/v1/health`) para manter a instância ativa e responsiva durante a avaliação. As consultas espaciais e cadastrais utilizam cache em memória no Redis, entregando respostas geralmente inferiores a **20 ms**.

## Resumo Executivo

**Problema:** acessar dados espaciais do CAR/SICAR de forma granular exige lidar com bases extensas e ferramentas especializadas. **Solução:** este gateway oferece consultas por imóvel, filtros, recortes espaciais e parecer cadastral indicativo por uma API pública. **Impacto:** Palmares/PE, com 1.919 imóveis, funciona como piloto escalável para demonstrar acesso direto aos dados do Desafio 3 do InovaCAR.
Palmares/PE foi selecionado como município-piloto por ser polo regional da Mata Sul pernambucana, possuir uma malha fundiária diversificada com 1.919 imóveis rurais na base pública do SICAR/SFB e representar fielmente a realidade dos pequenos e médios produtores do Nordeste antes da expansão estadual.

API pública para consultas granulares dos dados abertos do Cadastro Ambiental Rural (CAR), com armazenamento espacial em PostgreSQL/PostGIS e documentação OpenAPI em `/api/docs`.

## Dados e origem

O conjunto publicado é proveniente da **Base Pública do SICAR / Serviço Florestal Brasileiro (SFB)**, no recorte municipal de **Palmares/PE**. São dados públicos cadastrais não pessoais (sem titularidade, CPF/CNPJ ou endereço residencial), disponibilizados conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos.

### Procedência e referência da base

- **Fonte e recorte:** Base Pública do SICAR/SFB, município-piloto de Palmares/PE.
- **Volume:** 1.919 registros de imóveis indexados, conforme as tabelas `AREA_IMOVEL` do GeoPackage e o CSV fornecido.
- **Ingestão e CRS:** ingestão a partir de GeoPackage (`AREA_IMOVEL` e `DICIONARIO`). O arquivo disponível neste repositório declara as geometrias como WGS 84 (EPSG:4326); a aplicação também aceita GeoPackages em SIRGAS 2000 (EPSG:4674) e armazena as geometrias no PostGIS em EPSG:4326.
- **Referência temporal:** a data de atualização cadastral mais recente encontrada nos registros é 30/10/2026. O metadado `last_change` do GeoPackage é 29/11/2026; os arquivos não informam uma data separada de extração/download.

Os polígonos rurais e códigos CAR são dados geográficos detalhados que podem ser associados a outras fontes. Portanto, existe risco residual de reidentificação geográfica; a ausência de titularidade e identificadores diretos não elimina a possibilidade de associação com outras fontes. O parecer cadastral e o critério fundiário são preliminares e não substituem análise jurídica, ambiental ou bancária oficial nem garantem elegibilidade ao PRONAF.

## Requisitos

- Node.js 24 e npm
- Docker e Docker Compose

## Executar localmente

1. Instale as dependências:

   ```bash
   npm ci
   ```

2. Crie o arquivo de configuração e defina uma senha segura para o banco:

   ```bash
   cp .env.example .env
   ```

   Edite `DB_PASSWORD`, `REDIS_PASSWORD` (somente caracteres alfanuméricos, mantendo o mesmo valor em `REDIS_URL`) e `AUDIT_IP_SALT` antes de iniciar os serviços. O Compose carrega esse arquivo automaticamente e recusa iniciar sem essas variáveis.

3. Suba API, PostgreSQL/PostGIS e Redis com um único comando:

   ```bash
   docker compose up -d --build
   ```

   O banco local usa PostgreSQL 18 / PostGIS 3.6 no volume `postgis18_data`. Um volume antigo (`postgis_data`, PostgreSQL 16) não é apagado nem reaproveitado; veja [ENDURECIMENTO.md](docs/seguranca/ENDURECIMENTO.md) §8.

   O Compose aguarda os healthchecks do PostgreSQL e Redis antes de iniciar a API. Na primeira inicialização, os arquivos SQL em `database/migrations/` criam o esquema espacial com `synchronize` desabilitado; o serviço importa a base dos arquivos em `data/` e associa geometrias a `cod_imovel`.

   As variáveis documentadas em [.env.example](./.env.example) são:

   | Variável | Valor ilustrativo | Uso |
   | --- | --- | --- |
   | `PORT` | `3000` | Porta HTTP da API |
   | `DB_HOST` | `localhost` | Host PostgreSQL (no Compose, `db`) |
   | `DB_PORT` | `5432` | Porta PostgreSQL |
   | `DB_USER` | `inovacar` | Usuário PostgreSQL |
   | `DB_PASSWORD` | `change_me_to_a_secure_password` | Senha PostgreSQL; substitua antes de executar |
   | `DB_NAME` | `inovacar_db` | Banco PostgreSQL |
   | `DB_SSL` | `false` | Habilita SSL para PostgreSQL |
   | `DB_SYNCHRONIZE` | `false` | Sincronização automática do TypeORM (desabilitada por padrão) |
   | `REDIS_URL` | `redis://localhost:6379` | URL Redis (no Compose, `redis://redis:6379`) |
   | `CORS_ORIGIN` | `http://localhost:3000` | Origens permitidas pelo CORS (`*` ou lista separada por vírgula) |
   | `AUDIT_IP_SALT` | vazio | Segredo do HMAC-SHA256 para pseudonimizar IPs em logs de auditoria; defina um valor secreto e estável por ambiente |

   Para executar o NestJS fora do Docker, configure essas variáveis no ambiente do processo; `.env` é usado diretamente pelo Docker Compose e não é carregado automaticamente pelo Node. O TypeORM não sincroniza o esquema automaticamente por padrão, inclusive em produção.

   Para executar a carga inicial manualmente, com o banco acessível e o GeoPackage disponível em `data/`, use:

   ```bash
   npm run seed
   ```

   O comando inicializa o contexto Nest e executa a mesma ingestão do serviço usada no boot da API. Se o GeoPackage estiver ausente, a ingestão é ignorada com um aviso.

   No boot, o GeoPackage só é lido quando há algo a importar: base vazia, imóvel sem geometria ou dicionário de dados ainda não gravado. Depois disso, o dicionário vem da tabela `dicionario_dados`. `AUTO_SEED_ON_BOOT=false` desliga a ingestão automática.

4. (Recomendado) Faça a API usar um usuário de banco somente leitura. Depois da primeira subida, preencha `APP_DB_USER` e `APP_DB_PASSWORD` no `.env` e execute:

   ```bash
   # bash/Git Bash; as senhas vêm do .env e não são digitadas no comando
   set -a; . ./.env; set +a
   docker compose run --rm --no-deps -e DB_USER=$DB_USER -e DB_PASSWORD=$DB_PASSWORD \
     -e APP_DB_USER=$APP_DB_USER -e APP_DB_PASSWORD=$APP_DB_PASSWORD api node dist/db-app-user.js
   docker compose up -d api
   ```

   O usuário criado só tem `SELECT` nas tabelas que a API consulta. Migrations, seed e a CLI de chaves continuam com o dono (`DB_USER`). Fora do Docker, use `npm run db:app-user`.

   Em um banco criado antes desta versão, antes do comando acima aplique as migrations e o seed com o dono, no mesmo formato, trocando o final por `node dist/run-migrations.js` e depois `node dist/seed.js`.

## API

Swagger interativo: [http://localhost:3000/api/docs](http://localhost:3000/api/docs)

| Método e rota | Descrição |
| --- | --- |
| `GET /` | Portal público |
| `GET /api/v1/health` | Estado do serviço |
| `GET /api/v1/health/status` | Situação exibida pelo portal (não consome a cota de consultas) |
| `GET /api/v1/estatisticas` | Indicadores agregados |
| `GET /api/v1/dicionario` | Metadados oficiais dos campos publicados |
| `GET /api/v1/imoveis?municipio=Palmares&status=AT&page=1&limit=20` | Consulta paginada; filtros `municipio`, `status` e `pequenoProdutor=true` (até 4 MF, critério fundiário preliminar; não determina elegibilidade ao PRONAF) |
| `GET /api/v1/imoveis/bbox?minLon=-35.9&minLat=-8.9&maxLon=-35.3&maxLat=-8.5` | Imóveis que intersectam a caixa delimitadora em longitude/latitude |
| `GET /api/v1/imoveis/:codImovel/sobreposicoes` | Áreas de interseção indicativas com outros imóveis, em hectares e percentual |
| `GET /api/v1/imoveis/geojson?codImovel=...&status=AT&tipo=IRU&classificacaoFundiaria=...` | Exportação filtrada de até 500 imóveis em GeoJSON |
| `GET /api/v1/imoveis/csv?codImovel=...&status=AT&tipo=IRU&classificacaoFundiaria=...` | Exportação filtrada de até 500 imóveis em CSV |
| `GET /api/v1/compliance/{codImovel}` | Parecer indicativo preliminar da situação cadastral no SICAR |

As respostas de sobreposição informam a origem do cache e incluem ressalvas sobre precisão e caráter indicativo. A API aplica cabeçalhos HTTP de segurança com Helmet e rate limiting global de 60 requisições por minuto; a exportação tem limite específico de 10 requisições por minuto.

Exemplo de consulta espacial:

```bash
curl "http://localhost:3000/api/v1/imoveis/bbox?minLon=-35.9&minLat=-8.9&maxLon=-35.3&maxLat=-8.5"
```

Exemplos de resposta para o mesmo imóvel público de Palmares. O campo `geom` foi omitido da listagem para manter o exemplo compacto; tempos, timestamp e origem do cache variam entre consultas.

```bash
curl "http://localhost:3000/api/v1/imoveis?busca=PE-2610004-0421D88039B34EC39046266F49BF6C97&page=1&limit=1"
```

Os botões de exportação preservam os filtros atuais da tela. Um código CAR completo é enviado como `codImovel` e aplicado como correspondência exata; uma busca parcial usa `busca`, igual à listagem. Status, tipo, classificação fundiária, município e os limites `minLon`, `minLat`, `maxLon` e `maxLat` também podem ser combinados nas consultas e exportações:

```bash
curl -OJ "http://localhost:3000/api/v1/imoveis/csv?codImovel=PE-2610004-0421D88039B34EC39046266F49BF6C97&status=AT&tipo=IRU&classificacaoFundiaria=PEQUENA_PROPRIEDADE_ATE_4_MF"
curl -OJ "http://localhost:3000/api/v1/imoveis/geojson?codImovel=PE-2610004-0421D88039B34EC39046266F49BF6C97"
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

## Privacidade e LGPD

O projeto publica dados cadastrais e geográficos públicos do SICAR/SFB sem titularidade, CPF/CNPJ ou endereço residencial. Ainda assim, polígonos e códigos CAR podem ser associados a outras fontes, portanto há risco residual de reidentificação geográfica. As análises espaciais e cadastrais são indicativas, dependem da qualidade da base de origem e não substituem validação oficial, jurídica ou ambiental. Use as informações conforme a Lei nº 13.709/2018 (LGPD) e a Política de Dados Abertos; não envie dados pessoais ao serviço.

O canal público verificável para questões de privacidade e governança do projeto aberto é a [página de avisos de segurança do repositório](https://github.com/joseildo-ixel/inovacar-open-gateway/security/advisories); o mantenedor responsável pelo piloto pode ser contatado pelo [perfil do projeto no GitHub](https://github.com/joseildo-ixel). Esses canais do projeto não substituem o Encarregado institucional: na adoção pelo órgão público (SFB/MGI), o contato será transferido ao Encarregado oficial designado pelo órgão, nos termos do art. 41 da LGPD. Os logs de auditoria contêm IPs pseudonimizados via HMAC-SHA256, não anônimos; permanece risco residual de correlação, especialmente se o segredo for comprometido ou reutilizado. Defina `AUDIT_IP_SALT` como segredo estável e protegido por ambiente. A retenção de 30 dias é configurável no coletor de logs da infraestrutura (stdout/Render/CloudWatch).

Não publique o arquivo `.env` nem use a senha ilustrativa do `.env.example` em ambientes compartilhados ou de produção. `DB_SYNCHRONIZE` permanece desabilitado por padrão; ambientes de produção devem usar migrações controladas.

## Segurança e limites de uso

Resumo (detalhes em [`docs/seguranca/`](./docs/seguranca/) e [`SECURITY.md`](./SECURITY.md)):

- **Acesso anônimo continua disponível**, com cota de 60 consultas/min por IP (10/min nas exportações). Excedida a cota, a API responde `429` com `Retry-After`.
- **Chave de API opcional** (`X-API-Key`) para cotas maiores por perfil (`pesquisador`, `instituicao_financeira`, `administrador`). Só o hash da chave é guardado. Crie chaves com `npm run apikey -- create --label "Instituição X" --profile pesquisador --days 90` (use o nome da instituição, não de uma pessoa); revogue com `revoke --id <uuid>`.
- **Limites que protegem a infraestrutura:** `MAX_BBOX_AREA_DEG2` (padrão 4 graus²), `MAX_PAGE_OFFSET` (padrão 10.000), `DB_STATEMENT_TIMEOUT_MS` (padrão 15.000). Para percorrer muitos registros use `cursor` (`meta.nextCursor`), que não usa `OFFSET` nem `COUNT`.
- **Atrás de proxy/balanceador**, defina `TRUST_PROXY` com o número de saltos confiáveis (ex.: `1`). O padrão é não confiar em `X-Forwarded-For`; `true` é recusado. Cotas, chaves, CORS, Redis e rollback: [docs/seguranca/ENDURECIMENTO.md](docs/seguranca/ENDURECIMENTO.md).
- **Cache HTTP:** as consultas enviam `Cache-Control` público e `ETag` estável (`If-None-Match` retorna `304`).
- **Banco:** a API pode (e deve) rodar com um usuário somente leitura (`npm run db:app-user`).
- **CSP sem `unsafe-inline`** no portal e Leaflet servido pela própria aplicação; só a página do Swagger aceita estilos inline.
- **Porta da API:** o Compose publica em `127.0.0.1:3000`. Para uma demonstração autorizada na rede, `API_BIND_ADDRESS=0.0.0.0 docker compose up -d --no-deps api`; para fechar de novo, rode o mesmo comando sem a variável. O tráfego é HTTP sem TLS: na internet, use um proxy reverso.
- **CI:** gitleaks, semgrep, trivy (código e imagem) e `npm audit` em todo PR, falhando em achados altos/críticos.
- **Teste de carga reprodutível:** [`load/README.md`](./load/README.md).

## Migrações de banco de dados

O schema inicial versionado está em `database/migrations/001-initial-schema.sql`. Execute `npm run db:migrate` para aplicar, em ordem, somente as migrações ainda não registradas na tabela `schema_migrations`; cada migração é executada em transação. Evoluções de esquema em produção devem ser feitas com migrações SQL incrementais numeradas (`database/migrations/002-...sql`, `003-...sql`, etc.), aplicadas em ordem e preservando os dados existentes. Não substitua migrações já aplicadas nem habilite sincronização automática de schema em produção.

No release da imagem Docker de produção, `dist/run-migrations.js` e `database/migrations/` são embarcados. Execute `npm run db:migrate:prod` como etapa de release antes de iniciar a API com `node dist/main.js`; configure as variáveis de conexão do banco para o ambiente de destino.

## Testes e validação

Os comandos abaixo são executados localmente e também na CI:

```bash
npm run lint
npm run build
npm test -- --coverage
RUN_REAL_E2E=true npm run test:e2e
```

Os testes E2E reais requerem PostgreSQL/PostGIS e Redis disponíveis, schema preparado com `npm run db:migrate`, dados carregados com `npm run seed` e as variáveis de conexão no ambiente. **Eles gravam no banco** (imóveis e chaves de teste): use um banco descartável, nunca o de produção ou o que contém os dados que você quer preservar.

## Licença

MIT. Consulte o arquivo [LICENSE](./LICENSE).
