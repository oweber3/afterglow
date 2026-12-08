import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_POOL_COLORS,
  BLOB_SLOTS,
  boostColor,
  darken,
  extractPoolColors,
  isMonochromePalette,
  layoutPools,
  poolsKey,
  rgbToHsl,
  hexToRgb,
} from "../web/shared/pools.js";

test("extractPoolColors: reads palette, palette_sides, and color with fallback", () => {
  assert.deepEqual(
    extractPoolColors({ palette: ["#C92A2A", "#2B588F", "#c92a2a"], color: "#1d3557" }),
    ["#c92a2a", "#2b588f", "#1d3557"],
  );

  // palette_sides as array and absent
  assert.deepEqual(
    extractPoolColors({ palette: ["#112233"], palette_sides: ["#445566", "#778899"] }),
    ["#112233", "#445566", "#778899"],
  );
  assert.deepEqual(
    extractPoolColors({ palette: ["#112233"], palette_sides: { left: "#aa1122", right: ["#bb2233"] } }),
    ["#112233", "#aa1122", "#bb2233"],
  );

  // fallback to track.color when palette is missing or invalid
  assert.deepEqual(
    extractPoolColors({ palette: ["not-a-hex", 42], color: "#e85d3f" }),
    ["#e85d3f"],
  );

  // fallback to DEFAULT_POOL_COLORS when no colors exist
  assert.deepEqual(extractPoolColors(null), [...DEFAULT_POOL_COLORS]);
  assert.deepEqual(extractPoolColors({}), [...DEFAULT_POOL_COLORS]);
});

test("boostColor: lifts saturation and clamps lightness; monochrome stays muted", () => {
  const muted = "#665544";
  const boosted = boostColor(muted);
  const [, sBefore] = rgbToHsl(hexToRgb(muted));
  const [, sAfter, lAfter] = rgbToHsl(hexToRgb(boosted));
  assert.ok(sAfter > sBefore, "chromatic color saturation should increase");
  assert.ok(lAfter >= 0.27 && lAfter <= 0.57, "lightness should be clamped to [0.28, 0.56]");

  const monoBoosted = boostColor("#808080", undefined, true);
  const [, sMono] = rgbToHsl(hexToRgb(monoBoosted));
  assert.ok(sMono <= 0.45, "monochrome color saturation stays capped");

  assert.equal(isMonochromePalette(["#111111", "#888888", "#cccccc"]), true);
  assert.equal(isMonochromePalette(["#c92a2a", "#888888"]), false);
});

test("darken: caps brightness while preserving hex format", () => {
  const dark = darken("#ff6644", 0.14, 1.15);
  assert.match(dark, /^#[0-9a-f]{6}$/);
  const [r, g, b] = hexToRgb(dark);
  assert.ok(Math.max(r, g, b) <= Math.ceil(0.14 * 255) + 1);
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

test("layoutPools: expands single-color or missing palettes into full blob set", () => {
  const single = layoutPools({ color: "#e85d3f" });
  assert.equal(single.blobs.length, BLOB_SLOTS.length);
  const uniqueColors = new Set(single.blobs.map((b) => b.color));
  assert.ok(uniqueColors.size >= 3, "short palette expands into varied tones");

  const empty = layoutPools(null);
  assert.equal(empty.blobs.length, BLOB_SLOTS.length);
  assert.match(empty.baseColor, /^#[0-9a-f]{6}$/);
});

test("poolsKey: reflects palette, palette_sides, and color changes", () => {
  assert.equal(poolsKey(null), "");
  const k1 = poolsKey({ palette: ["#112233", "#445566"] });
  const k2 = poolsKey({ palette: ["#112233", "#445566"], palette_sides: ["#778899"] });
  const k3 = poolsKey({ color: "#aa0000" });
  assert.notEqual(k1, "");
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
});
