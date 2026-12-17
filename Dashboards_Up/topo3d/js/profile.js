/* JMaps M&A · Topografía 3D — gráfica del perfil de elevación (SVG, sin librerías) */
const ProfileChart = (() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const nf = (v, d = 1) => v.toLocaleString('es-CO', { minimumFractionDigits: d, maximumFractionDigits: d });
  const fmtD = m => m >= 1000 ? `${nf(m / 1000, m >= 10000 ? 1 : 2)} km` : `${nf(m, 0)} m`;
  let svg, tip, data, opts, sx, sy, M, Wd, Hd, cross, dot, onResize;

  const el = (name, attrs, parent) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  function nice(lo, hi, n) {
    const span = hi - lo, raw = span / n, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    const step = (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
    const t = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) t.push(v);
    return { ticks: t, step };
  }
  function idxAt(dist) {
    const d = data.d; let a = 0, b = d.length - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (d[m] < dist) a = m; else b = m; }
    return dist - d[a] < d[b] - dist ? a : b;
  }
  function draw() {
    if (!data) return;
    const box = svg.getBoundingClientRect(); Wd = Math.max(280, box.width); Hd = Math.max(110, box.height);
    svg.setAttribute('viewBox', `0 0 ${Wd} ${Hd}`); svg.innerHTML = '';
    M = { l: 52, r: 14, t: 14, b: 24 };
    const { d, z, stats: s } = data, D = d[d.length - 1];
    const pad = Math.max(2, (s.zMax - s.zMin) * 0.12);
    const y0 = s.zMin - pad, y1 = s.zMax + pad;
    sx = v => M.l + v / D * (Wd - M.l - M.r);
    sy = v => M.t + (1 - (v - y0) / (y1 - y0)) * (Hd - M.t - M.b);
    const defs = el('defs', {}, svg), gr = el('linearGradient', { id: 'pfg', x1: 0, x2: 0, y1: 0, y2: 1 }, defs);
    el('stop', { offset: '0', 'stop-color': '#a6d33c', 'stop-opacity': '.42' }, gr); el('stop', { offset: '1', 'stop-color': '#a6d33c', 'stop-opacity': '0.02' }, gr);
    const g = el('g', { class: 'grid' }, svg), ax = el('g', { class: 'ax' }, svg);
    const yt = nice(y0, y1, Hd > 150 ? 4 : 3);
    yt.ticks.forEach(v => { el('line', { x1: M.l, x2: Wd - M.r, y1: sy(v), y2: sy(v) }, g); el('text', { x: M.l - 6, y: sy(v) + 4, 'text-anchor': 'end' }, ax).textContent = nf(v, 0); });
    const xt = nice(0, D, Math.max(3, Math.floor(Wd / 110)));
    xt.ticks.forEach(v => el('text', { x: sx(v), y: Hd - 6, 'text-anchor': v === 0 ? 'start' : 'middle' }, ax).textContent = fmtD(v));
    let p = ''; for (let k = 0; k < d.length; k++) p += (k ? 'L' : 'M') + sx(d[k]).toFixed(1) + ',' + sy(z[k]).toFixed(1);
    el('path', { d: p + `L${sx(D)},${sy(y0)}L${sx(0)},${sy(y0)}Z`, fill: 'url(#pfg)' }, svg);
    el('path', { d: p, fill: 'none', stroke: '#a6d33c', 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
    // mínimo, máximo y extremos A / B
    const mark = (k, label, color, above) => {
      const x = sx(d[k]), y = sy(z[k]);
      el('circle', { cx: x, cy: y, r: 3.5, fill: color, stroke: '#0b100d', 'stroke-width': 1.5 }, svg);
      const tx = el('text', { x: Math.min(Wd - M.r - 2, Math.max(M.l + 2, x)), y: above ? y - 8 : y + 15, 'text-anchor': x < M.l + 40 ? 'start' : x > Wd - 60 ? 'end' : 'middle', fill: '#e6eee9', 'font-size': 11, 'font-weight': 600, 'font-family': 'Inter,sans-serif', 'paint-order': 'stroke', stroke: '#0b100d', 'stroke-width': 3 }, svg);
      tx.textContent = label;
    };
    mark(s.iMax, `máx ${nf(s.zMax)} m`, '#f2c230', true);
    mark(s.iMin, `mín ${nf(s.zMin)} m`, '#5fb8d8', false);
    const ab = (k, t) => { const x = sx(d[k]), y = sy(z[k]), w = Math.max(16, t.length * 7 + 6); el('rect', { x: x - w / 2, y: y - 8, width: w, height: 16, rx: 3, fill: '#ff6a3d' }, svg); el('text', { x, y: y + 4, 'text-anchor': 'middle', fill: '#fff', 'font-size': 11, 'font-weight': 700, 'font-family': 'Sora,sans-serif' }, svg).textContent = t; };
    const ends = (opts && opts.ends) || ['A', 'B'];
    ab(0, ends[0]); ab(d.length - 1, ends[1]);
    cross = el('line', { y1: M.t, y2: Hd - M.b, stroke: '#e6eee9', 'stroke-width': 1, 'stroke-dasharray': '3 3', visibility: 'hidden' }, svg);
    dot = el('circle', { r: 5, fill: '#ff6a3d', stroke: '#fff', 'stroke-width': 2, visibility: 'hidden' }, svg);
  }
  function show(k, fromMap) {
    if (!data || k == null) { if (cross) { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); } tip.hidden = true; return; }
    const { d, z } = data, x = sx(d[k]), y = sy(z[k]);
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('visibility', 'visible');
    // pendiente local en ± media resolución del modelo
    const r = data.resM, a = idxAt(Math.max(0, d[k] - r)), b = idxAt(Math.min(d[d.length - 1], d[k] + r));
    const g = d[b] > d[a] ? (z[b] - z[a]) / (d[b] - d[a]) * 100 : 0;
    tip.innerHTML = `<b>${nf(z[k])} m</b> · ${fmtD(d[k])} desde A · pendiente ${g < -0.5 ? '−' : g > 0.5 ? '+' : ''}${nf(Math.abs(g), 0)} %`;
    tip.hidden = false;
    const wrap = svg.getBoundingClientRect(), tw = tip.offsetWidth, sc = wrap.width / Wd;
    tip.style.left = Math.max(4, Math.min(wrap.width - tw - 4, x * sc + 10)) + 'px';
    tip.style.top = Math.max(2, y * sc * (wrap.height / wrap.height) - 34) + 'px';
    if (!fromMap && opts.onHover) opts.onHover(k);
  }
  function pointer(ev) {
    if (!data) return;
    const r = svg.getBoundingClientRect(), x = ((ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left) * (Wd / r.width);
    const dist = Math.max(0, Math.min(1, (x - M.l) / (Wd - M.l - M.r))) * data.d[data.d.length - 1];
    show(idxAt(dist), false);
  }
  return {
    mount(svgEl, tipEl) {
      svg = svgEl; tip = tipEl;
      svg.addEventListener('pointermove', pointer);
      svg.addEventListener('pointerdown', pointer);
      svg.addEventListener('pointerleave', () => { show(null); opts && opts.onHover && opts.onHover(null); });
      onResize = () => { draw(); };
      window.addEventListener('resize', onResize);
    },
    render(d, o) { data = d; opts = o || {}; draw(); },
    redraw() { draw(); },
    highlight(k) { show(k, true); },
    clear() { data = null; if (svg) svg.innerHTML = ''; if (tip) tip.hidden = true; },
    fmtD, nf
  };
})();
