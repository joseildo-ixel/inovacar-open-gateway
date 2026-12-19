// Teste de carga reprodutível (k6): consultas pontuais por cod_imovel e por bbox em paralelo,
// simulando bancos consultando o CAR na contratação de crédito.
//
// Execução (ver load/README.md):
//   docker run --rm -v "$PWD:/repo" -e BASE_URL=http://api:3000 grafana/k6 run /repo/load/k6/consultas.js
//
// Variáveis: BASE_URL, API_KEY (opcional), RATE_SCALE (multiplica as taxas, padrão 1), DURATION.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const API_KEY = __ENV.API_KEY || '';
const SCALE = Number(__ENV.RATE_SCALE || 1);
const DURATION = __ENV.DURATION || '40s';

// Todos os códigos reais de Palmares/PE (dados públicos do SICAR no repositório).
const codigos = new SharedArray('codigos', () =>
  open('/repo/data/PE_Palmares_AREA_IMOVEL_CSV.csv')
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .slice(1)
    .map((linha) => linha.split(';')[0])
    .filter((codigo) => codigo.length > 0),
);

// Extensão real dos dados de Palmares.
const EXT = { minLon: -35.709, minLat: -8.8, maxLon: -35.546, maxLat: -8.506 };

const headers = API_KEY ? { 'X-API-Key': API_KEY } : {};
const params = (name) => ({ headers, tags: { rota: name } });
const duracaoPontual = new Trend('duracao_consulta_pontual', true);
const duracaoBbox = new Trend('duracao_consulta_bbox', true);

const taxa = (base) => Math.max(1, Math.round(base * SCALE));
const cenario = (exec, rate, preAllocatedVUs) => ({
  executor: 'constant-arrival-rate',
  exec,
  rate: taxa(rate),
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs,
  maxVUs: preAllocatedVUs * 4,
});

export const options = {
  scenarios: {
    pontuais: cenario('pontual', 80, 40), // GET /compliance/:cod_imovel
    bbox: cenario('bbox', 20, 20), // GET /imoveis/bbox pequenas
    sobreposicoes: cenario('sobreposicao', 2, 10), // análise espacial pesada, taxa baixa
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    // Metas do protótipo: consultas pontuais p95 < 500 ms e erros < 1 % (429 conta como erro).
    'http_req_failed': ['rate<0.01'],
    'http_req_duration{rota:compliance}': ['p(95)<500'],
    // Submétricas por rota (exportadas no resumo); limites folgados, só para registrar p50/p95/p99.
    'http_req_duration{rota:bbox}': ['p(95)<5000'],
    'http_req_duration{rota:sobreposicoes}': ['p(95)<10000'],
  },
};

const aleatorio = (lista) => lista[Math.floor(Math.random() * lista.length)];

export function pontual() {
  const resposta = http.get(`${BASE_URL}/api/v1/compliance/${aleatorio(codigos)}`, params('compliance'));
  duracaoPontual.add(resposta.timings.duration);
  check(resposta, { 'compliance 200': (r) => r.status === 200 });
}

export function bbox() {
  const lon = EXT.minLon + Math.random() * (EXT.maxLon - EXT.minLon - 0.03);
  const lat = EXT.minLat + Math.random() * (EXT.maxLat - EXT.minLat - 0.03);
  const url = `${BASE_URL}/api/v1/imoveis/bbox?minLon=${lon.toFixed(4)}&minLat=${lat.toFixed(4)}`
    + `&maxLon=${(lon + 0.03).toFixed(4)}&maxLat=${(lat + 0.03).toFixed(4)}&limit=50`;
  const resposta = http.get(url, params('bbox'));
  duracaoBbox.add(resposta.timings.duration);
  check(resposta, { 'bbox 200': (r) => r.status === 200 });
}

export function sobreposicao() {
  const resposta = http.get(`${BASE_URL}/api/v1/imoveis/${aleatorio(codigos)}/sobreposicoes`, params('sobreposicoes'));
  check(resposta, { 'sobreposicoes 200': (r) => r.status === 200 });
}
