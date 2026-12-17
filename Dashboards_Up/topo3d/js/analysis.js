/* JMaps M&A · Topografía 3D — cálculos geográficos puros (sin DOM).
   Se usa en el hilo principal y dentro del worker de elevaciones (importScripts). */
(function (root) {
  'use strict';
  const R = 6378137; // radio WGS84 (m), igual al usado por turf/area
  const rad = d => d * Math.PI / 180;

  /* Metros por grado en una latitud (elipsoide WGS84, serie estándar) */
  const mPerDegLat = lat => 111132.92 - 559.82 * Math.cos(2 * rad(lat)) + 1.175 * Math.cos(4 * rad(lat));
  const mPerDegLon = lat => 111412.84 * Math.cos(rad(lat)) - 93.5 * Math.cos(3 * rad(lat));

  /* Distancia horizontal sobre el elipsoide. Tramos cortos (< 20 km): escalas locales del elipsoide en la
     latitud media (error < 0,01 %); tramos largos: gran círculo con el radio medio. */
  function haversine(lon1, lat1, lon2, lat2) {
    const dLat = lat2 - lat1, dLon = lon2 - lon1;
    if (Math.abs(dLat) < 0.18 && Math.abs(dLon) < 0.18) {
      const lm = (lat1 + lat2) / 2;
      return Math.hypot(dLon * mPerDegLon(lm), dLat * mPerDegLat(lm));
    }
    const h = Math.sin(rad(dLat) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(dLon) / 2) ** 2;
    return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  /* Área sobre el elipsoide WGS84: fórmula de Chamberlain–Duquette aplicada sobre la esfera auténtica
     (latitud auténtica + radio auténtico), que conserva exactamente las áreas del elipsoide. */
  const F = 1 / 298.257223563, E2 = F * (2 - F), E = Math.sqrt(E2);
  const qOf = s => (1 - E2) * (s / (1 - E2 * s * s) - Math.log((1 - E * s) / (1 + E * s)) / (2 * E));
  const QP = qOf(1), RQ = R * Math.sqrt(QP / 2);
  const authalic = lat => Math.asin(Math.max(-1, Math.min(1, qOf(Math.sin(rad(lat))) / QP)));
  function ringArea(ring) {
    let a = 0; const n = ring.length;
    if (n < 3) return 0;
    for (let i = 0; i < n; i++) {
      const p1 = ring[i], p2 = ring[(i + 1) % n], p3 = ring[(i + 2) % n];
      a += (rad(p3[0]) - rad(p1[0])) * Math.sin(authalic(p2[1]));
    }
    return Math.abs(a * RQ * RQ / 2);
  }
  /* rings[0] = exterior, el resto = huecos */
  const polygonArea = rings => Math.max(0, ringArea(rings[0]) - rings.slice(1).reduce((s, r) => s + ringArea(r), 0));

  /* Punto dentro de polígono con huecos (par–impar sobre todos los anillos) */
  function inRings(x, y, rings) {
    let inside = false;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
      }
    }
    return inside;
  }

  function bboxOf(coords) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const c of coords) { if (c[0] < w) w = c[0]; if (c[0] > e) e = c[0]; if (c[1] < s) s = c[1]; if (c[1] > n) n = c[1]; }
    return [w, s, e, n];
  }

  /* Pendiente (%) por el método de Horn (3×3). z: Float32Array W×H (fila 0 = norte).
     dx[j]: tamaño de celda E–O en metros para la fila j; dy: tamaño N–S en metros.
     Bordes y celdas con vecinos sin dato → NaN. */
  function slopeHorn(z, W, H, dx, dy) {
    const out = new Float32Array(W * H).fill(NaN);
    for (let j = 1; j < H - 1; j++) {
      const r0 = (j - 1) * W, r1 = j * W, r2 = (j + 1) * W;
      for (let i = 1; i < W - 1; i++) {
        const a = z[r0 + i - 1], b = z[r0 + i], c = z[r0 + i + 1];
        const d = z[r1 + i - 1], f = z[r1 + i + 1];
        const g = z[r2 + i - 1], h = z[r2 + i], k = z[r2 + i + 1];
        const gx = ((c + 2 * f + k) - (a + 2 * d + g)) / (8 * dx[j]);
        const gy = ((g + 2 * h + k) - (a + 2 * b + c)) / (8 * dy);
        const s = Math.sqrt(gx * gx + gy * gy) * 100;
        out[r1 + i] = s; // NaN se propaga solo si algún vecino es NaN
      }
    }
    return out;
  }

  /* Fracción de cada celda dentro del polígono.
     Celdas cruzadas por el borde: 4×4 submuestras; el resto: prueba del centro. */
  function coverage(lons, lats, rings, resLon, resLat) {
    const W = lons.length, H = lats.length, cov = new Float32Array(W * H);
    const edge = new Uint8Array(W * H);
    const lon0 = lons[0], lat0 = lats[0];
    const toI = x => (x - lon0) / resLon + 0.5, toJ = y => (lat0 - y) / resLat + 0.5;
    for (const ring of rings) {
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k], q = ring[(k + 1) % ring.length];
        const i1 = toI(p[0]), j1 = toJ(p[1]), i2 = toI(q[0]), j2 = toJ(q[1]);
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(i2 - i1), Math.abs(j2 - j1)) * 4));
        for (let t = 0; t <= n; t++) {
          const ii = Math.floor(i1 + (i2 - i1) * t / n), jj = Math.floor(j1 + (j2 - j1) * t / n);
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const a = ii + di, b = jj + dj;
            if (a >= 0 && a < W && b >= 0 && b < H) edge[b * W + a] = 1;
          }
        }
      }
    }
    const SS = 4;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const idx = j * W + i;
      if (!edge[idx]) { cov[idx] = inRings(lons[i], lats[j], rings) ? 1 : 0; continue; }
      let c = 0;
      for (let sj = 0; sj < SS; sj++) for (let si = 0; si < SS; si++) {
        const x = lons[i] + ((si + 0.5) / SS - 0.5) * resLon, y = lats[j] - ((sj + 0.5) / SS - 0.5) * resLat;
        if (inRings(x, y, rings)) c++;
      }
      cov[idx] = c / (SS * SS);
    }
    return cov;
  }

  /* Indicadores ponderados por superficie dentro del polígono */
  function polygonStats(grid, rings) {
    const { z, W, H, lons, lats, resLon, resLat } = grid;
    const dy = resLat * mPerDegLat(lats[Math.floor(H / 2)]);
    const dx = new Float64Array(H);
    for (let j = 0; j < H; j++) dx[j] = resLon * mPerDegLon(lats[j]);
    const slope = slopeHorn(z, W, H, dx, dy);
    const cov = coverage(lons, lats, rings, resLon, resLat);
    let aTot = 0, aZ = 0, aSlope = 0, sumS = 0, cls = [0, 0, 0], zMin = Infinity, zMax = -Infinity, sMax = -Infinity, nCells = 0, nNoData = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = j * W + i, c = cov[k]; if (!c) continue;
      const a = c * dx[j] * dy; aTot += a; nCells += c;
      const v = z[k];
      if (!isFinite(v)) { nNoData += c; continue; }
      aZ += a;
      if (c >= 0.5) { if (v < zMin) zMin = v; if (v > zMax) zMax = v; }
      const s = slope[k];
      if (isFinite(s)) {
        aSlope += a; sumS += s * a;
        cls[s < 5 ? 0 : s <= 12 ? 1 : 2] += a;
        if (c >= 0.5 && s > sMax) sMax = s;
      }
    }
    const area = polygonArea(rings);
    const enough = nCells >= 9 && aTot > 0 && aSlope / aTot >= 0.8;
    const zOk = isFinite(zMin) && aZ / Math.max(aTot, 1e-9) >= 0.8;
    return {
      area, areaCells: aTot, cells: nCells, noDataFrac: aTot ? nNoData / nCells : 1,
      zMin: zOk ? zMin : null, zMax: zOk ? zMax : null, relief: zOk ? zMax - zMin : null,
      slopeMean: enough ? sumS / aSlope : null, slopeMax: enough && isFinite(sMax) ? sMax : null,
      pLt5: enough ? cls[0] / aSlope * 100 : null, p5to12: enough ? cls[1] / aSlope * 100 : null, pGt12: enough ? cls[2] / aSlope * 100 : null,
      reason: !nCells ? 'El polígono no cubre ninguna celda del modelo'
        : nNoData / nCells > 0.2 ? 'No hay datos de elevación para buena parte del polígono (zona sin cobertura del modelo o error de descarga)'
        : nCells < 9 ? 'El polígono es muy pequeño para la resolución del modelo (menos de 9 celdas)'
        : !enough ? 'No hay suficientes celdas con pendiente calculable dentro del polígono' : ''
    };
  }

  /* Curvas de nivel por marching squares sobre centros de celda.
     Devuelve líneas en lon/lat, unidas en polilíneas. */
  function contours(grid, interval, indexEvery) {
    const { z, W, H, lons, lats } = grid;
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < z.length; k++) { const v = z[k]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    const feats = [];
    if (!isFinite(lo)) return feats;
    const first = Math.ceil(lo / interval) * interval;
    const P = (i, j) => [lons[0] + (lons[1] - lons[0]) * i, lats[0] + (lats[1] - lats[0]) * j];
    for (let n = 0, lv = first; lv <= hi && feats.length < 12000; lv = first + (++n) * interval) {
      const segs = [];
      for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
        const a = z[j * W + i], b = z[j * W + i + 1], c = z[(j + 1) * W + i + 1], d = z[(j + 1) * W + i];
        if (!(isFinite(a) && isFinite(b) && isFinite(c) && isFinite(d))) continue;
        const code = (a >= lv ? 8 : 0) | (b >= lv ? 4 : 0) | (c >= lv ? 2 : 0) | (d >= lv ? 1 : 0);
        if (code === 0 || code === 15) continue;
        const t = (u, v) => (lv - u) / (v - u);
        const top = [i + t(a, b), j], right = [i + 1, j + t(b, c)], bottom = [i + t(d, c), j + 1], left = [i, j + t(a, d)];
        const add = (p, q) => segs.push([p, q]);
        switch (code) {
          case 1: case 14: add(left, bottom); break;
          case 2: case 13: add(bottom, right); break;
          case 3: case 12: add(left, right); break;
          case 4: case 11: add(top, right); break;
          case 6: case 9: add(top, bottom); break;
          case 7: case 8: add(left, top); break;
          case 5: { const m = (a + b + c + d) / 4; if (m >= lv) { add(left, top); add(bottom, right); } else { add(left, bottom); add(top, right); } break; }
          case 10: { const m = (a + b + c + d) / 4; if (m >= lv) { add(top, right); add(left, bottom); } else { add(left, top); add(bottom, right); } break; }
        }
      }
      // unir segmentos en polilíneas por extremos compartidos
      const key = p => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4);
      const ends = new Map(), used = new Uint8Array(segs.length);
      segs.forEach((s, n) => { for (const p of s) { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(n); } });
      for (let n = 0; n < segs.length; n++) {
        if (used[n]) continue; used[n] = 1;
        const line = [segs[n][0], segs[n][1]];
        for (const dir of [1, 0]) {
          for (;;) {
            const tip = dir ? line[line.length - 1] : line[0];
            const cand = (ends.get(key(tip)) || []).find(m => !used[m]);
            if (cand === undefined) break;
            used[cand] = 1;
            const s = segs[cand], nxt = key(s[0]) === key(tip) ? s[1] : s[0];
            if (dir) line.push(nxt); else line.unshift(nxt);
          }
        }
        if (line.length < 3) continue;
        const idx = Math.round(lv / interval) % indexEvery === 0;
        feats.push({ type: 'Feature', properties: { z: Math.round(lv * 100) / 100, index: idx }, geometry: { type: 'LineString', coordinates: line.map(p => P(p[0], p[1])) } });
      }
    }
    return feats;
  }

  /* Densifica una polilínea cada «step» metros (máx. maxPts puntos) */
  function densify(coords, step, maxPts) {
    let total = 0;
    for (let k = 1; k < coords.length; k++) total += haversine(coords[k - 1][0], coords[k - 1][1], coords[k][0], coords[k][1]);
    step = Math.max(step, total / maxPts);
    const lon = [], lat = [], d = []; let acc = 0;
    for (let k = 1; k < coords.length; k++) {
      const [x1, y1] = coords[k - 1], [x2, y2] = coords[k];
      const L = haversine(x1, y1, x2, y2), n = Math.max(1, Math.ceil(L / step));
      for (let t = (k === 1 ? 0 : 1); t <= n; t++) {
        lon.push(x1 + (x2 - x1) * t / n); lat.push(y1 + (y2 - y1) * t / n); d.push(acc + L * t / n);
      }
      acc += L;
    }
    return { lon, lat, d, total: acc };
  }

  /* Indicadores del perfil. z en metros, d distancia acumulada (m). resM: resolución del modelo */
  function profileStats(d, z, resM) {
    let zMin = Infinity, zMax = -Infinity, iMin = 0, iMax = 0, up = 0, down = 0, gMax = 0;
    for (let k = 0; k < z.length; k++) {
      if (z[k] < zMin) { zMin = z[k]; iMin = k; }
      if (z[k] > zMax) { zMax = z[k]; iMax = k; }
      if (k) { const dz = z[k] - z[k - 1]; if (dz > 0) up += dz; else down -= dz; }
    }
    // pendiente local máxima, medida sobre tramos de al menos la resolución del modelo
    for (let a = 0, b = 0; a < z.length; a++) {
      while (b < z.length - 1 && d[b] - d[a] < resM) b++;
      if (d[b] - d[a] >= resM * 0.99) gMax = Math.max(gMax, Math.abs(z[b] - z[a]) / (d[b] - d[a]) * 100);
    }
    const D = d[d.length - 1], dzEnds = z[z.length - 1] - z[0];
    return { length: D, zMin, zMax, iMin, iMax, dzEnds, up, down, grade: D > 0 ? dzEnds / D * 100 : null, gradeMaxLocal: gMax };
  }

  root.Analysis = { mPerDegLat, mPerDegLon, haversine, ringArea, polygonArea, inRings, bboxOf, slopeHorn, coverage, polygonStats, contours, densify, profileStats };
})(typeof self !== 'undefined' ? self : this);
