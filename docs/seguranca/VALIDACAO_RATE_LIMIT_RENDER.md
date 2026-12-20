# Cotas inconsistentes no Render: diagnóstico e validação

Preparado em 2026-12-20, a partir do commit implantado `d0683d2`. **Nada foi executado no Render, no Neon ou no Redis de
produção.** O número de proxies do Render **ainda não foi medido**: não altere `TRUST_PROXY` antes da seção 5.

## 1. Problema e evidências

Seis consultas seguidas a `GET /api/v1/health`, do mesmo notebook e rede, deveriam devolver `59 → 54`. Devolveram outra
coisa. Os pares (`Remaining`, `Reset`) se encaixam em **três janelas fixas independentes**, cada uma coerente:

| Horário | Restantes | Reset | Contador |
|---|---|---|---|
| 17:02:20 | 59 | 60 | A (novo) |
| 17:02:22 | 59 | 60 | B (novo) |
| 17:02:24 | 59 | 60 | C (novo) |
| 17:02:26 | 58 | 54 | A |
| 17:02:28 | 57 | 52 | A |
| 17:02:31 | 58 | 54 | C |

## 2. Causa

**Comprovado:** a API contou as consultas em três contadores. Expiração, incremento e cabeçalhos de cada um estão certos.

**Reproduzido localmente, mas não comprovado em produção:** com `TRUST_PROXY=1` e mais de um proxy na frente, `req.ip` é o
endereço de um proxy, não o do visitante. Se esse endereço alterna, o contador alterna. Uma cadeia simulada devolve
exatamente `59,59,59,58,57,58` (`test/rate-limit-proxy.e2e-spec.ts`).

| Hipótese | Probabilidade | Impacto | Situação |
|---|---|---|---|
| H1. `req.ip` é um proxy que alterna (saltos a menos) | alta | alto: cota instável e visitantes diferentes dividindo a mesma | reproduzida; falta medir |
| H2. O próprio endereço público do visitante alterna (CGNAT, IPv4/IPv6) | baixa | baixo | não descartada; a seção 5 distingue |
| H3. Alternância entre Redis e memória | muito baixa | médio | não explica: com uma instância são no máximo dois contadores |
| H4. Várias instâncias sem Redis | muito baixa | médio | improvável no plano gratuito; confira os logs |
| H5. Cache HTTP ou `304` repetindo cabeçalhos | muito baixa | baixo | `/api/v1/health` usa `no-store`; `Reset` variou de forma coerente |
| H6. Guard ou contagem duplicados | descartada | — | um único `APP_GUARD`; cada consulta consome 1 |

Fontes sobre a cadeia do Render: o Render informa que
[todo tráfego passa pelo Cloudflare](https://render.com/articles/how-render-handles-ddos-attacks), mas não documenta quantas
entradas chegam em `X-Forwarded-For`. Relatos de outros projetos divergem entre
[2](https://github.com/IT7993-FALL-2026-PEERS/ProjectPeerEvaluation/pull/99) e
[3](https://github.com/wandersonpjbkn/ecos-api/pull/13) saltos. Por isso é preciso medir.

Se H1 se confirmar, há efeitos além do cabeçalho: quem passa pelo mesmo proxy divide as 60 consultas, o limite de falhas de
chave e o `ipHash` da auditoria identificam o proxy, e um visitante pode gastar até uma cota por endereço de proxy.

## 3. Alterações

| Arquivo | Mudança |
|---|---|
| `src/redis-throttler.storage.ts` | conecta ao Redis na inicialização |
| `src/proxy-diagnostics.ts` (novo) | diagnóstico da cadeia, desligado por padrão |
| `src/api-key-throttler.guard.ts` | chama o diagnóstico |
| `.env.example` | `RATE_LIMIT_DIAGNOSTICS=false` |
| `src/proxy-diagnostics.spec.ts`, `test/rate-limit-proxy.e2e-spec.ts` (novos) | testes |

A conexão tardia é um defeito **secundário**, não a causa das medições: com latência de 150 ms por resposta, a primeira
contagem ia para a memória (o `commandTimeout` de 250 ms incluía o aperto de mão) e não era vista pelas outras instâncias.

Limites, algoritmo, contratos e `TRUST_PROXY` **não mudaram**.

## 4. Como a contagem funciona

- Identidade: `req.ip` (conforme `TRUST_PROXY`); IPv4 mapeado vira IPv4; IPv6 é agrupado em `/64`. Com chave de API, o id
  da chave.
- Chave no Redis: `throttle:default:sha256(<grupo>-default-ip:<HMAC>)`, com um grupo para consultas e outro para exportações.
- Janela fixa por script Lua atômico (`INCR` + `PEXPIRE`). Ao passar do limite, bloqueio de 60 s: `429` com `Retry-After`.
- Sem Redis: contagem em memória por instância, com aviso no log e nova tentativa após 5 s. A contagem em memória não é
  levada ao Redis quando ele volta.
- Cache e cotas usam a mesma configuração (`REDIS_URL` tem precedência sobre `REDIS_HOST`), em conexões separadas.
- Monitoramento (`/live`, `/ready`, `/status`) tem limite próprio em memória. `/api/v1/health` consome a cota do visitante.
- Limitação: se o Redis levar mais de 250 ms para responder ao *ready check*, o cliente das cotas não fica pronto e a
  contagem permanece em memória. O sinal é o aviso `Redis indisponível para rate limit` repetido no log.
- Respostas públicas (`Cache-Control: public`) reaproveitadas pelo navegador ou por um proxy repetem os cabeçalhos de cota
  antigos. Para medir, use `/api/v1/health`.

## 5. Medição em produção (depois do merge e da implantação)

Poucas requisições, em horário sem uso. Nenhum endereço é registrado.

1. No Render, defina `RATE_LIMIT_DIAGNOSTICS=true`, mantenha `TRUST_PROXY=1` e implante.
2. No PowerShell, em duas redes (casa e 4G), rode seis vezes:

   ```powershell
   1..6 | ForEach-Object { curl.exe -4 -s -D - -o NUL https://SEU-SERVICO.onrender.com/api/v1/health | Select-String x-ratelimit-remaining; Start-Sleep 2 }
   curl.exe -4 -s -D - -o NUL -H "X-Forwarded-For: 203.0.113.7" https://SEU-SERVICO.onrender.com/api/v1/health | Select-String x-ratelimit
   ```

3. Nos logs, procure `DIAG_PROXY` (no máximo 100 linhas por processo; reiniciar zera). Leia:

   | Campo | Significado |
   |---|---|
   | `saltosAteCfConnectingIp` | o número de saltos que chega ao cliente visto pelo Cloudflare |
   | `cfConnectingIp` | deve ser **constante** por rede; se mudar, é H2 |
   | `identidadeUsada` | hoje deve variar, se H1 estiver certa |
   | `cadeia` | posições da direita para a esquerda, com rede `privada` ou `publica` |

4. Escolha:
   - `saltosAteCfConnectingIp` igual (N) em **todas** as amostras das duas redes: `TRUST_PROXY=N`.
   - N varia entre amostras: use a lista `loopback, linklocal, uniquelocal` seguida das faixas de
     [cloudflare.com/ips](https://www.cloudflare.com/ips/) (a mesma do teste). Ela vale para 2 ou 3 entradas. Ressalvas: a
     lista precisa ser mantida, e quem sai pela própria rede do Cloudflare (ex.: WARP) poderia forjar a identidade.
   - `null`: não altere nada e guarde as linhas para análise.
5. Aplique, repita o passo 2 e depois **remova `RATE_LIMIT_DIAGNOSTICS`**.

## 6. Critérios de aprovação

- [ ] Seis consultas seguidas: `59, 58, 57, 56, 55, 54`.
- [ ] A segunda rede começa em `59`.
- [ ] O `X-Forwarded-For` forjado **não** reinicia a contagem.
- [ ] `identidadeUsada` igual a `cfConnectingIp` nas linhas de diagnóstico.
- [ ] Sem o aviso `Redis indisponível para rate limit` nos logs.
- [ ] `/api/v1/health` com `redis: "up"`.

## 7. Rollback

- Configuração: volte `TRUST_PROXY=1` e remova `RATE_LIMIT_DIAGNOSTICS`.
- Código: Render → **Rollback** para a implantação de `d0683d2` (confira as variáveis depois), ou `git revert` do merge em um
  novo PR. Não há migration nem mudança de dados.
