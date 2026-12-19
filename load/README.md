# Teste de carga (k6)

Cenário realista: instituições financeiras consultando o CAR em volume na contratação de crédito.
Três cargas simultâneas durante 40 s, sobre os 1.919 imóveis reais de Palmares/PE:

| Cenário | Rota | Taxa (req/s) |
|---|---|---|
| `pontuais` | `GET /api/v1/compliance/{cod_imovel}` (código aleatório) | 80 |
| `bbox` | `GET /api/v1/imoveis/bbox` (caixas de ~3 km, `limit=50`) | 20 |
| `sobreposicoes` | `GET /api/v1/imoveis/{cod_imovel}/sobreposicoes` | 2 |

Metas (thresholds): erros < 1 % e p95 das consultas pontuais < 500 ms.

## Como reproduzir

Pré-requisitos: Docker. Suba PostgreSQL/PostGIS e Redis, aplique as migrations (`npm run db:migrate`),
carregue os dados (`npm run seed`) e inicie a API.

**O rate limit é a proteção da infraestrutura e, por padrão, bloquearia o próprio teste** (um único IP).
Para medir capacidade, rode a API fora de produção com o multiplicador de cota — ele é **ignorado quando
`NODE_ENV=production`**:

```bash
docker run -d --name api --network <rede> -p 3000:3000 \
  -e NODE_ENV=loadtest -e LOAD_TEST_QUOTA_MULTIPLIER=1000 \
  -e DB_HOST=... -e DB_PASSWORD=... -e REDIS_URL=redis://... -e AUTO_SEED_ON_BOOT=false \
  inovacar-gateway:latest
```

Execute o k6 (sem instalar nada além do Docker):

```bash
docker run --rm --network <rede> -v "$PWD:/repo" -e BASE_URL=http://api:3000 \
  grafana/k6 run --summary-export /repo/docs/seguranca/carga/resultado.json /repo/load/k6/consultas.js
```

Para comparar com uma versão anterior, repita contra uma imagem construída daquele commit
(ver `docs/seguranca/carga/`). Limpe o Redis (`FLUSHALL`) entre as execuções para partir de cache frio.
