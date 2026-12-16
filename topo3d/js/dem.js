/* JMaps M&A · Topografía 3D — cliente del worker de elevaciones.
   Registra el protocolo «jtopo://» que MapLibre usa para pedir teselas de terreno, pendientes y cotas. */
const DEM = (() => {
  'use strict';
  const worker = new Worker('js/dem-worker.js');
  let seq = 0; const waiting = new Map();
  const listeners = { progress: [] };
  let state = { source: null, info: null, tried: [] };

  worker.onmessage = ev => {
    const d = ev.data;
    if (d.type === 'progress') { listeners.progress.forEach(f => f(d.pending)); return; }
    const w = waiting.get(d.id); if (!w) return;
    waiting.delete(d.id);
    if (d.ok) w.res(d.res); else w.rej(Object.assign(new Error(d.error), { net: d.net }));
  };
  worker.onerror = e => console.error('worker', e);
  const call = (type, args, transfer) => new Promise((res, rej) => {
    const id = ++seq; waiting.set(id, { res, rej });
    worker.postMessage({ id, type, args }, transfer || []);
  });

  // teselas pedidas por MapLibre: jtopo://terrain/z/x/y · jtopo://slope/z/x/y · jtopo://hypso/z/x/y?min=&max=
  let tileFails = 0;
  maplibregl.addProtocol('jtopo', async params => {
    const u = new URL(params.url.replace('jtopo://', 'http://x/'));
    const [, kind, z, x, y] = u.pathname.split('/');
    const q = Object.fromEntries(u.searchParams);
    try {
      const data = await call('tile', { kind, z: +z, x: +x, y: +y, q });
      return { data };
    } catch (e) { tileFails++; throw e; }
  });

  return {
    async init(prefer, cfg) {
      state = await call('init', { prefer, cfg });
      return state;
    },
    get source() { return state.source; },
    get info() { return state.info; },
    get tried() { return state.tried || []; },
    get tileFails() { return tileFails; },
    onProgress(f) { listeners.progress.push(f); },
    points: (lons, lats) => call('points', { lons, lats }),
    analyze: (rings, maxCells) => call('analyze', { rings, maxCells }),
    contours: (bbox, interval, indexEvery) => call('contours', { bbox, interval, indexEvery }),
    profile: coords => call('profile', { coords }),
    range: bbox => call('range', { bbox }),
    config: cfg => call('config', cfg)
  };
})();
