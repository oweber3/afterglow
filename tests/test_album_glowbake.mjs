import { test } from "node:test";
import assert from "node:assert/strict";
import { bakeGeometry, farthestCorner, rgba, BITMAP_PX, BLUR_VMIN, MARGIN_SIGMAS, GRADIENTS } from "../web/views/album/glowbake.js";

test("geometry: the bitmap holds the circle plus three blur radii on each side", () => {
  const vmin = 14.4, d = 1.9 * 44 * vmin; // 2560x1440, the default cover
  const g = bakeGeometry(d, vmin);
  assert.equal(g.size, BITMAP_PX);
  assert.ok(Math.abs(g.margin - MARGIN_SIGMAS * BLUR_VMIN * vmin) < 1e-9);
  assert.ok(Math.abs(g.diameter + 2 * g.inset - BITMAP_PX) < 1e-9);
  // the blur keeps its size relative to the circle
  assert.ok(Math.abs(g.blur / g.diameter - (BLUR_VMIN * vmin) / d) < 1e-9);
});

test("geometry scales with the screen: same bitmap layout at any size", () => {
  const a = bakeGeometry(1.9 * 44 * 10.8, 10.8), b = bakeGeometry(1.9 * 44 * 21.6, 21.6);
  for (const k of ["inset", "diameter", "blur"]) assert.ok(Math.abs(a[k] - b[k]) < 1e-9, k);
});

test("farthestCorner matches CSS's circle size", () => {
  assert.equal(farthestCorner(0, 0, 3, 4), 5);
  assert.ok(Math.abs(farthestCorner(35, 35, 100, 100) - Math.hypot(65, 65)) < 1e-9);
});

test("rgba accepts every hex form the album's palette check allows", () => {
  assert.equal(rgba("#ff8000", 1), "rgba(255,128,0,1)");
  assert.equal(rgba("#f80", 0), "rgba(255,136,0,0)");
  assert.equal(rgba("#ff800080", 1), "rgba(255,128,0,0.502)");
  assert.equal(rgba("#f808", 1), "rgba(255,136,0,0.5333)");
});

test("the gradients are the ones the CSS version used", () => {
  assert.deepEqual(GRADIENTS.map((g) => g.stop), [0.62, 0.62, 0.55]);
});
