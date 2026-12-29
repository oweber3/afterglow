// The border bands: the glow page is built as four edge boxes, and every layer
// is built inside the band it draws in. These tests pin the geometry down: the
// bands reach no further in than the deepest layer, nothing is drawn twice, and
// each layer's pieces fit inside their band, so no composited layer is ever
// bigger than the border.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BANDS, SOFT_PIECES, CORNER_BAND, bandBoxes, layerDepths,
} from "../../../web/shared/overlay/glow.mjs";

const SCREENS = [
  [1920, 1243], // the owner's MacBook Air, in points
  [2560, 1440], // the mock's main screen
  [1024, 600],  // the smallest desktop screen worth supporting
  [3840, 2160], // a 4K screen
];
const BORDERS = [4, 6, 8];
const LAYERS = ["core", "halo", "bloom", "flare", "ccore", "cglow"];

// A layer's depth: the border width for the line and the comets on it, the
// layer's own depth for the soft glow and the comet glow.
function depthOf(layer, depths, border) {
  if (layer === "core" || layer === "ccore") return border;
  return depths[layer];
}

// The pieces of one layer, band by band, as overlay.mjs builds them.
function piecesByBand(layer) {
  const out = {};
  for (const band of BANDS) {
    out[band] = layer === "core" || layer === "ccore" || layer === "cglow"
      ? [`e.${band}`]
      : SOFT_PIECES[band].map(([tag, piece]) => `${tag}.${piece}`);
  }
  return out;
}

// Where overlay.css puts a piece, in viewport CSS px. Mirrors the rules there:
// ".core .e.*" / ".mid .e.*" for the strips, ".soft .k.*" for the corner squares.
function pieceBox(layer, piece, w, h, depth) {
  const d = depth;
  if (piece === "e.t") return [layer === "core" || layer === "ccore" ? 0 : d, 0, layer === "core" || layer === "ccore" ? w : w - 2 * d, d];
  if (piece === "e.b") return [layer === "core" || layer === "ccore" ? 0 : d, h - d, layer === "core" || layer === "ccore" ? w : w - 2 * d, d];
  if (piece === "e.l") return [0, d, d, h - 2 * d];
  if (piece === "e.r") return [w - d, d, d, h - 2 * d];
  if (piece === "k.tl") return [0, 0, d, d];
  if (piece === "k.tr") return [w - d, 0, d, d];
  if (piece === "k.bl") return [0, h - d, d, d];
  if (piece === "k.br") return [w - d, h - d, d, d];
  throw new Error(`no box for ${layer} ${piece}`);
}

test("bands: as deep as the deepest layer, hugging the edges, all on screen", () => {
  for (const [w, h] of SCREENS) {
    for (const border of BORDERS) {
      const d = layerDepths(w, h, border);
      const bands = bandBoxes(w, h, border);
      const deepest = d.flare;
      assert.equal(bands.t.h, deepest, "top band is as deep as the flare layer");
      assert.equal(bands.b.h, deepest);
      assert.equal(bands.t.w, w, "top and bottom bands run the full width");
      assert.equal(bands.b.w, w);
      assert.equal(bands.l.w, deepest, "side bands are as wide as the flare layer");
      assert.equal(bands.r.w, deepest);
      assert.equal(bands.l.h, h, "side bands run the full height (the side strips do)");
      assert.equal(bands.r.h, h);
      assert.equal(bands.t.y, 0);
      assert.equal(bands.b.y, h - deepest);
      assert.equal(bands.l.x, 0);
      assert.equal(bands.r.x, w - deepest);
      for (const key of BANDS) {
        const b = bands[key];
        assert.ok(b.x >= 0 && b.y >= 0, `${key} starts on screen`);
        assert.ok(b.x + b.w <= w && b.y + b.h <= h, `${key} stays on screen`);
      }
      const allDepths = { halo: d.halo, bloom: d.bloom, flare: d.flare, cglow: d.bloom };
      for (const layer of LAYERS) {
        assert.ok(depthOf(layer, allDepths, border) <= deepest, `${layer} is no deeper than the band`);
      }
      // Opposite bands never meet: the same pixel is never in two bands.
      assert.ok(2 * deepest < h, `${w}x${h}: top and bottom bands stay apart`);
      assert.ok(2 * deepest < w, `${w}x${h}: left and right bands stay apart`);
    }
  }
});

test("bands: every piece of every layer is inside the band it is built in", () => {
  for (const [w, h] of SCREENS) {
    for (const border of BORDERS) {
      const d = layerDepths(w, h, border);
      const depths = { halo: d.halo, bloom: d.bloom, flare: d.flare, cglow: d.bloom };
      const bands = bandBoxes(w, h, border);
      for (const layer of LAYERS) {
        const depth = depthOf(layer, depths, border);
        const byBand = piecesByBand(layer);
        for (const band of BANDS) {
          const box = bands[band];
          for (const piece of byBand[band]) {
            const [x, y, pw, ph] = pieceBox(layer, piece, w, h, depth);
            const rx = x - box.x, ry = y - box.y;
            const where = `${w}x${h} b${border} ${layer} ${piece} in band ${band}`;
            assert.ok(rx >= 0 && ry >= 0, `${where}: starts inside (${rx}, ${ry})`);
            assert.ok(rx + pw <= box.w, `${where}: fits across (${rx + pw} of ${box.w})`);
            assert.ok(ry + ph <= box.h, `${where}: fits down (${ry + ph} of ${box.h})`);
          }
        }
      }
    }
  }
});

test("bands: each piece is built once: four strips and four corners per soft layer", () => {
  for (const layer of ["halo", "bloom", "flare"]) {
    const all = BANDS.flatMap((band) => piecesByBand(layer)[band]);
    assert.equal(all.length, 8, `${layer}: eight pieces`);
    assert.deepEqual([...new Set(all)].sort(), ["e.b", "e.l", "e.r", "e.t", "k.bl", "k.br", "k.tl", "k.tr"]);
  }
  for (const layer of ["core", "ccore", "cglow"]) {
    assert.equal(BANDS.flatMap((band) => piecesByBand(layer)[band]).length, 4, `${layer}: one strip per band`);
  }
  // The comet glow's corner canvases follow the corner squares.
  assert.deepEqual(BANDS.flatMap((band) => CORNER_BAND[band]), ["tl", "tr", "bl", "br"]);
});

test("bands: no layer covers the whole screen, and nothing reaches the middle", () => {
  for (const [w, h] of SCREENS) {
    const d = layerDepths(w, h, 6);
    const screen = w * h;
    // A layer's pieces tile its ring: two strips the length of the screen and
    // two the height, each as deep as the layer.
    const ring = (depth) => 2 * depth * (w + h) - 4 * depth * depth;
    const layers = { core: 6, halo: d.halo, bloom: d.bloom, flare: d.flare, ccore: 6, cglow: d.bloom };
    for (const [layer, depth] of Object.entries(layers)) {
      const share = ring(depth) / screen;
      assert.ok(share < 0.8, `${w}x${h}: ${layer} covers ${(100 * share).toFixed(0)}% of the screen`);
      if (w >= 1440) assert.ok(share < 0.6, `${w}x${h}: ${layer} covers ${(100 * share).toFixed(0)}% of the screen`);
    }
    const midX = w / 2, midY = h / 2;
    for (const key of BANDS) {
      const b = bandBoxes(w, h, 6)[key];
      const coversMiddle = midX >= b.x && midX < b.x + b.w && midY >= b.y && midY < b.y + b.h;
      assert.equal(coversMiddle, false, `band ${key} never covers the middle of the screen`);
    }
  }
});

test("bands: a wider border reaches a little further, and still only to the border", () => {
  for (const [w, h] of SCREENS) {
    const narrow = bandBoxes(w, h, 4);
    const wide = bandBoxes(w, h, 8);
    assert.ok(wide.t.h >= narrow.t.h, `${w}x${h}: the band grows with the border`);
    assert.ok(2 * wide.t.h < Math.min(w, h), `${w}x${h}: and stays a band, not half the screen`);
  }
});
