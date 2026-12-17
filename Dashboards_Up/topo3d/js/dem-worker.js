/* JMaps M&A · Topografía 3D — worker de elevaciones.
   Todo el trabajo pesado ocurre aquí para no congelar la pantalla:
   lectura de Copernicus DEM GLO-30 (GeoTIFF COG por rangos HTTP), respaldo con AWS Terrain Tiles,
   teselas de terreno/pendientes/cotas para el mapa 3D, indicadores, curvas de nivel y perfiles. */
(function () {
'use strict';
// Funciona como worker (lo normal) o dentro de la página si el navegador bloquea los workers
// (por ejemplo al abrir index.html con doble clic). En la página, geotiff.js y analysis.js ya están cargados.
const IN_WORKER = typeof importScripts === 'function' && typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
if (IN_WORKER) importScripts('../lib/geotiff.js', 'analysis.js');
const emit = m => { if (IN_WORKER) postMessage(m); else if (self.DEMCore && self.DEMCore.onEvent) self.DEMCore.onEvent(m); };

const CFG = {
  copBase: 'https://copernicus-dem-30m.s3.amazonaws.com/',
  terrBase: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/',
  cacheMB: 64
};
const NODATA = -32767;
let SRC = null; // fuente activa
let pending = 0;
const progress = d => { pending += d; emit({ type: 'progress', pending }); };

/* ---------------- caché LRU de bloques decodificados (por bytes) ---------------- */
const cache = new Map(); let cacheBytes = 0;
function cacheGet(k) { const v = cache.get(k); if (v) { cache.delete(k); cache.set(k, v); } return v; }
function cacheSet(k, v) {
  if (cache.has(k)) return;
  cache.set(k, v); cacheBytes += v.data.byteLength;
  for (const [key, val] of cache) {
    if (cacheBytes <= CFG.cacheMB * 1048576) break;
    cache.delete(key); cacheBytes -= val.data.byteLength;
  }
}
const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p); return p;
}

class NetError extends Error { }

/* =============== Fuente 1: Copernicus DEM GLO-30 (COG en AWS Open Data, sin clave) =============== */
const pad = (n, w) => String(n).padStart(w, '0');
function copName(latS, lonW) {
  return `Copernicus_DSM_COG_10_${latS < 0 ? 'S' : 'N'}${pad(Math.abs(latS), 2)}_00_${lonW < 0 ? 'W' : 'E'}${pad(Math.abs(lonW), 3)}_00_DEM`;
}
const files = new Map(); // "lat,lon" -> {missing} | {tiff, levels}
async function openFile(latS, lonW) {
  const k = latS + ',' + lonW;
  if (files.has(k)) return files.get(k);
  return once('f' + k, async () => {
    const name = copName(latS, lonW), url = `${CFG.copBase}${name}/${name}.tif`;
    let r;
    try { r = await fetch(url, { headers: { Range: 'bytes=0-0' } }); }
    catch (e) { throw new NetError('Sin conexión con Copernicus DEM'); }
    if (r.status === 403 || r.status === 404) { const v = { missing: true }; files.set(k, v); return v; } // mar: no hay tesela
    if (!r.ok) throw new NetError(`Copernicus respondió ${r.status}`);
    const tiff = await GeoTIFF.fromUrl(url, { allowFullFile: false, cacheSize: 64 });
    const n = await tiff.getImageCount(), img0 = await tiff.getImage(0);
    const [ox, oy] = img0.getOrigin(), [rx, ry] = img0.getResolution();
    const W0 = img0.getWidth(), H0 = img0.getHeight(), levels = [];
    for (let i = 0; i < n; i++) {
      const im = i ? await tiff.getImage(i) : img0, w = im.getWidth(), h = im.getHeight();
      levels.push({ img: im, w, h, ox, oy, rx: rx * W0 / w, ry: Math.abs(ry) * H0 / h, tw: im.getTileWidth(), th: im.getTileHeight() });
    }
    const v = { tiff, levels, name }; files.set(k, v); return v;
  });
}
async function copBlock(f, key, L, bx, by) {
  const k = `c|${key}|${L}|${bx}|${by}`;
  const hit = cacheGet(k); if (hit) return hit;
  return once(k, async () => {
    const lv = f.levels[L], x0 = bx * lv.tw, y0 = by * lv.th, x1 = Math.min(lv.w, x0 + lv.tw), y1 = Math.min(lv.h, y0 + lv.th);
    progress(1);
    try {
      const r = await lv.img.readRasters({ window: [x0, y0, x1, y1], samples: [0], interleave: true });
      const data = r instanceof Float32Array ? r : Float32Array.from(r);
      for (let i = 0; i < data.length; i++) if (data[i] <= NODATA + 1) data[i] = NaN;
      const v = { data, x0, y0, w: x1 - x0, h: y1 - y0 }; cacheSet(k, v); return v;
    } catch (e) { throw new NetError('Error leyendo Copernicus: ' + e.message); }
    finally { progress(-1); }
  });
}
const COP = {
  id: 'cop30', resDeg: 1 / 3600,
  info: {
    name: 'Copernicus DEM GLO-30', short: 'Copernicus GLO-30', resM: 30, model: 'DSM (superficie)',
    detail: 'Modelo digital de superficie de la misión TanDEM-X (DLR/Airbus), distribuido por el programa Copernicus de la Unión Europea y la ESA. Celdas de 1 segundo de arco (≈ 30 m en Colombia). Altura ortométrica referida al geoide EGM2008. Exactitud vertical absoluta especificada < 4 m (LE90); el error crece en vegetación densa, pendientes fuertes y zonas urbanas.',
    attribution: 'Copernicus DEM GLO-30 © DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH 2014-2018, provisto bajo COPERNICUS por la Unión Europea y la ESA',
    url: 'https://registry.opendata.aws/copernicus-dem/'
  },
  // nivel según metros por píxel deseados (0 = nativo 30 m, 1 = 60 m, …)
  level(mpp) { let L = 0; while (L < 2 && 30 * 2 ** (L + 1) <= mpp) L++; return L; },
  // carga todos los bloques que cubren el bbox (con 1 píxel de margen)
  async ensure(bb, L) {
    const lat0 = Math.floor(bb[1] - 0.001), lat1 = Math.floor(bb[3] + 0.001), lon0 = Math.floor(bb[0] - 0.001), lon1 = Math.floor(bb[2] + 0.001);
    if ((lat1 - lat0 + 1) * (lon1 - lon0 + 1) > 9) throw new Error('Área demasiado grande para consultar');
    const jobs = [];
    for (let la = lat0; la <= lat1; la++) for (let lo = lon0; lo <= lon1; lo++) {
      jobs.push(openFile(la, lo).then(f => {
        if (f.missing) return;
        const lv = f.levels[Math.min(L, f.levels.length - 1)], Lr = Math.min(L, f.levels.length - 1);
        const i0 = Math.max(0, Math.floor((bb[0] - lv.ox) / lv.rx) - 2), i1 = Math.min(lv.w - 1, Math.floor((bb[2] - lv.ox) / lv.rx) + 2);
        const j0 = Math.max(0, Math.floor((lv.oy - bb[3]) / lv.ry) - 2), j1 = Math.min(lv.h - 1, Math.floor((lv.oy - bb[1]) / lv.ry) + 2);
        if (i1 < i0 || j1 < j0) return;
        const p = [];
        for (let by = Math.floor(j0 / lv.th); by <= Math.floor(j1 / lv.th); by++)
          for (let bx = Math.floor(i0 / lv.tw); bx <= Math.floor(i1 / lv.tw); bx++) p.push(copBlock(f, la + ',' + lo, Lr, bx, by));
        return Promise.all(p);
      }));
    }
    await Promise.all(jobs);
  },
  // valor de un píxel (i,j) del archivo (la,lo) en el nivel L; cruza a archivos vecinos si hace falta
  pix(la, lo, L, i, j, sea) {
    for (let g = 0; g < 3; g++) {
      const f = files.get(la + ',' + lo);
      if (!f || f.missing) return f && f.missing ? sea : NaN;
      const Lr = Math.min(L, f.levels.length - 1), lv = f.levels[Lr];
      if (i < 0) { lo -= 1; i += lv.w; continue; } if (i >= lv.w) { lo += 1; i -= lv.w; continue; }
      if (j < 0) { la += 1; j += lv.h; continue; } if (j >= lv.h) { la -= 1; j -= lv.h; continue; }
      const b = cacheGet(`c|${la},${lo}|${Lr}|${Math.floor(i / lv.tw)}|${Math.floor(j / lv.th)}`);
      if (!b) return NaN;
      return b.data[(j - b.y0) * b.w + (i - b.x0)];
    }
    return NaN;
  },
  sample(lon, lat, L, sea) {
    const la = Math.floor(lat), lo = Math.floor(lon), f = files.get(la + ',' + lo);
    if (!f) return NaN; if (f.missing) return sea;
    const lv = f.levels[Math.min(L, f.levels.length - 1)];
    const fx = (lon - lv.ox) / lv.rx - 0.5, fy = (lv.oy - lat) / lv.ry - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
    const a = this.pix(la, lo, L, i, j, sea);
    if (tx < 1e-6 && ty < 1e-6) return a; // exactamente sobre el centro de la celda: valor original
    const b = this.pix(la, lo, L, i + 1, j, sea), c = this.pix(la, lo, L, i, j + 1, sea), d = this.pix(la, lo, L, i + 1, j + 1, sea);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  },
  // marco de píxeles del nivel L alrededor de un punto (cruza archivos vecinos con pix)
  frame(bb, L, sea) {
    let la = Math.floor((bb[1] + bb[3]) / 2), lo = Math.floor((bb[0] + bb[2]) / 2);
    let f = files.get(la + ',' + lo);
    if (!f || f.missing) { // centro en el mar: usa cualquier archivo con datos del área
      for (const [k, v] of files) { const [a, b] = k.split(',').map(Number); if (!v.missing && a >= Math.floor(bb[1]) - 1 && a <= Math.floor(bb[3]) + 1 && b >= Math.floor(bb[0]) - 1 && b <= Math.floor(bb[2]) + 1) { la = a; lo = b; f = v; break; } }
    }
    if (!f || f.missing) return null;
    const lv = f.levels[Math.min(L, f.levels.length - 1)];
    return { fx: lon => (lon - lv.ox) / lv.rx - 0.5, fy: lat => (lv.oy - lat) / lv.ry - 0.5, get: (i, j) => this.pix(la, lo, L, i, j, sea) };
  },
  // rejilla alineada a los centros de celda del modelo (valores originales, sin interpolar)
  grid(bb, L) {
    const r = this.resDeg * 2 ** L;
    const i0 = Math.ceil(bb[0] / r), i1 = Math.floor(bb[2] / r), j0 = Math.ceil(bb[1] / r), j1 = Math.floor(bb[3] / r);
    const lons = [], lats = [];
    for (let i = i0; i <= i1; i++) lons.push(i * r);
    for (let j = j1; j >= j0; j--) lats.push(j * r);
    return { lons, lats, resLon: r, resLat: r };
  },
  async probe() {
    // Bogotá (N04 W075): tesela que siempre existe
    const name = copName(4, -75);
    const r = await fetch(`${CFG.copBase}${name}/${name}.tif`, { headers: { Range: 'bytes=0-15' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  }
};

/* =============== Fuente 2 (respaldo): AWS Terrain Tiles «terrarium» (Mapzen/Tilezen, sin clave) =============== */
const TZ = 13; // zoom nativo usado (≈ 19 m por píxel en el ecuador; el dato de origen en Colombia es SRTM ≈ 30 m)
const lon2x = (lon, z) => (lon + 180) / 360 * 256 * 2 ** z;
const lat2y = (lat, z) => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 256 * 2 ** z; };
const y2lat = (y, z) => { const n = Math.PI - 2 * Math.PI * y / (256 * 2 ** z); return 180 / Math.PI * Math.atan(Math.sinh(n)); };
const x2lon = (x, z) => x / (256 * 2 ** z) * 360 - 180;
async function terrTile(z, x, y) {
  const n = 2 ** z; x = ((x % n) + n) % n;
  const k = `t|${z}|${x}|${y}`;
  const hit = cacheGet(k); if (hit) return hit;
  return once(k, async () => {
    progress(1);
    try {
      let r;
      try { r = await fetch(`${CFG.terrBase}${z}/${x}/${y}.png`); } catch (e) { throw new NetError('Sin conexión con Terrain Tiles'); }
      if (!r.ok) throw new NetError('Terrain Tiles respondió ' + r.status);
      const bmp = await createImageBitmap(await r.blob());
      const cv = new OffscreenCanvas(256, 256), ctx = cv.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0); const px = ctx.getImageData(0, 0, 256, 256).data;
      const data = new Float32Array(65536);
      for (let i = 0; i < 65536; i++) data[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
      const v = { data }; cacheSet(k, v); return v;
    } finally { progress(-1); }
  });
}
const TERR = {
  id: 'terrarium', resDeg: 1 / 3600,
  info: {
    name: 'AWS Terrain Tiles (Tilezen)', short: 'Terrain Tiles', resM: 30, model: 'DSM (superficie)',
    detail: 'Mosaico de elevación de Tilezen/Mapzen en AWS Open Data. En Colombia proviene principalmente de NASA SRTM (año 2000), ≈ 30 m, con vacíos rellenados. Se usa como respaldo cuando Copernicus no está disponible. Valores remuestreados desde teselas web (no son las celdas originales).',
    attribution: 'Terrain Tiles: Mapzen/Tilezen, SRTM (NASA), otros; AWS Open Data',
    url: 'https://registry.opendata.aws/terrain-tiles/'
  },
  level(mpp) { let z = TZ; const m0 = 156543.03 / 2 ** TZ; while (z > 6 && m0 * 2 ** (TZ - z + 1) <= mpp) z--; return TZ - z; },
  async ensure(bb, L) {
    const z = TZ - L;
    const x0 = Math.floor((lon2x(bb[0], z) - 2) / 256), x1 = Math.floor((lon2x(bb[2], z) + 2) / 256);
    const y0 = Math.floor((lat2y(bb[3], z) - 2) / 256), y1 = Math.floor((lat2y(bb[1], z) + 2) / 256);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) throw new Error('Área demasiado grande para consultar');
    const p = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) p.push(terrTile(z, x, y));
    await Promise.all(p);
  },
  pix(z, X, Y) {
    const n = 2 ** z, tx = Math.floor(X / 256), ty = Math.floor(Y / 256);
    const b = cacheGet(`t|${z}|${((tx % n) + n) % n}|${ty}`); if (!b) return NaN;
    return b.data[(Y - ty * 256) * 256 + (X - tx * 256)];
  },
  sample(lon, lat, L) {
    const z = TZ - L, fx = lon2x(lon, z) - 0.5, fy = lat2y(lat, z) - 0.5;
    const i = Math.floor(fx), j = Math.floor(fy), tx = fx - i, ty = fy - j;
    const a = this.pix(z, i, j), b = this.pix(z, i + 1, j), c = this.pix(z, i, j + 1), d = this.pix(z, i + 1, j + 1);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  },
  grid(bb, L) { return COP.grid.call(this, bb, 0); },
  frame(bb, L) { const z = TZ - L; return { fx: lon => lon2x(lon, z) - 0.5, fy: lat => lat2y(lat, z) - 0.5, get: (i, j) => this.pix(z, i, j) }; },
  async probe() { const r = await fetch(`${CFG.terrBase}0/0/0.png`); if (!r.ok) throw new Error('HTTP ' + r.status); }
};

/* ---------------- utilidades de muestreo ---------------- */
async function sampleMany(lons, lats, mpp, sea = 0) {
  let w = 180, s = 90, e = -180, n = -90;
  for (let k = 0; k < lons.length; k++) { const x = lons[k], y = lats[k]; if (x < w) w = x; if (x > e) e = x; if (y < s) s = y; if (y > n) n = y; }
  const L = SRC.level(mpp);
  await SRC.ensure([w, s, e, n], L);
  const out = new Float32Array(lons.length);
  for (let k = 0; k < lons.length; k++) out[k] = SRC.sample(lons[k], lats[k], L, sea);
  return out;
}
/* Parche local de celdas del modelo que cubre bb (con 2 celdas de margen) e interpolación bicúbica
   (Catmull-Rom). Solo suaviza la representación: no agrega detalle que el modelo no tiene. */
async function patch(bb, mpp, sea) {
  const L = SRC.level(mpp);
  await SRC.ensure(bb, L);
  const fr = SRC.frame(bb, L, sea);
  if (!fr) return { sea: true, value: sea };
  const xs = [fr.fx(bb[0]), fr.fx(bb[2])], ys = [fr.fy(bb[1]), fr.fy(bb[3])];
  const i0 = Math.floor(Math.min(...xs)) - 2, i1 = Math.ceil(Math.max(...xs)) + 2, j0 = Math.floor(Math.min(...ys)) - 2, j1 = Math.ceil(Math.max(...ys)) + 2;
  const W = i1 - i0 + 1, H = j1 - j0 + 1, data = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) data[j * W + i] = fr.get(i0 + i, j0 + j);
  return { fr, data, i0, j0, W, H };
}
function cubicW(t) { // pesos Catmull-Rom
  const t2 = t * t, t3 = t2 * t;
  return [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2];
}
function patchCubic(P, px, py) {
  const i = Math.floor(px), j = Math.floor(py), tx = px - i, ty = py - j;
  const a = i - P.i0 - 1, b = j - P.j0 - 1;
  if (a < 0 || b < 0 || a + 3 >= P.W || b + 3 >= P.H) return NaN;
  const wx = cubicW(tx), wy = cubicW(ty); let v = 0;
  for (let r = 0; r < 4; r++) {
    const row = (b + r) * P.W + a; let s = 0;
    for (let c = 0; c < 4; c++) s += P.data[row + c] * wx[c];
    v += s * wy[r];
  }
  if (isFinite(v)) return v;
  // con celdas sin dato alrededor, vuelve a bilineal
  const q = (b + 1) * P.W + a + 1, d = P.data;
  return (d[q] * (1 - tx) + d[q + 1] * tx) * (1 - ty) + (d[q + P.W] * (1 - tx) + d[q + P.W + 1] * tx) * ty;
}
async function gridFor(bb, maxCells) {
  let L = 0, g = SRC.grid(bb, 0);
  while (g.lons.length * g.lats.length > maxCells && L < 2 && SRC === COP) { L++; g = SRC.grid(bb, L); }
  let step = 1;
  if (g.lons.length * g.lats.length > maxCells) { // respaldo: submuestreo uniforme
    step = Math.ceil(Math.sqrt(g.lons.length * g.lats.length / maxCells));
    g = { lons: g.lons.filter((_, i) => i % step === 0), lats: g.lats.filter((_, i) => i % step === 0), resLon: g.resLon * step, resLat: g.resLat * step };
  }
  const W = g.lons.length, H = g.lats.length;
  if (W < 3 || H < 3) throw new Error('Área demasiado pequeña');
  await SRC.ensure([g.lons[0], g.lats[H - 1], g.lons[W - 1], g.lats[0]], L);
  const z = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) z[j * W + i] = SRC.sample(g.lons[i], g.lats[j], L, NaN);
  const resM = Math.round(g.resLat * Analysis.mPerDegLat(g.lats[0]));
  return { z, W, H, lons: g.lons, lats: g.lats, resLon: g.resLon, resLat: g.resLat, resM, native: L === 0 && step === 1 };
}

/* ---------------- teselas para el mapa (terreno, pendientes, cotas) ---------------- */
const pngCache = new Map();
async function encodePNG(rgba, w, h) {
  const cv = new OffscreenCanvas(w, h);
  cv.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return (await cv.convertToBlob({ type: 'image/png' })).arrayBuffer();
}
const SLOPE_CLASSES = [[5, [46, 125, 50]], [12, [192, 202, 51]], [25, [249, 168, 37]], [50, [239, 108, 0]], [Infinity, [198, 40, 40]]];
const HYPSO = [[0, [16, 92, 62]], [0.2, [74, 140, 52]], [0.4, [168, 186, 72]], [0.6, [222, 190, 98]], [0.8, [176, 112, 62]], [1, [240, 236, 228]]];
function hypsoColor(t) {
  t = Math.max(0, Math.min(1, t));
  for (let k = 1; k < HYPSO.length; k++) if (t <= HYPSO[k][0]) {
    const [t0, c0] = HYPSO[k - 1], [t1, c1] = HYPSO[k], u = (t - t0) / (t1 - t0);
    return [0, 1, 2].map(i => Math.round(c0[i] + (c1[i] - c0[i]) * u));
  }
  return HYPSO[HYPSO.length - 1][1];
}
/* Sombreado multidireccional (0 = sombra, 1 = luz) a partir del gradiente */
const LIGHTS = [[315, 0.5], [270, 0.2], [0, 0.2], [225, 0.1]].map(([az, w]) => [Math.sin(az * Math.PI / 180), Math.cos(az * Math.PI / 180), w]);
function shadeOf(gx, gy, zf) {
  const nx = -gx * zf, ny = -gy * zf, nz = 1, inv = 1 / Math.hypot(nx, ny, nz), alt = Math.sin(45 * Math.PI / 180), ca = Math.cos(45 * Math.PI / 180);
  let s = 0;
  for (const [sx, sy, w] of LIGHTS) s += w * Math.max(0, (nx * sx * ca + ny * sy * ca + nz * alt) * inv);
  return Math.min(1, s); // terreno plano ≈ 0,71
}
async function makeTile(kind, z, x, y, q) {
  const S = +q.r === 512 ? 512 : 256;
  const key = `${SRC.id}|${kind}|${z}|${x}|${y}|${S}|${q.min || ''}|${q.max || ''}`;
  if (pngCache.has(key)) return pngCache.get(key);
  // límites de la tesela y tamaño de píxel en el terreno
  const lonW = x2lon(x * 256, z), lonE = x2lon((x + 1) * 256, z), latN = y2lat(y * 256, z), latS = y2lat((y + 1) * 256, z);
  const latC = (latN + latS) / 2, mpp = 40075016.686 * Math.cos(latC * Math.PI / 180) / (S * 2 ** z);
  const P = await patch([lonW, latS, lonE, latN], mpp, 0);
  const rgba = new Uint8ClampedArray(S * S * 4);
  if (P.sea) {
    if (kind === 'terrain') for (let k = 0; k < S * S; k++) { rgba[k * 4] = 128; rgba[k * 4 + 3] = 255; }
    const png = await encodePNG(rgba, S, S); pngCache.set(key, png); return png;
  }
  // elevación por píxel con 1 píxel de borde (para el gradiente)
  const N = S + 2, Z = new Float32Array(N * N), px = new Float64Array(N);
  for (let i = 0; i < N; i++) px[i] = P.fr.fx(x2lon(x * 256 + (i - 1 + 0.5) * 256 / S, z));
  for (let j = 0; j < N; j++) {
    const py = P.fr.fy(y2lat(y * 256 + (j - 1 + 0.5) * 256 / S, z));
    for (let i = 0; i < N; i++) Z[j * N + i] = patchCubic(P, px[i], py);
  }
  if (kind === 'terrain') {
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      let v = Z[(j + 1) * N + i + 1]; if (!isFinite(v)) v = 0;
      const e = Math.max(0, Math.min(65535.99, v + 32768)), k = (j * S + i) * 4;
      rgba[k] = Math.floor(e / 256); rgba[k + 1] = Math.floor(e) % 256; rgba[k + 2] = Math.floor((e % 1) * 256); rgba[k + 3] = 255;
    }
  } else {
    // gradiente: diferencias centradas a ± h, con h ≥ media celda del modelo (pendiente a escala del modelo)
    const step = Math.max(1, Math.round(SRC.info.resM / 2 / mpp)), h = step * mpp;
    const at = (i, j) => Z[Math.min(N - 1, Math.max(0, j)) * N + Math.min(N - 1, Math.max(0, i))];
    const lo = +q.min, hi = +q.max, span = Math.max(1, hi - lo);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const I = i + 1, J = j + 1, k = (j * S + i) * 4;
      const v = Z[J * N + I]; if (!isFinite(v)) continue;
      const gx = (at(I + step, J) - at(I - step, J)) / (2 * h), gy = (at(I, J - step) - at(I, J + step)) / (2 * h);
      if (!isFinite(gx + gy)) continue;
      const sh = shadeOf(gx, gy, 1.6);
      let c;
      if (kind === 'slope') { const s = Math.hypot(gx, gy) * 100; c = SLOPE_CLASSES.find(cl => s < cl[0])[1]; }
      else if (kind === 'hypso') c = hypsoColor((v - lo) / span);
      if (kind === 'shade') { // relieve sombreado sobre fondo oscuro
        const t = Math.pow(sh, 1.7); // plano ≈ gris medio, sombras profundas
        rgba[k] = 16 + t * 222; rgba[k + 1] = 24 + t * 226; rgba[k + 2] = 20 + t * 212; rgba[k + 3] = 255;
      } else if (kind === 'shadeov') { // sombras sobre la imagen satelital
        rgba[k] = 6; rgba[k + 1] = 10; rgba[k + 2] = 8; rgba[k + 3] = Math.round(Math.max(0, 0.82 - sh) * 255 * 0.85);
      } else { // color de la capa con el relieve sombreado incorporado
        const f = 0.58 + 0.5 * sh;
        rgba[k] = c[0] * f; rgba[k + 1] = c[1] * f; rgba[k + 2] = c[2] * f; rgba[k + 3] = 255;
      }
    }
  }
  const png = await encodePNG(rgba, S, S);
  pngCache.set(key, png);
  if (pngCache.size > 300) pngCache.delete(pngCache.keys().next().value);
  return png;
}

/* ---------------- tareas ---------------- */
async function init(opts) {
  Object.assign(CFG, opts.cfg || {});
  const order = opts.prefer === 'terrarium' ? [TERR, COP] : [COP, TERR];
  const tried = [];
  for (const s of order) {
    try { await s.probe(); SRC = s; return { source: s.id, info: s.info, tried }; }
    catch (e) { tried.push({ source: s.id, error: String(e.message || e) }); }
  }
  SRC = null;
  return { source: null, tried };
}
async function analyze({ rings, maxCells }) {
  const bb = Analysis.bboxOf(rings[0]);
  // margen de 2 celdas: la pendiente de Horn necesita vecinos
  const m = 3 / 3600;
  const g = await gridFor([bb[0] - m, bb[1] - m, bb[2] + m, bb[3] + m], maxCells || 1500000);
  const st = Analysis.polygonStats(g, rings);
  return { stats: st, resM: g.resM, native: g.native };
}
async function contourArea({ bbox, interval, indexEvery, maxCells }) {
  const g = await gridFor(bbox, maxCells || 600000);
  let lo = Infinity, hi = -Infinity;
  for (const v of g.z) if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const asked = interval;
  if (!interval) { // automático: 8–25 curvas
    const nice = [2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
    interval = nice.find(n => (hi - lo) / n <= 25) || 500;
  }
  // tope de 300 niveles para no saturar el mapa
  const nice = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500];
  while ((hi - lo) / interval > 300) interval = nice.find(n => n > interval) || interval * 2;
  // intervalos finos: rejilla refinada ×3 por interpolación bicúbica para líneas suaves (no agrega detalle real)
  let G = g, refined = 1;
  if (interval < 5 && g.W * g.H * 9 <= 2500000) {
    refined = 3;
    const P = { data: g.z, W: g.W, H: g.H, i0: 0, j0: 0 }, W = (g.W - 1) * 3 + 1, H = (g.H - 1) * 3 + 1, z = new Float32Array(W * H);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const v = patchCubic(P, i / 3, j / 3);
      z[j * W + i] = isFinite(v) ? v : g.z[Math.round(j / 3) * g.W + Math.round(i / 3)];
    }
    const lons = Array.from({ length: W }, (_, i) => g.lons[0] + (g.lons[1] - g.lons[0]) * i / 3);
    const lats = Array.from({ length: H }, (_, j) => g.lats[0] + (g.lats[1] - g.lats[0]) * j / 3);
    G = { z, W, H, lons, lats };
  }
  const feats = Analysis.contours(G, interval, indexEvery || 5);
  return { geojson: { type: 'FeatureCollection', features: feats }, interval, asked, zMin: lo, zMax: hi, resM: g.resM, refined };
}
async function profile({ coords }) {
  const resM = SRC.info.resM;
  const dn = Analysis.densify(coords, resM / 3, 3000);
  const z = await sampleMany(dn.lon, dn.lat, resM, NaN);
  const zz = Array.from(z);
  if (zz.some(v => !isFinite(v))) throw new Error('Parte del recorrido no tiene datos de elevación');
  return { lon: dn.lon, lat: dn.lat, d: dn.d, z: zz, stats: Analysis.profileStats(dn.d, zz, resM), resM };
}
async function range({ bbox }) {
  const g = await gridFor(bbox, 250000);
  let lo = Infinity, hi = -Infinity;
  for (const v of g.z) if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return { min: lo, max: hi };
}

async function handle(type, args) {
  if (type === 'init') return init(args);
  if (!SRC) throw new NetError('No hay fuente de elevación disponible');
  if (type === 'tile') return (await makeTile(args.kind, args.z, args.x, args.y, args.q || {})).slice(0);
  if (type === 'points') return Array.from(await sampleMany(args.lons, args.lats, args.mpp || SRC.info.resM, NaN));
  if (type === 'analyze') return analyze(args);
  if (type === 'contours') return contourArea(args);
  if (type === 'profile') return profile(args);
  if (type === 'range') return range(args);
  if (type === 'config') { Object.assign(CFG, args); return true; }
  throw new Error('Tarea desconocida: ' + type);
}
if (IN_WORKER) {
  self.onmessage = async ev => {
    const { id, type, args } = ev.data;
    try {
      const res = await handle(type, args);
      postMessage({ id, ok: true, res }, res instanceof ArrayBuffer ? [res] : []);
    } catch (e) {
      postMessage({ id, ok: false, error: String(e && e.message || e), net: e instanceof NetError });
    }
  };
} else {
  self.DEMCore = { handle, isNet: e => e instanceof NetError, onEvent: null };
}
})();
