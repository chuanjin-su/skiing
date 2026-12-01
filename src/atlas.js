const $ = (id) => document.getElementById(id);
const numbers = new Intl.NumberFormat("en-US");
const distanceNumber = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const elevationNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const units = {
  metric: { distance: "km", distanceDivisor: 1000, elevation: "m", elevationDivisor: 1 },
  imperial: { distance: "mi", distanceDivisor: 1609.344, elevation: "ft", elevationDivisor: 0.3048 },
};
const unitsKey = "ski-atlas-units";
const themeKey = "ski-atlas-theme";
const skiDays = (count) => count + (count === 1 ? " day" : " days");
const emptyGeoJSON = { type: "FeatureCollection", features: [] };
const liftSource = "atlas-lifts";
const heatSource = "atlas-tracks";
const heatLayer = "atlas-run-frequency";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const stackedLayout = matchMedia("(max-width: 820px)");

let catalog;
let unitSystem = "metric";
let map;
let mapStyles;
let mapReady = false;
let selectedResort;
let selectedData;
let activeBounds;
let raised = true;
let slice;
let sliceResort;
let sliceRequested;
let activity = { heat: [], lifts: [] };
const markers = [];
const resortButtons = new Map();
const resortFiles = new Map();
const seasonSelect = $("season");
const unitButtons = $("unit-controls").querySelectorAll("button[data-unit]");
const themeButton = $("theme-toggle");
const mapActions = document.querySelector(".map-actions");
const sliceElement = $("terrain-slice");
const sliceStatus = $("slice-status");

async function loadJSON(url) {
  const response = await fetch(new URL(url, document.baseURI));
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

function makeResortButton(resort) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "resort-button";
  button.setAttribute("aria-pressed", "false");
  button.innerHTML = `
    <span><span class="resort-name"></span><span class="resort-region"></span></span>
    <span class="resort-count"></span>`;
  button.querySelector(".resort-name").textContent = resort.displayName;
  button.querySelector(".resort-region").textContent = resort.region;
  button.querySelector(".resort-count").textContent = skiDays(resort.skiDays);
  button.addEventListener("click", () => selectResort(resort, "list"));
  resortButtons.set(resort.id, button);
  const item = document.createElement("li");
  item.append(button);
  return item;
}

function formatDistance(meters) {
  const unit = units[unitSystem];
  return distanceNumber.format(meters / unit.distanceDivisor) + " " + unit.distance;
}

function formatDescent(meters) {
  const unit = units[unitSystem];
  return elevationNumber.format(meters / unit.elevationDivisor) + " " + unit.elevation;
}

function renderSummary(data) {
  $("total-resorts").textContent = numbers.format(data.resorts.length);
  $("total-days").textContent = numbers.format(data.skiDays);
  $("total-runs").textContent = numbers.format(data.runs);
  $("total-descent").textContent = formatDescent(data.descentM);
}

function buildMapStyle(style, dark = false) {
  style.projection = { type: "globe" };
  style.sky = {
    "sky-color": "#131722",
    "horizon-color": "#afc2de",
    "sky-horizon-blend": 0.3,
    "horizon-fog-blend": 0.1,
    "fog-color": "#e1edf0",
    "fog-ground-blend": 0,
  };
  const coordinates = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
  const dem = {
    type: "raster-dem", tiles: [coordinates], encoding: "terrarium", tileSize: 256, maxzoom: 15,
    attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen terrain</a>',
  };
  style.sources["atlas-shade"] = { ...dem };
  style.sources[heatSource] = { type: "geojson", data: emptyGeoJSON, maxzoom: 18 };
  style.sources[liftSource] = { type: "geojson", data: emptyGeoJSON };
  if (!dark) {
    const background = style.layers.find((layer) => layer.id === "background");
    background.paint["background-color"] = "#e9eee7";
    const water = style.layers.find((layer) => layer.id === "water");
    water.paint["fill-color"] = "#c3dbe2";
    const wood = style.layers.find((layer) => layer.id === "landcover_wood");
    wood.paint["fill-color"] = "#dce8d8";
  }
  const firstRoad = style.layers.findIndex((layer) => layer.id === "waterway");
  style.layers.splice(firstRoad, 0, {
    id: "atlas-relief",
    source: "atlas-shade",
    type: "hillshade",
    paint: {
      "hillshade-illumination-anchor": "map",
      "hillshade-illumination-direction": 325,
      "hillshade-exaggeration": dark ? 0.32 : 0.48,
      "hillshade-shadow-color": dark ? "#141a29" : "#4d6657",
      "hillshade-highlight-color": dark ? "#b2bfd7" : "#fffefa",
      "hillshade-accent-color": dark ? "#263348" : "#59665f",
    },
  });
  if (!dark) {
    const firstBoundary = style.layers.findIndex((layer) => layer.id === "boundary_3");
    style.layers.splice(firstBoundary, 0, {
      id: "atlas-state-borders",
      type: "line",
      source: "openmaptiles",
      "source-layer": "boundary",
      minzoom: 3,
      maxzoom: 8,
      filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
      paint: { "line-color": "#6c857d", "line-opacity": 0.65, "line-width": 1, "line-dasharray": [3, 2] },
    });
  }
  const firstLabel = style.layers.findIndex((layer) => layer.type === "symbol");
  style.layers.splice(firstLabel, 0, {
    id: heatLayer,
    type: "heatmap",
    source: heatSource,
    paint: {
      "heatmap-weight": ["get", "weight"],
      "heatmap-intensity": 0.35,
      "heatmap-opacity": 0.93,
      // Double the radius each close-up zoom level to keep a consistent ground distance.
      "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], 10, 4, 12, 7, 13, 9, 14, 12, 15, 18, 18, 144],
      "heatmap-color": [
        "interpolate", ["linear"], ["heatmap-density"],
        0, "rgba(255, 217, 135, 0)",
        0.14, "rgba(255, 217, 135, 0.58)",
        0.35, "#ffb358",
        0.59, "#f16c3b",
        0.81, "#d33645",
        1, "#9d1947",
      ],
    },
  });
  style.layers.splice(firstLabel + 1, 0,
    {
      id: "atlas-lift-outline", type: "line", source: liftSource,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#f8faf7", "line-width": 4.8, "line-opacity": 0.88 },
    },
    {
      id: "atlas-lift-routes", type: "line", source: liftSource,
      layout: { "line-join": "round", "line-cap": "round" },
      paint: { "line-color": "#25333f", "line-width": 2.7 },
    },
  );
  return style;
}

function initMap(style) {
  map = new maplibregl.Map({
    container: "map",
    style: structuredClone(style),
    center: [-112.8, 39],
    zoom: 4.6,
    minZoom: 0,
    maxZoom: 18,
    maxPitch: 0,
    attributionControl: false,
    scrollZoom: true,
    renderWorldCopies: false,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "top-right");
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
  map.getCanvas().setAttribute("aria-label", "Interactive map of ski resorts");
  const frame = map.getContainer().parentElement;
  const updateZoomStyle = () => {
    const zoom = map.getZoom();
    frame.classList.toggle("is-globe", zoom < 3.5);
    frame.classList.toggle("is-world-scale", zoom < 2.5);
  };
  map.on("zoom", updateZoomStyle);
  updateZoomStyle();
  map.on("style.load", updateMapActivity);
  map.once("load", () => {
    mapReady = true;
    $("map-status").hidden = true;
    syncResortMap(false);
  });
}

function populateMarkers() {
  if (markers.length) {
    for (const marker of markers) marker.addTo(map);
    return;
  }
  for (const resort of catalog.resorts) {
    const element = document.createElement("div");
    element.className = "resort-marker " + resort.labelSide;
    element.setAttribute("role", "presentation");
    const button = document.createElement("button");
    button.className = "marker-name";
    button.type = "button";
    button.setAttribute("aria-label", resort.displayName);
    button.title = resort.displayName;
    button.textContent = resort.displayName;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      selectResort(resort, event.detail === 0 ? "keyboard marker" : "marker");
    });
    element.append(button);
    const marker = new maplibregl.Marker({ element, anchor: "center", opacityWhenCovered: "0" });
    marker.setLngLat(resort.center).addTo(map);
    markers.push(marker);
  }
}

function boundsFor(coordinates) {
  const bounds = new maplibregl.LngLatBounds();
  for (const position of coordinates) bounds.extend(position);
  return bounds;
}

function fitMap(animate = true) {
  if (!mapReady || isSliceView()) return;
  const mobile = map.getContainer().clientWidth < 540;
  const bounds = selectedResort ? activeBounds || selectedResort.bounds :
    boundsFor(catalog.resorts.map((resort) => resort.center));
  const padding = selectedResort
    ? { left: mobile ? 38 : 85, right: mobile ? 48 : 85, top: mobile ? 50 : 49, bottom: mobile ? 89 : 73 }
    : { left: mobile ? 85 : 104, right: mobile ? 75 : 104, top: 75, bottom: 77 };
  const fit = map.cameraForBounds(bounds, { padding, maxZoom: selectedResort ? 15.8 : 7 });
  if (!fit) return;
  const camera = {
    center: fit.center,
    zoom: fit.zoom,
    bearing: 0,
  };
  if (animate && !reducedMotion.matches) map.easeTo({ ...camera, duration: 500 });
  else map.jumpTo(camera);
}

function isSliceView() {
  return selectedResort && raised;
}

async function showSlice() {
  const resort = selectedResort;
  if (sliceRequested === resort) return;
  sliceRequested = resort;
  sliceElement.classList.remove("is-ready");
  sliceStatus.textContent = "Loading terrain…";
  sliceStatus.hidden = false;
  $("slice-controls").hidden = true;
  try {
    const [{ TerrainSlice }, { loadTerrain }] = await Promise.all([
      import("./terrain-slice.js"),
      import("./elevation.js"),
    ]);
    const terrain = await loadTerrain(resort);
    if (sliceRequested !== resort || selectedResort !== resort || !raised) return;
    slice ??= new TerrainSlice($("slice-canvas"));
    slice.setTerrain(terrain, resort.bearing);
    slice.setActivity(activity.heat, activity.lifts);
    sliceResort = resort;
    sliceElement.classList.add("is-ready");
    sliceStatus.hidden = true;
    $("slice-controls").hidden = false;
  } catch (error) {
    if (sliceRequested === resort && selectedResort === resort && raised) {
      sliceStatus.textContent = "3D terrain couldn’t load. Use 2D to view your tracks.";
      console.error(error);
    }
  } finally {
    if (sliceRequested === resort) sliceRequested = undefined;
  }
}

function setViewMode() {
  $("flat").setAttribute("aria-pressed", String(!raised));
  $("raised").setAttribute("aria-pressed", String(raised));
  const cutaway = !!isSliceView();
  $("map").hidden = cutaway;
  sliceElement.hidden = !cutaway;
  sliceElement.parentElement.dataset.view = cutaway ? "slice" : "map";
  $("recenter").hidden = !mapReady || cutaway;
  if (cutaway) {
    if (sliceResort === selectedResort) {
      sliceElement.classList.add("is-ready");
      sliceStatus.hidden = true;
      $("slice-controls").hidden = false;
      slice.setActivity(activity.heat, activity.lifts);
    } else {
      showSlice();
    }
  } else if (mapReady) {
    map.resize();
  }
}

function syncResortMap(animate = true) {
  if (mapReady) {
    map.stop();
    if (selectedResort) {
      for (const marker of markers) marker.remove();
    } else {
      populateMarkers();
    }
  }
  renderActivity();
  setViewMode();
  fitMap(animate);
}

function renderActivity() {
  const year = Number(seasonSelect.value);
  const seasons = selectedData?.seasons ?? [];
  const counts = new Uint32Array(selectedData?.coordinates.length || 0);
  const liftIds = new Set();
  for (const season of seasons) {
    if (year && season.year !== year) continue;
    for (const [index, passes] of season.heat) counts[index] += passes;
    for (const index of season.lifts) liftIds.add(index);
  }
  const ordered = counts.filter((count) => count > 0).sort();
  const reference = ordered[Math.floor(ordered.length * 0.90)] || 1;
  const heat = [];
  for (const [index, count] of counts.entries()) {
    if (count === 0) continue;
    heat.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: selectedData.coordinates[index] },
      properties: { weight: Math.min(1.35, 0.08 + 0.58 * (count / reference) ** 0.68) },
    });
  }
  const lifts = [...liftIds].map((index) => selectedData.liftRoutes?.[index]).filter(Boolean);
  activity = { heat, lifts };
  if (isSliceView() && sliceResort === selectedResort) slice.setActivity(heat, lifts);
  if (!mapReady) return;

  activeBounds = null;
  if (selectedResort && year && (heat.length || lifts.length)) {
    activeBounds = boundsFor(heat.map((feature) => feature.geometry.coordinates));
    for (const route of lifts) for (const point of route) activeBounds.extend(point);
  }
  updateMapActivity();
}

function updateMapActivity() {
  const { heat, lifts } = activity;
  map.getSource(heatSource)?.setData({ type: "FeatureCollection", features: heat });
  map.getSource(liftSource)?.setData({
    type: "FeatureCollection",
    features: lifts.map((coordinates) => ({
      type: "Feature", geometry: { type: "LineString", coordinates }, properties: {},
    })),
  });
}

function updateDetailStats() {
  const year = Number(seasonSelect.value);
  const season = selectedData?.seasons.find((record) => record.year === year);
  const data = season || selectedResort;
  const rows = [
    ["Ski days", numbers.format(data.skiDays)],
    ["Downhill runs", numbers.format(data.runs)],
    ["Vertical descent", formatDescent(data.descentM)],
    ["Ski distance", formatDistance(data.distanceM)],
  ];
  $("detail-stats").replaceChildren(...rows.map(([label, value]) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const stat = document.createElement("dd");
    term.textContent = label;
    stat.textContent = value;
    row.append(term, stat);
    return row;
  }));
}

function updateSeason() {
  updateDetailStats();
  renderActivity();
}

function setDetailStatus(message) {
  $("detail-status").textContent = message;
  $("detail-status").hidden = !message;
}

function renderSelection() {
  const resort = selectedResort;
  $("map-title").textContent = resort ? resort.displayName : "Resort map";
  $("map-subtitle").hidden = !!resort;
  $("map").setAttribute("aria-label", resort ? resort.displayName + " map" : "Map of visited ski resorts");
  mapActions.hidden = !resort;
  $("resort-legend").hidden = !!resort;
  $("resort-detail").hidden = !resort;
  $("resort-list-title").textContent = resort ? "Switch resort" : "Visited resorts";
  $("summary").hidden = !!resort;
  seasonSelect.replaceChildren(new Option("All seasons", ""));
  seasonSelect.disabled = true;
  for (const [id, button] of resortButtons) {
    button.setAttribute("aria-pressed", String(id === resort?.id));
  }
  if (!resort) return;

  $("detail-title").textContent = resort.displayName;
  $("detail-region").textContent = resort.region;
  $("detail-region").hidden = !resort.region;
  setDetailStatus("Loading seasons…");
  updateDetailStats();
}

async function selectResort(resort, source) {
  if (selectedResort === resort) return;
  selectedResort = resort;
  selectedData = null;
  activeBounds = null;
  raised = true;
  renderSelection();
  if (source === "keyboard marker") $("map-title").focus({ preventScroll: true });
  if (source === "list" && stackedLayout.matches) {
    document.querySelector(".map-card").scrollIntoView({ behavior: reducedMotion.matches ? "instant" : "smooth" });
  }
  syncResortMap();
  if (!resort) return;

  try {
    if (!resortFiles.has(resort.id)) {
      resortFiles.set(resort.id, loadJSON("./ski-data/" + encodeURIComponent(resort.id) + ".json").catch((error) => {
        resortFiles.delete(resort.id);
        throw error;
      }));
    }
    const data = await resortFiles.get(resort.id);
    if (selectedResort !== resort) return;
    selectedData = data;
    for (const { year } of data.seasons) {
      seasonSelect.add(new Option(year + "–" + (year + 1), String(year)));
    }
    seasonSelect.disabled = false;
    setDetailStatus((data.coordinates.length || data.liftRoutes?.length) ? "" : "No processed GPS tracks for this resort.");
    updateSeason();
  } catch (error) {
    if (selectedResort === resort) {
      setDetailStatus("The season records could not load. Switch resorts and try again.");
    }
    console.error(error);
  }
}

$("overview").addEventListener("click", () => {
  selectResort(null);
  $("map-title").focus({ preventScroll: true });
});
$("map-title").tabIndex = -1;
$("recenter").addEventListener("click", () => fitMap());
$("slice-reset").addEventListener("click", () => slice?.reset());
$("slice-zoom-in").addEventListener("click", () => slice?.zoomBy(1.22));
$("slice-zoom-out").addEventListener("click", () => slice?.zoomBy(1 / 1.22));
$("flat").addEventListener("click", () => {
  if (!raised) return;
  raised = false;
  setViewMode();
  fitMap();
});
$("raised").addEventListener("click", () => {
  if (raised) return;
  raised = true;
  setViewMode();
  fitMap();
});
seasonSelect.addEventListener("change", () => {
  updateSeason();
  fitMap();
});

function applyUnits(system) {
  unitSystem = system;
  for (const button of unitButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.unit === system));
  }
  if (catalog) renderSummary(catalog);
  if (selectedResort) updateDetailStats();
}

for (const button of unitButtons) {
  button.addEventListener("click", () => {
    applyUnits(button.dataset.unit);
    try {
      localStorage.setItem(unitsKey, unitSystem);
    } catch {
      // The selection still applies when browser storage is unavailable.
    }
  });
}
try {
  if (localStorage.getItem(unitsKey) === "imperial") applyUnits("imperial");
} catch {
  // Default to SI when browser storage is unavailable.
}

function applyTheme(theme) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = dark ? "#16191f" : "#fdfdfd";
  themeButton.setAttribute("aria-pressed", String(dark));
  themeButton.title = dark ? "Switch to light mode" : "Switch to dark mode";
  themeButton.firstElementChild.textContent = dark ? "☀︎" : "☾";

  if (map) map.setStyle(structuredClone(mapStyles[theme]), { diff: false });
}

let initialTheme = "light";
try {
  if (localStorage.getItem(themeKey) === "dark") initialTheme = "dark";
} catch {
  // The toggle is still available without storage.
}
applyTheme(initialTheme);

themeButton.addEventListener("click", () => {
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(theme);
  try {
    localStorage.setItem(themeKey, theme);
  } catch {
    // The selection still applies when browser storage is unavailable.
  }
});

async function init() {
  try {
    catalog = await loadJSON("./ski-data/resorts.json");
    renderSummary(catalog);
    $("resort-list").replaceChildren(...catalog.resorts.map(makeResortButton));
  } catch (error) {
    $("map-status").textContent = "Ski records could not load.";
    console.error(error);
    return;
  }
  try {
    const [light, dark] = await Promise.all([
      loadJSON("./vendor/positron.json"),
      loadJSON("./vendor/fiord.json"),
    ]);
    mapStyles = { light: buildMapStyle(light), dark: buildMapStyle(dark, true) };
    initMap(mapStyles[document.documentElement.dataset.theme]);
  } catch (error) {
    $("map-status").textContent = "The interactive map could not start. Resort records are still available.";
    console.error(error);
  }
}

init();
