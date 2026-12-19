# Resumo para a inscrição InovaCAR — Desafio 3

Edital nº 299/2026 (ENAP/MGI). Projeto: **InovaCAR Open Gateway** ("Ampliando o acesso aos dados do CAR").
Todos os números abaixo foram medidos nesta auditoria (testes e cobertura na 2ª rodada; latências e varredura da imagem anterior na 1ª, salvo indicação); fontes entre parênteses. Limitações são declaradas.

## 1. Antes × depois em números

| Indicador | Antes (`33e1e69`) | Depois | Fonte |
|---|---|---|---|
| Achados Altos | 5 | 0 abertos (4 corrigidos; 1 com credencial antiga revogada no ambiente local; reaproveitamento fora dele não verificado) | `AUDITORIA.md` |
| Achados Médios | 11 | 11 corrigidos (S-13 ativado no ambiente local; pendente na demonstração pública) | `AUDITORIA.md` |
| Achados Baixos | 7 | 5 corrigidos, 1 parcial, 1 aceito | `AUDITORIA.md` |
| Vulnerabilidades na imagem Docker (trivy) | 40 (25 altas, 12 médias, 3 baixas) | **0** | trivy image |
| Testes unitários / e2e reais | 54 / 11 | **196 / 49** | jest |
| Cobertura de linhas / branches | 94,9 % / 78,9 % | 94,7 % / 79,1 % | `npm test --coverage` |
| Sobreposição espacial, latência mediana (k6, ~100 req/s) | 48–56 ms | **12,5–14,4 ms** (~4× mais rápida) | `carga/RESULTADOS.md` |
| Plano de execução da sobreposição (1.919 imóveis) | Seq Scan, 760 ms | Index Scan GiST, 116 ms, mesmo resultado | `EXPLAIN ANALYZE` |
| Bbox do planeta (requisição abusiva) | 200 com 489.691 bytes, consulta ao banco | **400 com 161 bytes**, sem consulta ao banco | sonda `curl` |
| Consulta pontual (`/compliance/{cod}`), mediana a ~100 req/s | 2,8–3,3 ms | 3,5–3,9 ms (custo dos novos controles) | `carga/RESULTADOS.md` |
| Erros no teste de carga nominal | 0 % | 0 % | k6 |

## 2. Controles ligados ao briefing e aos critérios de avaliação

Critérios: **Ader** = Aderência ao desafio (peso 2), **Mat** = Maturidade (peso 2), **Esc** = Escala (peso 1), **Fin** = Viabilidade financeira (peso 1).

| Controle implementado | Trecho do briefing que atende | Critério |
|---|---|---|
| Consulta pontual por `cod_imovel`, filtros (município, status, tipo, bbox, busca) e exportação limitada a 500 itens | "APIs para consultas pontuais e filtros pré-download, evitando o download da base inteira" | Ader |
| Paginação por **cursor** (sem OFFSET/COUNT) e teto de OFFSET e de área de bbox (`S-04`) | "evitar download da base inteira"; "alta performance" | Ader, Esc |
| `Cache-Control` público, `ETag` estável com `304` e cache Redis (`S-09`) | "redução de banda e carga computacional nos servidores" | Esc |
| Sobreposições pelo índice espacial GiST (`S-03`), busca com índices `pg_trgm` (`S-10`) | "alta performance"; "carga computacional" | Esc |
| `statement_timeout`, pool limitado, 503 com `Retry-After` (`S-06`) | "sem comprometer a infraestrutura do Sicar" | Esc, Mat |
| Rate limit por IP e por chave, com 429 e `Retry-After`, **compartilhado entre réplicas via Redis** (`S-08`) | "seguro para diferentes perfis"; "sem comprometer a infraestrutura" | Esc, Mat |
| Chave de API **opcional** com perfis (pesquisador, instituição financeira, administrador) e cotas distintas; só o hash é guardado; expiração e revogação (`S-05`) | "diferentes perfis de usuário (pesquisadores, fiscais, bancos/ESG, cidadãos)" | Ader, Mat |
| `TRUST_PROXY` seguro por padrão, contra IP forjado (`S-02`) | "seguro" | Mat |
| Chaves de cache de tamanho fixo e Redis com `maxmemory` e senha (`S-07`, `S-13`) | "alta volumetria" | Esc, Mat |
| Auditoria estruturada com IP pseudonimizado e perfil, sem chave nem IP em claro (`S-15`, `S-16`) | "LGPD"; "mecanismos de privacidade e segurança" | Ader, Mat |
| Dados pessoais ausentes por desenho + teste automatizado de minimização; RIPD simplificado (`LGPD.md`) | "conformidade com a LGPD" | Ader |
| OpenAPI completa e coerente (testada), versionamento `/api/v1`, dicionário de dados, GeoJSON e CSV abertos | "interoperável, transparente"; "e-PING" | Ader |
| Remoção de dependência com licença não-OSI (`S-19`); dependências MIT/Apache/ISC/BSD; ferramentas de segurança todas open source | "código aberto, sem vendor lock-in" | Ader, Fin |
| CI: gitleaks, semgrep, trivy (código e imagem), `npm audit`; ferramentas por digest, actions por SHA, permissões mínimas (`S-14`) | "domínio de segurança da informação aplicada ao setor público" | Mat |
| Imagem sem root, sem npm, com `HEALTHCHECK`, fixada por digest; segredos só por ambiente (`S-12`, `S-01`) | idem | Mat |
| `SECURITY.md`, modelo de ameaças STRIDE com diagrama, testes de segurança contra a aplicação real, teste de carga reprodutível | maturidade de desenvolvimento | Mat |
| Pilha 100 % open source (PostgreSQL/PostGIS, Redis, Node, k6) sem serviço pago; cotas por perfil dão base para modelo de sustentação | "viabilidade financeira" | Fin |

**Atenção:** as correções descritas aqui estão na branch `security/auditoria-inovacar` e **não** na demonstração pública até o merge e a implantação.

## 3. Frases curtas e verificáveis para o formulário e o vídeo

Cada frase tem comprovação no repositório. **Use a de CI somente depois de ver o pipeline verde no GitHub.**

1. "A imagem Docker da API passou de 40 vulnerabilidades (25 altas) para zero no trivy, roda sem root, com healthcheck e fixada por digest."
2. "Requisições abusivas deixaram de chegar ao banco: uma bbox do planeta que devolvia 490 KB agora responde 400 em 161 bytes."
3. "A análise de sobreposição de imóveis usa o índice espacial e ficou cerca de 4 vezes mais rápida na mediana (de ~50 para ~13 ms) em teste de carga com 100 requisições por segundo."
4. "A API aceita chave opcional com perfis (pesquisador, instituição financeira, administrador) e cotas diferentes, mantendo o acesso anônimo; só o hash da chave é armazenado."
5. "O limite de requisições responde 429 com Retry-After e é compartilhado entre réplicas pelo Redis; com a configuração padrão, forjar X-Forwarded-For não burla a cota."
6. "Para percorrer a base, a API oferece paginação por cursor, sem OFFSET nem contagem total, e recusa consultas de área ou deslocamento abusivos."
7. "Nenhum dado pessoal é exposto: o esquema não tem titularidade, CPF/CNPJ nem contato, e um teste automatizado barra esses campos nas respostas."
8. "196 testes unitários e 49 testes de integração reais (PostGIS e Redis) cobrem injeção, limites, perfis, cabeçalhos de segurança e rate limit; o CI roda gitleaks, semgrep, trivy e npm audit em todo PR."

## 4. Riscos que ainda restam e próximo passo

| Risco | Situação | Próximo passo |
|---|---|---|
| Credencial antiga de banco no histórico do git e nas branches remotas (S-01) | Mitigado no código. **Revogado em 2026-12-19** no ambiente local; reaproveitamento fora dele não foi verificado | Conferir outros ambientes onde a senha possa ter sido usada; considerar rotação periódica |
| Capacidade sob saturação (4× a taxa): a piora de P99 vista na 1ª rodada não se reproduziu na 2ª, mas o ambiente é ruidoso demais para afirmar igualdade | Inconclusivo; nenhuma regressão demonstrada | Medir em hardware dedicado, com gerador de carga separado |
| Escala nacional não testada: só 1.919 imóveis de um município; um nó | Não comprovado | Carregar um estado inteiro, repetir `EXPLAIN` e k6; particionar/índices por UF |
| Usuário somente leitura (S-13) ativo só no ambiente local | Pendente na demonstração pública (Neon/Render) | Na implantação: migrations, `seed`, `db:app-user` e `APP_DB_*` |
| A ingestão ainda carrega o GeoPackage inteiro em memória (só quando há o que importar) | Residual de S-11 | Ingestão em streaming antes de carregar um estado inteiro |
| A demonstração pública no Render não tem as correções desta branch | Não implantado | Revisar, fazer merge e implantar; conferir a credencial usada lá |
| Reidentificação indireta via cruzamento com o SICAR (R1) | Residual inerente | Avaliar com o SICAR a granularidade das geometrias; manter cotas e limites |
| Uso do "parecer indicativo" como decisão automática de crédito (R4) | Residual | Reforçar avisos; contrato de uso para instituições financeiras |
| DDoS volumétrico, TLS e WAF dependem da borda | Fora do repositório | Proxy reverso/CDN com WAF; `TRUST_PROXY` conforme os saltos |
| Retenção de logs de 30 dias é política, não aplicada pela aplicação | Pendente de operação | Definir o coletor de logs e a retenção efetiva |
| Pipeline novo ainda não executou no GitHub | Validado localmente com os mesmos comandos | Abrir o PR e confirmar o verde |
| Aderência a OGC API – Features | Não implementada; filtros (`bbox`, `limit`, `cursor`) e GeoJSON já seguem o mesmo modelo | Expor `/collections/imoveis/items` mapeando `bbox`, `limit` e `cursor` |
| Duas vulnerabilidades altas em devDependencies (`tmp`, `undici` via `@nestjs/mau`) | Só desenvolvimento; correção por `overrides` testada em cópia, não aplicada (`AUDITORIA.md` §3.4) | Aprovar e aplicar |
