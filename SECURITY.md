# Política de segurança

O InovaCAR Open Gateway disponibiliza dados públicos do CAR e protege a infraestrutura que os serve.
Agradecemos a quem relatar vulnerabilidades de forma responsável.

## Como relatar

**Não abra issue pública** para vulnerabilidades. Use o relato privado do GitHub:

- <https://github.com/joseildo-ixel/inovacar-open-gateway/security/advisories/new>

Inclua, se possível: descrição e impacto, passos para reproduzir (rota, parâmetros, versão/commit),
prova de conceito mínima e sugestão de correção. **Nunca inclua** dados pessoais de terceiros ou
credenciais reais no relato.

## O que esperar (metas do mantenedor)

| Etapa | Meta |
|---|---|
| Confirmação de recebimento | até 5 dias úteis |
| Avaliação inicial e severidade | até 10 dias úteis |
| Correção de vulnerabilidade Alta/Crítica | até 30 dias, com divulgação coordenada |

São metas de um projeto de piloto, não garantias contratuais. Na adoção institucional pelo órgão
público, estes prazos e o canal serão substituídos pelos do Encarregado e da equipe de segurança do órgão.

## Escopo

Dentro do escopo: a API (`/api/v1/*`), o portal em `public/`, o `Dockerfile`, o `docker-compose.yml`,
os scripts de banco e o pipeline de CI deste repositório.

Fora do escopo: ataques volumétricos de negação de serviço (DDoS) contra instâncias de terceiros,
engenharia social, vulnerabilidades em dependências já conhecidas e sem exploração demonstrável
(acompanhadas pelo `npm audit`/trivy no CI), e a infraestrutura do SICAR.

## Boa-fé

Pesquisa feita de boa-fé, dentro do escopo, sem acessar dados além do necessário para demonstrar o
problema, sem degradar o serviço e com relato privado será tratada como colaboração, não como ameaça.
Respeite os limites de requisição (rate limit) ao testar: eles fazem parte do que está sendo protegido.

## Versões suportadas

Apenas o ramo `main`. Correções são publicadas nele.

## Controles de segurança existentes

Resumo em `docs/seguranca/RESUMO_INOVACAR.md`; modelo de ameaças em
`docs/seguranca/MODELO_DE_AMEACAS.md`; tratamento de dados em `docs/seguranca/LGPD.md`;
relatório da auditoria em `docs/seguranca/AUDITORIA.md`.

## Se você encontrar uma credencial exposta

Relate pelo mesmo canal. O histórico do git contém uma credencial antiga de banco de desenvolvimento
(registrada como S-01 na auditoria; não reescrevemos o histórico para não quebrar as branches). Ela deve
ser considerada **revogada**; não a reutilize em nenhum ambiente.
