# Modelo de ameaças (STRIDE)

Escopo: API pública do InovaCAR Open Gateway e sua infraestrutura de suporte (PostgreSQL/PostGIS, Redis, CI).
Foco do Desafio 3: **ampliar o acesso aos dados do CAR sem comprometer a infraestrutura do Sicar**.

## Ativos

| Ativo | Por que importa |
|---|---|
| Disponibilidade da API e do banco | Bancos e fiscais dependem da consulta; abuso não pode derrubar o serviço (nem o Sicar a montante) |
| Integridade dos dados do CAR servidos | Uma resposta adulterada vira decisão de crédito/fiscalização errada |
| Chaves de API (hash) e trilha de auditoria | Identificam consumidores; vazamento permitiria se passar por eles |
| Privacidade de titulares (reidentificação indireta) | `cod_imovel` + geometria pode ser ligado a pessoas na consulta pública do SICAR |

## Fluxo de dados e fronteiras de confiança

```mermaid
flowchart LR
  subgraph Internet["Zona não confiável"]
    A["Anônimo / cidadão"]
    B["Pesquisador<br/>(X-API-Key)"]
    C["Instituição financeira<br/>(X-API-Key)"]
  end

  subgraph Borda["Borda (a operar: proxy/WAF/TLS)"]
    P["Proxy reverso / CDN<br/>TLS, cache público"]
  end

  subgraph App["Zona da aplicação (container não-root)"]
    G["Guard: autenticação opcional<br/>+ cota por perfil"]
    V["Validação de entrada<br/>(whitelist, limites de bbox/OFFSET)"]
    S["Serviço de consulta"]
    L["Log de auditoria<br/>(IP em HMAC, sem chave)"]
  end

  subgraph Dados["Zona de dados (rede interna)"]
    R[("Redis<br/>cache + cotas<br/>senha, maxmemory")]
    D[("PostgreSQL/PostGIS<br/>statement_timeout")]
  end

  F[/"GPKG/CSV do SICAR<br/>(arquivos do repositório)"/]
  CI["CI: gitleaks, semgrep, trivy"]

  A --> P
  B --> P
  C --> P
  P -->|"HTTP"| G
  G -->|"cota"| R
  G -->|"hash da chave"| D
  G --> V --> S
  S -->|"cache"| R
  S -->|"SQL parametrizado"| D
  S --> L
  F -->|"seed/ingestão"| D
  CI -.->|"bloqueia PR"| App
```

Fronteiras: (1) Internet → borda/API; (2) API → dados (rede interna, portas publicadas só em `127.0.0.1`);
(3) repositório/CI → produção (imagem fixada por digest).

## STRIDE

| Ameaça | Cenário | Controle implementado | Achado | Risco residual |
|---|---|---|---|---|
| **S**poofing | Cliente forja `X-Forwarded-For` para fingir ser outro IP e escapar da cota | `TRUST_PROXY` desligado por padrão; só confia em proxies configurados | S-02 | Baixo, se o operador configurar o número correto de saltos |
| Spoofing | Uso de chave de outro consumidor | Chaves de 256 bits, só o hash no banco, expiração e revogação, limite de falhas por IP | S-05 | Chave vazada vale até ser revogada (≤ 60 s por instância) |
| **T**ampering | Injeção de SQL/filtros para alterar ou ler dados | Consultas parametrizadas, DTOs com whitelist e enums, validação de código do imóvel; API somente leitura; usuário de banco só com `SELECT` (`npm run db:app-user`, ativo no ambiente local) | I-02, S-07, S-13 | Baixo onde o usuário somente leitura for adotado; onde não for, a API ainda usa o dono do banco |
| Tampering | Adulteração da imagem/cadeia de suprimentos | Imagens por digest, trivy/semgrep/gitleaks no PR, actions por SHA | S-12, S-14 | Dependências novas exigem revisão |
| **R**epudiation | Consumidor nega ter consultado/exportado | Auditoria estruturada de exportações e consultas por código, com perfil e id da chave e IP em HMAC | S-15, S-16 | Pseudonimização, não anonimização; retenção depende do coletor de logs |
| **I**nformation disclosure | Vazamento de dados pessoais pela API | Dados pessoais ausentes do esquema; teste de minimização; erros sem stack/SQL | I-04 | Reidentificação indireta via SICAR (ver LGPD.md) |
| Information disclosure | Credencial no histórico do git | `.gitignore` endurecido, gitleaks no CI | S-01 | Credencial antiga permanece no histórico. **Revogada em 2026-12-19** no ambiente local; reaproveitamento fora dele não foi verificado |
| **D**enial of service | Bbox/OFFSET gigante, sobreposições em lote, chaves de cache infinitas | Teto de área e de OFFSET, cursor, `statement_timeout`, índice GiST, chaves de cache de tamanho fixo, Redis com `maxmemory`, cotas por perfil compartilhadas, 429 com Retry-After | S-03, S-04, S-06–S-08 | Alto volume distribuído (DDoS) exige CDN/WAF na borda |
| Tampering | Script injetado no portal (XSS) ou CDN comprometido | CSP sem `unsafe-inline`, Leaflet servido localmente e conferido por hash | S-17 | A página do Swagger ainda aceita estilos inline; mapas base vêm de terceiros (só imagens) |
| DoS | Reaproveitamento de respostas idênticas | `Cache-Control` público, ETag estável, cache Redis | S-09 | Depende de CDN/proxy para cache compartilhado |
| **E**levation of privilege | Anônimo se passando por perfil superior | Perfil vem sempre do banco (nunca do cliente); chave inválida resulta em 401, nunca em acesso anônimo | S-05 | Não há rotas administrativas hoje |
| Elevation | Container comprometido vira acesso ao host | Usuário `node`, imagem sem npm, portas internas em loopback | S-12, S-13 | O usuário somente leitura precisa ser criado e configurado em cada ambiente |

## Ameaças fora de escopo / premissas

- TLS, WAF/DDoS volumétrico e isolamento de rede dependem de quem opera (premissa: proxy reverso/CDN na frente).
- O conteúdo dos dados do CAR é tomado como público e tal como publicado pelo SICAR; a API não valida limites legais.
- Segredos de produção (`DB_PASSWORD`, `REDIS_PASSWORD`, `AUDIT_IP_SALT`) são gerenciados pelo operador.

## Riscos abertos e próximos passos

Ver a seção final de `docs/seguranca/RESUMO_INOVACAR.md`.
