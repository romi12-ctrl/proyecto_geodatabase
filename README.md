# Geovisualizador de Uso del Suelo — Machala
### Proyecto STEAM de Geomática

Mapa web interactivo (Leaflet + Turf.js, sin build ni dependencias de servidor)
que publica el catastro de uso del suelo de un sector de Machala, calcula en
vivo los indicadores del bloque **"Cálculo STEAM"** y sirve de plantilla para
seguir digitalizando, analizando y publicando nuevas capas.

```
site/
├── index.html              punto de entrada del geovisualizador
├── css/style.css            identidad visual "plano catastral"
├── js/app.js                lógica Leaflet + Turf.js (capas, popups, cálculos)
├── data/
│   ├── lotes_urbanos.geojson     manzanas/lotes catastrales (100 features)
│   ├── red_vial.geojson          ejes viales (58 features)
│   ├── areas_verdes.geojson      parques/áreas verdes (2 features)
│   ├── equipamientos.geojson     salud (9) y educación (3)
│   ├── hidrografia.geojson       capa creada, aún sin geometrías digitalizadas
│   ├── buffer_300m.geojson       buffer de ejemplo (300 m, Cruz Roja)
│   ├── buffer_600m.geojson       buffer de ejemplo (600 m, Cruz Roja)
│   ├── analisis_steam.json       estadísticas precalculadas de respaldo
│   └── estadisticas_uso_suelo.json
└── scripts/
    └── gpkg_to_geojson.py   convierte machala_geodata.gpkg → GeoJSON (WGS84)
```

## 1. De dónde salen los datos

Los dos archivos que subiste ya traían la geodatabase construida en QGIS:

- **`machala_geodata.gpkg`** — GeoPackage en `EPSG:32717` (UTM 17S) con las
  capas `lotes_urbanos`, `red_vial`, `hidrografia`, `equipamientos`,
  `areas_verdes`, más dos buffers y una tabla de estadísticas.
- **`geovisualizador_machala.qgz`** — el proyecto QGIS que las simboliza.

Ese entorno de trabajo no tiene GDAL/GeoPandas ni acceso a internet, así que
`scripts/gpkg_to_geojson.py` hace, con solo `sqlite3` y librería estándar de
Python, lo mismo que haría `ogr2ogr`:

1. Lee el header binario GeoPackage (`GP…`) de cada geometría.
2. Parsea el WKB (Point / LineString / Polygon / Multi*).
3. Reproyecta cada vértice de UTM 17S a WGS84 con las fórmulas inversas de
   Snyder (necesario porque Leaflet trabaja en lat/lon).
4. Escribe un `FeatureCollection` GeoJSON por tabla en `data/`.

Si en tu equipo sí tienes QGIS/GDAL, el paso 3 del flujo original
(**Web ▸ qgis2web ▸ Create web map**) genera lo mismo automáticamente; el
script es el reemplazo cuando no hay esa herramienta a mano — y sirve para
regenerar los GeoJSON cada vez que edites el `.gpkg`:

```bash
python3 scripts/gpkg_to_geojson.py
```

> Nota: la capa `hidrografia` existe en la geodatabase pero **sin
> geometrías todavía** (0 features) — el visor la omite del panel de capas
> hasta que la digitalices en QGIS y vuelvas a exportar.

## 2. Qué calcula el visor (y dónde, en el código)

Los tres cálculos del enunciado se ejecutan **en vivo, en el navegador**,
directamente sobre los atributos catastrales — no son números fijos:

| # | Cálculo | Dónde | Fórmula |
|---|---------|-------|---------|
| ① | Área y % por clase de uso | `computeSteamStats()` en `app.js` | `% = (area_m2 del lote / Σ area_m2) × 100` |
| ② | Accesibilidad a equipamientos | `nearestEquip()` + clic en un lote | distancia euclidiana (Turf.js) centroide↔equipamiento, umbral 500 m (educación) / 1000 m (salud) |
| ③ | Área verde por habitante | dentro de `computeSteamStats()` | `m²verde/hab = Σ area_m2 (áreas_verdes) / Σ n_habitantes`, comparado contra el estándar OMS de 9 m²/hab |

Con los datos reales del `.gpkg` subido, el panel muestra (recalculado cada
vez que cargues la página, a partir del GeoJSON):

- **100 lotes**, ~71.6 ha clasificadas: residencial 47,4 % · comercial 33,8 %
  · equipamiento 16,6 % · áreas verdes 2,2 %.
- **Población estimada:** 15 043 hab. (suma de `n_habitantes`).
- **Área verde:** 6 231 m² → **0,41 m²/hab**, muy por debajo del estándar OMS
  (9 m²/hab) → déficit de ~12,9 ha.
- **Accesibilidad:** con solo 3 unidades educativas y 9 de salud mapeadas,
  21 de 100 lotes quedan a más de 500 m de una escuela.

Estos mismos números están congelados en `data/analisis_steam.json` como
respaldo/lectura rápida, por si quieres graficarlos en otra herramienta.

## 3. Cómo lo pruebas en tu computador

No necesitas instalar nada salvo un servidor estático (por CORS, los
`fetch()` a los `.geojson` no funcionan abriendo `index.html` con doble clic):

```bash
cd machala-geovisualizador     # la carpeta que tiene index.html DENTRO
python3 -m http.server 8000
# abre http://localhost:8000
```

⚠️ **El paso `cd` es la parte que suele fallar.** El servidor sirve archivos
relativos a la carpeta desde la que lo ejecutas — si lo ejecutas un nivel
más arriba (por ejemplo desde `Descargas/` en vez de desde
`Descargas/machala-geovisualizador/`), el navegador pedirá `css/style.css`,
`js/app.js` y los `.geojson` en rutas que no existen, y verás el síntoma
exacto de "página sin estilos, sin mapa, con guiones `—` donde deberían ir
los números": el HTML cargó pero nada de lo demás.

Cómo confirmarlo: abre las herramientas de desarrollador de Chrome
(`⌘+Opción+I` en Mac) → pestaña **Network** → recarga → busca `style.css`,
`app.js` y los `.geojson`; si aparecen en rojo con estado `404`, es
justo esto. La pestaña **Console** también mostrará el error, y desde esta
versión el propio visor lo avisa en pantalla si Leaflet/Turf no cargaron.

Otras causas posibles del mismo síntoma:
- Abriste `index.html` con doble clic (`file://…`) en vez de con un
  servidor — los `fetch()` a los `.geojson` los bloquea el navegador por
  CORS en ese modo.
- No hay conexión a internet en ese momento: Leaflet, Turf.js y las
  tipografías se cargan desde una CDN (`unpkg.com`, `fonts.googleapis.com`).
  El propio JavaScript te avisará con un mensaje en pantalla si esto pasa.

## 4. Publicarlo en GitHub Pages

```bash
cd site
git init
git add .
git commit -m "Geovisualizador uso del suelo — Machala"
git branch -M main
git remote add origin https://github.com/<tu-usuario>/<tu-repo>.git
git push -u origin main
```

Luego en GitHub: **Settings ▸ Pages ▸ Source: `main` / carpeta raíz `/`** →
guarda. En un par de minutos el sitio queda disponible en
`https://<tu-usuario>.github.io/<tu-repo>/`.

## 5. Cómo seguir ampliando el proyecto (siguiendo tu guía original)

- **Nuevas capas o ediciones catastrales:** edítalas en QGIS sobre el mismo
  `machala_geodata.gpkg` (respeta `EPSG:32717`), corre de nuevo
  `gpkg_to_geojson.py` y recarga la página — el visor no necesita más cambios
  porque cada capa se carga por `fetch()` desde `data/`.
- **Digitalizar hidrografía y correr el análisis de riesgo:** cuando tengas
  el MDT o al menos la cota del estero, añade las geometrías a `hidrografia`
  en QGIS; el visor ya trae la capa registrada (`js/app.js`, sección 4) y
  solo falta poblarla.
- **Más equipamientos:** cada punto nuevo con `tipo = educacion` o
  `tipo = salud` entra automáticamente al cálculo de accesibilidad — no hay
  que tocar código.
- **Cambiar los umbrales OMS o de accesibilidad:** son tres constantes al
  inicio de `js/app.js` (`UMBRAL_EDUCACION_M`, `UMBRAL_SALUD_M`,
  `OMS_M2_HAB`).
- **Alternativa con qgis2web:** si más adelante trabajas en un equipo con
  QGIS + el plugin instalado, `Web ▸ qgis2web ▸ Create web map` genera una
  carpeta muy similar (Leaflet, `/data`, `/css`, `/js`); puedes fusionar su
  salida con este `index.html` o usar este proyecto como la versión
  "curada" para producción.
