# Resultados do teste de carga (antes × depois)

Gerado a partir dos arquivos `*.json` desta pasta (k6 `--summary-export`). Cenário em `load/k6/consultas.js`.

- **Antes:** commit `33e1e69` (original), com o limite de requisições do throttler elevado a 1.000.000/min só para a medição (senão o próprio rate limit bloquearia o teste a partir de um único IP).
- **Depois:** versão desta branch, com `NODE_ENV=loadtest` e `LOAD_TEST_QUOTA_MULTIPLIER=1000` (o multiplicador é ignorado em produção).
- Mesmo PostGIS (1.919 imóveis de Palmares/PE) e mesmo Redis; Redis zerado antes de cada execução (cache frio). Docker Desktop no Windows, um único nó, uma instância da API por vez.

## Carga nominal: ~102 req/s (80 pontuais + 20 bbox + 2 sobreposições por segundo, 40 s), 3 repetições por versão

Faixa (mín – máx) entre as 3 repetições, em ms. Erros: 0,00 % em todas as execuções.

| Rota | Métrica | Antes | Depois |
|---|---|---|---|
| consulta pontual (`/compliance/{cod}`) | p50 | 2.8 – 3.3 | 3.5 – 3.9 |
| consulta pontual (`/compliance/{cod}`) | p95 | 9.0 – 15.0 | 14.8 – 18.2 |
| consulta pontual (`/compliance/{cod}`) | p99 | 19.5 – 77.0 | 37.4 – 108.0 |
| bbox (`/imoveis/bbox`) | p50 | 10.2 – 11.8 | 11.0 – 12.1 |
| bbox (`/imoveis/bbox`) | p95 | 26.4 – 39.6 | 40.0 – 42.1 |
| bbox (`/imoveis/bbox`) | p99 | 47.1 – 97.5 | 56.6 – 175.0 |
| sobreposições | p50 | 48.1 – 56.2 | 12.5 – 14.4 |
| sobreposições | p95 | 83.7 – 92.2 | 45.4 – 65.2 |
| sobreposições | p99 | 114.4 – 277.0 | 78.9 – 202.9 |

Vazão medida (req/s, 3 repetições): antes 101.9 / 102.0 / 102.0; depois 102.0 / 102.0 / 102.0.

## Estresse: 4× a taxa (~400 req/s), 2 repetições por versão

| Execução | descartadas | compliance p50/p95/p99 | bbox p50/p95/p99 | sobreposições p50/p95/p99 |
|---|---|---|---|---|
| baseline-x4 | 67 | 3 / 89 / 242 | 12 / 173 / 469 | 61 / 394 / 1589 |
| baseline-x4-rep2 | 84 | 3 / 187 / 340 | 12 / 431 / 976 | 61 / 556 / 1822 |
| after-x4 | 295 | 5 / 248 / 1241 | 15 / 735 / 4217 | 18 / 1028 / 4441 |
| after-x4-rep2 | 144 | 7 / 175 / 399 | 19 / 440 / 2339 | 21 / 457 / 2492 |

**Leitura honesta:** o ambiente é ruidoso (o p95 da consulta pontual do *mesmo* baseline foi 89 e 187 ms em duas repetições), então nenhuma diferença isolada é conclusiva. Mas o padrão se repetiu nas duas rodadas: a versão nova teve **mais iterações descartadas** (144–295 contra 67–84) e **caudas p99 maiores** na consulta pontual e no bbox. Isso é consistente com menos folga de CPU por requisição (cotas no Redis, autenticação opcional e auditoria acrescentam trabalho a cada chamada) e deve ser tratado como **possível perda de capacidade sob saturação em um único processo Node**, não como ganho. Uma tentativa de isolar a causa rodando o container sem driver de log foi inconclusiva pelo mesmo ruído. A sobreposição foi ~3× mais rápida na mediana também a 4×. Para números definitivos, repetir em hardware dedicado, com mais instâncias da API e o banco separado.

## Proteção contra requisições abusivas (antes × depois)

Mesma requisição, `GET /api/v1/imoveis/bbox?minLon=-180&minLat=-90&maxLon=180&maxLat=90&limit=500`:

| | Resposta | Corpo | Consulta ao banco |
|---|---|---|---|
| Antes | 200 | 489.691 bytes (500 geometrias) | sim (`COUNT` + 500 linhas) |
| Depois | 400 | 161 bytes | não |

O mesmo vale para `/imoveis?page=500&limit=100` (OFFSET de 49.900): antes executava a consulta, agora responde 400 e orienta o uso de `cursor`.

## Interpretação

- Tráfego legítimo (carga nominal): sobreposições ~4× mais rápidas na mediana; bbox sem mudança; consulta pontual com custo de cerca de +0,7 ms na mediana e +3 ms no p95, preço dos novos controles (Redis para cotas, autenticação opcional, auditoria). Em saturação (4×) esse custo pode reduzir a folga de capacidade; mitigação: mais instâncias (as cotas já são compartilhadas via Redis).
- A principal melhora de proteção está no tráfego abusivo, que deixou de chegar ao banco.
- Limitações: dados de um único município (1.919 imóveis); um nó; Docker Desktop no Windows; gerador de carga na mesma máquina.
