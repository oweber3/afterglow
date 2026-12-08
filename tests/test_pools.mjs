import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_POOL_COLORS,
  BLOB_SLOTS,
  boostColor,
  darken,
  extractCoverPools,
  extractPoolColors,
  isMonochromePalette,
  layoutPools,
  layoutPoolsFromPixels,
  poolsKey,
  rgbToOklch,
  hexToRgb,
} from "../web/shared/pools.js";

function angleDiffDeg(h1, h2) {
  const d = Math.abs(((h1 - h2) * 180) / Math.PI) % 360;
  return d > 180 ? 360 - d : d;
}

function makeSyntheticRgba(width, height, bgRgb, rects) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bgRgb[0];
    data[i + 1] = bgRgb[1];
    data[i + 2] = bgRgb[2];
    data[i + 3] = 255;
  }
  for (const { x, y, w, h, rgb } of rects) {
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const idx = (py * width + px) * 4;
        data[idx] = rgb[0];
        data[idx + 1] = rgb[1];
        data[idx + 2] = rgb[2];
        data[idx + 3] = 255;
      }
    }
  }
  return data;
}

test("extractCoverPools: mostly-white cover with gold, orange, red-brown and small blue patch", () => {
  // 48x48 mostly-white cover (~70% white), bright gold top-left, warm wood-orange top-right,
  // red-brown bottom-left, and small vivid blue jeans patch bottom-right (~4% area).
  const rgba = makeSyntheticRgba(48, 48, [248, 248, 246], [
    { x: 4, y: 4, w: 16, h: 14, rgb: [230, 184, 0] },    // gold (top-left)
    { x: 26, y: 6, w: 16, h: 14, rgb: [217, 119, 36] },  // warm wood-orange (top-right)
    { x: 6, y: 28, w: 14, h: 12, rgb: [139, 58, 43] },   // red-brown (bottom-left)
    { x: 32, y: 32, w: 10, h: 10, rgb: [43, 92, 158] },  // small blue patch (bottom-right)
  ]);

  const pools = extractCoverPools(rgba, 48, 48, { count: 7 });
  assert.ok(pools.length >= 4, `expected >= 4 pools, got ${pools.length}`);

  const hues = pools.map((p) => {
    const [, C, H] = rgbToOklch(hexToRgb(p.color));
    return { hex: p.color, C, deg: ((H * 180) / Math.PI + 360) % 360, x: p.x, y: p.y };
  });

  // Check each expected hue is present and no murky green/olive (115°..175° in OKLCH) is invented.
  const hasGold = hues.some((h) => h.C > 0.08 && h.deg >= 75 && h.deg <= 108);
  const hasOrange = hues.some((h) => h.C > 0.08 && h.deg >= 42 && h.deg < 75);
  const hasRedBrown = hues.some((h) => h.C > 0.06 && h.deg >= 18 && h.deg < 42);
  const hasBlue = hues.some((h) => h.C > 0.08 && h.deg >= 230 && h.deg <= 275);
  const hasOliveGreen = hues.some((h) => h.C > 0.04 && h.deg >= 115 && h.deg <= 175);

  assert.ok(hasGold, `gold hue missing: ${JSON.stringify(hues)}`);
  assert.ok(hasOrange, `orange hue missing: ${JSON.stringify(hues)}`);
  assert.ok(hasRedBrown, `red-brown hue missing: ${JSON.stringify(hues)}`);
  assert.ok(hasBlue, `small blue patch missing: ${JSON.stringify(hues)}`);
  assert.equal(hasOliveGreen, false, `unexpected olive/green hue: ${JSON.stringify(hues)}`);

  // Verify position mapping: gold is top-left (x < 0.5, y < 0.5), blue is bottom-right (x > 0.5, y > 0.5).
  const gold = hues.find((h) => h.C > 0.08 && h.deg >= 75 && h.deg <= 108);
  const blue = hues.find((h) => h.C > 0.08 && h.deg >= 230 && h.deg <= 275);
  assert.ok(gold.x < 0.5 && gold.y < 0.5, `gold should be top-left, got (${gold.x}, ${gold.y})`);
  assert.ok(blue.x > 0.5 && blue.y > 0.5, `blue should be bottom-right, got (${blue.x}, ${blue.y})`);

  // Layout from pixels places blobs at cover positions and preserves hues after boost.
  const layout = layoutPoolsFromPixels(rgba, 48, 48, { quality: "full" });
  assert.equal(layout.blobs.length, BLOB_SLOTS.length);
  for (const b of layout.blobs) {
    const [, C, H] = rgbToOklch(hexToRgb(b.color));
    const deg = ((H * 180) / Math.PI + 360) % 360;
    assert.ok(!(C > 0.04 && deg >= 115 && deg <= 175), `boosted blob turned green/olive: ${b.color} (${deg.toFixed(1)}°)`);
  }
});

test("extractCoverPools: handles near-white cover without crashing", () => {
  const rgba = makeSyntheticRgba(16, 16, [252, 252, 250], []);
  const pools = extractCoverPools(rgba, 16, 16, { count: 7 });
  assert.ok(pools.length >= 1);
});

test("boostColor & darken: preserve OKLCH hue angle (gold stays gold, not olive)", () => {
  for (const hex of ["#e6b800", "#b88a00", "#d97724", "#8b3a2b", "#2b5c9e"]) {
    const [, , hOrig] = rgbToOklch(hexToRgb(hex));
    const boosted = boostColor(hex);
    const [, , hBoost] = rgbToOklch(hexToRgb(boosted));
    const diff = angleDiffDeg(hOrig, hBoost);
    assert.ok(diff < 3, `hue shifted by ${diff.toFixed(2)}° for ${hex} -> ${boosted}`);

    const dark = darken(hex);
    const [, , hDark] = rgbToOklch(hexToRgb(dark));
    const darkDiff = angleDiffDeg(hOrig, hDark);
    assert.ok(darkDiff < 3, `darken hue shifted by ${darkDiff.toFixed(2)}° for ${hex} -> ${dark}`);
  }

  const monoBoosted = boostColor("#808080", undefined, true);
  const [, cMono] = rgbToOklch(hexToRgb(monoBoosted));
  assert.ok(cMono <= 0.05, "monochrome chroma stays low");

  assert.equal(isMonochromePalette(["#111111", "#888888", "#cccccc"]), true);
  assert.equal(isMonochromePalette(["#c92a2a", "#888888"]), false);
});

test("extractPoolColors: reads palette, palette_sides, and color with fallback", () => {
  assert.deepEqual(
    extractPoolColors({ palette: ["#C92A2A", "#2B588F", "#c92a2a"], color: "#1d3557" }),
    ["#c92a2a", "#2b588f", "#1d3557"],
  );

  assert.deepEqual(
    extractPoolColors({ palette: ["#112233"], palette_sides: ["#445566", "#778899"] }),
    ["#112233", "#445566", "#778899"],
  );
  assert.deepEqual(
    extractPoolColors({ palette: ["#112233"], palette_sides: { left: "#aa1122", right: ["#bb2233"] } }),
    ["#112233", "#aa1122", "#bb2233"],
  );

  assert.deepEqual(
    extractPoolColors({ palette: ["not-a-hex", 42], color: "#e85d3f" }),
    ["#e85d3f"],
  );

  assert.deepEqual(extractPoolColors(null), [...DEFAULT_POOL_COLORS]);
  assert.deepEqual(extractPoolColors({}), [...DEFAULT_POOL_COLORS]);
});

test("layoutPools: full quality produces 5-8 blobs; balanced uses fewer blobs and no blend modes", () => {
  const track = {
    palette: ["#c92a2a", "#2b588f", "#8f4f28", "#e85d3f", "#1d3557"],
  };

  const full = layoutPools(track, { quality: "full" });
  assert.equal(full.blobs.length, BLOB_SLOTS.length);
  assert.ok(full.blobs.length >= 5 && full.blobs.length <= 8);
  assert.match(full.baseColor, /^#[0-9a-f]{6}$/);
  assert.ok(full.blobs.some((b) => b.blend === "screen"), "full quality uses screen blend on accent blob");
  for (const b of full.blobs) {
    assert.ok(b.dur >= 12 && b.dur <= 23, `cycle duration ${b.dur}s in 12-23s range`);
    assert.ok(b.delay < 0);
  }

  const balanced = layoutPools(track, { quality: "balanced" });
  assert.ok(balanced.blobs.length < full.blobs.length, "balanced uses fewer blobs");
  assert.equal(balanced.blobs.length, 4);
  for (const b of balanced.blobs) {
    assert.equal(b.blend, "normal", "balanced uses no blend modes");
  }
});

test("poolsKey: reflects art_url, palette, palette_sides, and color changes", () => {
  assert.equal(poolsKey(null), "");
  const k1 = poolsKey({ art_url: "/art/a.jpg", palette: ["#112233", "#445566"] });
  const k2 = poolsKey({ art_url: "/art/b.jpg", palette: ["#112233", "#445566"] });
  const k3 = poolsKey({ art_url: "/art/a.jpg", palette: ["#112233", "#445566"], palette_sides: ["#778899"] });
  assert.notEqual(k1, "");
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
});
