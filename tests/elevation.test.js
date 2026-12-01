import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "fast-png";
import { loadTerrain } from "../src/elevation.js";

test("terrain preserves Terrarium elevation bytes without a browser canvas", async (t) => {
  const width = 256;
  const height = 256;
  const bounds = [[-119.06, 37.62], [-119.01, 37.65]];

  for (const channels of [3, 4]) {
    await t.test(`${channels}-channel PNG`, async (t) => {
      const data = new Uint8Array(width * height * channels);
      for (let i = 0; i < data.length; i += channels) {
        data.set(channels === 3 ? [140, 28, 128] : [140, 28, 128, 255], i);
      }
      const tile = encode({ width, height, channels, data });
      t.mock.method(globalThis, "fetch", async () => new Response(tile));

      const terrain = await loadTerrain({ id: `fixture-${channels}`, bounds });
      assert.equal(terrain.heightAt(0, 0), 3100.5);
      assert.equal(terrain.heightAt(0.5, 0.5), 3100.5);
      assert.equal(terrain.heightAt(1, 1), 3100.5);
    });
  }
});
