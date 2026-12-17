# Activar Copernicus DEM GLO-30 con un intermediario (Cloudflare Workers)

## Por qué hace falta

Copernicus DEM GLO-30 está publicado gratis en Amazon (AWS Open Data), pero ese servidor no autoriza que
páginas web lean sus archivos directamente (permiso «CORS»). Por eso el visor muestra
«Copernicus no permite la lectura directa desde páginas web» y usa Terrain Tiles (SRTM) como respaldo.

El intermediario es un programa de ~50 líneas que corre en Cloudflare: pide a Amazon los mismos archivos
públicos y los entrega al visor con el permiso. **No usa claves ni contraseñas** y solo sirve archivos de
Copernicus a los sitios que usted autorice.

Costo: el plan gratuito de Cloudflare Workers permite 100.000 consultas al día. Abrir un proyecto usa
del orden de decenas de consultas, así que alcanza de sobra para el equipo.

## Pasos (unos 10 minutos, desde el navegador)

1. Cree una cuenta gratuita en **cloudflare.com** (o use la de la empresa, si existe; conviene avisar a TI).
2. En el panel entre a **Workers & Pages** → **Create** → **Create Worker** (plantilla «Hello World»).
   Póngale un nombre, por ejemplo `copernicus-jmaps`, y pulse **Deploy**.
3. Pulse **Edit code**, borre el contenido y pegue el de `cloudflare-worker.js` (esta carpeta).
4. En la lista `PERMITIDOS`, cambie `https://tu-usuario.github.io` por la dirección de su GitHub Pages
   **sin ruta**, solo el dominio (por ejemplo `https://erco-ma.github.io`). Si usan un dominio propio, ponga ese.
   Pulse **Deploy**.
5. Copie la dirección del intermediario, del tipo `https://copernicus-jmaps.<su-subdominio>.workers.dev`.
6. **Pruebe** antes de publicar: abra el visor agregando `?cop=` y la dirección, por ejemplo
   `https://<usuario>.github.io/<repo>/Dashboards_Up/topo3d/?cop=https://copernicus-jmaps.<sub>.workers.dev`.
   Debe aparecer el punto verde «Copernicus DEM GLO-30».
7. Para que funcione para todos, escriba la dirección en `topo3d/js/config.js`:
   ```js
   copernicusProxy: 'https://copernicus-jmaps.<su-subdominio>.workers.dev/'
   ```
   y súbalo a GitHub.

Si algún día el intermediario no responde, el visor vuelve solo a Terrain Tiles y lo avisa.

Los nombres de los menús de Cloudflare pueden variar un poco con el tiempo.

## Seguridad

- Solo acepta rutas de archivos de Copernicus (`Copernicus_DSM_COG_10_…_DEM.tif`): no sirve para pedir otra cosa.
- Solo atiende a los sitios de la lista `PERMITIDOS` (y a páginas abiertas con doble clic, para pruebas locales).
- No guarda ni envía datos del usuario; los archivos de elevación son públicos.
