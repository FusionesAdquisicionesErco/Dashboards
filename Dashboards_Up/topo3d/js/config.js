/* JMaps M&A · Topografía 3D — configuración de publicación.
   Lo edita quien publica el visor (una sola vez para todos los usuarios). */
window.TOPO_CONFIG = {
  /* Dirección del intermediario para Copernicus DEM GLO-30 (ver proxy/LEEME-proxy.md).
     El servidor original de Copernicus en AWS no permite que páginas web lean sus archivos directamente;
     el intermediario los entrega con ese permiso. Vacío = intentar el servidor original y, si no responde,
     usar Terrain Tiles (SRTM) como respaldo.
     Ejemplo: 'https://copernicus-jmaps.tu-cuenta.workers.dev/' */
  copernicusProxy: ''
};
