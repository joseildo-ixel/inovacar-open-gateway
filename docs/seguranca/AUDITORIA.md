# Auditoria de segurança — InovaCAR Open Gateway

Branch: `security/auditoria-inovacar` · Data-base: 2026-12-18 · Commit auditado: `33e1e69`

> As referências `arquivo:linha` da tabela apontam para o commit auditado (`33e1e69`); depois das correções as linhas mudaram. A coluna *Status* traz o commit de cada correção.

## 1. Resumo executivo

O gateway expõe apenas dados cadastrais públicos do CAR (nenhuma coluna de nome, CPF/CNPJ ou contato), usa consultas parametrizadas, valida entrada com `class-validator` (whitelist + `forbidNonWhitelisted`), renderiza o front-end com `textContent` e não tem superfície de upload, SSRF ou desserialização. `npm audit --omit=dev` e o Semgrep (103 regras) não encontraram nada. Os riscos relevantes estão na **proteção da infraestrutura**, que é o núcleo do Desafio 3: o rate limit pode ser contornado com um cabeçalho `X-Forwarded-For` forjado, a rota de sobreposições faz varredura completa da tabela com `ST_Intersection` de forma anônima, o `bbox` não tem teto de área nem timeout no banco, e não existem perfis, chaves de API ou cotas diferenciadas. Uma senha de banco com formato de credencial real permanece no histórico do git (e nas branches remotas). Total: **0 críticos, 5 altos, 11 médios, 7 baixos, 5 informativos**.

## 2. Tabela de achados

Severidade com justificativa estilo CVSS 3.1 (AV=vetor, AC=complexidade, PR=privilégio, I/D=impacto). Critério do edital reforçado: **Ader**=Aderência (peso 2), **Mat**=Maturidade (peso 2), **Esc**=Escala (peso 1).

| ID | Título | Sev. | Local | Evidência | Impacto | Correção proposta | Critério | Status |
|---|---|---|---|---|---|---|---|---|
| S-01 | Senha de banco commitada no histórico | Alta (AV:N/AC:L/PR:N; C:H se o banco for alcançável; mitigado pelo bind em 127.0.0.1) | `docker-compose.yml:8` (commit `4f19f59`), `README.md:46` (commit `576ae55`) | gitleaks `generic-api-key` ×2; mesmo valor literal de 20 caracteres nos dois, não é palavra de dicionário; ausente do HEAD; presente em 4 commits (`4f19f59`, `576ae55`, `8f7b8a8`, `715c04d`) e em branches `origin/*` | Quem clonar o repositório tem a senha; se foi reaproveitada em qualquer ambiente, há acesso ao banco | **Você deve revogar/trocar a credencial.** Valor nunca é exibido aqui. Reescrever histórico exige sua confirmação | Mat | Mitigado no código (c9ddd0e). Histórico mantido por decisão. **Revogado em 2026-12-19:** senha do banco local trocada e Redis protegido com senha nova. Reaproveitamento fora deste ambiente não foi verificado |
| S-02 | Rate limit contornável por `X-Forwarded-For` | Alta (AV:N/AC:L/PR:N; D:H) | `src/main.ts:14`; `docker-compose.yml:37-38` | `trust proxy = 1` fixo, mas a API é publicada direto na porta 3000 sem proxy. Com 1 salto, `req.ip` é a entrada mais à direita do XFF, controlada pelo cliente. Análise do comportamento do Express; PoC vira teste na Fase 3 | Cada requisição pode ter um "IP" novo: throttler e `ipHash` da auditoria ficam inúteis | `TRUST_PROXY` configurável (padrão `false`/desligado), documentado, com teste | Mat, Esc | Corrigido (e6135fd) |
| S-03 | Sobreposições: varredura completa + `ST_Intersection` em rota anônima | Alta (AV:N/AC:L/PR:N; D:H) | `src/imoveis.service.ts:496-534` | CTE `candidatos` aplica `ST_MakeValid(geom)` em **todas** as linhas antes do `ST_Intersects`; a função sobre a coluna impede o uso do GiST. Custo cresce com a base inteira (hoje 1.919 linhas, alvo é o Brasil) | Poucas requisições com códigos distintos (cache só ajuda repetição) saturam CPU do PostGIS | Pré-filtrar por `a.geom && b.geom` usando o índice, `ST_MakeValid` só nos candidatos, limite de resultados, `statement_timeout` | Esc, Ader | Corrigido (66ec65f): EXPLAIN 760 ms → 116 ms, índice GiST, resultados idênticos |
| S-04 | `bbox`/listagem sem teto de área, de OFFSET e com `COUNT` extra | Alta (AV:N/AC:L/PR:N; D:M-H) | `src/imoveis.service.ts:259-282, 347-376`; `src/imoveis.dto.ts:17,24,129,136` | Aceita bbox do planeta; `page` até 500 × `limit` até 500 (OFFSET de 250 mil); `getCount()` em toda requisição; `limit` máx. 100 em `/imoveis` mas 500 em `/bbox` (inconsistente); geometria completa em cada item | Consulta gigante com resposta de MBs; contraria o briefing (reduzir banda e carga) | Teto de área do bbox, paginação por cursor (keyset) mantendo `page` por compatibilidade, `limit` coerente, simplificação opcional de geometria | Esc, Ader | Corrigido (e3cca34) |
| S-05 | Sem autenticação, perfis, chaves de API nem cotas por perfil | Alta para o desafio (não é falha de confidencialidade: dados públicos) | `src/imoveis.controller.ts` (todas as rotas); `src/app.module.ts:19` | Nenhum guard; cota única de 60/min por IP (10/min nas exportações); sem distinção entre cidadão, pesquisador, banco/ESG, admin | Banco consultando em volume na contratação de crédito divide cota com qualquer anônimo; sem rastreabilidade por consumidor | Chave de API **opcional** (anônimo continua funcionando, sem quebrar contrato), hash SHA-256 no banco, perfis com cotas distintas. **Muda comportamento público: preciso do seu ok** | Ader, Mat | Corrigido (57b4c58) |
| S-06 | Sem `statement_timeout` no banco | Média (AV:N/AC:L/PR:N; D:M) | `src/app.module.ts:20-32` | Nenhuma opção de timeout no TypeORM/pg | Consulta lenta prende conexões do pool | `extra: { statement_timeout, query_timeout }` configurável | Esc, Mat | Corrigido (8aa8d02) |
| S-07 | Cardinalidade ilimitada no cache Redis | Média (AV:N/AC:L; D:M, combinado com S-02) | `src/imoveis.service.ts:261, 357, 410, 471` | Chave contém floats livres e strings livres (`busca`, `codImovel`, `municipio`) sem normalização/limite de tamanho | Esgotamento de memória do Redis | Normalizar/arredondar coordenadas, limitar tamanho de strings, hash da chave, `maxmemory` + `allkeys-lru` | Esc | Corrigido (0be8d5b) |
| S-08 | Throttler em memória, por instância | Média (D:M) | `src/app.module.ts:19` | `ThrottlerModule.forRoot` sem storage compartilhado | Com N réplicas a cota real é N× maior | Storage Redis para o throttler | Esc | Corrigido (196f8c9) |
| S-09 | Sem cabeçalhos de cache HTTP | Média (D:L) | `src/imoveis.controller.ts:80-108` | Respostas sem `Cache-Control`/`Last-Modified`; só ETag fraco padrão do Express | CDN/proxy e clientes não reaproveitam; carga e banda desnecessárias, ao contrário do briefing | `Cache-Control: public, max-age`, `stale-while-revalidate`, revalidação por ETag | Esc, Ader | Corrigido (b0caadb) |
| S-10 | `busca` e `municipio` sem índice utilizável | Média (D:L hoje, M em escala) | `src/imoveis.service.ts:701-703, 729-733` | `LIKE '%…%'` com `%`/`_` do usuário não escapados; `LOWER(municipio)` ignora o btree; sem limite de tamanho | Varredura sequencial a cada busca | Escapar curingas, limite de tamanho, prefixo (`LIKE 'x%'`) e índice funcional/`pg_trgm` | Esc | Corrigido (ddfb1f5, 73102e6) |
| S-11 | Seed no boot lê o GPKG inteiro em memória | Média (D:M em escala) | `src/imoveis.service.ts:57-60, 80-142` | `readFileSync` + `sql.js` carregam o arquivo todo; `AUTO_SEED_ON_BOOT` ligado por padrão | Com um estado inteiro, o boot estoura memória e todas as réplicas reimportam | Seed desligado por padrão em produção, usar o comando `npm run seed` | Esc, Mat | **Corrigido** (2ª rodada): dicionário persistido em `dicionario_dados` (migration 004); o GeoPackage só é lido quando há o que importar. Residual: a ingestão em si ainda carrega o arquivo em memória |
| S-12 | Imagem Docker com vulnerabilidades HIGH e sem controles de base | Média | `Dockerfile:1,16` | trivy image: 25 HIGH, 12 MEDIUM. `busybox`/`ssl_client` (CVE-2026-124747, corrigido em `-r12`) e `tar` 7.5.22 do npm embutido na imagem base (não é o `tar` do app, alcance em runtime improvável). Base `node:24-alpine` sem digest; sem `HEALTHCHECK` (DS-0026) | Cadeia de suprimentos | Fixar por digest, `apk upgrade`, `HEALTHCHECK`, remover npm da imagem final | Mat | Corrigido (607e5d5): trivy image 25 HIGH/12 MEDIUM/3 LOW → 0 |
| S-13 | Banco usa superusuário; Redis sem senha | Média | `docker-compose.yml:6-9, 21-28, 43-44` | App conecta com `POSTGRES_USER` (dono do esquema e do cluster); Redis sem `requirepass` | Qualquer injeção ou RCE vira controle total do banco | Papel `app_ro` só com `SELECT` para a API; senha no Redis | Mat | **Corrigido; ativado no ambiente local em 2026-12-19** (§3.3): a API usa `inovacar_api`, só com `SELECT`. **Não ativado** no Render/Neon. Redis com senha (607e5d5) |
| S-14 | CI sem SAST, segredos e imagem; permissões e actions soltas | Média | `.github/workflows/ci.yml` | Sem `permissions:`, actions por tag (`@v4`), sem semgrep, gitleaks, trivy; `npm audit` cobre só `--omit=dev` | PRs com segredo ou vulnerabilidade passam | Jobs de semgrep, gitleaks, trivy; `permissions: contents: read`; fixar por SHA | Mat | Corrigido (7bc065e) |
| S-15 | Sal de auditoria padrão conhecido fora de produção | Média-Baixa (C:L) | `src/imoveis.controller.ts:235-237` | `'inovacar-piloto-audit-salt'` hardcoded quando `NODE_ENV!=='production'`; IPv4 é pequeno demais para HMAC com sal público | Logs de dev/homologação reversíveis para IP | Exigir `AUDIT_IP_SALT` em qualquer ambiente real | Mat | Corrigido (f929519) |
| S-16 | Auditoria só nas exportações; retenção só em texto | Média-Baixa | `src/imoveis.controller.ts:256-262`; `src/imoveis.dto.ts:280` | `EXPORT_AUDIT` existe; consultas por código (`compliance`, `sobreposicoes`) não geram trilha; "30 dias" depende do coletor externo | LGPD: trilha incompleta, retenção não comprovada | Log estruturado de todas as consultas por código (com IP em HMAC), política documentada | Mat, Ader | Corrigido (f929519); retenção continua dependendo do coletor de logs |
| S-17 | CSP com `unsafe-inline` e dependência de CDN | Baixa | `src/main.ts:19-20` | `scriptSrc/styleSrc 'unsafe-inline'`, unpkg (com SRI em `public/index.html:7-8`) | Enfraquece defesa em profundidade contra XSS | Mover scripts/estilos inline para arquivos, servir Leaflet localmente, remover `unsafe-inline` | Mat | **Corrigido** (2ª rodada): portal sem `unsafe-inline` e sem CDN, Leaflet 1.9.4 local com hash conferido. Exceção: a página do Swagger aceita estilo inline |
| S-18 | Swagger e `/health` públicos em produção | Baixa | `src/main.ts:52-53`; `src/imoveis.controller.ts:37-42` | `/api/docs` sempre ligado; `/health` expõe estado de banco/Redis e `cacheStats`, e responde 200 mesmo `degraded` | Reconhecimento; sondas de orquestração não detectam degradação | Swagger por flag; health simples público e detalhado restrito; 503 quando degradado | Mat | **Aceito**: Swagger público é requisito de transparência; `/health` agora é `no-store` (b0caadb); 503 em degradado alteraria o contrato |
| S-19 | Pacote `@nestjs/observe` com licença não-OSI e sem uso | Baixa | `package.json:23` | trivy: licença "SEE LICENSE IN LICENSE" (desconhecida); não há `ObserveModule` em `src/app.module.ts` | Conflita com o requisito de código aberto/sem lock-in | Remover a dependência ou validar a licença (**remover exige seu ok**) | Ader | Corrigido (6df5fdf) |
| S-20 | Exemplo com TLS desativado | Baixa | `.env.example:8` | `DB_SSL_REJECT_UNAUTHORIZED=false` | Cópia direta cria conexão sem verificação de certificado | Padrão `true` e comentário | Mat | Corrigido (9abe6ab) |
| S-21 | Lógica do cabeçalho `X-Truncated` | Baixa | `src/imoveis.controller.ts:263` | `total >= 500` marca como truncado um resultado de exatamente 500 itens | Informação enganosa a clientes | Comparar com `totalCount` | Ader | Corrigido (9abe6ab) |
| S-22 | Cobertura de branches abaixo do ideal; sem testes de segurança | Baixa | `package.json:60-65` | 78,9 % branches; nenhum teste de limites, autorização, rate limit ou headers | Regressões de segurança passam | Fase 4 | Mat | Parcial: 54 → 196 testes unitários + 49 e2e reais; branches 78,9 % → 79,1 % (era 80,6 % na 1ª rodada; a meta de elevar a cobertura de branches não foi atingida) |
| S-23 | Shutdown sem hooks; arquivos residuais | Baixa | `src/main.ts`; `projeto-completo.txt`, `repo-main-limpo/` | Sem `enableShutdownHooks`; arquivo vazio versionado; pasta vazia local | Higiene | Habilitar hooks; remover arquivo (**exige seu ok**) | Mat | Corrigido (6df5fdf, f416d3a) |
| I-01 | Sem upload, SSRF, desserialização, template, LDAP ou comando de sistema | Info | `src/` | Semgrep 0 achados; ingestão só lê arquivos do repositório | Não aplicável | Manter | Mat | Verificado |
| I-02 | SQL parametrizado | Info | `src/imoveis.service.ts:219-231` | Valores via parâmetros; a única interpolação (`geometryExpression`) deriva de SRID restrito a 4326/4674 | Sem injeção encontrada | Manter | Mat | Verificado |
| I-03 | Front-end sem sinks de XSS | Info | `public/index.html` | Só `textContent`; único `innerHTML` é SVG constante (linha 155) | Sem XSS encontrado | Manter | Mat | Verificado |
| I-04 | Dados sem campos pessoais, mas reidentificação indireta possível | Info | `data/*.csv`, `src/imovel.entity.ts` | Colunas só cadastrais; `cod_imovel` + geometria pode ser ligado ao titular na consulta pública do SICAR | Risco residual LGPD | Registrar no RIPD (Fase 4) | Ader | A documentar |
| I-05 | Dependências de produção limpas | Info | `package-lock.json` | `npm audit --omit=dev` e trivy fs: 0 vulnerabilidades. O audit completo tem 24 (2 altas: `tmp`, `undici`), todas via devDependencies (`@nestjs/mau`, `jest`) | Sem exposição em runtime | Atualizar devDeps na manutenção | Mat | Verificado |

## 3. Ferramentas executadas

| Ferramenta | Versão | Comando (resumo) | Resultado |
|---|---|---|---|
| npm audit | npm 11.17.0 | `npm audit --omit=dev` e `npm audit` | Prod: 0. Completo: 24 (3 low, 19 moderate, 2 high), só devDeps |
| gitleaks | 8.30.1 (Docker) | `detect --source /repo --log-opts=--all --redact` | 29 commits, 2 achados (S-01) |
| semgrep | imagem `semgrep/semgrep:latest` | `scan --config p/security-audit p/typescript p/nodejs p/dockerfile --metrics=off` | 103 regras, 25 arquivos, 0 achados |
| trivy fs | 0.77 (Docker) | `fs --scanners vuln,secret,misconfig,license` | 0 vulnerabilidades, 0 segredos; DS-0026 (sem HEALTHCHECK); licenças: tudo MIT/Apache/ISC/BSD, exceto `@nestjs/observe` (desconhecida) e `argparse` (PSF-2.0, permissiva) |
| trivy image | 0.77 (Docker) | `image inovacar-gateway:audit` (Alpine 3.25.1) | 25 HIGH, 12 MEDIUM, 3 LOW (S-12) |
| lint + testes | oxlint, Jest 30 | `npm run lint`, `npm test -- --coverage` | Lint limpo; 9 suítes, 54 testes passando; cobertura 94,9 % linhas / 78,9 % branches (baseline) |

## 3.1 Ferramentas, depois das correções

| Ferramenta | Antes | Depois |
|---|---|---|
| `npm audit --omit=dev` | 0 | 0 |
| `npm audit` (completo) | 24 (2 altas, só devDependencies) | 24 (idêntico; correção exigiria *downgrade* de `@nestjs/mau`, aceito por ser só desenvolvimento) |
| gitleaks (histórico) | 2 achados | 2 achados históricos, registrados em `.gitleaksignore`; **nenhum novo** (50 commits) |
| semgrep (`--severity ERROR`) | 0 | 0 |
| trivy fs (HIGH/CRITICAL) | 0 | 0 |
| trivy image | 25 HIGH, 12 MEDIUM, 3 LOW | **0 vulnerabilidades** (imagem `inovacar-gateway:ci`, `--ignore-unfixed`) |
| Testes unitários | 54 | **179** (22 suítes), cobertura 95,3 % linhas / 80,6 % branches |
| Testes e2e reais (PostGIS + Redis) | 11 | **49** (3 suítes) |
| Teste de carga | não existia | k6, ver `docs/seguranca/carga/RESULTADOS.md` |

Observação: o trivy ainda lista alertas de *misconfiguration* para a imagem (DS-0002 "usuário root", DS-0029 `apt-get`).
Eles vêm do histórico de camadas da imagem base `node`; o config efetivo da imagem tem `User=node` e `Healthcheck`
(conferido com `docker inspect`), e o Dockerfile em si passa no `trivy fs`.

## 3.2 Segunda rodada (2026-12-19)

Tudo abaixo foi executado em containers descartáveis, sobre um banco vazio (e2e) ou uma cópia dos dados reais.
O conteúdo de `imoveis_car` no banco real não foi alterado (1.919 linhas, mesma soma de verificação antes e depois no clone).

| Verificação | Resultado |
|---|---|
| `npm run lint`, `npm run build` | sem erros |
| Testes unitários | 193 passando (24 suítes); cobertura 94,6 % linhas / 78,9 % branches |
| E2E com PostGIS e Redis reais | 49/49 em três execuções seguidas em banco recriado |
| Compatibilidade de respostas com o commit original `33e1e69` | 16/16 requisições: status, tipo e campos antigos iguais (amostra das rotas, sem cabeçalhos nem chave de API) |
| Usuário somente leitura | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `DROP` e `CREATE TABLE` negados mesmo desligando `default_transaction_read_only`; API sobe sem erros nem avisos |
| Portal e Swagger no Edge headless | nenhuma violação de CSP; mapa, polígonos, popup, tabela e paginação funcionando |
| gitleaks (histórico, 58 commits) | nenhum achado novo (os 2 de S-01 seguem em `.gitleaksignore`) |
| semgrep (`--severity ERROR`), trivy fs (HIGH/CRITICAL) | 0 |
| trivy image da versão final (HIGH/CRITICAL, `--ignore-unfixed`) | 0 |
| `npm audit` | produção: 0; completo: 24 (2 altas, 0 críticas), só em devDependencies |
| Valores do `.env` local em arquivos versionados ou no histórico | nenhum |
| Teste de carga | ver `carga/RESULTADOS.md`, 2ª rodada: regressão de P99 não reproduzida |

Problemas encontrados e corrigidos nesta rodada, nos testes e no CI:

- o job de e2e do CI não carregava dados (`AUTO_SEED_ON_BOOT=false` em banco vazio) e falharia na primeira execução;
- as suítes e2e rodavam em paralelo no mesmo banco (contagens instáveis): agora rodam em série;
- o teste dos índices de S-10 usava termos que casam com todas as linhas.

## 3.3 Ativação do S-13 no ambiente local (2026-12-19)

Feita somente no ambiente local, depois de ensaiada em um clone restaurado do backup. Nada foi alterado no Render nem no Neon.

| Etapa | Resultado |
|---|---|
| Backup (`pg_dump -Fc` e globais), fora do repositório | restaurado em container isolado sem erros, com as mesmas somas de verificação |
| Integridade de `imoveis_car` | 1.919 linhas, 1.919 geometrias válidas; somas de registros e de geometrias iguais antes, depois de cada etapa e ao final |
| Migrations 001–004 | aplicadas (só `CREATE ... IF NOT EXISTS`). A 001 criou 5 índices btree redundantes com os que o `synchronize` já tinha criado com outros nomes; mantidos |
| Seed | executado apenas para gravar o dicionário (13 campos); nenhum imóvel inserido ou alterado |
| API reconstruída | usuário `inovacar_api`, sem erros nem avisos no log |
| Rotas, cache, exportações, chaves de API | verificados contra a API local; chaves de teste removidas depois |
| Escrita com o usuário da API | `UPDATE`, `DELETE`, `TRUNCATE`, `DROP`, `INSERT` em `api_keys`, `CREATE TABLE` e `CREATE ROLE` negados |
| Portal e Swagger (Edge headless) | nenhuma violação de CSP |
| Unitários / e2e isolado / lint / build | 196 / 49 passando; lint e build sem erros |

Defeito encontrado no ensaio e corrigido: com usuário somente leitura e o dicionário ainda não gravado, a API encerrava no boot.
Agora registra um aviso, serve o dicionário lido do GeoPackage e segue no ar.

## 3.4 Dependências de desenvolvimento (2026-12-19)

**Altas: resolvidas.** `@nestjs/mau` só era usado pelo script `npm run deploy` (não aparece em Dockerfile, CI, testes nem no código, e a
implantação descrita no README não o utiliza). Dependência e script removidos: 42 pacotes a menos, nenhuma versão adicionada ou alterada.
Não foi possível conferir o comando de build configurado no painel do Render.

Validado em clone limpo com `npm ci`: lint e build sem erros, 197 unitários, 49 e2e em banco descartável e `docker build`.

| `npm audit` | Antes | Depois |
|---|---|---|
| completo | 24 (2 altas, 19 moderadas, 3 baixas) | 19 (0 altas, 18 moderadas, 1 baixa) |
| `--omit=dev` | 0 | 0 |

**Correção do `minimatch` aplicada (2026-12-19).** `overrides: {"@nestjs/cli": {"minimatch": "^11.0.10"}}` levou o `minimatch` do
`@nestjs/cli` de 11.0.9 para 11.0.19 (e, por exigência dele, `@isaacs/nonrecursive-glob-match` de 1.1.0 para 1.1.9). Nenhuma outra versão mudou.
`npm audit`: **18 (todas moderadas)**; `--omit=dev`: 0. Em clone limpo com `npm ci`: lint, build, 197 unitários, 49 e2e e `docker build` passaram;
a CLI responde (`nest --version`, `info`, `generate --dry-run` e `build` copiando assets com exclusão, que é o código que usa `minimatch`).

### As 18 moderadas restantes

Nascem de dois pacotes usados pelo Jest; as outras 16 entradas só dependem deles.

| Pacote com aviso | Instalado / exigido por | Avisos | Limitação |
|---|---|---|---|
| `glob` | 13.0.7 (`jest-config`, `jest-runtime`, `@jest/reporters`) e 10.5.0 (`test-exclude`) | GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-c6wh-w8c3-cv3g | a correção completa exige 14.0.6 ou mais, fora das faixas declaradas (`^13`, `^10`) |
| `minimatch` | 10.2.6 e 9.0.9 (via `glob` e `test-exclude`) | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 | a correção exige 11.x, outra versão principal |

Entradas dependentes: `jest`, `jest-cli`, `jest-config`, `jest-circus`, `jest-runner`, `jest-runtime`, `jest-snapshot`,
`jest-resolve-dependencies`, `@jest/core`, `@jest/expect`, `@jest/globals`, `@jest/reporters`, `@jest/transform`, `babel-jest`,
`babel-plugin-istanbul` e `test-exclude`.

Jest 30.5.2 era a versão mais recente em 2026-12-19. Forçar versões principais por `overrides` poderia quebrar os testes e a cobertura, por
isso não foi feito. São ferramentas de teste, fora da imagem de produção; reavaliar a cada versão do Jest.

## 3.5 Publicação da API no Docker

O Compose passa a publicar a API em `127.0.0.1:3000` (antes: todas as interfaces). `API_BIND_ADDRESS` permite expor em uma demonstração
autorizada. Verificado: healthcheck responde em loopback e a conexão pelos IPs de rede da máquina é recusada.

## 3.6 Índices redundantes (documentados, não removidos)

O banco local tinha índices criados por `synchronize` (o `@Index()` da entidade não define nome). A migration 001 criou outros, com
nomes fixos, sobre as mesmas colunas:

| Coluna | Criado por `synchronize` | Criado pela migration 001 |
|---|---|---|
| `cod_estado` | `IDX_c98994c1b28e36417fecead54d` (40 kB) | `idx_imoveis_car_cod_estado` (32 kB) |
| `des_condicao` | `IDX_c00e10a8bc06ff1574530e6c68` (48 kB) | `idx_imoveis_car_des_condicao` (32 kB) |
| `ind_status` | `IDX_261b8b2d026ac301844fd48438` (40 kB) | `idx_imoveis_car_ind_status` (32 kB) |
| `modulos_fiscais` | `IDX_bc7e0ae653704fa4900755c884` (88 kB) | `idx_imoveis_car_modulos_fiscais` (64 kB) |
| `municipio` | `IDX_8382e1c782843169bd47c1482c` (40 kB) | `idx_imoveis_car_municipio` (32 kB) |

- **Espaço:** um conjunto é dispensável: 192 kB (os da migration) ou 256 kB (os outros), de 1.496 kB de índices para 1.064 kB de tabela.
- **Escrita:** cada `INSERT` ou `UPDATE` mantém os dois de cada par. Afeta a importação; a API não escreve. O custo **não foi medido**.
- **Leitura:** sem benefício adicional. As contagens de uso (`idx_scan`) são baixas demais para concluir qual é preferido.
- **Onde ocorre:** bancos que já existiam antes das migrations. Um banco criado só pelas migrations não tem os pares.
- **Recomendação (futura):** dar aos `@Index` da entidade os nomes da migration e então remover os `IDX_<hash>`. Sem o primeiro passo,
  um ambiente com `DB_SYNCHRONIZE=true` os recriaria.

## 4. Não verificado

- **Teste de carga:** executado via Docker (k6). Limitações em `docs/seguranca/carga/RESULTADOS.md` (um nó, Docker Desktop, dados de um município; caudas a 4× inconclusivas).
- **PoC de S-02 e S-03:** na Fase 1 eram análise de código. Na Fase 3 foram provados por teste (`src/trust-proxy.spec.ts`, que reproduz o IP forjado com `trust proxy=1`) e por `EXPLAIN ANALYZE` (Seq Scan e 760 ms antes; Index Scan e 116 ms depois).
- **`EXPLAIN` das consultas:** feito para S-03 e S-10 em PostGIS real, com 1.919 linhas. Em tabelas pequenas o planejador prefere varredura sequencial; o uso dos índices de S-10 foi verificado com `enable_seqscan=off`. Planos em escala nacional não foram medidos.
- **Alcance em runtime dos HIGH do trivy image** (`tar`, `busybox`): inferido, não demonstrado.
- **Retenção de logs (30 dias):** depende do coletor de logs da infraestrutura, fora do repositório.
- **Branches remotas e PRs:** o histórico foi varrido localmente (`--all`), incluindo refs `origin/*` já baixadas; não consultei o GitHub.
- **CORS em produção e proxy reverso real:** dependem do deploy.
- **Branches remotas já publicadas:** a credencial de S-01 continua nelas. Foi revogada no ambiente local em 2026-12-19; não verificamos se foi reaproveitada em outros ambientes.
- **Pipeline do GitHub Actions:** o workflow novo foi validado (YAML) e seus comandos de segurança foram executados localmente com os mesmos digests, mas **ainda não rodou no GitHub**.
- **S-13 em produção:** o usuário somente leitura não foi criado no Neon/Render.
- **Produção (Render/Neon):** nada foi alterado nem verificado; a demonstração pública continua com a versão implantada, e o reaproveitamento da credencial de S-01 lá não foi conferido.
