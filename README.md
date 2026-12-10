# InovaCAR Open Gateway — Desafio 3 (InovaCAR Ciclo 1)

API pública granular, portal de transparência ativa e dicionário de dados interativo para o **Sistema Nacional de Cadastro Ambiental Rural (SICAR)**, desenvolvido como bem público digital sob licença **MIT**.

## Problema Resolvido
Atualmente, pesquisadores, instituições financeiras e gestores públicos precisam baixar arquivos estaduais completos em formato shapefile/CSV para consultar um único imóvel ou indicador municipal, gerando alto custo computacional e risco de exposição de dados pessoais.

## Arquitetura & Stack
- **Backend:** NestJS + TypeScript
- **Banco Geoespacial:** PostgreSQL + PostGIS (Docker)
- **Cache de Alta Escala:** Redis (`ioredis`) com fallback resiliente
- **Documentação & Dicionário Vivo:** OpenAPI / Swagger (`/api/docs`)
- **Privacidade:** Anonimização nativa de dados pessoais de proprietários conforme **LGPD (Lei nº 13.709/2018)**

## Endpoints Principais
- `GET /` — Portal Visual de Consulta e Compliance ESG
- `GET /api/docs` — Documentação Interativa OpenAPI e Dicionário de Dados
- `GET /api/v1/estatisticas` — Indicadores municipais e perfil de agricultura familiar
- `GET /api/v1/imoveis` — Consulta paginada por município, status e porte (`<= 4 módulos fiscais`)
- `GET /api/v1/compliance/:codImovel` — Validação instantânea de elegibilidade para Crédito Verde / Pronaf

## Como Executar Localmente
1. Suba o banco PostGIS e o Redis:
   ```bash
   docker compose up -d