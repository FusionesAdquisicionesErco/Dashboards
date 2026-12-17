/* JMaps M&A · Topografía 3D — cliente del motor de elevaciones.
   Usa un worker (no congela la pantalla). Si el navegador no permite workers —por ejemplo al abrir
   index.html con doble clic— carga el mismo motor dentro de la página y sigue funcionando.
   Registra el protocolo «jtopo://» que MapLibre usa para pedir teselas de terreno, pendientes y cotas. */
const DEM = (() => {
  'use strict';
  let seq = 0, worker = null, workerOk = false, inPage = null;
  const waiting = new Map(); // id -> {type, args, res, rej}
  const listeners = { progress: [] };
  let state = { source: null, info: null, tried: [] };
  const onEvent = d => { if (d.type === 'progress') listeners.progress.forEach(f => f(d.pending)); };

  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('No se pudo cargar ' + src)); document.head.appendChild(s); });
  }
  // motor dentro de la página (respaldo)
  function core() {
    if (!inPage) inPage = (async () => {
      if (!self.GeoTIFF) await loadScript('lib/geotiff.js');
      if (!self.DEMCore) await loadScript('js/dem-worker.js');
      self.DEMCore.onEvent = onEvent;
      return self.DEMCore;
    })();
    return inPage;
  }
  async function runInPage(id) {
    const w = waiting.get(id); if (!w) return;
    try { const c = await core(); const r = await c.handle(w.type, w.args); waiting.delete(id); w.res(r); }
    catch (e) { waiting.delete(id); w.rej(Object.assign(new Error(e.message), { net: self.DEMCore && self.DEMCore.isNet(e) })); }
  }
  function fallBack(reason) {
    if (worker) { try { worker.terminate(); } catch (e) { } worker = null; }
    console.warn('Motor de elevaciones dentro de la página:', reason);
    for (const id of waiting.keys()) runInPage(id);
  }
  try {
    worker = new Worker('js/dem-worker.js');
    worker.onmessage = ev => {
      workerOk = true;
      const d = ev.data;
      if (d.type) { onEvent(d); return; }
      const w = waiting.get(d.id); if (!w) return;
      waiting.delete(d.id);
      if (d.ok) w.res(d.res); else w.rej(Object.assign(new Error(d.error), { net: d.net }));
    };
    worker.onerror = e => { if (!workerOk) { e.preventDefault && e.preventDefault(); fallBack(e.message || 'error al iniciar el worker'); } else console.error('worker', e); };
  } catch (e) { worker = null; }
  if (!worker) fallBack('el navegador no permite workers aquí');

  const call = (type, args) => new Promise((res, rej) => {
    const id = ++seq; waiting.set(id, { type, args, res, rej });
    if (worker) worker.postMessage({ id, type, args }); else runInPage(id);
  });

  // teselas pedidas por MapLibre: jtopo://terrain/z/x/y · jtopo://slope/z/x/y · jtopo://hypso/z/x/y?min=&max=
  let tileFails = 0;
  if (self.maplibregl) maplibregl.addProtocol('jtopo', async params => {
    const u = new URL(params.url.replace('jtopo://', 'http://x/'));
    const [, kind, z, x, y] = u.pathname.split('/');
    const q = Object.fromEntries(u.searchParams);
    try { return { data: await call('tile', { kind, z: +z, x: +x, y: +y, q }) }; }
    catch (e) { tileFails++; throw e; }
  });

  return {
    async init(prefer, cfg) { state = await call('init', { prefer, cfg }); return state; },
    get source() { return state.source; },
    get info() { return state.info; },
    get tried() { return state.tried || []; },
    get tileFails() { return tileFails; },
    get mode() { return worker ? 'worker' : 'página'; },
    onProgress(f) { listeners.progress.push(f); },
    points: (lons, lats) => call('points', { lons, lats }),
    analyze: (rings, maxCells) => call('analyze', { rings, maxCells }),
    contours: (bbox, interval, indexEvery) => call('contours', { bbox, interval, indexEvery }),
    profile: coords => call('profile', { coords }),
    range: bbox => call('range', { bbox }),
    config: cfg => call('config', cfg)
  };
})();
