let page = 1;
const limit = 50;
let geoLayer = null;
let pegmanActive = false;
let pegmanDragging = false;
let lastPegmanDropAt = 0;
const map = L.map('map').setView([-8.6833, -35.5917], 12);
const satelite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19,
  attribution: 'Tiles &copy; Esri',
  crossOrigin: true
});
const rotulosSatelite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
  maxNativeZoom: 16,
  maxZoom: 19,
  crossOrigin: true
});
const sateliteHibrido = L.layerGroup([satelite, rotulosSatelite]);
const mapaRuasEsri = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19,
  attribution: 'Tiles &copy; Esri',
  crossOrigin: true
});
const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
  maxNativeZoom: 15,
  maxZoom: 19,
  attribution: '© OpenTopoMap',
  crossOrigin: true
});
sateliteHibrido.addTo(map);
L.control.layers({
  'Satélite (Híbrido)': sateliteHibrido,
  'Satélite (Esri)': satelite,
  'Mapa de Ruas (Esri)': mapaRuasEsri,
  'Topografia / Relevo': topo
}, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);

function abrirStreetView(lat, lng) {
  const url = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}

const pegmanControl = L.Control.extend({
  options: { position: 'bottomright' },
  onAdd() {
    const container = L.DomUtil.create('div', 'leaflet-control leaflet-control-pegman');
    const button = L.DomUtil.create('button', '', container);
    button.id = 'pegman-button';
    button.type = 'button';
    button.draggable = true;
    button.title = 'Arraste para o mapa ou clique para ativar o Street View';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', 'false');
    button.innerHTML = '<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><circle cx="16" cy="6" r="4" fill="#facc15" stroke="#a16207" stroke-width="1"/><path d="M12 12h8l2 9h-3l1 9h-4l-1-7-1 7h-4l1-9H8l2-9z" fill="#facc15" stroke="#a16207" stroke-width="1" stroke-linejoin="round"/><path d="M11 14 7 19l2 2 5-5m7-2 4 5-2 2-5-5" fill="#facc15" stroke="#a16207" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    L.DomEvent.disableClickPropagation(container);
    L.DomEvent.on(button, 'click', (event) => {
      if (Date.now() - lastPegmanDropAt < 500) {
        L.DomEvent.preventDefault(event);
        return;
      }
      pegmanActive = !pegmanActive;
      button.classList.toggle('active', pegmanActive);
      button.setAttribute('aria-pressed', String(pegmanActive));
      map.getContainer().style.cursor = pegmanActive ? 'crosshair' : '';
      L.DomEvent.preventDefault(event);
    });
    L.DomEvent.on(button, 'dragstart', (event) => {
      pegmanDragging = true;
      map.getContainer().style.cursor = 'grabbing';
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'copy';
        event.dataTransfer.setData('text/plain', 'street-view');
      }
    });
    L.DomEvent.on(button, 'dragend', () => {
      pegmanDragging = false;
      map.getContainer().style.cursor = pegmanActive ? 'crosshair' : '';
    });
    return container;
  }
});
new pegmanControl().addTo(map);

map.getContainer().addEventListener('dragover', (event) => {
  if (pegmanDragging) event.preventDefault();
});
map.getContainer().addEventListener('drop', (event) => {
  if (!pegmanDragging) return;
  event.preventDefault();
  const point = map.mouseEventToLatLng(event);
  lastPegmanDropAt = Date.now();
  abrirStreetView(point.lat, point.lng);
});
map.on('click', (event) => {
  if (!pegmanActive) return;
  abrirStreetView(event.latlng.lat, event.latlng.lng);
  pegmanActive = false;
  const button = document.getElementById('pegman-button');
  button.classList.remove('active');
  button.setAttribute('aria-pressed', 'false');
  map.getContainer().style.cursor = '';
});

function setStatus(message, isError = false) {
  const el = document.getElementById('status');
  el.textContent = message;
  el.className = isError ? 'error' : '';
}

function parecerPreliminar(properties) {
  const { indStatus, desCondicao = '' } = properties;
  if (indStatus === 'AT' && /aguardando/i.test(desCondicao)) {
    return 'Cadastro com status ATIVO no SICAR, mas com condição de análise: Aguardando análise. Não é necessário refazer o cadastro.';
  }
  if (indStatus === 'AT') {
    return 'Cadastro com status ATIVO no SICAR. Consulte a condição de análise para verificar o andamento — este portal não atesta regularidade ambiental ou jurídica.';
  }
  const status = {
    PE: 'PENDENTE',
    SU: 'SUSPENSO',
    CA: 'CANCELADO'
  }[indStatus] || 'com situação cadastral que precisa de verificação';
  return `O cadastro está ${status} no SICAR e precisa de verificação técnica.`;
}

function criarBlocoParecer(properties) {
  const opinion = document.createElement('div');
  const needsReview = properties.indStatus !== 'AT';
  opinion.className = `preliminary-opinion${needsReview ? ' warning' : ''}`;
  opinion.setAttribute('role', needsReview ? 'alert' : 'status');
  const heading = document.createElement('strong');
  heading.textContent = 'Parecer Preliminar (Linguagem Simples)';
  const message = document.createElement('p');
  message.textContent = parecerPreliminar(properties);
  const disclaimer = document.createElement('small');
  disclaimer.textContent = 'Consulta preliminar e informativa, conforme a LGPD; sem valor de certidão oficial.';
  opinion.append(heading, message, disclaimer);
  return opinion;
}

function getFilters() {
  return {
    status: document.getElementById('statusFilter').value,
    tipo: document.getElementById('tipoFilter').value,
    classificacaoFundiaria: document.getElementById('classificacaoFilter').value,
    busca: document.getElementById('buscaFilter').value.trim()
  };
}

async function carregarImoveis() {
  setStatus('Carregando imóveis...');
  const filters = getFilters();
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  if (filters.status) params.set('status', filters.status);
  if (filters.tipo) params.set('tipo', filters.tipo);
  if (filters.classificacaoFundiaria) params.set('classificacaoFundiaria', filters.classificacaoFundiaria);
  if (filters.busca) params.set('busca', filters.busca);
  try {
    const response = await fetch('/api/v1/imoveis?' + params.toString());
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    document.getElementById('cache').textContent = response.headers.get('X-Cache') || 'MISS';
    document.getElementById('responseTime').textContent = (data.responseTimeMs ?? '-') + ' ms';
    document.getElementById('pageInfo').textContent = `Página ${data.meta.page} de ${data.meta.totalPages}`;
    document.getElementById('prev').disabled = page <= 1;
    document.getElementById('next').disabled = page >= data.meta.totalPages;
    renderTable(data.data || []);
    renderMap(data.data || [], filters);
    setStatus(`${data.meta.total} registros encontrados.`);
  } catch (error) {
    setStatus('Erro de rede ao carregar imóveis: ' + error.message, true);
  }
}

function mapLayerOptions() {
  return {
    style() {
      return { color: '#facc15', weight: 3, fillColor: '#10b981', fillOpacity: 0.2 };
    },
    onEachFeature(feature, layer) {
      const p = feature.properties || {};
      const container = document.createElement('div');
      const code = document.createElement('strong');
      code.textContent = p.codImovel || '';
      container.appendChild(code);
      [
        ['Município/Estado', [p.municipio, p.codEstado].filter(Boolean).join('/') || '-'],
        ['Área (ha)', p.numAreaHa],
        ['Módulos fiscais', p.modulosFiscais],
        ['Tipo', p.indTipo],
        ['Status', p.indStatus],
        ['Condição', p.desCondicao]
      ].forEach(([label, value]) => {
        const row = document.createElement('div');
        row.textContent = `${label}: ${value ?? '-'}`;
        container.appendChild(row);
      });
      container.appendChild(criarBlocoParecer(p));
      const streetView = document.createElement('button');
      streetView.type = 'button';
      streetView.className = 'street-view-link';
      streetView.textContent = 'Abrir no Google Maps';
      streetView.addEventListener('click', () => {
        const center = layer.getBounds().getCenter();
        abrirStreetView(center.lat, center.lng);
      });
      container.appendChild(streetView);
      layer.bindPopup(container, { autoPanPaddingTopLeft: [20, 80] });
    }
  };
}

function clearMapLayer() {
  if (geoLayer) map.removeLayer(geoLayer);
  geoLayer = null;
}

function replaceMapLayer(featureCollection) {
  clearMapLayer();
  geoLayer = L.geoJSON(featureCollection, mapLayerOptions()).addTo(map);
}

function renderMap(items, filters) {
  const features = items
    .filter((item) => item.geom && ['Polygon', 'MultiPolygon'].includes(item.geom.type) &&
      Array.isArray(item.geom.coordinates) && item.geom.coordinates.length > 0)
    .map((item) => {
      const { geom, ...properties } = item;
      return { type: 'Feature', geometry: geom, properties };
    });

  if (features.length > 0) {
    replaceMapLayer({ type: 'FeatureCollection', features });
    map.fitBounds(geoLayer.getBounds(), { padding: [30, 30], maxZoom: 16 });
    if (filters.busca) {
      const codImovelPattern = /^[A-Z]{2}-\d{7}-[A-Z0-9]{32}$/i;
      const searchedCode = codImovelPattern.test(filters.busca) ? filters.busca.toUpperCase() : null;
      const searchedItem = searchedCode
        ? items.find((item) => typeof item.codImovel === 'string' && item.codImovel.toUpperCase() === searchedCode)
        : items.length === 1 ? items[0] : null;
      if (searchedItem) {
        geoLayer.eachLayer((layer) => {
          if (layer.feature.properties.codImovel === searchedItem.codImovel) layer.openPopup();
        });
      }
    }
  } else {
    clearMapLayer();
    map.setView([-8.6833, -35.5917], 12);
  }
}

function renderTable(items) {
  const tbody = document.getElementById('tbody');
  tbody.replaceChildren();
  items.forEach((item) => {
    const tr = document.createElement('tr');
    const values = [item.codImovel, item.municipio + '/' + item.codEstado, Number(item.numAreaHa).toFixed(4), Number(item.modulosFiscais).toFixed(4), item.indStatus, item.desCondicao];
    values.forEach((value) => {
      const td = document.createElement('td');
      td.textContent = String(value ?? '');
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
}

async function atualizarHealth() {
  try {
    const res = await fetch('/api/v1/health');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const el = document.getElementById('health');
    el.textContent = `DB ${data.database} / Redis ${data.redis}`;
    el.className = 'value ' + (data.database === 'up' && data.redis === 'up' ? 'health-up' : 'health-down');
    const stats = data.cacheStats || {};
    document.getElementById('cacheStats').textContent = `${stats.hits || 0} / ${stats.misses || 0} / ${stats.errors || 0}`;
  } catch (_) {
    const el = document.getElementById('health');
    el.textContent = 'DB down / Redis degraded';
    el.className = 'value health-down';
  }
}

function exportUrl(format) {
  const filters = getFilters();
  const params = new URLSearchParams({ format });
  if (filters.status) params.set('status', filters.status);
  if (filters.tipo) params.set('tipo', filters.tipo);
  if (filters.classificacaoFundiaria) params.set('classificacaoFundiaria', filters.classificacaoFundiaria);
  const busca = filters.busca.trim();
  if (busca) {
    const codImovelPattern = /^[A-Z]{2}-\d{7}-[A-Z0-9]{32}$/i;
    if (codImovelPattern.test(busca)) {
      params.set('cod_imovel', busca);
    } else {
      params.set('busca', busca);
    }
  }
  window.location.href = '/api/v1/imoveis/export?' + params.toString();
}

document.getElementById('buscar').addEventListener('click', () => { page = 1; carregarImoveis(); });
document.getElementById('prev').addEventListener('click', () => { if (page > 1) { page -= 1; carregarImoveis(); } });
document.getElementById('next').addEventListener('click', () => { page += 1; carregarImoveis(); });
document.getElementById('exportGeo').addEventListener('click', () => exportUrl('geojson'));
document.getElementById('exportCsv').addEventListener('click', (event) => {
  event.preventDefault();
  exportUrl('csv');
});

carregarImoveis();
atualizarHealth();
setInterval(atualizarHealth, 15000);
