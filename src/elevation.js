import { decode } from "fast-png";

const TILE_SIZE = 256;
const EARTH_CIRCUMFERENCE = 40075016.7;
const DEM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/";
const terrains = new Map();
const radians = Math.PI / 180;
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));

function mercator([lon, lat]) {
  const latitude = clamp(lat, -85.05112878, 85.05112878) * radians;
  return [(lon + 180) / 360, (1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2];
}

async function loadElevationTile(z, x, y) {
  const response = await fetch(DEM_URL + z + "/" + x + "/" + y + ".png");
  if (!response.ok) throw new Error("Elevation tile HTTP " + response.status);

  // Terrarium channels encode heights. Canvas readback can alter them in privacy browsers.
  const { width, height, depth, channels, data } = decode(await response.arrayBuffer());
  if (width !== TILE_SIZE || height !== TILE_SIZE || depth !== 8 || (channels !== 3 && channels !== 4)) {
    throw new Error("Unexpected Terrarium elevation tile format");
  }
  const elevations = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let i = 0; i < elevations.length; i++) {
    const pixel = i * channels;
    elevations[i] = data[pixel] * 256 + data[pixel + 1] + data[pixel + 2] / 256 - 32768;
  }
  return elevations;
}

async function sampleTerrain(bounds) {
  const [west, south] = mercator(bounds[0]);
  const [east, north] = mercator(bounds[1]);
  const latitude = (bounds[0][1] + bounds[1][1]) / 2;
  const metersPerWorld = EARTH_CIRCUMFERENCE * Math.cos(latitude * radians);
  const margin = Math.max(east - west, south - north, 1800 / metersPerWorld) * 0.13;
  const x0 = Math.max(0, west - margin);
  const y0 = Math.max(0, north - margin);
  const spanX = Math.min(1, east + margin) - x0;
  const spanY = Math.min(1, south + margin) - y0;
  const span = Math.max(spanX, spanY);
  const zoom = clamp(Math.floor(Math.log2(3 / span)), 0, 14);
  const scale = TILE_SIZE * 2 ** zoom;
  const left = Math.floor(x0 * scale / TILE_SIZE);
  const top = Math.floor(y0 * scale / TILE_SIZE);
  const right = Math.min(2 ** zoom - 1, Math.floor((x0 + spanX) * scale / TILE_SIZE));
  const bottom = Math.min(2 ** zoom - 1, Math.floor((y0 + spanY) * scale / TILE_SIZE));
  const stride = (right - left + 1) * TILE_SIZE;
  const rows = (bottom - top + 1) * TILE_SIZE;
  const elevation = new Float32Array(stride * rows);
  const requests = [];

  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      requests.push(loadElevationTile(zoom, x, y).then((tile) => {
        for (let tileY = 0; tileY < TILE_SIZE; tileY++) {
          const offset = ((y - top) * TILE_SIZE + tileY) * stride + (x - left) * TILE_SIZE;
          const row = tileY * TILE_SIZE;
          elevation.set(tile.subarray(row, row + TILE_SIZE), offset);
        }
      }));
    }
  }
  await Promise.all(requests);

  const heightAt = (u, v) => {
    const x = clamp((x0 + u * spanX) * scale - left * TILE_SIZE - 0.5, 0, stride - 1.001);
    const y = clamp((y0 + v * spanY) * scale - top * TILE_SIZE - 0.5, 0, rows - 1.001);
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const i = yi * stride + xi;
    return mix(mix(elevation[i], elevation[i + 1], x - xi),
      mix(elevation[i + stride], elevation[i + stride + 1], x - xi), y - yi);
  };
  return {
    widthM: spanX * metersPerWorld,
    depthM: spanY * metersPerWorld,
    heightAt,
    project(coordinates) {
      const [x, y] = mercator(coordinates);
      return [(x - x0) / spanX, (y - y0) / spanY];
    },
  };
}

export function loadTerrain(resort) {
  if (!terrains.has(resort.id)) {
    terrains.set(resort.id, sampleTerrain(resort.bounds).catch((error) => {
      terrains.delete(resort.id);
      throw error;
    }));
  }
  return terrains.get(resort.id);
}
