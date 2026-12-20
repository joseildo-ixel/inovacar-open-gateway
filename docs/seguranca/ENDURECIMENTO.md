# Endurecimento (dezembro de 2026): comportamento e operação

Complementa [AUDITORIA.md](AUDITORIA.md). Validado em ambiente local descartável (testes unitários, E2E com
PostgreSQL/PostGIS e Redis reais, imagem Docker e navegador). **Nada foi executado em produção.**

## 1. Cotas

Cada cliente tem **dois contadores** por minuto: consultas (todas as rotas somadas) e exportações
(`/imoveis/export`, `/imoveis/geojson` e `/imoveis/csv` somadas). Uma requisição conta em só um deles.

| Perfil | Consultas/min | Exportações/min |
|---|---|---|
| Anônimo (por IP) | 60 | 10 |
| Pesquisador (por chave) | 300 | 30 |
| Instituição financeira (por chave) | 1200 | 60 |
| Administrador (por chave) | 600 | 60 |

**Mudança de comportamento:** antes cada rota tinha o seu contador. Pessoas atrás do mesmo NAT dividem as cotas
anônimas.

**Monitoramento do portal:** o portal usa `GET /api/v1/health/status`, que **não desconta** cota de consultas e tem limite
próprio (600/min por IP, separado do de `live` e `ready`). A sondagem das dependências é reaproveitada por 1 s, com no
máximo uma pendente e tempo limite. A resposta traz só `up`/`down` e os contadores de cache que já eram públicos. O portal
consulta a cada 30 s, não consulta com a aba oculta, não dispara pedidos simultâneos e, com falha, dobra o intervalo até
5 min. A rota antiga `/api/v1/health` continua com o mesmo contrato e **consome** cota.

Ao passar do limite, o cliente fica bloqueado por 60 s (`429` com `Retry-After`). No Redis e na memória a regra é a
mesma. Sem Redis, a contagem é por instância e recomeça na troca entre Redis e memória.

## 2. Chaves de API

- Revogação e expiração: uma chave revogada é recusada em **até 5 s** por instância (cache positivo). A expiração é
  conferida também no cache. O cache negativo continua em 30 s.
- Banco indisponível e chave fora do cache: `503` com `Retry-After`, sem conceder perfil algum.
- 20 falhas em 60 s por IP: `429`. O contador é compartilhado no Redis, sob HMAC do IP.
- O bloqueio atinge **apenas requisições que enviam `X-API-Key`** (inclusive chaves válidas daquele IP). O acesso
  anônimo de quem divide o IP continua funcionando.
- A vaga de falha é reservada de forma atômica **antes** de consultar o banco (script no Redis): rajadas simultâneas não
  passam de 20. Quem não falha devolve a vaga. Pedidos simultâneos com a mesma chave fazem uma única consulta.
- Consequência: durante a primeira verificação de chaves ainda fora do cache, mais de 20 chaves **diferentes** vindas do
  mesmo IP ao mesmo tempo recebem `429`, mesmo que válidas. Chaves já em cache não são afetadas.
- Sem Redis, o limite vale por instância (N réplicas permitem até N × 20) e recomeça na troca entre Redis e memória.

## 3. Identidade do cliente e `TRUST_PROXY`

Cotas, falhas, monitoramento e auditoria usam a mesma identidade: o `req.ip` resolvido pelo Express; IPv4 mapeado em
IPv6 vira IPv4; IPv6 é agrupado em `/64`.

| `TRUST_PROXY` | Efeito |
|---|---|
| vazio, `false`, `0` | não confia em `X-Forwarded-For` |
| `1` a `10` | número de saltos confiáveis |
| lista de IPs, CIDR (IPv4 `/8`–`/32`, IPv6 `/7`–`/128`), `loopback`, `linklocal`, `uniquelocal` | confia nesses endereços |
| `true` ou qualquer outro valor | a API **não inicia** |

Um número de saltos só é seguro se **todos os caminhos** até a aplicação tiverem essa quantidade de proxies (domínio
próprio, CDN na frente, acesso direto). O Express confia no `n`-ésimo endereço a partir da direita
([documentação](https://expressjs.com/en/guide/behind-proxies.html)). A documentação do Render não informa quantos
proxies existem: confirme pela medição de [VALIDACAO_RATE_LIMIT_RENDER.md](VALIDACAO_RATE_LIMIT_RENDER.md) §5.

## 4. CORS e cabeçalhos

`CORS_ORIGIN`: vazio (`http://localhost:3000`), `*`, ou origens completas separadas por vírgula. Uma barra final é
ignorada; caminho, curinga parcial ou texto sem `https://` impedem a inicialização. Métodos: `GET`, `HEAD`, `OPTIONS`.
CORS não é autenticação. A CSP passou a restringir fontes a `'self' data:`.

## 5. Falhas de infraestrutura e recuperação

| Situação | Comportamento |
|---|---|
| Redis fora | a API atende pelo PostgreSQL e conta as cotas em memória; cache e cotas reconectam sozinhos |
| PostgreSQL fora | resposta em cache continua sendo servida (dados públicos, validade de 2 a 5 min); o resto responde `503` com `Retry-After: 5` |
| PostgreSQL travado | `503` após o tempo limite da consulta (cerca de 17 s) |
| PostgreSQL fora, chave de API fora do cache | `503`, sem conceder perfil |
| Volta do PostgreSQL ou do Redis | recuperação automática, sem reiniciar |
| Reinício da API com o PostgreSQL fora | a API **não sobe** enquanto o banco não voltar (comportamento do TypeORM, inalterado) |

O `503` só é usado para indisponibilidade (falhas de rede, SQLSTATE `08xxx`, `57P0x`, `53300`, tempo esgotado). Erros de
SQL, permissão ou programação continuam `500`. A resposta não traz SQL, endereço nem stack; o log registra só o código.
A API não repete consultas por conta própria.

## 6. Auditoria e privacidade

Os eventos `EXPORT_AUDIT`, `CONSULTA_AUDIT` e `AUTH_FALHA` passam por uma redação que omite padrões de chave de API,
e-mail, CPF, CNPJ e telefone digitados em filtros, e corta textos em 120 caracteres. É uma rede de segurança por
padrões, não uma garantia. IP em HMAC é **pseudonimização**, não anonimização.

## 7. TLS com o banco e scripts administrativos

- `DB_SSL=true` liga o TLS e verifica certificado e nome do servidor. Valores diferentes de `true`/`false` impedem a
  inicialização. Em `NODE_ENV=production`, `DB_SSL_REJECT_UNAUTHORIZED=false` é recusado.
- Autoridade certificadora própria: `NODE_EXTRA_CA_CERTS=/caminho/ca.pem`. O Neon usa autoridade pública e não precisa.
- Nos scripts com `DATABASE_URL`, o TLS é definido pelo `sslmode` da URL (`DB_SSL` é ignorado). Sem `sslmode` não há
  TLS. `sslmode=no-verify` é recusado. Prefira `sslmode=verify-full`: o driver avisa que, na próxima versão maior, `require` deixará de verificar.
- `db:migrate`, `db:app-user` e `apikey` imprimem o banco de destino (sem credenciais) e recusam `DATABASE_URL` junto
  com `DB_HOST`. Confira a linha "Banco de destino" antes de qualquer operação.

## 8. Versão do PostgreSQL/PostGIS

Compose e CI usam `postgis/postgis:18-3.6` (PostGIS 3.6.4, a versão informada para a produção). No Neon,
[PostGIS 3.6.4 corresponde ao PostgreSQL 18](https://neon.com/docs/extensions/pg-extensions). Confirme no seu projeto com
`SELECT version(), postgis_lib_version();`. Comparação local entre 16/3.4.3 e 18/3.6.4: mesmas geometrias (1.919), área
total, resultado de bounding box, pares sobrepostos, transformação 4674→4326 e uso do índice GiST.

**Ambiente local:** o PostgreSQL 18 não abre dados do 16. O Compose passou a usar o volume `postgis18_data`; o antigo
`postgis_data` não é apagado. No primeiro `docker compose up`, o banco nasce vazio, recebe as migrations e o seed. Chaves
de API e o usuário de leitura criados antes precisam ser recriados (ou migrados com `pg_dump`/`pg_restore`).

## 9. Dependências de desenvolvimento

`package.json` força `glob ^14` e `minimatch ^11` (`overrides`), porque Jest 30.5.2 e `test-exclude` 7 fixam versões com
alertas: `glob` GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-c6wh-w8c3-cv3g; `minimatch` GHSA-g3hv-75wg-m249,
GHSA-c859-jr93-m5j4. Testes e cobertura ficaram iguais. Remova os `overrides` quando o Jest e o `ts-jest` atualizarem.

## 10. Implantação e rollback

- Não há migration nova nem mudança de permissões no banco.
- Antes de implantar, confira `CORS_ORIGIN`, `TRUST_PROXY` e `DB_SSL` (`true` ou `false`).
- Em produção, a API avisa no log se `CORS_ORIGIN` for local ou sem HTTPS, ou se `TRUST_PROXY` estiver vazio.
- `AUDIT_IP_SALT` precisa ser o mesmo em todas as réplicas.
- Rollback: implantação anterior no Render (*Rollback*) ou `git revert -m 1 <commit-do-merge>`. As chaves novas no
  Redis (`throttle:*`, `authfail:*`) expiram sozinhas.

## 11. Riscos residuais e pendências externas

- Reiniciar a API com o banco fora a deixa sem subir até o banco voltar.
- Sem Redis, as cotas e o limite de falhas são por instância.
- Pendente de validação externa: TLS e versão no Neon, `TRUST_PROXY` no Render, comportamento em produção.
