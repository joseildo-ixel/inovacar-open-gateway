# LGPD (Lei 13.709/2018): minimização, retenção e RIPD simplificado

> Documento técnico do piloto, **rascunho para validação jurídica e do Encarregado do órgão**.
> As referências legais indicam o caminho previsto; não constituem parecer jurídico.

## 1. Dados tratados

| Categoria | Campos | Pessoal? | Observação |
|---|---|---|---|
| Cadastro público do CAR | `cod_imovel`, `cod_estado`, `municipio`, datas, `num_retificacoes`, `modulos_fiscais`, `ind_tipo`, `des_condicao`, `ind_status`, `num_area_ha` | Não diretamente | Publicados pelo SICAR |
| Geometria do imóvel | polígono EPSG:4326 | Não diretamente | **Pode permitir reidentificação indireta** (ver risco R1) |
| Consumidores da API | hash SHA-256 da chave, rótulo, perfil, validade | Possivelmente (rótulo) | Use o nome da instituição, **nunca de uma pessoa** |
| Logs de auditoria | IP em HMAC-SHA256 (16 hex), rota, filtros, perfil, id da chave, total | Dado pessoal pseudonimizado | Ver §4 |

**Ausentes por desenho:** nome do titular, CPF/CNPJ, endereço, contato, documentos. O teste
`test/security.e2e-spec.ts` ("dados pessoais não existem nas respostas") falha se algum desses campos aparecer.

## 2. Finalidade e base legal (proposta)

- **Finalidade:** disponibilizar o acervo público do CAR de forma granular e interoperável (consulta pontual,
  filtros antes do download), reduzindo downloads em massa e carga sobre o SICAR, com transparência ativa.
- **Base legal prevista:** execução de políticas públicas e atribuição legal do poder público
  (LGPD art. 7º, III e art. 23), Lei de Acesso à Informação (Lei 12.527/2011), Política de Dados Abertos
  (Decreto 8.777/2016) e a regulamentação do CAR (Lei 12.651/2012; Decreto 7.830/2012).
- **Logs e chaves:** legítimo interesse/segurança da informação e prevenção a fraudes (art. 7º IX; art. 6º VII e VIII),
  limitados ao estritamente necessário.

## 3. Minimização aplicada

| Princípio (art. 6º) | Como o projeto atende |
|---|---|
| Necessidade | Só os campos públicos acima; nada de titularidade. A API não oferece busca por pessoa |
| Adequação/finalidade | Respostas trazem `fonte`, `dataCorte` e `nota` (informativo, não substitui análise oficial) |
| Segurança (art. 46) | Chaves só em hash; IP em HMAC com sal secreto; senhas de banco/Redis por variável de ambiente; imagem não-root |
| Prevenção | Limites de consulta impedem varredura em massa da base (bbox, OFFSET, cotas por perfil) |
| Transparência | OpenAPI público, dicionário de dados em `/api/v1/dicionario`, esta documentação |

## 4. Logs e retenção

| Dado | Onde | Retenção proposta | Responsável |
|---|---|---|---|
| Auditoria (`EXPORT_AUDIT`, `CONSULTA_AUDIT`) | stdout → coletor de logs da infraestrutura | **30 dias** (configurar no coletor; a aplicação não apaga logs) | Operador |
| `api_keys` (hash, rótulo, perfil) | PostgreSQL | Enquanto a chave existir; após revogar/expirar, apagar em até 12 meses | Operador |
| Cache de respostas | Redis | 2 a 5 minutos (TTL) | Automático |
| Contadores de cota e de falhas de autenticação (IP em HMAC) | Redis | 60 segundos | Automático |

O log **nunca** registra: IP em claro, a chave de API, parâmetros além dos filtros públicos, corpo de resposta.
O HMAC é **pseudonimização, não anonimização**: com o sal e um IP candidato é possível confirmar a correlação.
Por isso o sal (`AUDIT_IP_SALT`) é obrigatório em produção e deve ser tratado como segredo.

## 5. Trilha de auditoria

Falhas de autenticação geram `AUTH_FALHA`; padrões de chave, e-mail, CPF, CNPJ e telefone digitados em filtros são omitidos.
Exportações e consultas por código (`compliance`, `sobreposicoes`) geram evento JSON com `evento`, `rota`, filtros,
`perfil`, `chaveId` e `ipHash`. Isso permite responder "qual perfil consultou o quê e quando" sem expor o IP.

## 6. Direitos do titular e encarregado

Os dados publicados não identificam titulares; eventuais pedidos (art. 18) relativos a dados do CAR devem ser
encaminhados ao SICAR/órgão controlador. Para dados tratados **pelo gateway** (logs e chaves), o contato do piloto é o
canal de segurança do repositório (`SECURITY.md`). Na adoção institucional, o contato passa ao **Encarregado** do órgão (art. 41).

## 7. RIPD simplificado

| # | Risco | Prob. | Impacto | Medida | Residual |
|---|---|---|---|---|---|
| R1 | Reidentificação indireta: cruzar `cod_imovel`/geometria com a consulta pública do SICAR para chegar ao titular | Média | Médio | Não expor titularidade; limitar varredura em massa (cotas, bbox, cursor); documentar | **Médio**: inerente à publicação de dados geográficos abertos |
| R2 | Correlação de IP nos logs | Baixa | Médio | HMAC com sal secreto; retenção de 30 dias; sem IP em claro | Baixo |
| R3 | Vazamento de chave de API | Baixa | Médio | Só hash no banco; expiração e revogação; limite de falhas | Baixo |
| R4 | Uso do "parecer indicativo" como decisão automatizada de crédito (art. 20) | Média | Alto | Avisos de limite em todas as respostas (`nota`, `limites`); não é elegibilidade ao PRONAF | **Médio**: depende do uso pela instituição financeira |
| R5 | Dado desatualizado gerar decisão errada | Média | Médio | `dataCorte` e `fonte` em toda resposta | Médio |
| R6 | Rótulo de chave com nome de pessoa | Baixa | Baixo | Orientação: usar nome da instituição | Baixo |
| R7 | Credencial antiga de banco no histórico do git | Alta (já ocorreu) | Médio | **Revogar**; gitleaks no CI; `.gitignore` | Baixo após revogação |

## 8. Pendências para a adoção institucional

1. Validar base legal e finalidade com o jurídico e o Encarregado do órgão.
2. Definir o coletor de logs e a retenção efetiva (hoje descrita, não aplicada pela aplicação).
3. Política de privacidade pública da API a partir deste documento.
4. Avaliar com o SICAR o risco R1 e a granularidade da geometria exposta.
