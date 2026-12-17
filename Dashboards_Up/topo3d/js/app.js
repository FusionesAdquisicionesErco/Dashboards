/* JMaps M&A · Topografía 3D — aplicación principal
   MapLibre GL JS (terreno 3D) + worker de elevaciones (Copernicus DEM GLO-30 / respaldo Terrain Tiles). */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v, d = 1) => v.toLocaleString('es-CO', { minimumFractionDigits: d, maximumFractionDigits: d });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const TOUCH = matchMedia('(pointer: coarse)').matches;
  const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const COLOMBIA = [[-79.1, -4.3], [-66.8, 12.6]];
  const MAX_VIEW_KM = 12;
  const HINT = matchMedia('(pointer: coarse)').matches ? 'Toca el terreno para ver su cota' : 'Pasa el cursor sobre el terreno';

  const QUALITY = {
    // rasMax: acercamiento máximo de las capas calculadas; r: píxeles por tesela (512 = doble nitidez en pantallas densas)
    low: { label: 'Baja', pixelRatio: 1, demMax: 12, rasMax: 14, r: 256, maxCells: 400000, cacheMB: 32 },
    mid: { label: 'Media', pixelRatio: Math.min(devicePixelRatio || 1, 1.5), demMax: 13, rasMax: 15, r: (devicePixelRatio || 1) > 1.2 ? 512 : 256, maxCells: 900000, cacheMB: 48 },
    high: { label: 'Alta', pixelRatio: Math.min(devicePixelRatio || 1, 2), demMax: 14, rasMax: 16, r: 512, maxCells: 1500000, cacheMB: 96 }
  };
  const SLOPE_LEGEND = [['< 5 %', '#2e7d32'], ['5–12 %', '#c0ca33'], ['12–25 %', '#f9a825'], ['25–50 %', '#ef6c00'], ['> 50 %', '#c62828']];
  const HYPSO_CSS = 'linear-gradient(90deg,#105c3e,#4a8c34 20%,#a8ba48 40%,#debe62 60%,#b0703e 80%,#f0ece4)';

  // polígono ficticio de ejemplo (el mismo de ejemplo/zona_ejemplo.geojson)
  const SAMPLE = {"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"Zona de ejemplo"},"geometry":{"type":"Polygon","coordinates":[[[-75.6559908,4.794367],[-75.6546397,4.7941409],[-75.6538741,4.7947287],[-75.6540542,4.7955426],[-75.6548199,4.7959043],[-75.6557206,4.7957687],[-75.6561259,4.7950904],[-75.6559908,4.794367]]]}},{"type":"Feature","properties":{"name":"Eje de ejemplo"},"geometry":{"type":"LineString","coordinates":[[-75.6573419,4.7931009],[-75.6555404,4.7948191],[-75.6541894,4.7953617],[-75.6522979,4.7964469]]}}]};
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('jtopo.prefs') || '{}'); } catch (e) { return {}; } })();
  const S = {
    map: null, ready: false, dem: null,
    quality: prefs.quality || (TOUCH ? 'mid' : 'high'),
    srcPref: prefs.src || 'cop30',
    base: 'sat', exag: prefs.exag || 1.5,
    zone: null, sel: -1, stats: null,
    area: null,        // {bbox, zMin, zMax} zona de cálculo de curvas y escala de cotas
    contours: { type: 'FeatureCollection', features: [] }, ctInterval: 0,
    hypso: { min: 0, max: 3000 },
    profile: null, draw: null, hoverIdx: null, pfScreen: null
  };
  const savePrefs = () => localStorage.setItem('jtopo.prefs', JSON.stringify({ quality: S.quality, src: S.srcPref, exag: S.exag }));
  const FC = (features = []) => ({ type: 'FeatureCollection', features });

  /* ---------------- utilidades de interfaz ---------------- */
  function toast(msg, ms = 3200) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
  }
  const fmtHa = m2 => { const ha = m2 / 1e4; return ha >= 1000 ? `${nf(ha / 100, 1)} km²` : `${nf(ha, ha < 10 ? 2 : 1)} ha`; };
  const fmtLat = v => `${nf(Math.abs(v), 6)}° ${v >= 0 ? 'N' : 'S'}`;
  const fmtLon = v => `${nf(Math.abs(v), 6)}° ${v >= 0 ? 'E' : 'O'}`;

  /* ---------------- estilo del mapa ---------------- */
  function demTiles() { return [`jtopo://terrain/{z}/{x}/{y}?s=${S.dem || 'none'}`]; }
  function buildStyle() {
    const Q = QUALITY[S.quality], dem = !!S.dem;
    const src = {
      sat: { type: 'raster', tiles: [ESRI], tileSize: 256, maxzoom: 18, attribution: 'Imagen © Esri, Maxar, Earthstar Geographics' },
      zone: { type: 'geojson', data: zoneFC() },
      zonelbl: { type: 'geojson', data: zoneLabels() },
      mask: { type: 'geojson', data: maskFC() },
      ct: { type: 'geojson', data: S.contours },
      pf: { type: 'geojson', data: profileFC() },
      pfhover: { type: 'geojson', data: FC() },
      cuts: { type: 'geojson', data: cutsFC() },
      draw: { type: 'geojson', data: drawFC() }
    };
    if (dem) {
      const attribution = DEM.info ? DEM.info.attribution : '';
      src.dem = { type: 'raster-dem', tiles: demTiles(), tileSize: 256, encoding: 'terrarium', minzoom: 9, maxzoom: Q.demMax, attribution };
      const ras = kind => ({ type: 'raster', tiles: [`jtopo://${kind}/{z}/{x}/{y}?s=${S.dem}&r=${Q.r}`], tileSize: 256, minzoom: 10, maxzoom: Q.rasMax });
      src.slope = ras('slope'); src.shade = ras('shade'); src.shadeov = ras('shadeov');
      src.hypso = { ...ras('hypso'), tiles: [hypsoURL()] };
    }
    const vis = on => on ? 'visible' : 'none';
    const layers = [
      { id: 'bg', type: 'background', paint: { 'background-color': '#0e1512' } },
      { id: 'sat', type: 'raster', source: 'sat', layout: { visibility: vis(S.base === 'sat') }, paint: { 'raster-fade-duration': 150 } }
    ];
    if (dem) {
      layers.push(
        { id: 'shade', type: 'raster', source: 'shade', layout: { visibility: vis(S.base === 'shade') }, paint: { 'raster-fade-duration': 100 } },
        { id: 'shadeov', type: 'raster', source: 'shadeov', layout: { visibility: vis(S.base === 'sat' && $('#lyShade').checked) }, paint: { 'raster-fade-duration': 100 } },
        { id: 'slope', type: 'raster', source: 'slope', layout: { visibility: vis(S.base === 'slope') }, paint: { 'raster-opacity': 0.92, 'raster-fade-duration': 100 } },
        { id: 'hypso', type: 'raster', source: 'hypso', layout: { visibility: vis(S.base === 'hypso') }, paint: { 'raster-opacity': 0.94, 'raster-fade-duration': 100 } }
      );
    }
    const ctOn = $('#lyContour').checked, polyOn = $('#lyPoly').checked, pfOn = $('#lyProfile').checked;
    layers.push(
      { id: 'mask', type: 'fill', source: 'mask', layout: { visibility: vis($('#lyMask').checked) }, paint: { 'fill-color': '#050806', 'fill-opacity': 0.62 } },
      { id: 'ct', type: 'line', source: 'ct', filter: ['!', ['get', 'index']], layout: { visibility: vis(ctOn), 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.5, 'line-width': 0.8 } },
      { id: 'ct-idx', type: 'line', source: 'ct', filter: ['get', 'index'], layout: { visibility: vis(ctOn && $('#lyIndex').checked), 'line-join': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.92, 'line-width': 1.5 } },
      { id: 'ct-lbl', type: 'symbol', source: 'ct', filter: ['get', 'index'], layout: { visibility: vis(ctOn && $('#lyIndex').checked), 'symbol-placement': 'line', 'symbol-spacing': 320, 'icon-image': ['concat', 'ct:', ['get', 'label']], 'icon-rotation-alignment': 'map', 'icon-keep-upright': true, 'icon-allow-overlap': false } },
      { id: 'zone-fill', type: 'fill', source: 'zone', filter: ['==', ['geometry-type'], 'Polygon'], layout: { visibility: vis(polyOn) }, paint: { 'fill-color': '#f2c230', 'fill-opacity': ['case', ['get', 'sel'], 0.1, 0.04] } },
      { id: 'zone-line', type: 'line', source: 'zone', filter: ['==', ['geometry-type'], 'Polygon'], layout: { visibility: vis(polyOn), 'line-join': 'round' }, paint: { 'line-color': ['case', ['get', 'view'], '#a6d33c', '#f2c230'], 'line-width': ['case', ['get', 'sel'], 3, 1.6], 'line-dasharray': ['case', ['get', 'view'], ['literal', [2, 1.5]], ['literal', [1, 0]]] } },
      { id: 'zone-lines', type: 'line', source: 'zone', filter: ['==', ['geometry-type'], 'LineString'], layout: { visibility: vis(polyOn), 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#5fd3e0', 'line-width': 2.4 } },
      { id: 'zone-pts', type: 'circle', source: 'zone', filter: ['==', ['geometry-type'], 'Point'], layout: { visibility: vis(polyOn) }, paint: { 'circle-radius': 5, 'circle-color': '#f2c230', 'circle-stroke-color': '#0b100d', 'circle-stroke-width': 1.5 } },
      { id: 'zone-lbl', type: 'symbol', source: 'zonelbl', layout: { visibility: vis(polyOn), 'icon-image': ['get', 'img'], 'icon-anchor': 'bottom', 'icon-allow-overlap': true } },
      { id: 'pf-case', type: 'line', source: 'pf', filter: ['==', ['geometry-type'], 'LineString'], layout: { visibility: vis(pfOn), 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#0b100d', 'line-width': 6, 'line-opacity': 0.7 } },
      { id: 'pf-line', type: 'line', source: 'pf', filter: ['==', ['geometry-type'], 'LineString'], layout: { visibility: vis(pfOn), 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff6a3d', 'line-width': 3 } },
      { id: 'pf-ab', type: 'symbol', source: 'pf', filter: ['==', ['geometry-type'], 'Point'], layout: { visibility: vis(pfOn), 'icon-image': ['concat', 'pf:', ['get', 't']], 'icon-allow-overlap': true } },
      { id: 'cut-case', type: 'line', source: 'cuts', filter: ['==', ['geometry-type'], 'LineString'], layout: { visibility: vis(pfOn), 'line-cap': 'round' }, paint: { 'line-color': '#0b100d', 'line-width': ['case', ['get', 'sel'], 6, 4], 'line-opacity': 0.6 } },
      { id: 'cut-line', type: 'line', source: 'cuts', filter: ['==', ['geometry-type'], 'LineString'], layout: { visibility: vis(pfOn), 'line-cap': 'round' }, paint: { 'line-color': ['case', ['get', 'sel'], '#ff6a3d', '#ffb59c'], 'line-width': ['case', ['get', 'sel'], 3.2, 1.8], 'line-opacity': ['case', ['get', 'sel'], 1, 0.8] } },
      { id: 'cut-lbl', type: 'symbol', source: 'cuts', filter: ['==', ['geometry-type'], 'Point'], layout: { visibility: vis(pfOn), 'icon-image': ['concat', 'pf:', ['get', 't']], 'icon-allow-overlap': true, 'symbol-sort-key': ['case', ['get', 'sel'], 0, 1] } },
      { id: 'draw-line', type: 'line', source: 'draw', filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#ff6a3d', 'line-width': 2.5, 'line-dasharray': [2, 1.2] } },
      { id: 'draw-pts', type: 'circle', source: 'draw', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 5, 'circle-color': '#ff6a3d', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } },
      { id: 'pf-hover', type: 'circle', source: 'pfhover', paint: { 'circle-radius': 7, 'circle-color': '#ff6a3d', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2.5 } }
    );
    const style = { version: 8, sources: src, layers };
    if (dem) style.terrain = { source: 'dem', exaggeration: S.exag };
    return style;
  }
  function hypsoURL() { return `jtopo://hypso/{z}/{x}/{y}?s=${S.dem}&r=${QUALITY[S.quality].r}&min=${Math.round(S.hypso.min)}&max=${Math.round(S.hypso.max)}`; }
  const setData = (id, data) => { const s = S.map && S.map.getSource(id); if (s) s.setData(data); };
  const setVis = (id, on) => { if (S.map && S.map.getLayer(id)) S.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };

  /* Etiquetas dibujadas como imágenes (no requiere fuentes tipográficas externas) */
  function labelImage(text, { bg, fg, border, size = 12, bold = true, radius = 4, padX = 6, padY = 3 }) {
    const pr = 2, c = document.createElement('canvas'), ctx = c.getContext('2d');
    const font = `${bold ? 600 : 500} ${size * pr}px Inter, system-ui, sans-serif`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width + padX * 2 * pr), h = Math.ceil((size + padY * 2) * pr);
    c.width = w; c.height = h;
    ctx.font = font;
    if (bg) {
      ctx.fillStyle = bg; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, w, h, radius * pr); else ctx.rect(0, 0, w, h); ctx.fill();
      if (border) { ctx.strokeStyle = border; ctx.lineWidth = pr; ctx.stroke(); }
    }
    ctx.fillStyle = fg; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
    ctx.fillText(text, w / 2, h / 2 + pr * 0.5);
    return { img: ctx.getImageData(0, 0, w, h), pr };
  }
  function onMissingImage(e) {
    const id = e.id; let o;
    if (id.startsWith('ct:')) o = labelImage(id.slice(3), { bg: 'rgba(16,24,20,0.86)', fg: '#ffffff', size: 10, padX: 4, padY: 2 });
    else if (id.startsWith('pf:')) o = labelImage(id.slice(3), { bg: '#ff6a3d', fg: '#ffffff', size: 12, padX: 6, padY: 3, radius: 3 });
    else if (id.startsWith('zone:')) { const f = (S.zone && S.zone.features[+id.split(':')[1]]); if (!f) return; o = labelImage(f.properties.label, { bg: f.properties.view ? '#a6d33c' : '#f2c230', fg: '#1b1600', size: 11.5, padX: 7, padY: 3 }); }
    if (o && !S.map.hasImage(id)) S.map.addImage(id, o.img, { pixelRatio: o.pr });
  }

  /* ---------------- mapa ---------------- */
  function initMap() {
    try { createMap(); }
    catch (e) {
      console.error(e); S.map = null;
      $('#glError').hidden = false; $('#welcome').hidden = true; $('#mapTools').hidden = true; $('#compass').hidden = true;
      $('#roText').textContent = 'Vista 3D no disponible en este equipo';
    }
  }
  function createMap() {
    S.map = new maplibregl.Map({
      container: 'map', style: buildStyle(), bounds: COLOMBIA, fitBoundsOptions: { padding: 30 },
      maxPitch: 80, pixelRatio: QUALITY[S.quality].pixelRatio, attributionControl: { compact: true },
      dragRotate: true, touchPitch: true, maxZoom: 18.5
    });
    S.map.on('styleimagemissing', onMissingImage);
    S.map.on('load', () => { S.ready = true; const at = $('.maplibregl-ctrl-attrib'); if (at) at.classList.remove('maplibregl-compact-show'); });
    // al terminar de cargar teselas de terreno, ajusta la cámara a la cota real (evita quedar «bajo tierra»)
    S.map.on('sourcedata', e => {
      if (e.sourceId === 'dem' && e.isSourceLoaded && !S.map.isMoving() && S.map.getTerrain()) {
        const t = S.map.terrain; if (t && Math.abs(S.map.transform.elevation - (t.getElevationForLngLatZoom(S.map.getCenter(), S.map.transform.tileZoom) || 0)) > 5)
          S.map.jumpTo({ center: S.map.getCenter() });
      }
    });
    S.map.on('rotate', updateCompass); S.map.on('pitch', updateCompass);
    S.map.on('mousemove', onHover);
    S.map.on('mouseout', () => { $('#roText').textContent = HINT; });
    S.map.on('click', onClick);
    S.map.on('dblclick', e => { if (S.draw) { e.preventDefault(); finishDraw(); } });
    S.map.on('error', e => { if (e && e.error && /Copernicus|Terrain Tiles|conexión/i.test(e.error.message)) showSrcError(e.error.message); });
    S.map.on('movestart', () => { if (S.map.getZoom() > 8) $('#welcome').hidden = true; });
  }
  /* Reemplaza solo las fuentes y capas de elevación (cambio de calidad o de fuente) sin recargar todo el mapa */
  async function rebuild() {
    const m = S.map; if (!m) return;
    if (!S.ready) await new Promise(r => m.once('load', r));
    if (m.getTerrain()) m.setTerrain(null);
    ['shade', 'shadeov', 'slope', 'hypso'].forEach(id => { if (m.getLayer(id)) m.removeLayer(id); });
    ['dem', 'shade', 'shadeov', 'slope', 'hypso'].forEach(id => { if (m.getSource(id)) m.removeSource(id); });
    if (!S.dem) return;
    const st = buildStyle();
    ['dem', 'shade', 'shadeov', 'slope', 'hypso'].forEach(id => m.addSource(id, st.sources[id]));
    st.layers.filter(l => ['shade', 'shadeov', 'slope', 'hypso'].includes(l.id)).forEach(l => m.addLayer(l, 'mask'));
    m.setTerrain(st.terrain);
  }
  function updateCompass() {
    $('#needle').style.transform = `rotate(${-S.map.getBearing()}deg)`;
    $('#t3d').classList.toggle('on', S.map.getPitch() > 5);
  }

  /* ---------------- fuente de elevación ---------------- */
  async function initDEM() {
    setSrc('Conectando con el modelo de elevación…', '');
    $('#srcError').hidden = true;
    // intermediario para Copernicus: config.js (para todos) o ?cop=URL (para probar)
    let proxy = new URLSearchParams(location.search).get('cop') || (window.TOPO_CONFIG && TOPO_CONFIG.copernicusProxy) || '';
    if (proxy && !proxy.endsWith('/')) proxy += '/';
    S.proxy = proxy;
    const cfg = { cacheMB: QUALITY[S.quality].cacheMB };
    if (proxy) cfg.copBase = proxy;
    const r = await DEM.init(S.srcPref, cfg).catch(e => ({ source: null, tried: [{ error: e.message }] }));
    S.dem = r.source;
    if (!S.dem) {
      setSrc('Sin modelo de elevación (sin conexión)', 'bad');
      showSrcError('No fue posible conectar con Copernicus DEM ni con el respaldo. Revisa la conexión a internet.');
    } else {
      const fell = S.dem !== S.srcPref;
      setSrc(`${DEM.info.name} · ≈ ${DEM.info.resM} m · ${DEM.info.model}`, fell ? 'warn' : 'ok');
      if (fell) toast(S.proxy ? `El intermediario de Copernicus no respondió; se usa ${DEM.info.short} (SRTM, ≈ 30 m) como respaldo` :
        `Copernicus no permite la lectura directa desde páginas web; se usa ${DEM.info.short} (SRTM, ≈ 30 m). Los datos siguen siendo reales.`, 7000);
      $('#srcPick').value = S.dem;
    }
    $('#limShort').textContent = limitsShort();
    updateCaption();
    rebuild();
  }
  function setSrc(text, cls) { $('#srcText').textContent = text; $('#srcDot').className = cls; }
  function showSrcError(msg) { $('#srcErrorText').textContent = msg; $('#srcError').hidden = false; }
  function updateCaption() {
    const z = S.zone ? (S.zone.view ? 'Vista analizada' : S.zone.name) : 'Colombia';
    const src = S.dem ? `${DEM.info.short} · ${DEM.info.resM} m` : 'sin relieve';
    $('#capText').textContent = `Modelo topográfico 3D · ${z} · ${src}`;
  }

  /* ---------------- consulta de cota bajo el cursor / toque ---------------- */
  let hoverBusy = false, hoverNext = null;
  async function queryPoint(ll) {
    if (!S.dem) return null;
    const r = DEM.info.resM, dLat = r / Analysis.mPerDegLat(ll.lat), dLon = r / Analysis.mPerDegLon(ll.lat);
    const z = await DEM.points([ll.lng, ll.lng + dLon, ll.lng - dLon, ll.lng, ll.lng], [ll.lat, ll.lat, ll.lat, ll.lat + dLat, ll.lat - dLat]);
    if (!isFinite(z[0])) return { z: null };
    const gx = (z[1] - z[2]) / (2 * r), gy = (z[3] - z[4]) / (2 * r);
    return { z: z[0], slope: isFinite(gx + gy) ? Math.hypot(gx, gy) * 100 : null };
  }
  function readoutText(ll, q) {
    let t = `${fmtLat(ll.lat)} · ${fmtLon(ll.lng)}`;
    if (q && q.z != null) t += ` · Cota <b>${nf(q.z)} m</b>${q.slope != null ? ` · Pendiente ${nf(q.slope, 0)} %` : ''}`;
    else if (S.dem) t += ' · sin dato de elevación';
    return t;
  }
  async function onHover(e) {
    if (TOUCH) return;
    hoverProfileFromMap(e);
    if (!S.draw) { const h = hitAt(e.point); S.map.getCanvas().style.cursor = h.some(x => x.layer.id !== 'zone-fill' || +x.id !== S.sel) ? 'pointer' : ''; }
    hoverNext = e.lngLat;
    if (hoverBusy) return;
    hoverBusy = true;
    while (hoverNext) {
      const ll = hoverNext; hoverNext = null;
      try { const q = await queryPoint(ll); $('#roText').innerHTML = readoutText(ll, q); } catch (err) { $('#roText').textContent = readoutText(ll, null); }
      await sleep(60);
    }
    hoverBusy = false;
  }
  let popup;
  /* elementos del mapa bajo el cursor o el dedo (con tolerancia para tocar líneas finas) */
  function hitAt(pt) {
    const r = TOUCH ? 14 : 6, layers = ['cut-line', 'zone-lines', 'zone-fill'].filter(id => S.map.getLayer(id) && S.map.getLayoutProperty(id, 'visibility') !== 'none');
    if (!layers.length) return [];
    return S.map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers });
  }
  async function onClick(e) {
    if (S.draw) { addDrawPoint(e.lngLat); return; }
    $('#welcome').hidden = true;
    const hits = hitAt(e.point);
    // si hay varias líneas cerca (por ejemplo, en el cruce de dos cortes), gana la más cercana al punto tocado
    const cl = e.lngLat, kx = Analysis.mPerDegLon(cl.lat), ky = Analysis.mPerDegLat(cl.lat);
    const segDist = (coords) => { // distancia en metros sobre el terreno (no en pantalla: el relieve deforma las líneas)
      let best = Infinity;
      for (let k = 1; k < coords.length; k++) {
        const ax = (coords[k - 1][0] - cl.lng) * kx, ay = (coords[k - 1][1] - cl.lat) * ky, bx = (coords[k][0] - cl.lng) * kx, by = (coords[k][1] - cl.lat) * ky;
        const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
      }
      return best;
    };
    const nearest = (list, geom) => list.sort((p, q) => segDist(geom(p)) - segDist(geom(q)))[0];
    const cut = S.cuts ? nearest(hits.filter(h => h.layer.id === 'cut-line'), h => S.cuts.list[+h.properties.i].coords) : null;
    const line = S.zone ? nearest(hits.filter(h => h.layer.id === 'zone-lines'), h => S.zone.features[+h.id].geometry.coordinates) : null;
    const poly = hits.find(h => h.layer.id === 'zone-fill');
    if (cut && S.cuts) { if (popup) popup.remove(); selectCut(+cut.properties.i); return; }
    if (line && S.zone) {
      const f = S.zone.features[+line.id];
      if (f) { if (popup) popup.remove(); toast(`Perfil de «${f.properties.name || 'línea'}»`, 2000); runProfile(f.geometry.coordinates, f.properties.name || 'Línea del archivo'); return; }
    }
    if (poly && S.zone && +poly.id !== S.sel && !S.zone.view) {
      S.sel = +poly.id; $('#zonePick').value = String(S.sel);
      if (S.cuts) closeProfile();
      refreshZoneLayers(); renderZonePanel(); analyzeSelected();
      toast(`Analizando «${S.zone.features[S.sel].properties.label}»`, 2500);
      return;
    }
    const ll = e.lngLat;
    const q = await queryPoint(ll).catch(() => null);
    $('#roText').innerHTML = readoutText(ll, q);
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ closeButton: true, maxWidth: '260px', offset: 8 }).setLngLat(ll)
      .setHTML(`<div class="pop">${q && q.z != null ? `<b>${nf(q.z)} m</b> de cota${q.slope != null ? `<br>Pendiente local ≈ ${nf(q.slope, 0)} %` : ''}` : 'Sin dato de elevación'}<br><span class="muted">${fmtLat(ll.lat)}<br>${fmtLon(ll.lng)}</span></div>`)
      .addTo(S.map);
  }

  /* ---------------- zona: archivos, selección, indicadores ---------------- */
  function zoneFC() {
    if (!S.zone) return FC();
    return FC(S.zone.features.map((f, i) => ({ type: 'Feature', id: i, properties: { sel: i === S.sel, view: !!S.zone.view, name: f.properties.name || '' }, geometry: f.geometry })));
  }
  function zoneLabels() {
    if (!S.zone) return FC();
    return FC(S.zone.features.map((f, i) => {
      if (f.geometry.type !== 'Polygon' || (i !== S.sel && S.zone.features.length > 12)) return null;
      return { type: 'Feature', properties: { img: `zone:${i}:${S.zone.stamp}` }, geometry: { type: 'Point', coordinates: labelPoint(f.geometry.coordinates) } };
    }).filter(Boolean));
  }
  function labelPoint(rings) {
    const r = rings[0]; let x = 0, y = 0;
    r.forEach(p => { x += p[0]; y += p[1]; }); x /= r.length; y /= r.length;
    if (Analysis.inRings(x, y, rings)) return [x, y];
    const b = Analysis.bboxOf(r), cy = (b[1] + b[3]) / 2; // franja horizontal media
    const xs = [];
    for (let k = 0; k < r.length - 1; k++) { const [x1, y1] = r[k], [x2, y2] = r[k + 1]; if ((y1 > cy) !== (y2 > cy)) xs.push(x1 + (cy - y1) * (x2 - x1) / (y2 - y1)); }
    xs.sort((a, b2) => a - b2);
    return xs.length >= 2 ? [(xs[0] + xs[1]) / 2, cy] : r[0];
  }
  function maskFC() {
    const f = S.zone && S.zone.features[S.sel];
    if (!f || f.geometry.type !== 'Polygon') return FC();
    const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
    return FC([{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, f.geometry.coordinates[0].slice().reverse()] } }]);
  }

  async function loadFile(file) {
    try {
      const fc = await GeoParse.parseFile(file);
      if (!fc.features.length) throw new Error('el archivo no tiene puntos, líneas ni polígonos');
      setZone(file.name.replace(/\.[^.]+$/, ''), fc.features, file.name);
    } catch (e) { toast(`No se pudo leer ${file.name}: ${e.message}`, 6000); }
  }
  function setZone(name, features, fileName, view) {
    // cierra los anillos y quita duplicados consecutivos
    features = features.map(f => {
      if (f.geometry.type !== 'Polygon') return f;
      const rings = f.geometry.coordinates.map(r => { const c = r.filter((p, k) => !k || p[0] !== r[k - 1][0] || p[1] !== r[k - 1][1]); if (c.length && (c[0][0] !== c[c.length - 1][0] || c[0][1] !== c[c.length - 1][1])) c.push(c[0]); return c; }).filter(r => r.length >= 4);
      return rings.length ? { ...f, geometry: { type: 'Polygon', coordinates: rings } } : null;
    }).filter(Boolean);
    if (S.profile || !$('#dock').hidden) closeProfile();
    S.zone = { name, file: fileName || '', features, view: !!view, stamp: Date.now().toString(36) };
    features.forEach((f, i) => {
      f.properties = f.properties || {};
      if (f.geometry.type === 'Polygon') {
        f.properties._area = Analysis.polygonArea(f.geometry.coordinates);
        f.properties.label = `${f.properties.name || (view ? 'Vista analizada' : 'Polígono ' + (i + 1))} · ${fmtHa(f.properties._area)}`;
      }
    });
    const polys = features.map((f, i) => [f, i]).filter(([f]) => f.geometry.type === 'Polygon');
    S.sel = polys.length ? polys.sort((a, b) => b[0].properties._area - a[0].properties._area)[0][1] : -1;
    $('#welcome').hidden = true;
    renderZonePanel();
    refreshZoneLayers();
    updateCaption();
    try { fitZone(); } catch (e) { console.error(e); }
    analyzeSelected();
    if (TOUCH) document.body.classList.add('sheet-open');
  }
  function renderZonePanel() {
    const z = S.zone; $('#zoneBox').hidden = !z;
    if (!z) return;
    $('#zoneName').textContent = z.view ? 'Vista analizada' : z.name;
    const nP = z.features.filter(f => f.geometry.type === 'Polygon').length, nL = z.features.filter(f => f.geometry.type === 'LineString').length;
    $('#zoneFile').textContent = z.view ? `Rectángulo visible de máx. ${MAX_VIEW_KM} km de lado` : `${z.file} · ${nP} polígono(s) · ${nL} línea(s)`;
    const pick = $('#zonePick');
    $('#zonePickRow').hidden = nP < 2;
    pick.innerHTML = z.features.map((f, i) => f.geometry.type === 'Polygon' ? `<option value="${i}"${i === S.sel ? ' selected' : ''}>${esc(f.properties.label)}</option>` : '').join('');
    const hints = [];
    if (nL) hints.push(`${TOUCH ? 'Toca' : 'Haz clic en'} una línea del mapa para ver su perfil.`);
    if (nP > 1 && !z.view) hints.push(`${TOUCH ? 'Toca' : 'Haz clic en'} un polígono para analizarlo.`);
    $('#zoneHint').textContent = S.map ? hints.join(' ') : '';
    // sin vista 3D no hay dónde tocar las líneas: solo entonces se listan
    const lines = S.map ? [] : z.features.map((f, i) => [f, i]).filter(([f]) => f.geometry.type === 'LineString');
    $('#lineList').hidden = !lines.length;
    $('#lineList').innerHTML = lines.map(([f, i]) => `<div class="lrow"><span>${esc(f.properties.name || 'Línea ' + (i + 1))}</span><button class="btn sm" data-line="${i}"><svg class="i"><use href="#i-profile"/></svg>Perfil</button></div>`).join('');
    $$('#lineList [data-line]').forEach(b => b.onclick = () => runProfile(z.features[+b.dataset.line].geometry.coordinates, z.features[+b.dataset.line].properties.name));
    $('#cutBox').hidden = !(S.sel >= 0);
  }
  function refreshZoneLayers() { setData('zone', zoneFC()); setData('zonelbl', zoneLabels()); setData('mask', maskFC()); }
  function zoneBBox() {
    const all = []; S.zone.features.forEach(f => { const g = f.geometry; if (g.type === 'Point') all.push(g.coordinates); else if (g.type === 'LineString') all.push(...g.coordinates); else g.coordinates.forEach(r => all.push(...r)); });
    return Analysis.bboxOf(all);
  }
  function fitZone() {
    if (!S.map) return;
    if (!S.zone) { S.map.fitBounds(COLOMBIA, { padding: 30, pitch: 0, bearing: 0, freezeElevation: true }); return; }
    const b = zoneBBox(), small = innerWidth <= 860;
    S.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], {
      padding: small ? { top: 70, bottom: 200, left: 30, right: 60 } : { top: 80, bottom: S.profile ? 300 : 80, left: 60, right: 90 },
      pitch: 58, bearing: -18, maxZoom: 16, duration: 1600, freezeElevation: true
    });
  }

  function setKPI(k, html, na) {
    const el = $(`[data-k="${k}"]`); el.innerHTML = html; el.classList.toggle('na', !!na);
  }
  function resetKPIs(msg) {
    ['area', 'zr', 'slopeMean', 'relief', 'slopeMax', 'res', 'pLt5', 'p5to12', 'pGt12'].forEach(k => setKPI(k, '—'));
    $$('#distBar i').forEach(i => { i.style.width = '0'; });
    $('#indNote').textContent = msg || ''; $('#indState').textContent = '';
  }
  async function analyzeSelected() {
    const f = S.zone && S.zone.features[S.sel];
    resetKPIs(f ? '' : (S.zone ? 'El archivo no tiene polígonos: puedes calcular perfiles sobre sus líneas.' : ''));
    if (f) setKPI('area', fmtHa(f.properties._area));
    if (!f) return;
    if (!S.dem) { $('#indNote').textContent = 'Sin modelo de elevación: solo se muestra el área del polígono.'; return; }
    $('#indState').textContent = 'calculando…';
    const ticket = S.stamp = Math.random();
    try {
      const r = await DEM.analyze(f.geometry.coordinates, QUALITY[S.quality].maxCells);
      if (ticket !== S.stamp) return;
      renderStats(r, f);
    } catch (e) {
      if (ticket !== S.stamp) return;
      $('#indState').textContent = '';
      $('#indNote').textContent = `No se pudieron calcular los indicadores: ${e.message}`;
      ['zr', 'slopeMean', 'relief', 'slopeMax', 'pLt5', 'p5to12', 'pGt12'].forEach(k => setKPI(k, 'No disponible', true));
    }
    await updateArea();
  }
  function renderStats(r, f) {
    const s = r.stats, NA = 'No disponible';
    S.stats = s;
    $('#indState').textContent = '';
    setKPI('area', fmtHa(s.area));
    setKPI('zr', s.zMin != null ? `${nf(s.zMin, 0)} – ${nf(s.zMax, 0)} <small>m</small>` : NA, s.zMin == null);
    $('[data-k="zr"]').classList.toggle('long', s.zMin != null && `${nf(s.zMin, 0)}${nf(s.zMax, 0)}`.length > 8);
    setKPI('relief', s.relief != null ? `${nf(s.relief)} <small>m</small>` : NA, s.relief == null);
    setKPI('slopeMean', s.slopeMean != null ? `${nf(s.slopeMean)} <small>%</small>` : NA, s.slopeMean == null);
    setKPI('slopeMax', s.slopeMax != null ? `${nf(s.slopeMax)} <small>%</small>` : NA, s.slopeMax == null);
    setKPI('res', `${nf(r.resM, 0)} <small>m${r.native ? '' : ' (reducida)'}</small>`);
    const pc = [s.pLt5, s.p5to12, s.pGt12];
    ['pLt5', 'p5to12', 'pGt12'].forEach((k, i) => setKPI(k, pc[i] != null ? `${nf(pc[i])} %` : '—'));
    $$('#distBar i').forEach((el, i) => { el.style.width = pc[i] != null ? pc[i] + '%' : '0'; });
    const cells = Math.round(s.cells);
    $('#indNote').textContent = s.reason ? s.reason + '.' :
      `Calculado con ${cells.toLocaleString('es-CO')} celdas de ${nf(r.resM, 0)} m de ${DEM.info.short}${r.native ? '' : ' (resolución reducida por el tamaño del área)'}. ` +
      `Pendientes por el método de Horn; porcentajes ponderados por la superficie de cada celda dentro del polígono. ` +
      `Las cotas incluyen vegetación y construcciones (modelo de superficie).`;
  }

  /* ---------------- área de curvas y escala de cotas ---------------- */
  function areaBBox() {
    if (S.zone && !S.zone.view) {
      const f = S.zone.features[S.sel], b = f ? Analysis.bboxOf(f.geometry.coordinates[0]) : zoneBBox();
      const mx = Math.max((b[2] - b[0]) * 0.35, 600 / Analysis.mPerDegLon(b[1])), my = Math.max((b[3] - b[1]) * 0.35, 600 / Analysis.mPerDegLat(b[1]));
      return clampBBox([b[0] - mx, b[1] - my, b[2] + mx, b[3] + my]);
    }
    if (S.zone && S.zone.view) return zoneBBox();
    return viewBBox();
  }
  function clampBBox(b) {
    const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
    const hx = Math.min((b[2] - b[0]) / 2, MAX_VIEW_KM * 500 / Analysis.mPerDegLon(cy)), hy = Math.min((b[3] - b[1]) / 2, MAX_VIEW_KM * 500 / Analysis.mPerDegLat(cy));
    return [cx - hx, cy - hy, cx + hx, cy + hy];
  }
  function viewBBox() {
    if (!S.map) return null;
    const c = S.map.getCanvas(), pts = [[0, c.clientHeight * 0.25], [c.clientWidth, c.clientHeight * 0.25], [0, c.clientHeight], [c.clientWidth, c.clientHeight]].map(p => S.map.unproject(p));
    return clampBBox(Analysis.bboxOf(pts.map(p => [p.lng, p.lat])));
  }
  async function updateArea() {
    if (!S.dem) return;
    const needCt = $('#lyContour').checked, needHy = S.base === 'hypso';
    if (!needCt && !needHy) return;
    if (!S.zone && (!S.map || S.map.getZoom() < 11)) { $('#ctNote').textContent = 'Acércate a una zona (o carga un archivo) para generar curvas y la escala de cotas.'; return; }
    const bbox = areaBBox(); if (!bbox) return;
    $('#ctNote').textContent = 'Generando curvas de nivel…';
    try {
      const r = await DEM.contours(bbox, S.ctInterval, 5);
      r.geojson.features.forEach(f => { f.properties.label = `${nf(f.properties.z, 0)} m`; });
      S.contours = r.geojson; setData('ct', S.contours);
      S.area = { bbox, zMin: r.zMin, zMax: r.zMax, interval: r.interval };
      const adj = r.asked && r.asked !== r.interval ? ` (se ajustó desde ${nf(r.asked, 0)} m: con ese intervalo habría más de 300 curvas en la zona)` : '';
      $('#ctNote').textContent = `Curvas cada ${nf(r.interval, 0)} m${adj}, índice cada ${nf(r.interval * 5, 0)} m, generadas desde celdas de ${nf(r.resM, 0)} m. ` +
        (r.interval < 5 ? 'Las curvas de 1–2 m son una interpolación del modelo de 30 m: muestran la forma general del terreno, pero no detectan desniveles menores a una celda. Úsalas para visualizar, no para diseño ni cálculo de volúmenes.' : '');
      setHypso(r.zMin, r.zMax);
    } catch (e) { $('#ctNote').textContent = 'No se pudieron generar las curvas: ' + e.message; }
  }
  function setHypso(lo, hi) {
    if (!isFinite(lo) || !isFinite(hi)) return;
    S.hypso = { min: Math.floor(lo), max: Math.ceil(Math.max(hi, lo + 5)) };
    const src = S.map && S.map.getSource('hypso'); if (src && src.setTiles) src.setTiles([hypsoURL()]);
    renderLegend();
  }
  function renderLegend() {
    const L = $('#legend');
    const note = '<div style="margin-top:6px">Con sombreado del relieve incorporado. Se dibuja suavizado; el detalle real es el del modelo (≈ 30 m).</div>';
    if (S.base === 'slope') L.innerHTML = `<div class="classes">${SLOPE_LEGEND.map(([t, c]) => `<span><i style="--c:${c}"></i>${t}</span>`).join('')}</div>${note}`;
    else if (S.base === 'hypso') L.innerHTML = `<div class="ramp" style="background:${HYPSO_CSS}"></div><div class="ends"><span>${nf(S.hypso.min, 0)} m</span><span>${nf(S.hypso.max, 0)} m</span></div>${note}`;
    else if (S.base === 'sat') L.innerHTML = 'Imagen Esri World Imagery. La fecha de la imagen varía según la zona.';
    else L.innerHTML = 'Iluminación desde varias direcciones (principal: noroeste), calculada con el modelo de elevación. Se dibuja suavizado; el detalle real es de ≈ 30 m.';
  }

  /* ---------------- perfil de elevación ---------------- */
  function drawFC() {
    if (!S.draw) return FC();
    const p = S.draw.pts;
    return FC([...(p.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p } }] : []), ...p.map(c => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } }))]);
  }
  function profileFC() {
    if (!S.profile || S.profile.cut) return FC();
    const c = S.profile.coords;
    return FC([
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } },
      { type: 'Feature', properties: { t: 'A' }, geometry: { type: 'Point', coordinates: c[0] } },
      { type: 'Feature', properties: { t: 'B' }, geometry: { type: 'Point', coordinates: c[c.length - 1] } }
    ]);
  }
  function startDraw() {
    if (!S.dem) { toast('El perfil necesita el modelo de elevación, que no está disponible.'); return; }
    if (!S.map) { toast('Para dibujar un perfil se necesita la vista 3D. Puedes calcular perfiles de las líneas del archivo.', 5500); return; }
    S.draw = { pts: [] };
    S.map.doubleClickZoom.disable();
    $('#drawBar').hidden = false; $('#btnProfile').classList.add('on');
    $('#welcome').hidden = true;
    S.map.getCanvas().style.cursor = 'crosshair';
    document.body.classList.remove('sheet-open');
    updateDrawUI();
  }
  function endDraw() {
    S.draw = null; setData('draw', drawFC());
    $('#drawBar').hidden = true; $('#btnProfile').classList.remove('on');
    S.map.getCanvas().style.cursor = '';
    setTimeout(() => S.map && S.map.doubleClickZoom.enable(), 300);
  }
  function addDrawPoint(ll) {
    const p = S.draw.pts, c = [ll.lng, ll.lat];
    if (p.length && Math.abs(p[p.length - 1][0] - c[0]) < 1e-7 && Math.abs(p[p.length - 1][1] - c[1]) < 1e-7) return;
    p.push(c); setData('draw', drawFC()); updateDrawUI();
  }
  function updateDrawUI() {
    const n = S.draw ? S.draw.pts.length : 0;
    $('#drawUndo').disabled = !n; $('#drawDone').disabled = n < 2;
    $('#drawHint').textContent = n < 2 ? (TOUCH ? 'Toca el terreno para marcar el inicio y los siguientes puntos del perfil.' : 'Haz clic en el terreno para marcar los puntos del perfil.')
      : `${n} puntos · ${ProfileChart.fmtD(lineLength(S.draw.pts))}. ${TOUCH ? 'Toca «Terminar» para calcular.' : 'Doble clic o «Terminar» para calcular.'}`;
  }
  const lineLength = c => c.reduce((s, p, k) => k ? s + Analysis.haversine(c[k - 1][0], c[k - 1][1], p[0], p[1]) : 0, 0);
  function finishDraw() {
    if (!S.draw || S.draw.pts.length < 2) return;
    const pts = S.draw.pts.slice(); endDraw(); runProfile(pts);
  }
  const CSV_HEAD = (d) => [`# Fuente;${DEM.info.name} (${DEM.info.model}), ≈ ${d.resM} m`, '# Valores orientativos: no sustituyen un levantamiento topográfico.'];
  const sgn = (v, d = 1) => `${v >= 0 ? '+' : '−'}${nf(Math.abs(v), d)}`;
  /* Perfil de una línea (dibujada, de un archivo o de un corte) */
  async function runProfile(coords, name) {
    const L = lineLength(coords);
    if (L > 100000) { toast('El perfil supera 100 km: divídelo en tramos más cortos.', 5000); return; }
    if (L < 60) { toast('El perfil es muy corto para un modelo de 30 m (mínimo ≈ 60 m).', 5000); return; }
    clearCuts();
    openDock('Perfil de elevación');
    try {
      const data = await DEM.profile(coords);
      S.profile = { coords, data, name: name || '', ends: ['A', 'B'] };
      setData('pf', profileFC());
      showProfile();
    } catch (e) { $('#pfSub').textContent = 'No se pudo calcular el perfil: ' + e.message; }
  }
  function openDock(title) {
    $('#dock').hidden = false; document.body.classList.add('has-dock');
    document.body.classList.remove('sheet-open'); // en el celular, deja ver la gráfica
    $('#pfTitle').textContent = title;
    $('#pfSub').textContent = 'Consultando elevaciones…'; $('#pfStats').innerHTML = ''; ProfileChart.clear();
    $('#pfTable').hidden = true; $('#pfChartWrap').hidden = false;
  }
  function showProfile() {
    const { data, name, ends } = S.profile, s = data.stats, [A, B] = ends;
    $('#pfSub').textContent = `${name ? name + ' · ' : ''}${data.d.length.toLocaleString('es-CO')} muestras · ${DEM.info.short} ${nf(data.resM, 0)} m`;
    const box = (v, t) => `<div><b>${v}</b><span>${t}</span></div>`;
    $('#pfStats').innerHTML = [
      box(ProfileChart.fmtD(s.length), 'Distancia horizontal'),
      box(`${nf(s.zMin)} m`, 'Cota mínima'), box(`${nf(s.zMax)} m`, 'Cota máxima'),
      box(`${sgn(s.dzEnds)} m`, `Desnivel ${A} → ${B}`),
      box(`${nf(s.up, 0)} m`, 'Ascenso acumulado*'), box(`${nf(s.down, 0)} m`, 'Descenso acumulado*'),
      box(`${sgn(s.grade)} %`, `Pendiente media ${A} → ${B}`)
    ].join('');
    $('#pfStats').title = '* Estimado sobre el modelo de 30 m: no capta irregularidades menores a una celda.';
    $('#pfTable').hidden = true; $('#pfChartWrap').hidden = false;
    requestAnimationFrame(() => ProfileChart.render(data, { onHover: k => hoverProfile(k), ends }));
  }

  /* ---------------- cortes horizontales y verticales a través del predio ---------------- */
  // tramo de una recta (horizontal o vertical) entre el primer y el último cruce con el polígono
  function crossSpan(rings, horiz, c) {
    const xs = [];
    for (const r of rings) for (let k = 0; k < r.length - 1; k++) {
      const [x1, y1] = r[k], [x2, y2] = r[k + 1];
      if (horiz) { if ((y1 > c) !== (y2 > c)) xs.push(x1 + (c - y1) * (x2 - x1) / (y2 - y1)); }
      else if ((x1 > c) !== (x2 > c)) xs.push(y1 + (c - x1) * (y2 - y1) / (x2 - x1));
    }
    if (xs.length < 2) return null;
    return [Math.min(...xs), Math.max(...xs)];
  }
  async function runCuts() {
    const f = S.zone && S.zone.features[S.sel];
    if (!f || f.geometry.type !== 'Polygon') { toast('Selecciona un polígono para trazar sus cortes.'); return; }
    if (!S.dem) { toast('Los cortes necesitan el modelo de elevación, que no está disponible.'); return; }
    const n = +$('#cutN').value, rings = f.geometry.coordinates, b = Analysis.bboxOf(rings[0]);
    const cuts = [];
    for (let k = 1; k <= n; k++) { // horizontales (oeste → este), de norte a sur
      const lat = b[3] - (b[3] - b[1]) * k / (n + 1), sp = crossSpan(rings, true, lat);
      if (sp) cuts.push({ id: `H${k}`, dir: 'h', coords: [[sp[0], lat], [sp[1], lat]] });
    }
    for (let k = 1; k <= n; k++) { // verticales (norte → sur), de oeste a este
      const lon = b[0] + (b[2] - b[0]) * k / (n + 1), sp = crossSpan(rings, false, lon);
      if (sp) cuts.push({ id: `V${k}`, dir: 'v', coords: [[lon, sp[1]], [lon, sp[0]]] });
    }
    const ok = cuts.filter(c => lineLength(c.coords) >= 60);
    if (!ok.length) { toast('El predio es muy pequeño para trazar cortes con un modelo de 30 m.', 5000); return; }
    clearCuts(); closeProfileOnly();
    openDock('Cortes del predio');
    $('#btnCuts').disabled = true;
    try {
      for (let i = 0; i < ok.length; i++) {
        $('#pfSub').textContent = `Calculando corte ${i + 1} de ${ok.length}…`;
        ok[i].data = await DEM.profile(ok[i].coords);
      }
      S.cuts = { list: ok, sel: 0, poly: S.sel };
      if (S.map) { // acerca la cámara al predio, dejando espacio para la gráfica
        const small = innerWidth <= 860;
        S.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: small ? { top: 70, bottom: 480, left: 30, right: 60 } : { top: 80, bottom: 330, left: 80, right: 100 }, pitch: 50, bearing: -12, maxZoom: 17, duration: 1200, freezeElevation: true });
      }
      setData('cuts', cutsFC());
      renderCutTabs(); selectCut(0);
      $('#lyProfile').checked = true; ['pf-case', 'pf-line', 'pf-ab', 'cut-case', 'cut-line', 'cut-lbl'].forEach(id => setVis(id, true));
    } catch (e) { $('#pfSub').textContent = 'No se pudieron calcular los cortes: ' + e.message; }
    $('#btnCuts').disabled = false;
  }
  function cutsFC() {
    if (!S.cuts) return FC();
    const out = [];
    S.cuts.list.forEach((c, i) => {
      out.push({ type: 'Feature', id: i, properties: { i, sel: i === S.cuts.sel }, geometry: { type: 'LineString', coordinates: c.coords } });
      out.push({ type: 'Feature', properties: { t: c.id, sel: i === S.cuts.sel }, geometry: { type: 'Point', coordinates: c.coords[0] } });
      out.push({ type: 'Feature', properties: { t: c.id + "'", sel: i === S.cuts.sel }, geometry: { type: 'Point', coordinates: c.coords[1] } });
    });
    return FC(out);
  }
  function renderCutTabs() {
    const t = $('#pfTabs'); t.hidden = !S.cuts;
    if (!S.cuts) { t.innerHTML = ''; return; }
    t.innerHTML = S.cuts.list.map((c, i) => `<button data-cut="${i}" class="${i === S.cuts.sel ? 'on' : ''}">${c.id}</button>`).join('') + `<button data-cut="sum" class="${S.cuts.sel === 'sum' ? 'on' : ''}">Resumen</button>`;
    $$('#pfTabs button').forEach(b => b.onclick = () => selectCut(b.dataset.cut === 'sum' ? 'sum' : +b.dataset.cut));
  }
  function selectCut(i) {
    if (!S.cuts) return;
    S.cuts.sel = i; renderCutTabs(); setData('cuts', cutsFC()); hoverProfile(null);
    if (i === 'sum') { S.profile = null; showCutSummary(); return; }
    const c = S.cuts.list[i];
    S.profile = { coords: c.coords, data: c.data, name: `Corte ${c.id} (${c.dir === 'h' ? 'oeste → este' : 'norte → sur'})`, ends: [c.id, c.id + "'"], cut: true };
    showProfile();
  }
  function showCutSummary() {
    const L = S.cuts.list;
    $('#pfSub').textContent = `${L.length} cortes · ${DEM.info.short} ${nf(L[0].data.resM, 0)} m`;
    $('#pfStats').innerHTML = ''; ProfileChart.clear(); $('#pfChartWrap').hidden = true;
    const row = c => { const s = c.data.stats; return `<tr><th>${c.id} → ${c.id}'</th><td>${ProfileChart.fmtD(s.length)}</td><td>${nf(s.zMin, 0)} – ${nf(s.zMax, 0)} m</td><td>${sgn(s.dzEnds)} m</td><td>${sgn(s.grade)} %</td><td>${nf(s.gradeMaxLocal, 0)} %</td><td>${nf(s.up, 0)} / ${nf(s.down, 0)} m</td></tr>`; };
    $('#pfTable').innerHTML = `<table><thead><tr><th>Corte</th><th>Longitud</th><th>Cotas</th><th>Desnivel</th><th>Pend. media</th><th>Pend. máx. local</th><th>Ascenso / descenso*</th></tr></thead><tbody>${L.map(row).join('')}</tbody></table>
      <p class="note">Horizontales de oeste a este (H), verticales de norte a sur (V). Pendiente máxima local medida sobre tramos de al menos 30 m. * Estimados sobre el modelo de 30 m.</p>`;
    $('#pfTable').hidden = false;
  }
  function clearCuts() {
    if (!S.cuts) return;
    S.cuts = null; setData('cuts', cutsFC()); renderCutTabs();
  }

  function hoverProfile(k) {
    S.hoverIdx = k;
    const d = S.profile && S.profile.data;
    setData('pfhover', k == null || !d ? FC() : FC([{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [d.lon[k], d.lat[k]] } }]));
  }
  function hoverProfileFromMap(e) {
    const d = S.profile && S.profile.data; if (!d || $('#dock').hidden) return;
    const step = Math.max(1, Math.floor(d.d.length / 500));
    let best = null, bd = 18 * 18;
    for (let k = 0; k < d.d.length; k += step) {
      const p = S.map.project([d.lon[k], d.lat[k]]), dd = (p.x - e.point.x) ** 2 + (p.y - e.point.y) ** 2;
      if (dd < bd) { bd = dd; best = k; }
    }
    ProfileChart.highlight(best); hoverProfile(best);
  }
  function closeProfileOnly() { S.profile = null; setData('pf', profileFC()); hoverProfile(null); }
  function closeProfile() {
    closeProfileOnly(); clearCuts();
    $('#dock').hidden = true; document.body.classList.remove('has-dock'); ProfileChart.clear();
  }
  function exportCSV() {
    const t = new Date(), p2 = n => String(n).padStart(2, '0');
    const base = (S.zone && !S.zone.view ? S.zone.name : 'terreno').normalize('NFD').replace(/[^\w]+/g, '_').slice(0, 30);
    let rows, fname;
    if (S.cuts) { // todos los cortes en un solo archivo
      rows = ['corte;distancia_m;elevacion_m;latitud;longitud'];
      S.cuts.list.forEach(c => { const d = c.data; for (let k = 0; k < d.d.length; k++) rows.push([c.id, d.d[k].toFixed(1), d.z[k].toFixed(2), d.lat[k].toFixed(7), d.lon[k].toFixed(7)].join(';')); });
      rows.push('', '# Resumen;longitud_m;cota_min_m;cota_max_m;desnivel_extremos_m;pendiente_media_%;pendiente_max_local_%;ascenso_m;descenso_m');
      S.cuts.list.forEach(c => { const s = c.data.stats; rows.push([`# ${c.id}`, s.length.toFixed(1), s.zMin.toFixed(2), s.zMax.toFixed(2), s.dzEnds.toFixed(2), s.grade.toFixed(2), s.gradeMaxLocal.toFixed(1), s.up.toFixed(1), s.down.toFixed(1)].join(';')); });
      rows.push(...CSV_HEAD(S.cuts.list[0].data));
      fname = `cortes_${base}`;
    } else {
      const p = S.profile; if (!p) return;
      const d = p.data, s = d.stats; rows = ['distancia_m;elevacion_m;latitud;longitud'];
      for (let k = 0; k < d.d.length; k++) rows.push([d.d[k].toFixed(1), d.z[k].toFixed(2), d.lat[k].toFixed(7), d.lon[k].toFixed(7)].join(';'));
      rows.push('', `# Longitud_m;${s.length.toFixed(1)}`, `# Desnivel_extremos_m;${s.dzEnds.toFixed(2)}`, `# Ascenso_acumulado_m;${s.up.toFixed(1)}`, `# Descenso_acumulado_m;${s.down.toFixed(1)}`, `# Pendiente_media_%;${s.grade.toFixed(2)}`, ...CSV_HEAD(d));
      fname = `perfil_${base}`;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv' }));
    a.download = `${fname}_${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  /* ---------------- integración con JMaps (mismo dispositivo y mismo dominio) ---------------- */
  async function detectJMaps() {
    try {
      if (!indexedDB.databases) return;
      const dbs = await indexedDB.databases();
      $('#btnJmaps').hidden = !dbs.some(d => d.name === 'campo-app');
    } catch (e) { }
  }
  function idbAll(db, store) { return new Promise((res, rej) => { if (!db.objectStoreNames.contains(store)) return res([]); const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function importJMaps() {
    try {
      const db = await new Promise((res, rej) => { const r = indexedDB.open('campo-app'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      const meta = await idbAll(db, 'meta'), layers = await idbAll(db, 'layers'), tracks = await idbAll(db, 'tracks');
      db.close();
      const act = (meta.find(m => m.k === 'activeProject') || {}).v, proj = meta.find(m => m.k === 'proj:' + act);
      const mine = r => !act || r.proj === act;
      const feats = [];
      layers.filter(mine).forEach(l => l.features.forEach(f => feats.push({ type: 'Feature', properties: { name: (f.properties && f.properties.name) || l.name }, geometry: f.geometry })));
      tracks.filter(mine).forEach(t => (t.segs || []).filter(s => s.length > 1).forEach(s => feats.push({ type: 'Feature', properties: { name: t.name }, geometry: { type: 'LineString', coordinates: s.map(p => [p[0], p[1]]) } })));
      if (!feats.length) { toast('El proyecto abierto en JMaps no tiene capas ni recorridos.'); return; }
      setZone(proj ? proj.name : 'Proyecto JMaps', feats, 'Capas de JMaps');
    } catch (e) { toast('No se pudieron leer las capas de JMaps: ' + e.message, 5000); }
  }

  /* ---------------- información de precisión ---------------- */
  function limitsShort() {
    if (!S.dem) return 'Sin modelo de elevación disponible.';
    const i = DEM.info;
    return `${i.name}: modelo de superficie (incluye vegetación y construcciones) con celdas de ≈ ${i.resM} m. Resultados orientativos para prefactibilidad; no sustituyen un levantamiento topográfico de ingeniería.`;
  }
  function openInfo() {
    const i = DEM.info;
    $('#infoBody').innerHTML = `
      ${i ? `<dl>
        <dt>Fuente</dt><dd><a href="${i.url}" target="_blank" rel="noopener" style="color:var(--lime)">${esc(i.name)}</a></dd>
        <dt>Resolución</dt><dd>≈ ${i.resM} m (1 segundo de arco)</dd>
        <dt>Tipo de modelo</dt><dd>${esc(i.model)}</dd>
        <dt>Imagen base</dt><dd>Esri World Imagery (fecha variable según la zona)</dd>
      </dl><p>${esc(i.detail)}</p>` : '<p>No hay un modelo de elevación conectado en este momento.</p>'}
      ${S.dem === 'terrarium' && S.srcPref === 'cop30' ? `<div class="warnbox" style="margin-top:4px"><b>Se está usando el respaldo.</b> ${S.proxy ? 'El intermediario de Copernicus configurado no respondió.' : 'El servidor de Copernicus en AWS no permite la lectura directa desde páginas web.'} Los valores provienen de SRTM (NASA, año 2000), también con celdas de ≈ 30 m. Para usar Copernicus se necesita un intermediario: ver <code>proxy/LEEME-proxy.md</code>.</div>` : ''}
      <h4>Qué significa para el análisis</h4>
      <ul>
        <li><b>Modelo de superficie:</b> en bosques, cultivos altos y zonas construidas la cota corresponde a copas y techos, no al suelo. El relieve real puede estar varios metros por debajo.</li>
        <li><b>Celdas de 30 m:</b> no aparecen taludes, zanjas, vías angostas, terrazas ni cambios de pendiente menores a una celda. Las pendientes salen suavizadas: la pendiente máxima real suele ser mayor.</li>
        <li><b>Curvas de nivel:</b> con este modelo, intervalos menores a 5 m no son representativos; el visor no los ofrece.</li>
        <li><b>Ascenso y descenso acumulados</b> del perfil son estimaciones sobre el modelo y dependen de su ruido.</li>
        <li><b>Polígonos pequeños</b> (menos de 9 celdas, ≈ 0,8 ha) no tienen indicadores de pendiente confiables; el visor los marca como no disponibles.</li>
        <li><b>Exageración vertical:</b> solo cambia la vista 3D; los números usan siempre las cotas reales.</li>
      </ul>
      <div class="warnbox"><b>Advertencia.</b> Los análisis realizados con modelos satelitales de resolución aproximada de 30 metros son orientativos y sirven para prefactibilidad y comparación de alternativas. No sustituyen levantamientos topográficos de ingeniería (estación total, GNSS, LiDAR o fotogrametría con dron con control en campo).</div>
      ${i ? `<p class="muted" style="font-size:12px;margin-top:14px">${esc(i.attribution)}.</p>` : ''}`;
    $('#infoModal').hidden = false;
  }

  /* ---------------- eventos ---------------- */
  function bind() {
    const fileIn = $('#fileIn');
    if (IS_IOS) fileIn.removeAttribute('accept'); // iPhone muestra KML/KMZ en gris si se filtra por tipo
    fileIn.onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadFile(f); };
    $('#btnSample').onclick = async () => {
      setZone('Zona de ejemplo', GeoParseFC(SAMPLE), 'zona_ejemplo.geojson');
    };
    $('#btnProfile').onclick = () => S.draw ? endDraw() : startDraw();
    $('#drawUndo').onclick = () => { S.draw.pts.pop(); setData('draw', drawFC()); updateDrawUI(); };
    $('#drawCancel').onclick = endDraw;
    $('#drawDone').onclick = finishDraw;
    $('#pfClose').onclick = closeProfile;
    $('#pfNew').onclick = () => { closeProfile(); startDraw(); };
    $('#pfCsv').onclick = exportCSV;
    $('#btnView').onclick = () => {
      if (!S.map) { toast('La vista 3D no está disponible en este equipo: carga un archivo para analizar su zona.', 5000); return; }
      if (S.map.getZoom() < 11) { toast('Acércate más a la zona que quieres analizar (máximo 12 km de lado).'); return; }
      const b = viewBBox();
      setZone('Vista analizada', [{ type: 'Feature', properties: { name: 'Vista analizada' }, geometry: { type: 'Polygon', coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] } }], '', true);
    };
    $('#btnJmaps').onclick = importJMaps;
    $('#zonePick').onchange = e => { S.sel = +e.target.value; if (S.cuts) closeProfile(); refreshZoneLayers(); analyzeSelected(); };
    $('#btnCuts').onclick = runCuts;
    $$('#baseRadios input').forEach(r => r.onchange = () => {
      S.base = r.value;
      setVis('sat', S.base === 'sat'); setVis('slope', S.base === 'slope'); setVis('hypso', S.base === 'hypso');
      setVis('shade', S.base === 'shade'); setVis('shadeov', S.base === 'sat' && $('#lyShade').checked);
      renderLegend();
      if (S.base === 'hypso') updateArea();
    });
    $('#lyPoly').onchange = e => ['zone-fill', 'zone-line', 'zone-lines', 'zone-pts', 'zone-lbl'].forEach(id => setVis(id, e.target.checked));
    $('#lyContour').onchange = e => { const on = e.target.checked; setVis('ct', on); setVis('ct-idx', on && $('#lyIndex').checked); setVis('ct-lbl', on && $('#lyIndex').checked); if (on) updateArea(); else $('#ctNote').textContent = ''; };
    $('#lyIndex').onchange = e => { const on = e.target.checked && $('#lyContour').checked; setVis('ct-idx', on); setVis('ct-lbl', on); };
    $('#ctInterval').onchange = e => { S.ctInterval = +e.target.value; if (!$('#lyContour').checked) { $('#lyContour').checked = true; $('#lyContour').onchange({ target: $('#lyContour') }); } else updateArea(); };
    $('#lyProfile').onchange = e => ['pf-case', 'pf-line', 'pf-ab', 'cut-case', 'cut-line', 'cut-lbl'].forEach(id => setVis(id, e.target.checked));
    $('#lyShade').onchange = e => setVis('shadeov', S.base === 'sat' && e.target.checked);
    $('#lyMask').onchange = e => setVis('mask', e.target.checked);
    $('#exag').value = S.exag; $('#exVal').textContent = `${nf(S.exag)}×`;
    $('#exag').oninput = e => {
      S.exag = +e.target.value; $('#exVal').textContent = `${nf(S.exag)}×`;
      if (S.map && S.map.getTerrain()) S.map.setTerrain({ source: 'dem', exaggeration: S.exag });
      savePrefs();
    };
    $$('#quality button').forEach(b => {
      b.classList.toggle('on', b.dataset.q === S.quality);
      b.onclick = () => {
        if (S.quality === b.dataset.q) return;
        S.quality = b.dataset.q; savePrefs();
        $$('#quality button').forEach(x => x.classList.toggle('on', x === b));
        if (S.map) S.map.setPixelRatio(QUALITY[S.quality].pixelRatio);
        DEM.config({ cacheMB: QUALITY[S.quality].cacheMB });
        rebuild();
        toast(`Calidad gráfica: ${QUALITY[S.quality].label}`);
      };
    });
    $('#srcPick').value = S.srcPref;
    $('#srcPick').onchange = async e => { S.srcPref = e.target.value; savePrefs(); await initDEM(); if (S.zone) analyzeSelected(); };
    $('#srcRetry').onclick = async () => { await initDEM(); if (S.zone) analyzeSelected(); };
    $('#btnInfo').onclick = openInfo; $('#btnInfo2').onclick = openInfo;
    $$('[data-close]').forEach(b => b.onclick = () => { $('#infoModal').hidden = true; });
    $('#infoModal').onclick = e => { if (e.target.id === 'infoModal') $('#infoModal').hidden = true; };
    $('#tZoomIn').onclick = () => S.map && S.map.zoomIn({ freezeElevation: true }); $('#tZoomOut').onclick = () => S.map && S.map.zoomOut({ freezeElevation: true });
    $('#t3d').onclick = () => S.map && S.map.easeTo({ pitch: S.map.getPitch() > 5 ? 0 : 60, duration: 700, freezeElevation: true });
    $('#tFit').onclick = fitZone;
    $('#compass').onclick = () => S.map && S.map.easeTo({ bearing: 0, duration: 600, freezeElevation: true });
    $('#tLocate').onclick = () => {
      if (!navigator.geolocation) return toast('Este navegador no tiene ubicación');
      navigator.geolocation.getCurrentPosition(p => S.map && S.map.flyTo({ center: [p.coords.longitude, p.coords.latitude], zoom: 15, pitch: 55, freezeElevation: true }),
        () => toast('No se pudo obtener la ubicación'), { enableHighAccuracy: true, timeout: 15000 });
    };
    $('#sheetHandle').onclick = () => document.body.classList.toggle('sheet-open');
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { if (!$('#infoModal').hidden) $('#infoModal').hidden = true; else if (S.draw) endDraw(); }
      if (e.key === 'Enter' && S.draw) finishDraw();
    });
    // arrastrar y soltar archivos
    let dragN = 0;
    addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragN++; $('#dropHint').hidden = false; } });
    addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#dropHint').hidden = true; } });
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#dropHint').hidden = true; const f = e.dataTransfer.files[0]; if (f) loadFile(f); });
    // indicador de carga
    let netT;
    DEM.onProgress(n => {
      clearTimeout(netT);
      if (n > 0) netT = setTimeout(() => { $('#netState').hidden = !!S.draw; }, 250);
      else $('#netState').hidden = true;
    });
    renderLegend();
  }
  // GeoJSON en memoria → mismo formato que produce GeoParse (para el ejemplo y la API pública)
  function GeoParseFC(fc) {
    const out = [];
    const add = (g, p) => {
      if (!g) return;
      if (g.type === 'Polygon' || g.type === 'LineString' || g.type === 'Point') out.push({ type: 'Feature', properties: { name: p.name || p.nombre || '' }, geometry: g });
      else if (g.type === 'MultiPolygon') g.coordinates.forEach(c => add({ type: 'Polygon', coordinates: c }, p));
      else if (g.type === 'MultiLineString') g.coordinates.forEach(c => add({ type: 'LineString', coordinates: c }, p));
      else if (g.type === 'GeometryCollection') g.geometries.forEach(x => add(x, p));
    };
    (fc.type === 'FeatureCollection' ? fc.features : [fc]).forEach(f => add(f.geometry || f, f.properties || {}));
    return out;
  }

  /* API mínima para integrar con JMaps más adelante */
  window.TopoJMaps = {
    loadGeoJSON: (fc, name) => setZone(name || 'Zona', GeoParseFC(fc), name || ''),
    profile: (coords, name) => runProfile(coords, name),
    cuts: n => { if (n) $('#cutN').value = String(n); return runCuts(); },
    get state() { return { source: S.dem, stats: S.stats, profile: S.profile && S.profile.data.stats }; }
  };

  $('#roText').textContent = HINT;
  ProfileChart.mount($('#pfChart'), $('#pfTip'));
  bind();
  initMap();
  initDEM();
  detectJMaps();
  window.__topo = S;
})();
