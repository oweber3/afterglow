// Run: node --test tests/test_lens_frames.mjs
// Lens' frame pacing: with a "color" or "cover" background the backdrop's drifting fields take
// their poses in this view's own frame loop (shared/backdrop.js `stepped`), never in a second
// requestAnimationFrame loop. Two 30 Hz clocks out of phase fill every frame of a 60 Hz screen, so
// the page draws twice as often for the same picture (see the top of that file).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MOUNT = 'const backLayer = mountBackdrop(ag, "lens", ';
const STEP = "  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }";
const lens = () => readFileSync(new URL("../web/views/lens/lens.js", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const mountLine = (js) => js.slice(js.indexOf(MOUNT), js.indexOf("\n", js.indexOf(MOUNT)));

test("lens: one loop, and the backdrop it mounts runs none of its own", () => {
  const js = lens();
  assert.equal((js.match(/startLoop\(/g) || []).length, 1, "one requestAnimationFrame loop");
  assert.ok(!js.includes("startVisibleLoop("), "no second loop of its own");
  assert.ok(js.includes(MOUNT), "the view's own layer, not a bare mountBackdrop call");
  assert.equal((js.match(/mountBackdrop\(/g) || []).length, 1);
  assert.match(mountLine(js), /stepped: true/, "no drift loop of its own");
});

test("lens: the drift opens the frame, before anything is drawn", () => {
  const js = lens();
  assert.ok(js.includes(`startLoop((now) => {\n${STEP}`), "posed first thing in a frame the view draws");
  assert.ok(js.indexOf("backLayer.step(now)") < js.indexOf("if (sourceDirty) {"), "before the wheel moves");
  assert.match(js, /const DRIFT_STEP_MS = 1000 \/ 30;/, "the clock the backdrop's own loop ran on");
});

test("lens: the backdrop keeps the look it had", () => {
  assert.match(mountLine(lens()), /reduced: \(\) => reduced, stepped: true \}\);/,
    "reduced motion still stops the drift, and the layer is still the view's only one");
});
