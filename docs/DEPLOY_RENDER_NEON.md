# Implantação no Render com Neon — roteiro seguro

Preparado em 2026-12-19 para levar a branch `security/auditoria-inovacar` à demonstração pública.
**Nada deste roteiro foi executado no Render ou no Neon.** O que aparece como *ensaiado* foi testado localmente, com um
PostgreSQL/PostGIS que imita o Neon (dono sem superusuário) e um PgBouncer no lugar do *pooler*. Não houve teste com TLS.

## 0. Antes de tudo (bloqueadores)

Confira no painel, antes de qualquer merge:

| # | Conferir | Por quê |
|---|---|---|
| 1 | `DB_HOST` **não** contém `-pooler` | A API envia `statement_timeout` ao conectar. Um PgBouncer em modo transação recusa: `unsupported startup parameter: statement_timeout`, e a API não sobe (ensaiado). Use a conexão **direta** do Neon |
| 2 | **Auto-Deploy desligado** (Settings) | Com ele ligado, o merge na `main` implanta sozinho, antes da preparação do banco |
| 3 | `DB_SYNCHRONIZE` é `false` ou não existe | Com `true`, o TypeORM altera o esquema por conta própria |
| 4 | O CI do Pull Request está verde | O pipeline novo nunca rodou no GitHub |
| 5 | Tipo do serviço: **Docker** ou **Node** | Muda os comandos da seção 4 |

Sobre o item 1: o Neon documenta que o *pooler* aceita só alguns parâmetros de conexão e que migrations devem usar conexão
direta ([pooling](https://neon.com/docs/connect/connection-pooling), [erros](https://neon.com/docs/connect/connection-errors)).
Ele não cita `statement_timeout` pelo nome; a recusa foi observada no PgBouncer local. Não use um *pooler* que apenas ignore o
parâmetro: a API sobe, mas perde o limite de tempo das consultas.

## 1. Variáveis de ambiente

Nunca grave valores no repositório.

| Variável | Obrigatória | Observação |
|---|---|---|
| `AUDIT_IP_SALT` | sim | Sem ela a API não inicia em produção. Mantenha a atual |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | sim | Endereço **direto** do Neon |
| `DB_USER`, `DB_PASSWORD` | sim | **As únicas credenciais de banco que a API lê** |
| `DB_SSL` | sim, `true` | O Neon exige TLS. Deixe `DB_SSL_REJECT_UNAUTHORIZED` ausente (verifica o certificado) |
| `REDIS_URL` | sim | Sem Redis a API funciona sem cache e com cotas por instância |
| `TRUST_PROXY` | sim | Ver seção 3 |
| `CORS_ORIGIN` | sim | URL pública do portal |
| `NODE_ENV` | sim no serviço Node | O Dockerfile já define `production` |
| `NODE_VERSION` | no serviço Node, `24` | O `package.json` não fixa a versão; o CI usa 24 |
| `DB_SYNCHRONIZE` | não | `false` |
| `AUTO_SEED_ON_BOOT` | não | Padrão ligado; só importa quando falta algo |
| `DB_STATEMENT_TIMEOUT_MS`, `DB_CONNECTION_TIMEOUT_MS`, `DB_POOL_MAX`, `MAX_BBOX_AREA_DEG2`, `MAX_PAGE_OFFSET` | não | Têm padrão |
| `PORT` | **não definir** | O Render fornece (padrão 10000) |
| `LOAD_TEST_QUOTA_MULTIPLIER` | **não definir** | Só para teste de carga; ignorada em produção |

### Precedência das credenciais

- A API (`src/database.config.ts`) lê **somente** `DB_USER` e `DB_PASSWORD`.
- `APP_DB_USER` e `APP_DB_PASSWORD` são lidas apenas por `db-app-user.js`, que **cria** o usuário.
- No `docker compose` local, o arquivo de composição copia `APP_DB_*` para `DB_*`. **No Render isso não existe.**
- Portanto, para a API usar o usuário de leitura no Render, coloque as credenciais dele em `DB_USER` e `DB_PASSWORD`.

### Porta

A API usa `process.env.PORT` e escuta em `0.0.0.0` (ensaiado com `PORT=10000`), como o
[Render exige](https://render.com/docs/web-services). O `HEALTHCHECK` da imagem usa a mesma variável.

## 2. Preparar o banco (antes do merge)

Ordem: **backup → migrations → seed → usuário de leitura → implantar com o dono → validar → trocar para o usuário de leitura.**
As migrations só criam objetos; a versão atual da `main` continuou funcionando no banco migrado (ensaiado).

No plano gratuito não conte com *pre-deploy command*
([só em serviços pagos](https://render.com/docs/deploys)), e a imagem final não tem `npm`. Rode os passos do seu computador,
com a imagem construída desta branch.

1. **Backup.** Crie um *branch* no Neon (cópia do banco) e anote o nome. Opcional: `pg_dump` pela conexão direta.
2. Crie, **fora do repositório**, o arquivo `%USERPROFILE%\neon-deploy.env`:

   ```text
   DB_HOST=<host direto, sem -pooler>
   DB_PORT=5432
   DB_NAME=<banco>
   DB_USER=<usuário dono>
   DB_PASSWORD=<senha do dono>
   DB_SSL=true
   AUDIT_IP_SALT=qualquer-valor-temporario
   APP_DB_USER=inovacar_api
   APP_DB_PASSWORD=<senha nova e forte>
   ```

   O Neon exige senha forte (ao menos 12 caracteres com tipos variados,
   [regras](https://neon.com/docs/manage/roles)). Para gerar uma sem mostrá-la, no PowerShell (vai para a área de transferência):

   ```powershell
   $c = [char[]]'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789-_.'
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
   -join ($b | ForEach-Object { $c[$_ % $c.Length] }) | Set-Clipboard
   ```

3. Construa a imagem e execute, nesta ordem:

   ```powershell
   docker build -t inovacar-deploy .
   $e = "$env:USERPROFILE\neon-deploy.env"
   docker run --rm --env-file $e inovacar-deploy node dist/run-migrations.js
   docker run --rm --env-file $e -e AUTO_SEED_ON_BOOT=false inovacar-deploy timeout 120 node dist/seed.js
   docker run --rm --env-file $e inovacar-deploy node dist/db-app-user.js
   ```

   - O seed grava o dicionário e completa geometrias ausentes; não reimporta imóveis se a base já tem dados. Funcionou sem
     Redis no ensaio (avisos de conexão são esperados).
   - `db-app-user.js` concede só `SELECT` em `imoveis_car`, `api_keys` e `dicionario_dados`, e exige que o dono das tabelas
     seja o `DB_USER` usado.
   - Se o banco foi criado por `synchronize`, a migration 001 cria 5 índices redundantes (ver `seguranca/AUDITORIA.md` §3.6).

4. Confira (SQL Editor do Neon): `select count(*), count(geom) from imoveis_car;` deve ser igual ao valor anotado antes.
5. Apague `neon-deploy.env` quando terminar.

## 3. `TRUST_PROXY`: como acertar o número de proxies

Hoje a `main` fixa `trust proxy = 1`. Nesta branch o padrão é **não confiar** em proxy: sem `TRUST_PROXY`, todos os visitantes
que chegam pelo mesmo proxy dividem a cota de 60 consultas por minuto. O número de saltos do Render **não está documentado**
nas páginas consultadas; descubra por medição.

Comece com `TRUST_PROXY=1`. Depois de implantar:

```bash
URL=https://SEU-SERVICO.onrender.com/api/v1/health
# 1) na rede A (ex.: casa), duas vezes: o número deve cair de 1 em 1
curl -s -D - -o /dev/null $URL | grep -i x-ratelimit-remaining
# 2) na rede B (ex.: celular no 4G), logo em seguida: deve ter contagem PRÓPRIA (59)
curl -s -D - -o /dev/null $URL | grep -i x-ratelimit-remaining
# 3) na rede A, forjando o cabeçalho: a contagem deve CONTINUAR caindo, nunca voltar a 59
curl -s -D - -o /dev/null -H 'X-Forwarded-For: 1.2.3.4' $URL | grep -i x-ratelimit-remaining
curl -s -D - -o /dev/null -H 'X-Forwarded-For: 5.6.7.8' $URL | grep -i x-ratelimit-remaining
```

| Resultado | Significado | Ação |
|---|---|---|
| B continua a contagem de A, ou os números oscilam sem padrão | valor **baixo** (a API vê o proxy) | some 1 e repita |
| O cabeçalho forjado reinicia a contagem em 59 | valor **alto** (a API acredita no cliente) | diminua 1 |
| Os três testes passam | valor correto | registre o número |

Use `curl -4` nas duas redes para comparar sempre o mesmo protocolo (IPv6 é contado por `/64`). Faça poucas requisições,
em um horário sem uso: os cabeçalhos de cota não trazem dados pessoais, e não é preciso registrar nenhum IP.

Ensaiado localmente com um salto. Nunca use `TRUST_PROXY=true` (a API recusa).

## 3.1. Monitoramento: qual endpoint usar

**No Render, configure Health Check Path = `/api/v1/health/live`.**

| Endpoint | Para quê | Consulta dependências | Respostas | Cota |
|---|---|---|---|---|
| `/api/v1/health/live` | Health check do Render e `HEALTHCHECK` da imagem | não | `200` com o processo no ar | própria |
| `/api/v1/health/ready` | Validação pós-implantação e monitor externo | PostgreSQL (limite de 2 s) e Redis (0,5 s) | `200` ou `503` | própria |
| `/api/v1/health/status` | Situação exibida pelo portal | PostgreSQL e Redis | `200`, mesmo degradado | própria |
| `/api/v1/health` | Diagnóstico (contrato inalterado) | sim | `200`, mesmo degradado | **a do usuário** |

- `ready` responde `503` somente sem o banco. Sem Redis responde `200` com `"redis":"degraded"`: a API atende pelo banco e
  conta as cotas em memória, por instância.
- Por que `live` no Render: reiniciar a API não conserta o banco, e o Render
  [reinicia instâncias que falham no health check](https://render.com/docs/health-checks). Sondar o banco a cada poucos
  segundos também impediria o Neon de suspender a computação ociosa, consumindo horas do plano (inferência, não medida).
- A contrapartida: `live` não detecta falta de banco ou de permissão. Depois de cada implantação ou troca de credencial,
  chame `ready`. Sem conexão com o banco a API nem termina de iniciar.
- As rotas novas não passam por chave de API nem pelas cotas. O limite próprio é de 600 por minuto por IP, em memória
  (`429` com `Retry-After`). Resultados de `ready` são reaproveitados por 1 s, e há no máximo uma consulta de saúde pendente.
- Não aponte o Render para `/api/v1/health`: ele consome a cota de 60 por minuto e poderia receber `429`.

Ensaiado na imagem Docker, com o banco e o Redis descartáveis pausados e parados: `live` seguiu em `200`; `ready` deu `503`
em cerca de 2 s sem banco, voltou a `200` quando ele retornou e ficou em `200` degradado sem Redis.

## 4. Implantar

1. Faça o merge do Pull Request (com o Auto-Deploy desligado).
2. No Render, ajuste `TRUST_PROXY` e confira as demais variáveis. **Mantenha `DB_USER` como o dono** por enquanto: salvar
   variáveis pode reimplantar o código antigo, que não funciona com o usuário de leitura (ensaiado).
3. Configure:

   | Item | Serviço Docker | Serviço Node |
   |---|---|---|
   | Build | usa o `Dockerfile` | `npm ci --include=dev && npm run build` |
   | Start | usa o `CMD` | `npm run start:prod` |
   | Health Check Path | `/api/v1/health/live` | `/api/v1/health/live` |

   O comando de build não pode chamar `npm run deploy` (removido).
4. **Manual Deploy → Deploy latest commit.** Se a nova instância não ficar saudável, o Render
   [cancela a implantação](https://render.com/docs/health-checks) e mantém a anterior.
5. Valide (seção 6) e acerte o `TRUST_PROXY` (seção 3).
6. **Só então** troque `DB_USER` e `DB_PASSWORD` para o usuário de leitura, reimplante e valide de novo.

## 5. Rollback

| Situação | O que fazer |
|---|---|
| Falhou após trocar para o usuário de leitura | Volte `DB_USER`/`DB_PASSWORD` para o dono e reimplante |
| Falhou a versão nova | Render → *Events* → **Rollback** para a implantação anterior |
| Corrigir também o Git | `git revert -m 1 <commit-do-merge>` em um PR novo (não reescreve o histórico) |
| Dados incorretos no banco | Aponte a aplicação para o *branch* do Neon criado no passo 2.1 |

- O [rollback do Render](https://render.com/docs/rollbacks) restaura também as variáveis do serviço da implantação escolhida
  (grupos de variáveis só em parte) e desliga o Auto-Deploy. **Confira `DB_USER` depois**: a versão antiga não sobe com o
  usuário de leitura.
- Não é preciso desfazer migrations: a versão antiga funcionou no banco migrado (ensaiado).

## 6. Checklist pós-implantação

- [ ] `/api/v1/health/live` e `/api/v1/health/ready` respondem `200`
- [ ] `/api/v1/health` com `"status":"ok"`, `database` e `redis` `up` (responde 200 mesmo degradado: leia o corpo)
- [ ] Logs sem `ERROR`; sem `unsupported startup parameter` e sem `permission denied`
- [ ] Portal: mapa, polígonos, popup, tabela e paginação; console do navegador sem bloqueio de CSP
- [ ] `/api/docs` carrega e lista as rotas
- [ ] `/api/v1/dicionario` com 13 campos; `/api/v1/estatisticas` com o total esperado de imóveis
- [ ] Consulta bbox e sobreposições respondem
- [ ] Exportações CSV e GeoJSON baixam (com `X-Truncated`)
- [ ] `TRUST_PROXY` validado (seção 3)
- [ ] Chave de API de teste funciona e, revogada, responde `401` (revogação leva até 5 s)
- [ ] Depois de trocar o usuário: chamar `/api/v1/health/ready` e uma consulta
- [ ] Senha antiga de S-01 não vale no Neon nem no Redis
- [ ] `neon-deploy.env` apagado
