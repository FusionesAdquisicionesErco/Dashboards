/* Intermediario de solo lectura para Copernicus DEM GLO-30 (JMaps M&A · Topografía 3D).
   Pide los archivos públicos del bucket de AWS Open Data y los entrega con permiso CORS
   para que el visor pueda leerlos desde el navegador.
   - No usa claves: los datos de Copernicus son públicos.
   - Solo acepta rutas de archivos Copernicus (no sirve como proxy abierto).
   - Solo responde a los sitios listados en PERMITIDOS.
   - Guarda en la caché de Cloudflare los bloques ya pedidos (más rápido y menos consultas a AWS). */

const ORIGEN = 'https://copernicus-dem-30m.s3.amazonaws.com';

// Sitios que pueden usar el intermediario. Cambie «tu-usuario» por su usuario de GitHub.
const PERMITIDOS = [
  'https://tu-usuario.github.io',
  'http://localhost:8000'           // para pruebas locales (puede quitarse)
];

const RUTA = /^\/(Copernicus_DSM_COG_10_[NS]\d{2}_00_[EW]\d{3}_00_DEM)\/\1\.tif$/;

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const permitido = PERMITIDOS.includes(origin) || origin === 'null'; // 'null' = index.html abierto con doble clic
    const cors = {
      'Access-Control-Allow-Origin': permitido ? origin : PERMITIDOS[0],
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, ETag',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin'
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Método no permitido', { status: 405, headers: cors });
    if (origin && !permitido) return new Response('Sitio no autorizado', { status: 403, headers: cors });

    const url = new URL(req.url);
    if (!RUTA.test(url.pathname)) return new Response('Solo se sirven archivos de Copernicus DEM GLO-30', { status: 404, headers: cors });

    const h = new Headers();
    const rango = req.headers.get('Range');
    if (rango) {
      if (!/^bytes=\d+-\d*$/.test(rango)) return new Response('Rango no válido', { status: 416, headers: cors });
      h.set('Range', rango);
    }
    const r = await fetch(ORIGEN + url.pathname, {
      method: req.method, headers: h,
      cf: { cacheEverything: true, cacheTtl: 30 * 24 * 3600 } // los archivos de Copernicus no cambian
    });
    const out = new Headers();
    for (const k of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified']) {
      const v = r.headers.get(k); if (v) out.set(k, v);
    }
    for (const [k, v] of Object.entries(cors)) out.set(k, v);
    out.set('Cache-Control', 'public, max-age=2592000');
    // 403/404 de AWS = no existe esa tesela (mar): el visor lo interpreta como cota 0
    return new Response(r.body, { status: r.status, headers: out });
  }
};
