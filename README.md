# Ski Atlas

A static ski journal built from the Slopes exports in `data/`. Click a map marker or a resort in the list to view your downhill runs and recorded lifts on a rotatable 3D terrain slice. Drag to orbit the perspective view, scroll to zoom, and right-drag or Shift-drag to pan. On touchscreens, drag with one finger to orbit, pinch to zoom, or drag with two fingers to pan. With the map focused, use the arrow keys to orbit, WASD to pan, plus and minus to zoom, and Home to reset. The season selector filters runs, lifts, and totals together. The 2D button opens the overhead map. Scroll to zoom, and zoom out to see the globe. The units control switches between kilometers and meters or miles and feet. The moon and sun button switches the page and 2D basemap between light and dark mode.

## Preview

Use Node.js 24 and Python 3. From the project root, run:

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. The maps need WebGL and an internet connection for OpenFreeMap basemap tiles and Mapzen elevation tiles.

Run `npm run build` to regenerate the season data and build the production site into `dist/`. Use `npm run preview` to serve that build locally.

## Update the records

Add Slopes `.slopes` exports directly to `data/` and keep the earlier exports there to retain the full history. Run `npm run generate` if the development server is already running, then refresh the page. Commit the new exports to `main` with any source changes.


Each export is a ZIP archive containing `Metadata.xml`, `GPS.csv`, and `RawGPS.csv`. The converter uses the metadata's activity and resort IDs, local time-zone offset, session totals, and downhill run and lift intervals. The processed GPS file has no header. Its first columns are Unix timestamp in seconds, latitude, and longitude. The converter ignores duplicate activity IDs and counts distinct local ski days within each resort and season. Seasons run from July 1 through June 30.

The heatmap counts one pass per run per approximately 12.5 m grid cell. It uses points inside the recorded downhill intervals, skips gaps over 30 seconds and implausible jumps, and samples between valid points so uneven GPS logging intervals have less effect. Color represents relative density within the active resort and season selection. The vertical and distance totals use the summary fields provided by Slopes.

Lift routes come from GPS intervals tagged as lift rides in Slopes. The importer skips repeated GPS samples before checking for gaps, then simplifies the paths and uses a representative trace for repeat rides on a recognized lift. The 3D slice uses bare-earth elevation with stylized winter shading.

The importer writes browser-ready summaries, gridded downhill locations, and simplified lift routes to `public/ski-data/`. The generated data has no exact ski dates or GPS timestamps.

## Publish on GitHub Pages

The source branch `main` contains the app, scripts, and original `.slopes` exports. The Actions workflow builds and validates `dist/` on each push to `main`, then commits the static output to `gh_pages`. The publish check rejects raw downloads and unexpected files in the deployment output. Anyone who can view `main` can access the dates and GPS tracks in the original exports.

After connecting a GitHub repository and pushing `main`, open **Settings → Pages → Build and deployment** and choose **GitHub Actions** as the source. The **Deploy Ski Atlas** workflow publishes the same build to the Pages site when Pages is enabled. You can run it manually from the Actions tab after setup. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)


The slice uses [Three.js](https://threejs.org/). The map uses [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/), [OpenFreeMap](https://openfreemap.org/), [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), and [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/). The basemap adapts the [Positron style](https://github.com/openmaptiles/positron-gl-style), derived from CARTO basemaps designed by Stamen and Paul Norman. Dark mode uses the [Fiord Color style](https://openmaptiles.org/styles/fiord-color/).
