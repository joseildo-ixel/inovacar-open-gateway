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

**Mudança de comportamento:** antes cada rota tinha o seu contador. O portal chama `/api/v1/health` a cada 15 s,
o que consome 4 consultas por minuto por aba aberta. Pessoas atrás do mesmo NAT dividem as cotas anônimas.

Ao passar do limite, o cliente fica bloqueado por 60 s (`429` com `Retry-After`). No Redis e na memória a regra é a
mesma. Sem Redis, a contagem é por instância e recomeça na troca entre Redis e memória.

## 2. Chaves de API

- Revogação e expiração: uma chave revogada é recusada em **até 5 s** por instância (cache positivo). A expiração é
  conferida também no cache. O cache negativo continua em 30 s.
- Banco indisponível e chave fora do cache: `503` com `Retry-After`, sem conceder perfil algum.
- 20 falhas em 60 s por IP: `429`. O contador é compartilhado no Redis, sob HMAC do IP.
- O bloqueio atinge **apenas requisições que enviam `X-API-Key`** (inclusive chaves válidas daquele IP). O acesso
  anônimo de quem divide o IP continua funcionando.
- Limite conhecido: requisições simultâneas podem passar pela conferência antes de a 20ª falha ser registrada.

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
proxies existem: confirme pela medição de [DEPLOY_RENDER_NEON.md](../DEPLOY_RENDER_NEON.md) §3.

## 4. CORS e cabeçalhos

`CORS_ORIGIN`: vazio (`http://localhost:3000`), `*`, ou origens completas separadas por vírgula. Uma barra final é
ignorada; caminho, curinga parcial ou texto sem `https://` impedem a inicialização. Métodos: `GET`, `HEAD`, `OPTIONS`.
CORS não é autenticação. A CSP passou a restringir fontes a `'self' data:`.

## 5. Redis indisponível

A API segue atendendo pelo PostgreSQL. O cache e as cotas reconectam sozinhos, com recuo de até 10 s, sem reiniciar.

## 6. Auditoria e privacidade

Os eventos `EXPORT_AUDIT`, `CONSULTA_AUDIT` e `AUTH_FALHA` passam por uma redação que omite padrões de chave de API,
e-mail, CPF, CNPJ e telefone digitados em filtros, e corta textos em 120 caracteres. É uma rede de segurança por
padrões, não uma garantia. IP em HMAC é **pseudonimização**, não anonimização.

## 7. Scripts administrativos

`db:migrate`, `db:app-user` e `apikey` imprimem o banco de destino (sem credenciais) e recusam `DATABASE_URL` junto
com `DB_HOST`. Confira a linha "Banco de destino" antes de qualquer operação.

## 8. Implantação e rollback

- Não há migration nova nem mudança de permissões no banco.
- Antes de implantar, confira que `CORS_ORIGIN` e `TRUST_PROXY` seguem os formatos acima.
- `AUDIT_IP_SALT` precisa ser o mesmo em todas as réplicas.
- Rollback: implantação anterior no Render (*Rollback*) ou `git revert -m 1 <commit-do-merge>`. As chaves novas no
  Redis (`throttle:*`, `authfail:*`) expiram sozinhas.

## 9. Riscos residuais

- Com o banco fora, rotas de consulta sem cache respondem `500` genérico (use `/health/ready` para detectar).
- `npm audit` aponta alertas moderados em ferramentas de teste (`glob`/`minimatch`); produção sem alertas.
- Validação local com PostGIS 3.4 (imagem do Compose); produção usa 3.6.4. TLS com o Neon não foi testado.
- Cabeçalho `X-Forwarded-For` e número de saltos no Render: pendente de validação externa.
