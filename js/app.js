/* ==========================================================================
   Geovisualizador de Uso del Suelo — Machala
   Leaflet + Turf.js — sin dependencias de build, capas GeoJSON en /data
   ========================================================================== */

// -- diagnóstico visible: si algo falla, se ve un aviso en pantalla en vez
//    de una página en blanco sin pistas -------------------------------------
function showFatalError(msg) {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#1c2b2f;' +
    'color:#f4f1e8;font-family:monospace;padding:2rem;overflow:auto;font-size:14px;line-height:1.6;';
  box.innerHTML = '<h2 style="margin-top:0">⚠ El geovisualizador no pudo iniciar</h2>' +
    '<p>' + msg + '</p>' +
    '<p>Causas típicas:</p>' +
    '<ul>' +
    '<li>El servidor local NO se inició <b>dentro</b> de la carpeta que contiene index.html ' +
    '(revisa que <code>css/</code>, <code>js/</code> y <code>data/</code> estén junto a index.html en esa misma carpeta).</li>' +
    '<li>Sin conexión a internet: este visor carga Leaflet, Turf.js y las tipografías desde una CDN.</li>' +
    '<li>Se abrió el archivo con doble clic (file://) en vez de con un servidor local — los mapas base y el fetch de los .geojson no funcionan así.</li>' +
    '</ul>' +
    '<p>Revisa la consola del navegador (F12 → Console) para ver el error exacto.</p>';
  document.body.appendChild(box);
}

if (typeof L === 'undefined') {
  showFatalError('No se cargó la librería Leaflet (probablemente por falta de conexión a la CDN, o porque el servidor local no se abrió en la carpeta correcta).');
  throw new Error('Leaflet no disponible');
}
if (typeof turf === 'undefined') {
  showFatalError('No se cargó la librería Turf.js (probablemente por falta de conexión a la CDN).');
  throw new Error('Turf.js no disponible');
}

const COLORS = {
  residencial: '#c1694f',
  comercial: '#d6a73b',
  equipamiento: '#3c7a78',
  areas_verdes: '#4b7f52',
  sin_dato: '#8d8570',
  vial: '#5b6470',
  hidro: '#2f6690',
  educacion: '#2f6690',
  salud: '#b3402f',
  buffer300: '#2f6690',
  buffer600: '#b3402f'
};

const UMBRAL_EDUCACION_M = 500;   // radio peatonal recomendado a unidades educativas
const UMBRAL_SALUD_M = 1000;      // radio recomendado a unidades de salud
const OMS_M2_HAB = 9;             // estándar OMS de área verde por habitante

// ---------------------------------------------------------------------------
// 1) Mapa base
// ---------------------------------------------------------------------------
const map = L.map('map', { zoomControl: false, minZoom: 12 }).setView([-3.2565, -79.955], 15);
L.control.zoom({ position: 'bottomright' }).addTo(map);
L.control.scale({ position: 'bottomleft', metric: true, imperial: false }).addTo(map);

const baseOSM = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
  maxZoom: 20
});
const basePositron = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
  attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
  maxZoom: 20
});
const baseSat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  attribution: 'Tiles &copy; Esri',
  maxZoom: 19
});

basePositron.addTo(map);
let currentBase = 'positron';
const baseLayers = { osm: baseOSM, positron: basePositron, sat: baseSat };

document.querySelectorAll('.basemap-row button').forEach(btn => {
  btn.addEventListener('click', () => {
    map.removeLayer(baseLayers[currentBase]);
    currentBase = btn.dataset.base;
    baseLayers[currentBase].addTo(map);
    document.querySelectorAll('.basemap-row button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

// ---------------------------------------------------------------------------
// 2) Utilidades
// ---------------------------------------------------------------------------
const fmt = (n, d = 0) => Number(n).toLocaleString('es-EC', { minimumFractionDigits: d, maximumFractionDigits: d });

// Íconos por capa (trazos simples, heredan color vía currentColor)
const LAYER_ICONS = {
  lotes_urbanos: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  red_vial: '<path d="M4 20 20 4M9 4h-5v5M15 20h5v-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  areas_verdes: '<path d="M12 2C7.5 6.5 5 10.5 5 13.5a7 7 0 0 0 14 0c0-3-2.5-7-7-11.5z" fill="none" stroke="currentColor" stroke-width="1.6"/>',
  equipamientos: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 8v8M8 12h8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  hidrografia: '<path d="M2 12c2.5-3 4.5-3 7 0s4.5 3 7 0 4.5-3 7 0M2 17c2.5-3 4.5-3 7 0s4.5 3 7 0 4.5-3 7 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  buffer_600m: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>',
  buffer_300m: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>'
};
const DEFAULT_ICON = '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.6"/>';

// Construye un string conic-gradient() a partir de [{color, pct}, ...]
function buildConicGradient(segments) {
  let acc = 0;
  const stops = segments.map(s => {
    const start = acc;
    acc += s.pct;
    return `${s.color} ${start}% ${acc}%`;
  });
  return `conic-gradient(from -90deg, ${stops.join(', ')})`;
}

function fld(k, v) {
  return `<div class="fld"><span class="k">${k}</span><span class="v">${v}</span></div>`;
}

// Escribe texto/HTML en un elemento por id sin romper el resto del script si
// el id no existe en el HTML (evita que un desajuste HTML/JS deje el panel
// a medio actualizar, como pasaba antes con acc-educ-total/acc-salud-total).
function setText(id, value) {
  const el = document.getElementById(id);
  if (!el) {
    console.warn('setText: no existe #' + id + ' en el HTML — se ignora esta actualización.');
    return;
  }
  el.textContent = value;
}

function setHTML(id, value) {
  const el = document.getElementById(id);
  if (!el) {
    console.warn('setHTML: no existe #' + id + ' en el HTML — se ignora esta actualización.');
    return;
  }
  el.innerHTML = value;
}

// Banner de error visible en el panel lateral, con el nombre exacto del
// archivo y la razón (HTTP 404, JSON inválido, red caída, etc.)
function layerLoadError(archivo, err) {
  console.error('No se pudo cargar "' + archivo + '":', err);
  let banner = document.getElementById('layer-error-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'layer-error-banner';
    banner.style.cssText = 'background:#b3402f;color:#fff;font-family:monospace;font-size:.72rem;padding:.5rem .8rem;margin:.4rem 1.2rem;border-radius:4px;line-height:1.5;';
    document.getElementById('sidebar').prepend(banner);
  }
  banner.innerHTML += (banner.innerHTML ? '<br>' : '') +
    '⚠ <b>data/' + archivo + '</b> → ' + (err && err.message ? err.message : 'error de red') +
    '<br><span style="opacity:.8">Revisa DevTools → pestaña Network, busca ese archivo y mira su código de estado.</span>';
}

// Caché de fetch: cada .geojson se pide UNA sola vez aunque varias partes
// de la app lo necesiten (evita peticiones duplicadas y centraliza errores).
const geojsonCache = {};
function fetchGeoJSON(archivo) {
  if (!geojsonCache[archivo]) {
    geojsonCache[archivo] = fetch('data/' + archivo)
      .then(r => {
        if (!r.ok) throw new Error('HTTP ' + r.status + ' (' + r.statusText + ')');
        return r.json();
      })
      .catch(err => {
        layerLoadError(archivo, err);
        throw err; // re-lanzamos para que cada .then(...) que dependa de esto no siga ejecutándose
      });
  }
  return geojsonCache[archivo];
}

// capas de equipamientos, cargadas primero para poder calcular accesibilidad
let equipFeatures = { educacion: [], salud: [] };

function nearestEquip(latlngPoint, tipo) {
  const list = equipFeatures[tipo];
  if (!list || !list.length) return null;
  let best = null, bestD = Infinity;
  const from = turf.point([latlngPoint.lng, latlngPoint.lat]);
  list.forEach(f => {
    const d = turf.distance(from, f.geometry, { units: 'meters' });
    if (d < bestD) { bestD = d; best = f; }
  });
  return { feature: best, distancia: bestD };
}

function accesoBadge(distancia, umbral) {
  const ok = distancia <= umbral;
  return `<span class="badge ${ok ? 'good' : 'bad'}">${ok ? 'SERVIDA' : 'SUB-SERVIDA'} · ${fmt(distancia)} m (umbral ${umbral} m)</span>`;
}

// ---------------------------------------------------------------------------
// 3) Capas — definición y estilos
// ---------------------------------------------------------------------------
const layerRegistry = {};   // id -> {leafletLayer, name, color, visible, count}
const overlayContainer = document.getElementById('layer-list');
let maxLayerCount = 1;

function refreshMinibars() {
  Object.entries(layerRegistry).forEach(([id, info]) => {
    const bar = document.getElementById('minibar-' + id);
    if (bar) bar.style.width = ((info.count / maxLayerCount) * 100) + '%';
  });
}

function registerLayer(id, name, color, leafletLayer, count, isLine = false) {
  layerRegistry[id] = { leafletLayer, name, color, visible: true, count, isLine };
  maxLayerCount = Math.max(maxLayerCount, count);

  const row = document.createElement('div');
  row.className = 'layer-row';
  row.innerHTML = `
    <input type="checkbox" id="chk-${id}" checked>
    <span class="layer-icon" style="color:${color}"><svg viewBox="0 0 24 24">${LAYER_ICONS[id] || DEFAULT_ICON}</svg></span>
    <div class="layer-main">
      <div class="layer-top">
        <label for="chk-${id}">${name}</label>
        <span class="count">${count}</span>
      </div>
      <div class="layer-minibar-track">
        <div class="layer-minibar-fill" id="minibar-${id}" style="background:${color}"></div>
      </div>
    </div>
  `;
  overlayContainer.appendChild(row);
  row.querySelector('input').addEventListener('change', e => {
    if (e.target.checked) { leafletLayer.addTo(map); }
    else { map.removeLayer(leafletLayer); }
  });
  leafletLayer.addTo(map);

  refreshMinibars();
  // pequeño delay para que el navegador anime el width desde 0
  requestAnimationFrame(() => requestAnimationFrame(refreshMinibars));
}

// --- lotes_urbanos (parcelas de uso de suelo) -------------------------------
fetchGeoJSON('lotes_urbanos.geojson').then(gj => {
  const lotesLayer = L.geoJSON(gj, {
    style: f => ({
      color: '#20302f',
      weight: 0.6,
      fillColor: COLORS[f.properties.uso] || COLORS.sin_dato,
      fillOpacity: 0.55
    }),
    onEachFeature: (f, layer) => {
      layer.on('click', () => {
        const p = f.properties;
        const centroid = layer.getBounds ? layer.getBounds().getCenter() : null;
        let accessHtml = '';
        if (centroid) {
          const ne = nearestEquip(centroid, 'educacion');
          const ns = nearestEquip(centroid, 'salud');
          accessHtml = `
            <div class="access-line">
              <div><b>Escuela más cercana:</b> ${ne ? ne.feature.properties.nombre : '—'}<br>${ne ? accesoBadge(ne.distancia, UMBRAL_EDUCACION_M) : ''}</div>
              <div style="margin-top:5px;"><b>Salud más cercana:</b> ${ns ? ns.feature.properties.nombre : '—'}<br>${ns ? accesoBadge(ns.distancia, UMBRAL_SALUD_M) : ''}</div>
            </div>`;
        }
        const html = `
          <div class="ficha">
            <div class="ficha-head">
              <div class="tag">Ficha catastral · manzana ${p.manzana ?? '—'}</div>
              <div class="name">Lote ${p.id_lote ?? '—'} · ${p.uso ?? 'sin uso'}</div>
            </div>
            <div class="ficha-body">
              ${fld('Área', fmt(p.area_m2, 1) + ' m²')}
              ${fld('Habitantes', p.n_habitantes ?? '—')}
              ${fld('Valor / m²', p.valor_m2 != null ? '$ ' + fmt(p.valor_m2, 2) : '—')}
              ${fld('Cota', p.cota_msnm != null ? p.cota_msnm + ' msnm' : '—')}
              ${accessHtml}
            </div>
          </div>`;
        layer.bindPopup(html, { closeButton: true }).openPopup();
      });
    }
  });
  registerLayer('lotes_urbanos', 'Parcelas · uso del suelo', COLORS.residencial, lotesLayer, gj.features.length);
  computeSteamStats(gj);
}).catch(() => {}); // el error ya quedó reportado por fetchGeoJSON()

// --- red vial ---------------------------------------------------------------
fetchGeoJSON('red_vial.geojson').then(gj => {
  const viaWidth = { arterial: 3, colectora: 2, local: 1 };
  const viaLayer = L.geoJSON(gj, {
    style: f => ({
      color: COLORS.vial,
      weight: viaWidth[f.properties.tipo_via] || 1.4,
      opacity: 0.85
    }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindPopup(`
        <div class="ficha">
          <div class="ficha-head"><div class="tag">Red vial</div><div class="name">${p.nombre ?? 'Vía sin nombre'}</div></div>
          <div class="ficha-body">
            ${fld('Tipo', p.tipo_via ?? '—')}
            ${fld('Ancho', p.ancho_m != null ? p.ancho_m + ' m' : '—')}
            ${fld('Sentido', p.sentido ?? '—')}
          </div>
        </div>`);
    }
  });
  registerLayer('red_vial', 'Red vial', COLORS.vial, viaLayer, gj.features.length, true);
}).catch(() => {});

// --- áreas verdes ------------------------------------------------------------
fetchGeoJSON('areas_verdes.geojson').then(gj => {
  const verdeLayer = L.geoJSON(gj, {
    style: { color: '#2f5233', weight: 1, fillColor: COLORS.areas_verdes, fillOpacity: 0.65 },
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindPopup(`
        <div class="ficha">
          <div class="ficha-head"><div class="tag">Área verde</div><div class="name">${p.nombre ?? '—'}</div></div>
          <div class="ficha-body">
            ${fld('Tipo', p.tipo ?? '—')}
            ${fld('Área', fmt(p.area_m2, 1) + ' m²')}
            ${fld('Estado', p.estado ?? '—')}
          </div>
        </div>`);
    }
  });
  registerLayer('areas_verdes', 'Áreas verdes', COLORS.areas_verdes, verdeLayer, gj.features.length);
}).catch(() => {});

// --- equipamientos (educación / salud) --------------------------------------
fetchGeoJSON('equipamientos.geojson').then(gj => {
  gj.features.forEach(f => {
    if (f.properties.tipo === 'educacion') equipFeatures.educacion.push(f);
    if (f.properties.tipo === 'salud') equipFeatures.salud.push(f);
  });

  const equipLayer = L.geoJSON(gj, {
    pointToLayer: (f, latlng) => L.circleMarker(latlng, {
      radius: 7,
      weight: 1.5,
      color: '#1c2b2f',
      fillColor: COLORS[f.properties.tipo] || '#666',
      fillOpacity: 0.9
    }),
    onEachFeature: (f, layer) => {
      const p = f.properties;
      layer.bindPopup(`
        <div class="ficha">
          <div class="ficha-head"><div class="tag">Equipamiento · ${p.tipo ?? '—'}</div><div class="name">${(p.nombre ?? '—').replace(/_/g, ' ')}</div></div>
          <div class="ficha-body">
            ${fld('Subtipo', p.subtipo ?? '—')}
            ${fld('Capacidad', p.capacidad ?? 'no registrada')}
          </div>
        </div>`);
    }
  });
  registerLayer('equipamientos', 'Equipamientos (salud / educación)', COLORS.salud, equipLayer, gj.features.length);

  updateAccessStats();
}).catch(() => {});

// --- hidrografía (capa preparada, actualmente sin geometrías digitalizadas) --
fetchGeoJSON('hidrografia.geojson').then(gj => {
  if (!gj.features.length) return; // capa vacía: se omite del panel hasta que se digitalice
  const hidroLayer = L.geoJSON(gj, { style: { color: COLORS.hidro, weight: 2 } });
  registerLayer('hidrografia', 'Hidrografía', COLORS.hidro, hidroLayer, gj.features.length, true);
}).catch(() => {});

// --- buffers de accesibilidad (radio de cobertura por tipo de equipamiento) -
fetchGeoJSON('buffer_600m.geojson').then(gj => {
  const l = L.geoJSON(gj, { style: { color: COLORS.buffer600, weight: 1, dashArray: '4 3', fillOpacity: 0.06 } });
  registerLayer('buffer_600m', 'Buffer Salud (600 m)', COLORS.buffer600, l, gj.features.length);
  map.removeLayer(l); document.getElementById('chk-buffer_600m').checked = false; // oculto por defecto
}).catch(() => {});
fetchGeoJSON('buffer_300m.geojson').then(gj => {
  const l = L.geoJSON(gj, { style: { color: COLORS.buffer300, weight: 1, dashArray: '4 3', fillOpacity: 0.06 } });
  registerLayer('buffer_300m', 'Buffer Educación (300 m)', COLORS.buffer300, l, gj.features.length);
  map.removeLayer(l); document.getElementById('chk-buffer_300m').checked = false; // oculto por defecto
}).catch(() => {});

// ---------------------------------------------------------------------------
// 4) Panel STEAM — cálculo 1 y 3 (área por uso, área verde / hab.)
// ---------------------------------------------------------------------------
function computeSteamStats(lotesGJ) {
  const porUso = {};
  let totalArea = 0, totalPob = 0;
  lotesGJ.features.forEach(f => {
    const uso = f.properties.uso || 'sin_dato';
    const area = f.properties.area_m2 || 0;
    porUso[uso] = (porUso[uso] || 0) + area;
    totalArea += area;
    totalPob += (f.properties.n_habitantes || 0);
  });

  renderUsoDonut(porUso, totalArea);

  setHTML('stat-area-total', `${fmt(totalArea)} <small>m² (${fmt(totalArea/10000,2)} ha) · ${lotesGJ.features.length} lotes</small>`);
  setHTML('stat-poblacion', `${fmt(totalPob)} <small>hab. (Σ n_habitantes)</small>`);

  window._totalPob = totalPob;
  fetchGeoJSON('areas_verdes.geojson').then(gjVerde => {
    const verdeTotal = gjVerde.features.reduce((s, f) => s + (f.properties.area_m2 || 0), 0);
    const m2hab = totalPob ? verdeTotal / totalPob : 0;
    const requerido = OMS_M2_HAB * totalPob;
    renderOmsGauge(m2hab, verdeTotal, requerido);
  }).catch(() => {});
}

// --- donut chart de uso del suelo (panel 03) --------------------------------
function renderUsoDonut(porUso, totalArea) {
  const orden = Object.entries(porUso).sort((a, b) => b[1] - a[1]);
  const segments = orden.map(([uso, area]) => ({
    uso, pct: totalArea ? (area / totalArea) * 100 : 0, color: COLORS[uso] || COLORS.sin_dato
  }));

  const donut = document.getElementById('uso-donut');
  if (donut) donut.style.background = buildConicGradient(segments);
  setText('uso-donut-val', fmt(totalArea / 10000, 1));

  setHTML('uso-legend', segments.map(s => `
    <div class="donut-legend-row">
      <span class="dot" style="background:${s.color}"></span>
      <span class="lbl">${s.uso.replace(/_/g, ' ')}</span>
      <span class="pct">${fmt(s.pct, 1)}%</span>
    </div>
  `).join(''));
}

// --- gauge circular de área verde / habitante (panel 04) --------------------
function renderOmsGauge(m2hab, verdeTotal, requerido) {
  const ratio = m2hab / OMS_M2_HAB;          // 1.0 = cumple el estándar OMS
  const pctRing = Math.min(ratio, 1) * 100;  // el aro no pasa del 100% visualmente
  const cumple = ratio >= 1;
  const color = cumple ? 'var(--ok)' : 'var(--alerta)';

  const ring = document.getElementById('oms-gauge-ring');
  if (ring) ring.style.background = `conic-gradient(from -90deg, ${color} 0% ${pctRing}%, var(--paper-line) ${pctRing}% 100%)`;

  setText('oms-gauge-val', fmt(m2hab, 1));
  setText('oms-verde-total', fmt(verdeTotal, 0) + ' m²');
  setText('oms-requerido', fmt(requerido, 0) + ' m²');

  const flag = document.getElementById('oms-flag');
  if (!flag) { console.warn('setText: no existe #oms-flag en el HTML.'); return; }
  flag.style.background = color;
  if (cumple) {
    flag.textContent = 'CUMPLE ESTÁNDAR OMS';
  } else {
    const deficitHa = ((requerido - verdeTotal) / 10000);
    flag.textContent = `${fmt(ratio * 100, 0)}% del estándar · faltan ${fmt(Math.max(deficitHa,0), 2)} ha`;
  }
}

// ---------------------------------------------------------------------------
// 5) Panel de accesibilidad — cálculo 2 (buffers + distancia euclidiana)
// ---------------------------------------------------------------------------
function updateAccessStats() {
  fetchGeoJSON('lotes_urbanos.geojson').then(gj => {
    let subEduc = 0, subSalud = 0, total = gj.features.length;
    gj.features.forEach(f => {
      const centroid = turf.centroid(f);
      const ne = equipFeatures.educacion.length ? nearestEquip(
        { lng: centroid.geometry.coordinates[0], lat: centroid.geometry.coordinates[1] }, 'educacion') : null;
      const ns = equipFeatures.salud.length ? nearestEquip(
        { lng: centroid.geometry.coordinates[0], lat: centroid.geometry.coordinates[1] }, 'salud') : null;
      if (ne && ne.distancia > UMBRAL_EDUCACION_M) subEduc++;
      if (ns && ns.distancia > UMBRAL_SALUD_M) subSalud++;
    });

    setText('acc-educ-n', subEduc);
    setText('acc-educ-total', `de ${total} lotes`);
    setText('acc-salud-n', subSalud);
    setText('acc-salud-total', `de ${total} lotes`);

    renderAccessDonut('acc-educ-donut', 'acc-educ-pct', total - subEduc, total);
    renderAccessDonut('acc-salud-donut', 'acc-salud-pct', total - subSalud, total);
    setText('acc-n-educ', equipFeatures.educacion.length);
    setText('acc-n-salud', equipFeatures.salud.length);
  }).catch(() => {});
}

// mini-donut servida (verde) / sub-servida (rojo) para el panel 05
function renderAccessDonut(donutId, centerId, servidos, total) {
  const pct = total ? (servidos / total) * 100 : 0;
  const donut = document.getElementById(donutId);
  if (donut) donut.style.background = `conic-gradient(from -90deg, var(--ok) 0% ${pct}%, var(--alerta) ${pct}% 100%)`;
  setText(centerId, fmt(pct, 0) + '%');
  return pct;
}

// ---------------------------------------------------------------------------
// 6) sidebar móvil
// ---------------------------------------------------------------------------
const toggleBtn = document.getElementById('mobile-toggle');
if (toggleBtn) {
  toggleBtn.addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });
}