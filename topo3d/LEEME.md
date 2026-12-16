# JMaps M&A · Topografía 3D (prototipo v0.1)

Visor topográfico 3D para analizar el terreno de proyectos de energía en Colombia con datos reales de elevación.
Es un módulo independiente: **no modifica JMaps**, pero está pensado para publicarse junto a él e integrarse después.

## Qué hace

- **Relieve 3D real** con rotación, inclinación, acercamiento y desplazamiento (ratón o dos dedos en el celular).
- **Exageración vertical** de 1× a 5×. Solo cambia la vista: cotas, pendientes y perfiles usan siempre los valores reales.
- **Carga de KML, KMZ y GeoJSON** (botón o arrastrando el archivo). Ubica la zona, dibuja polígonos y líneas sobre el relieve, encuadra la cámara y calcula los indicadores.
- **Indicadores del polígono**: área, cota mínima y máxima, desnivel, pendiente media y máxima, y porcentaje de superficie con pendiente < 5 %, 5–12 % y > 12 %. Si un valor no se puede calcular bien, aparece como «No disponible» con el motivo.
- **Capas**: imagen satelital, pendientes por clases, hipsométrico (escala de cotas de la zona), relieve sombreado, curvas de nivel con curvas índice acotadas, polígonos y perfil. Opción «Solo zona» para atenuar el entorno.
- **Perfil de elevación**: se dibuja una línea sobre el terreno (o se usa una línea del archivo) y se obtiene la gráfica distancia–elevación con mínimo, máximo, desnivel entre extremos, ascenso y descenso acumulados y pendiente media. Al recorrer la gráfica se marca el punto en el terreno y viceversa. Se exporta a CSV.
- **Consulta de cota**: al pasar el cursor (o tocar en el celular) muestra coordenadas, cota y pendiente local.
- **Analizar vista**: indicadores del área visible (hasta 12 km de lado) sin necesidad de archivo.
- **Calidad gráfica** baja, media o alta para equilibrar detalle y rendimiento en celulares.
- **Integración con JMaps**: si se publica en el mismo sitio, aparece el botón «Traer capas del proyecto abierto en JMaps», que lee (sin modificar) las capas y recorridos del proyecto activo en ese dispositivo.

## Fuentes de datos

| Uso | Fuente | Acceso |
|---|---|---|
| Elevación (principal) | **Copernicus DEM GLO-30** (DLR/Airbus, programa Copernicus UE–ESA) | Archivos GeoTIFF optimizados (COG) en AWS Open Data, sin clave. El navegador descarga solo los bloques del área consultada. |
| Elevación (respaldo automático) | **AWS Terrain Tiles** (Tilezen/Mapzen; en Colombia, NASA SRTM) | Teselas públicas sin clave. Se usa si Copernicus no responde. |
| Imagen satelital | Esri World Imagery | Igual que JMaps. |

**Por qué estas fuentes.** OpenTopography y la descarga oficial de SRTM (NASA Earthdata) exigen una clave o inicio de sesión. En una página publicada en GitHub Pages esa clave quedaría visible para cualquiera, así que se descartaron para esta versión. Copernicus GLO-30 en AWS es público, gratuito y se lee por partes desde el navegador sin servidor propio.

**Pendiente de verificar en su red.** El acceso a Copernicus desde el navegador depende de que el servidor de AWS lo permita (CORS). Si no lo permite, el visor cambia solo a Terrain Tiles y lo indica con un punto ámbar y un aviso. Puede forzar una u otra fuente en «Rendimiento → Fuente de elevación».

**Tipo de modelo.** Ambas fuentes son **modelos de superficie (DSM)**: en bosques, cultivos altos y zonas construidas la cota corresponde a copas y techos, no al suelo. Copernicus: altura referida al geoide EGM2008, exactitud vertical especificada < 4 m (LE90).

## Cómo se calculan los indicadores

- Se usan las celdas originales del modelo (≈ 30,7 m en Colombia), sin interpolar, con 2 celdas de margen alrededor del polígono.
- **Pendiente** por el método de Horn (3 × 3) con el tamaño real de cada celda en metros según la latitud.
- **Porcentajes por pendiente ponderados por superficie**: cada celda pesa por su área real y por la fracción que queda dentro del polígono (las celdas del borde se evalúan con 16 submuestras).
- **Área del polígono** sobre el elipsoide WGS84.
- **Perfil**: muestreo cada ≈ 10 m con interpolación bilineal. Las distancias son horizontales.
- Polígonos con menos de 9 celdas (≈ 0,8 ha) no reciben indicadores de pendiente.
- Las curvas de nivel no bajan de 5 m de intervalo: con 30 m de resolución no serían representativas.

Las fórmulas se verificaron con superficies de pendiente conocida: un plano de 8 % da 8,00 % y 100 % en la clase 5–12 %; un terreno mitad 3 % / mitad 20 % da 49,2 % / 1,5 % / 49,2 %; curvas de 10 m sobre un plano de 8 % quedan cada 125 m.

## Publicar en GitHub Pages

1. Copie la carpeta `topo3d` en el repositorio, **al mismo nivel que `campo-app`** (por ejemplo `Dashboards_Up/topo3d`).
2. Haga commit. El visor queda en `https://<usuario>.github.io/<repositorio>/Dashboards_Up/topo3d/`.
3. Al estar en el mismo dominio que JMaps, el botón «Traer capas del proyecto abierto en JMaps» aparece automáticamente en los dispositivos que tengan JMaps con datos.

Para probarlo en su computador necesita un servidor local (los navegadores no permiten el proceso en segundo plano abriendo el archivo con doble clic), por ejemplo: `python -m http.server` dentro de `topo3d` y abrir `http://localhost:8000`.

## Estructura

```
topo3d/
├── index.html          interfaz
├── css/topo.css        estilos (tema oscuro, adaptable a celular)
├── js/app.js           mapa 3D, capas, archivos, indicadores, perfil, ajustes
├── js/dem.js           enlace con el proceso de elevaciones y teselas para el mapa
├── js/dem-worker.js    proceso en segundo plano: Copernicus / Terrain Tiles, teselas, análisis
├── js/analysis.js      cálculos geográficos (áreas, pendientes, curvas, perfiles)
├── js/profile.js       gráfica del perfil
├── js/geo.js           lector KML/KMZ/GeoJSON (el mismo de JMaps)
├── lib/                MapLibre GL JS 5, geotiff.js 2, JSZip 3 (locales, con sus licencias)
├── fonts/              Sora e Inter (OFL, las mismas de JMaps)
└── ejemplo/            zona_ejemplo.geojson (polígono ficticio para probar)
```

## Integración futura con JMaps

- `window.TopoJMaps.loadGeoJSON(featureCollection, nombre)` y `window.TopoJMaps.profile(coordenadas, nombre)` permiten abrir zonas y perfiles desde otra página.
- La lectura de capas de JMaps ya funciona (mismo dominio, solo lectura).
- Siguiente paso natural: un botón «Ver en 3D» en JMaps que abra este visor con el proyecto activo, y guardar en JMaps los perfiles calculados.

## Limitaciones de esta versión

- Requiere internet: todavía no guarda el relieve para uso sin señal (JMaps sí guarda el mapa satelital).
- Resultados orientativos para prefactibilidad. **No sustituyen levantamientos topográficos de ingeniería.**

## Licencias y atribución

Copernicus DEM GLO-30 © DLR e.V. 2010-2014 y © Airbus Defence and Space GmbH 2014-2018, provisto bajo COPERNICUS por la Unión Europea y la ESA. Terrain Tiles: Mapzen/Tilezen, SRTM (NASA). Imagen © Esri, Maxar, Earthstar Geographics.
MapLibre GL JS (BSD-3), geotiff.js (MIT), JSZip (MIT), fuentes Sora e Inter (SIL OFL). Identidad visual provisional: no usa logos oficiales de ERCO.
