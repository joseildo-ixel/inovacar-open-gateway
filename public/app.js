'use strict';

/* ConsultaCAR Palmares • PE — interface pública.
 * Usa somente rotas existentes da API: /api/v1/compliance/:cod, /api/v1/imoveis,
 * /api/v1/imoveis/export, /api/v1/estatisticas, /api/v1/dicionario e /api/v1/health/status.
 * Coordenadas do usuário ficam apenas em memória e nunca são gravadas. */

const $ = (id) => document.getElementById(id);
const CENTRO_PALMARES = [-8.6833, -35.5917];
const LIMITE_LISTA = 20;
// Mesmo padrão aceito pela API (src/cache-key.ts: assertCodImovel) e limite do DTO (100).
const PADRAO_CODIGO = /^[A-Za-z0-9._-]{1,100}$/;
const ROTULO_STATUS = { AT: 'Ativo', PE: 'Pendente', SU: 'Suspenso', CA: 'Cancelado' };
const MENSAGEM_INDISPONIVEL = 'O serviço está temporariamente indisponível. Tente novamente em alguns instantes.';
const vozDisponivel = 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';

/* ---------- utilidades ---------- */

function definirEstado(el, mensagem, erro = false) {
  el.textContent = mensagem || '';
  el.classList.toggle('erro', Boolean(erro));
}

function buscarComPrazo(url, prazoMs, controller = new AbortController()) {
  const timer = setTimeout(() => controller.abort(), prazoMs);
  return fetch(url, { signal: controller.signal, cache: 'no-cache' }).finally(() => clearTimeout(timer));
}

function mensagemDeErro(response) {
  if (!navigator.onLine) return 'Você está sem internet. Conecte-se e tente novamente.';
  if (response && response.status === 429) {
    const segundos = Number(response.headers.get('Retry-After')) || 60;
    return `Muitas consultas em pouco tempo. Aguarde ${segundos} segundos e tente novamente.`;
  }
  if (response && response.status >= 400 && response.status < 500) {
    return 'Não foi possível concluir a consulta. Confira os dados informados e tente novamente.';
  }
  return MENSAGEM_INDISPONIVEL;
}

const fmtNumero = (valor, casas = 4) => {
  const n = Number(valor);
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { maximumFractionDigits: casas }) : '—';
};
const rotuloStatus = (s) => (s && ROTULO_STATUS[s] ? `${ROTULO_STATUS[s]} (${s})` : (s || '—'));

function preencherDados(dl, pares) {
  dl.replaceChildren();
  pares.forEach(([rotulo, valor]) => {
    const dt = document.createElement('dt');
    dt.textContent = rotulo;
    const dd = document.createElement('dd');
    dd.textContent = valor === undefined || valor === null || valor === '' ? '—' : String(valor);
    dl.append(dt, dd);
  });
}

/* ---------- preferências (somente preferências; nunca coordenadas) ---------- */

const CHAVE_PREFS = 'consultacar-preferencias';
const prefs = { texto: 'normal', contraste: false, leve: false, voz: false };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(CHAVE_PREFS) || '{}'));
} catch (_) { /* armazenamento indisponível: usa padrões */ }

function salvarPrefs() {
  try { localStorage.setItem(CHAVE_PREFS, JSON.stringify(prefs)); } catch (_) { /* ignora */ }
}

function aplicarPrefs() {
  const raiz = document.documentElement;
  raiz.classList.toggle('texto-grande', prefs.texto === 'grande');
  raiz.classList.toggle('texto-maior', prefs.texto === 'maior');
  raiz.classList.toggle('contraste', Boolean(prefs.contraste));
  document.querySelectorAll('[data-texto]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.texto === prefs.texto)));
  $('pref-contraste').checked = Boolean(prefs.contraste);
  $('pref-leve').checked = Boolean(prefs.leve);
  $('pref-voz').checked = Boolean(prefs.voz) && vozDisponivel;
}

document.querySelectorAll('[data-texto]').forEach((b) => b.addEventListener('click', () => {
  prefs.texto = b.dataset.texto; salvarPrefs(); aplicarPrefs();
}));
$('pref-contraste').addEventListener('change', (e) => { prefs.contraste = e.target.checked; salvarPrefs(); aplicarPrefs(); });
$('pref-leve').addEventListener('change', (e) => { prefs.leve = e.target.checked; salvarPrefs(); aplicarPrefs(); });
$('pref-voz').addEventListener('change', (e) => { prefs.voz = e.target.checked; salvarPrefs(); });
if (!vozDisponivel) {
  $('linha-pref-voz').hidden = true;
  $('aviso-voz').hidden = false;
}

/* ---------- navegação por hash (botão voltar do navegador funciona) ---------- */

const TELAS = ['inicio', 'codigo', 'localizacao', 'mapa', 'resultado', 'ajuda', 'prefeitura'];
const PAI = { codigo: 'inicio', localizacao: 'inicio', mapa: 'localizacao', resultado: 'inicio', ajuda: 'inicio', prefeitura: 'inicio' };
const pilha = [];
let primeiraRota = true;

function lerRota() {
  const partes = location.hash.replace(/^#\/?/, '').split('/');
  const tela = TELAS.includes(partes[0]) ? partes[0] : 'inicio';
  let parametro = '';
  try { parametro = partes.slice(1).join('/') ? decodeURIComponent(partes.slice(1).join('/')) : ''; } catch (_) { parametro = ''; }
  return { tela, parametro, chave: location.hash || '#/inicio' };
}

function voltar() {
  if (pilha.length > 1) {
    history.back();
  } else {
    const { tela } = lerRota();
    location.hash = '#/' + (PAI[tela] || 'inicio');
  }
}
document.querySelectorAll('[data-voltar]').forEach((b) => b.addEventListener('click', voltar));

function mostrarTela() {
  const rota = lerRota();
  let voltou = false;
  if (pilha.length > 1 && pilha[pilha.length - 2] === rota.chave) { pilha.pop(); voltou = true; }
  else if (pilha[pilha.length - 1] !== rota.chave) pilha.push(rota.chave);

  if (vozDisponivel) window.speechSynthesis.cancel();
  document.querySelectorAll('.tela').forEach((s) => { s.hidden = s.dataset.tela !== rota.tela; });
  const titulo = document.querySelector(`#tela-${rota.tela} h1`);
  document.title = `${titulo.textContent} — ConsultaCAR Palmares • PE`;
  if (!primeiraRota) titulo.focus();
  primeiraRota = false;

  if (rota.tela === 'inicio') posicaoAtual = null; // descarta a localização ao recomeçar
  if (rota.tela === 'codigo') prepararTelaCodigo();
  if (rota.tela === 'mapa') entrarMapa(voltou);
  if (rota.tela === 'resultado') carregarResultado(rota.parametro);
  if (rota.tela === 'prefeitura') entrarPrefeitura();
}
window.addEventListener('hashchange', mostrarTela);

/* ---------- avisos de conexão ---------- */

function atualizarConexao() {
  const aviso = $('aviso-global');
  if (navigator.onLine) { aviso.hidden = true; return; }
  aviso.hidden = false;
  aviso.textContent = 'Você está sem internet. Um PDF de consulta que você já salvou pode ser aberto no seu aparelho; novas consultas precisam de conexão.';
}
window.addEventListener('online', atualizarConexao);
window.addEventListener('offline', atualizarConexao);

/* ---------- Tela 2: código ---------- */

function normalizarCodigo(bruto) {
  return String(bruto || '').replace(/\s+/g, '');
}

function prepararTelaCodigo() {
  definirEstado($('estado-codigo'), '');
}

function mostrarErroCodigo(mensagem) {
  const erro = $('erro-codigo');
  const campo = $('campo-codigo');
  erro.textContent = mensagem;
  erro.hidden = !mensagem;
  campo.setAttribute('aria-invalid', mensagem ? 'true' : 'false');
  if (mensagem) campo.focus();
}

$('campo-codigo').addEventListener('input', () => mostrarErroCodigo(''));
$('form-codigo').addEventListener('submit', (evento) => {
  evento.preventDefault();
  const codigo = normalizarCodigo($('campo-codigo').value);
  if (!codigo) return mostrarErroCodigo('Digite ou cole o código do CAR para buscar.');
  if (codigo.length > 100) return mostrarErroCodigo('O código está longo demais. Confira se colou apenas o código do recibo.');
  if (!PADRAO_CODIGO.test(codigo)) return mostrarErroCodigo('O código tem caracteres que não são aceitos. Use só letras, números, hífen, ponto ou sublinhado.');
  mostrarErroCodigo('');
  location.hash = '#/resultado/' + encodeURIComponent(codigo);
});

/* ---------- Tela 3: localização (somente a pedido, sem persistir) ---------- */

let posicaoAtual = null;

$('botao-usar-localizacao').addEventListener('click', () => {
  const estado = $('estado-localizacao');
  if (!('geolocation' in navigator)) {
    definirEstado(estado, 'Este aparelho não oferece localização. Toque em “Continuar sem localização”.', true);
    return;
  }
  const botao = $('botao-usar-localizacao');
  botao.disabled = true;
  definirEstado(estado, 'Aguardando a permissão e a localização…');
  navigator.geolocation.getCurrentPosition((pos) => {
    botao.disabled = false;
    posicaoAtual = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    definirEstado(estado, '');
    location.hash = '#/mapa';
  }, (erro) => {
    botao.disabled = false;
    posicaoAtual = null;
    const motivo = erro && erro.code === 1
      ? 'Você não permitiu o uso da localização. Tudo bem:'
      : 'Não foi possível obter a localização.';
    definirEstado(estado, `${motivo} toque em “Continuar sem localização” para procurar no mapa ou na lista.`, true);
  }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 0 });
});

$('botao-sem-localizacao').addEventListener('click', () => {
  posicaoAtual = null;
  definirEstado($('estado-localizacao'), '');
  location.hash = '#/mapa';
});

/* ---------- Tela 4: mapa (Leaflet local, carregado só quando necessário) e lista ---------- */

let promessaLeaflet = null;
function carregarLeaflet() {
  if (window.L) return Promise.resolve();
  if (promessaLeaflet) return promessaLeaflet;
  promessaLeaflet = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/leaflet/leaflet.css';
    document.head.appendChild(css);
    const script = document.createElement('script');
    script.src = '/vendor/leaflet/leaflet.js';
    script.onload = () => (window.L ? resolve() : reject(new Error('Leaflet ausente')));
    script.onerror = () => { promessaLeaflet = null; reject(new Error('Falha ao carregar o mapa')); };
    document.head.appendChild(script);
  });
  return promessaLeaflet;
}

let mapa = null;
let camadaImoveis = null;
let marcadorPosicao = null;
let ultimoRecorteMapa = null; // área visível usada na última busca do mapa (memória apenas)
const lista = { page: 1, totalPages: 1, busca: '', bbox: null, itens: [], selecionado: null };
let controleLista = null;

function abrirStreetView(lat, lng) {
  const url = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function adicionarStreetView(L, m) {
  let ativo = false;
  let arrastando = false;
  let ultimoSoltar = 0;
  const marcarInativo = (botao) => {
    ativo = false;
    botao.classList.remove('active');
    botao.setAttribute('aria-pressed', 'false');
    m.getContainer().style.cursor = '';
  };
  const Controle = L.Control.extend({
    options: { position: 'bottomright' },
    onAdd() {
      const container = L.DomUtil.create('div', 'leaflet-control leaflet-control-pegman');
      const botao = L.DomUtil.create('button', '', container);
      botao.id = 'pegman-button';
      botao.type = 'button';
      botao.draggable = true;
      botao.title = 'Street View: clique e depois toque no mapa, ou arraste até o ponto (abre o Google Maps)';
      botao.setAttribute('aria-label', botao.title);
      botao.setAttribute('aria-pressed', 'false');
      botao.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="6" r="4" fill="#facc15" stroke="#a16207" stroke-width="1"/><path d="M12 12h8l2 9h-3l1 9h-4l-1-7-1 7h-4l1-9H8l2-9z" fill="#facc15" stroke="#a16207" stroke-width="1" stroke-linejoin="round"/></svg>';
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.on(botao, 'click', (e) => {
        L.DomEvent.preventDefault(e);
        if (Date.now() - ultimoSoltar < 500) return;
        ativo = !ativo;
        botao.classList.toggle('active', ativo);
        botao.setAttribute('aria-pressed', String(ativo));
        m.getContainer().style.cursor = ativo ? 'crosshair' : '';
      });
      L.DomEvent.on(botao, 'dragstart', (e) => {
        arrastando = true;
        if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', 'street-view'); }
      });
      L.DomEvent.on(botao, 'dragend', () => { arrastando = false; });
      return container;
    },
  });
  new Controle().addTo(m);
  m.getContainer().addEventListener('dragover', (e) => { if (arrastando) e.preventDefault(); });
  m.getContainer().addEventListener('drop', (e) => {
    if (!arrastando) return;
    e.preventDefault();
    const p = m.mouseEventToLatLng(e);
    ultimoSoltar = Date.now();
    abrirStreetView(p.lat, p.lng);
  });
  m.on('click', (e) => {
    if (!ativo) return;
    abrirStreetView(e.latlng.lat, e.latlng.lng);
    marcarInativo($('pegman-button'));
  });
}

function criarMapa() {
  const L = window.L;
  mapa = L.map('mapa').setView(CENTRO_PALMARES, 12);
  const satelite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles &copy; Esri', crossOrigin: true });
  const rotulos = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 16, maxZoom: 19, crossOrigin: true });
  const hibrido = L.layerGroup([satelite, rotulos]);
  const ruas = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Tiles &copy; Esri', crossOrigin: true });
  const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxNativeZoom: 15, maxZoom: 19, attribution: '© OpenTopoMap', crossOrigin: true });
  hibrido.addTo(mapa);
  L.control.layers({ 'Satélite (Híbrido)': hibrido, 'Satélite (Esri)': satelite, 'Mapa de Ruas (Esri)': ruas, 'Topografia / Relevo': topo }, null, { position: 'topright' }).addTo(mapa);
  L.control.scale({ imperial: false }).addTo(mapa);
  adicionarStreetView(L, mapa);
}

function bboxDaPosicao(pos) {
  const d = 0.02; // ~2 km ao redor; área muito abaixo do limite da API
  return { minLon: pos.lon - d, minLat: pos.lat - d, maxLon: pos.lon + d, maxLat: pos.lat + d };
}

async function entrarMapa(voltou) {
  // Ao voltar do resultado, mantém lista, página e seleção.
  if (voltou && lista.itens.length > 0) {
    if (mapa) mapa.invalidateSize();
    return;
  }
  $('detalhe-imovel').hidden = true;
  const aviso = $('aviso-sem-mapa');
  aviso.hidden = true;
  lista.page = 1;
  lista.origemMapa = false;
  lista.busca = $('campo-parte-codigo').value.trim();
  lista.bbox = posicaoAtual ? bboxDaPosicao(posicaoAtual) : null;

  if (prefs.leve) {
    $('bloco-mapa').hidden = true;
    aviso.hidden = false;
    aviso.textContent = 'Modo internet lenta ligado: o mapa não é carregado. Você pode desligar em “Ajuda e preferências”.';
    return carregarLista();
  }
  try {
    definirEstado($('estado-lista'), 'Carregando o mapa…');
    await carregarLeaflet();
    $('bloco-mapa').hidden = false;
    if (!mapa) criarMapa();
    mapa.invalidateSize();
    if (posicaoAtual) {
      const L = window.L;
      mapa.setView([posicaoAtual.lat, posicaoAtual.lon], 15);
      if (marcadorPosicao) marcadorPosicao.remove();
      marcadorPosicao = L.circleMarker([posicaoAtual.lat, posicaoAtual.lon], { radius: 8, color: '#0b5cad', weight: 3, fillOpacity: 0.6 }).addTo(mapa).bindTooltip('Você está aqui');
    } else if (marcadorPosicao) {
      marcadorPosicao.remove();
      marcadorPosicao = null;
    }
  } catch (_) {
    $('bloco-mapa').hidden = true;
    aviso.hidden = false;
    aviso.textContent = 'O mapa não pôde ser carregado. Use a lista abaixo.';
  }
  carregarLista();
}

$('botao-buscar-area').addEventListener('click', () => {
  if (!mapa) return;
  const b = mapa.getBounds();
  const bbox = { minLon: b.getWest(), minLat: b.getSouth(), maxLon: b.getEast(), maxLat: b.getNorth() };
  if ((bbox.maxLon - bbox.minLon) * (bbox.maxLat - bbox.minLat) > 4) {
    definirEstado($('estado-lista'), 'A área visível é grande demais. Aproxime o mapa e tente de novo.', true);
    return;
  }
  lista.bbox = bbox;
  lista.origemMapa = true;
  lista.page = 1;
  ultimoRecorteMapa = bbox;
  carregarLista();
});

$('form-lista').addEventListener('submit', (e) => {
  e.preventDefault();
  lista.busca = $('campo-parte-codigo').value.trim();
  lista.page = 1;
  carregarLista();
});
$('lista-anterior').addEventListener('click', () => { if (lista.page > 1) { lista.page -= 1; carregarLista(); } });
$('lista-proxima').addEventListener('click', () => { if (lista.page < lista.totalPages) { lista.page += 1; carregarLista(); } });

const arredonda = (v) => Math.round(v * 1e5) / 1e5;

async function carregarLista() {
  const estado = $('estado-lista');
  definirEstado(estado, 'Carregando imóveis…');
  const params = new URLSearchParams({ page: String(lista.page), limit: String(LIMITE_LISTA) });
  if (lista.busca) params.set('busca', lista.busca);
  if (lista.bbox) Object.entries(lista.bbox).forEach(([k, v]) => params.set(k, String(arredonda(v))));
  if (controleLista) controleLista.abort();
  const controle = new AbortController();
  controleLista = controle;
  let response;
  try {
    response = await buscarComPrazo('/api/v1/imoveis?' + params.toString(), 30000, controle);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const dados = await response.json();
    if (controleLista !== controle) return;
    lista.itens = Array.isArray(dados.data) ? dados.data : [];
    const meta = dados.meta || {};
    lista.totalPages = Math.max(1, Number(meta.totalPages) || 1);
    renderLista();
    renderCamada();
    const total = Number(meta.total) || 0;
    if (total === 0) {
      definirEstado(estado, lista.bbox
        ? 'Nenhum imóvel encontrado nesta área. Mova ou afaste o mapa, ou procure por parte do código.'
        : 'Nenhum imóvel encontrado com esse trecho de código.');
    } else {
      definirEstado(estado, `${total.toLocaleString('pt-BR')} imóvel(is) encontrado(s)${lista.bbox ? ' na área' : ''}. Escolha um na lista.`);
    }
    $('paginacao-lista').hidden = lista.totalPages <= 1;
    $('lista-pagina').textContent = `Página ${meta.page || lista.page} de ${lista.totalPages}`;
    $('lista-anterior').disabled = lista.page <= 1;
    $('lista-proxima').disabled = lista.page >= lista.totalPages;
  } catch (_) {
    if (controleLista === controle) definirEstado(estado, mensagemDeErro(response), true);
  }
}

function renderLista() {
  const ul = $('lista-imoveis');
  ul.replaceChildren();
  lista.itens.forEach((item) => {
    const li = document.createElement('li');
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.dataset.codigo = item.codImovel;
    const cod = document.createElement('span');
    cod.className = 'codigo';
    cod.textContent = item.codImovel;
    const info = document.createElement('span');
    info.textContent = `Situação: ${rotuloStatus(item.indStatus)} • Área: ${fmtNumero(item.numAreaHa)} ha`;
    botao.append(cod, info);
    botao.addEventListener('click', () => selecionar(item, true));
    li.appendChild(botao);
    ul.appendChild(li);
  });
}

function geometriaValida(g) {
  return g && ['Polygon', 'MultiPolygon'].includes(g.type) && Array.isArray(g.coordinates) && g.coordinates.length > 0;
}

const ESTILO = { color: '#facc15', weight: 3, fillColor: '#1E4D3A', fillOpacity: 0.25 };
const ESTILO_SELECIONADO = { color: '#ffffff', weight: 5, fillColor: '#0b5cad', fillOpacity: 0.35 };

function renderCamada() {
  if (!mapa || !window.L) return;
  if (camadaImoveis) mapa.removeLayer(camadaImoveis);
  camadaImoveis = null;
  const features = lista.itens.filter((i) => geometriaValida(i.geom)).map((i) => {
    const { geom, ...properties } = i;
    return { type: 'Feature', geometry: geom, properties };
  });
  if (features.length === 0) return;
  camadaImoveis = window.L.geoJSON({ type: 'FeatureCollection', features }, {
    style: () => ESTILO,
    onEachFeature(feature, layer) {
      layer.bindTooltip(feature.properties.codImovel || '');
      layer.on('click', () => {
        const item = lista.itens.find((i) => i.codImovel === feature.properties.codImovel);
        if (item) selecionar(item, false);
      });
    },
  }).addTo(mapa);
  if (!lista.origemMapa) mapa.fitBounds(camadaImoveis.getBounds(), { padding: [30, 30], maxZoom: 16 });
}

function selecionar(item, focarNoMapa) {
  lista.selecionado = item.codImovel;
  document.querySelectorAll('#lista-imoveis button').forEach((b) => {
    b.setAttribute('aria-current', String(b.dataset.codigo === item.codImovel));
  });
  if (camadaImoveis) {
    camadaImoveis.eachLayer((layer) => {
      const sel = layer.feature.properties.codImovel === item.codImovel;
      layer.setStyle(sel ? ESTILO_SELECIONADO : ESTILO);
      if (sel && focarNoMapa) mapa.fitBounds(layer.getBounds(), { padding: [30, 30], maxZoom: 17 });
    });
  }
  const detalhe = $('detalhe-imovel');
  detalhe.replaceChildren();
  const h2 = document.createElement('h2');
  h2.textContent = 'Imóvel selecionado';
  const dl = document.createElement('dl');
  dl.className = 'dados';
  preencherDados(dl, [
    ['Código', item.codImovel],
    ['Município', [item.municipio, item.codEstado].filter(Boolean).join('/')],
    ['Área', `${fmtNumero(item.numAreaHa)} ha`],
    ['Módulos fiscais', fmtNumero(item.modulosFiscais)],
    ['Situação', rotuloStatus(item.indStatus)],
    ['Condição', item.desCondicao],
  ]);
  const ver = document.createElement('a');
  ver.className = 'botao';
  ver.href = '#/resultado/' + encodeURIComponent(item.codImovel);
  ver.textContent = 'Ver resultado completo';
  detalhe.append(h2, dl, ver);
  detalhe.hidden = false;
  detalhe.focus();
}

/* ---------- Tela 5: resultado ---------- */

let controleResultado = null;
let textoParaVoz = '';

function orientacao(dados) {
  const status = dados.statusCadastral;
  const condicao = dados.condicaoAnalise || '';
  if (status === 'AT' && /aguardando/i.test(condicao)) {
    return { atencao: false, textos: [
      'O cadastro está ativo e a análise pelo órgão ambiental ainda não terminou.',
      `Condição informada: ${condicao}. Esse status, sozinho, não exige refazer o CAR.`,
      'Guarde o recibo de inscrição e acompanhe pelo site oficial do CAR/SICAR.',
    ] };
  }
  if (status === 'AT') {
    return { atencao: false, textos: [
      'O cadastro está ativo.',
      condicao ? `Condição informada: ${condicao}. Para saber o que ela significa no seu caso, consulte o site oficial do CAR/SICAR ou o órgão ambiental do estado.` : 'Consulte o site oficial do CAR/SICAR para acompanhar a análise.',
    ] };
  }
  const nome = ROTULO_STATUS[status];
  return { atencao: true, textos: [
    nome ? `O cadastro está com situação “${nome.toLowerCase()}”.` : `Situação informada: ${status || 'não informada'}.`,
    condicao ? `Condição informada: ${condicao}.` : '',
    'Verifique o que é preciso fazer no site oficial do CAR/SICAR ou procure o órgão ambiental do estado.',
  ].filter(Boolean) };
}

async function carregarResultado(codigoBruto) {
  const estado = $('estado-resultado');
  const artigo = $('resultado');
  artigo.hidden = true;
  const codigo = normalizarCodigo(codigoBruto);
  if (!codigo || !PADRAO_CODIGO.test(codigo)) {
    definirEstado(estado, 'Código ausente ou inválido. Volte e digite o código do CAR.', true);
    return;
  }
  if (controleResultado) controleResultado.abort();
  const controle = new AbortController();
  controleResultado = controle;
  definirEstado(estado, 'Consultando a base pública…');
  let response;
  try {
    response = await buscarComPrazo('/api/v1/compliance/' + encodeURIComponent(codigo), 30000, controle);
    // Códigos do SICAR são publicados em maiúsculas: tenta de novo uma vez se o usuário digitou em minúsculas.
    if (response.status === 404 && codigo !== codigo.toUpperCase()) {
      response = await buscarComPrazo('/api/v1/compliance/' + encodeURIComponent(codigo.toUpperCase()), 30000, controle);
    }
    if (controleResultado !== controle) return;
    if (response.status === 404) {
      definirEstado(estado, 'Imóvel não encontrado na base pública de Palmares. Confira o código no recibo ou procure pelo mapa ou pela lista.', true);
      return;
    }
    if (response.status === 400) {
      definirEstado(estado, 'O código informado não é válido. Volte e confira o código do recibo.', true);
      return;
    }
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const dados = await response.json();
    if (controleResultado !== controle) return;
    renderResultado(dados);
    definirEstado(estado, '');
    artigo.hidden = false;
    if (prefs.voz && vozDisponivel) falar();
  } catch (_) {
    if (controleResultado === controle) definirEstado(estado, mensagemDeErro(response && !response.ok ? response : null), true);
  }
}

function renderResultado(d) {
  const fonte = d.fonteOficial || d.fonte;
  const consultado = d.consultadoEm ? new Date(d.consultadoEm) : null;
  preencherDados($('resultado-dados'), [
    ['Código do CAR', d.codImovel],
    ['Fonte', [fonte, d.dataCorte ? `data de corte ${d.dataCorte}` : ''].filter(Boolean).join(' — ')],
    ['Município', d.municipio],
    ['Área', `${fmtNumero(d.areaHectares)} ha`],
    ['Módulos fiscais (MF)', [fmtNumero(d.modulosFiscais), d.enquadramento].filter(Boolean).join(' — ')],
    ['Situação', rotuloStatus(d.statusCadastral)],
    ['Condição da análise', d.condicaoAnalise],
    ['Consultado em', consultado && !Number.isNaN(consultado.getTime()) ? consultado.toLocaleString('pt-BR') : ''],
  ]);
  const o = orientacao(d);
  const caixa = $('resultado-orientacao');
  caixa.className = 'orientacao' + (o.atencao ? ' atencao' : '');
  caixa.replaceChildren();
  const h2 = document.createElement('h2');
  h2.textContent = 'O que isso significa';
  caixa.appendChild(h2);
  o.textos.forEach((t) => { const p = document.createElement('p'); p.textContent = t; caixa.appendChild(p); });
  $('resultado-nota').textContent = [d.naturezaParecer, d.limites].filter(Boolean).join(' ');

  textoParaVoz = [
    `Imóvel ${d.codImovel}.`,
    d.municipio ? `Município: ${d.municipio}.` : '',
    `Área: ${fmtNumero(d.areaHectares)} hectares.`,
    `Módulos fiscais: ${fmtNumero(d.modulosFiscais)}.`,
    `Situação: ${ROTULO_STATUS[d.statusCadastral] || d.statusCadastral || 'não informada'}.`,
    ...o.textos,
  ].filter(Boolean).join(' ');
  $('botao-ouvir').hidden = !vozDisponivel;
}

function falar() {
  if (!vozDisponivel || !textoParaVoz) return;
  window.speechSynthesis.cancel();
  const fala = new SpeechSynthesisUtterance(textoParaVoz);
  fala.lang = 'pt-BR';
  fala.onend = () => { $('botao-parar-voz').hidden = true; };
  fala.onerror = fala.onend;
  $('botao-parar-voz').hidden = false;
  window.speechSynthesis.speak(fala);
}
$('botao-ouvir').addEventListener('click', falar);
$('botao-parar-voz').addEventListener('click', () => { window.speechSynthesis.cancel(); $('botao-parar-voz').hidden = true; });
$('botao-imprimir').addEventListener('click', () => window.print());

/* ---------- Tela 7: prefeitura e dados ---------- */

function entrarPrefeitura() {
  carregarIndicadores();
  const radioMapa = $('recorte-mapa');
  radioMapa.disabled = !ultimoRecorteMapa;
  if (!ultimoRecorteMapa) {
    document.querySelector('input[name="recorte"][value="municipio"]').checked = true;
    $('aviso-recorte').textContent = 'Para recortar pelo mapa, abra “Não tenho o código”, ajuste o mapa e toque em “Buscar nesta área do mapa”.';
  } else {
    $('aviso-recorte').textContent = 'A área do mapa é a da última busca feita em “Buscar nesta área do mapa”.';
  }
}

async function carregarIndicadores() {
  const estado = $('estado-indicadores');
  const caixa = $('indicadores');
  definirEstado(estado, 'Carregando indicadores…');
  let response;
  try {
    response = await buscarComPrazo('/api/v1/estatisticas', 30000);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const e = await response.json();
    caixa.replaceChildren();
    [
      ['Imóveis na base', e.totalImoveisIndexados],
      ['Ativos', e.ativos],
      ['Pendentes', e.pendentes],
      ['Outras situações', e.outrosStatus],
      ['Até 4 módulos fiscais', e.imoveisAte4ModulosFiscais],
      ['% até 4 módulos fiscais', Number.isFinite(Number(e.percentualImoveisAte4ModulosFiscais)) ? `${fmtNumero(e.percentualImoveisAte4ModulosFiscais, 2)}%` : null],
    ].forEach(([rotulo, valor]) => {
      if (valor === undefined || valor === null) return;
      const div = document.createElement('div');
      div.className = 'indicador';
      const v = document.createElement('span');
      v.className = 'indicador-valor';
      v.textContent = typeof valor === 'number' ? valor.toLocaleString('pt-BR') : String(valor);
      const r = document.createElement('span');
      r.textContent = rotulo;
      div.append(v, r);
      caixa.appendChild(div);
    });
    $('fonte-indicadores').textContent = 'Indicadores calculados pela API sobre a base pública carregada. “Até 4 módulos fiscais” é critério fundiário preliminar e não indica elegibilidade ao PRONAF.';
    definirEstado(estado, '');
  } catch (_) {
    definirEstado(estado, mensagemDeErro(response && !response.ok ? response : null), true);
  }
}

let exportando = false;
async function exportar(formato) {
  if (exportando) return;
  const estado = $('estado-exportar');
  const params = new URLSearchParams({ format: formato });
  const status = $('export-status').value;
  const area = $('export-area').value;
  if (status) params.set('status', status);
  if (area) params.set('classificacaoFundiaria', area);
  const recorte = document.querySelector('input[name="recorte"]:checked').value;
  if (recorte === 'mapa' && ultimoRecorteMapa) {
    Object.entries(ultimoRecorteMapa).forEach(([k, v]) => params.set(k, String(arredonda(v))));
  }
  exportando = true;
  definirEstado(estado, 'Preparando o arquivo…');
  let response;
  try {
    response = await buscarComPrazo('/api/v1/imoveis/export?' + params.toString(), 120000);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await response.blob());
    link.download = `consultacar-palmares.${formato}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    definirEstado(estado, response.headers.get('X-Truncated') === 'true'
      ? `Arquivo gerado com os primeiros 500 de ${response.headers.get('X-Total-Count')} imóveis. Use filtros para reduzir a seleção.`
      : 'Arquivo gerado.');
  } catch (_) {
    definirEstado(estado, mensagemDeErro(response && !response.ok ? response : null), true);
  } finally {
    exportando = false;
  }
}
$('exportar-csv').addEventListener('click', () => exportar('csv'));
$('exportar-geojson').addEventListener('click', () => exportar('geojson'));

$('botao-dicionario').addEventListener('click', async () => {
  const botao = $('botao-dicionario');
  const caixa = $('dicionario');
  if (!caixa.hidden) { caixa.hidden = true; botao.setAttribute('aria-expanded', 'false'); return; }
  const estado = $('estado-doc');
  definirEstado(estado, 'Carregando dicionário…');
  let response;
  try {
    response = await buscarComPrazo('/api/v1/dicionario', 30000);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const campos = await response.json();
    const tabela = document.createElement('table');
    const thead = document.createElement('thead');
    const trCab = document.createElement('tr');
    ['Campo', 'Tipo', 'Descrição'].forEach((t) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = t;
      trCab.appendChild(th);
    });
    thead.appendChild(trCab);
    const tbody = document.createElement('tbody');
    (Array.isArray(campos) ? campos : []).forEach((c) => {
      const tr = document.createElement('tr');
      [c.name_column, c.type_column, c.description].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = v ?? '';
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    tabela.append(thead, tbody);
    caixa.replaceChildren(tabela);
    caixa.hidden = false;
    botao.setAttribute('aria-expanded', 'true');
    definirEstado(estado, tbody.children.length ? '' : 'O dicionário está vazio nesta base.');
  } catch (_) {
    definirEstado(estado, mensagemDeErro(response && !response.ok ? response : null), true);
  }
});

$('botao-saude').addEventListener('click', async () => {
  const estado = $('estado-doc');
  definirEstado(estado, 'Verificando…');
  try {
    // rota de monitoramento: não desconta da cota de consultas
    const res = await buscarComPrazo('/api/v1/health/status', 8000);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const s = await res.json();
    const banco = s.database === 'up' ? 'disponível' : 'indisponível';
    const cache = s.redis === 'up' ? 'disponível' : 'degradado';
    definirEstado(estado, `Banco de dados: ${banco}. Cache: ${cache}.`, s.database !== 'up');
  } catch (_) {
    definirEstado(estado, MENSAGEM_INDISPONIVEL, true);
  }
});

/* ---------- início ---------- */

aplicarPrefs();
atualizarConexao();
mostrarTela();
