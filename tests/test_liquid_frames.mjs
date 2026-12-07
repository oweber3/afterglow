// Run: node --test tests/test_liquid_frames.mjs
// Liquid's frame pacing: with a "color" or "cover" background the backdrop's drifting fields take
// their poses in this view's own frame loop (shared/backdrop.js `stepped`), never in a second
// requestAnimationFrame loop. Two 30 Hz clocks out of phase fill every frame of a 60 Hz screen, so
// the page draws twice as often for the same picture (see the top of that file).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MOUNT = 'const backLayer = mountBackdrop(ag, "liquid", ';
const STEP = "  if (now - driftAt >= DRIFT_STEP_MS - 4) { driftAt = now; backLayer.step(now); }";
const liquid = () => readFileSync(new URL("../web/views/liquid/liquid.js", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const mountLine = (js) => js.slice(js.indexOf(MOUNT), js.indexOf("\n", js.indexOf(MOUNT)));

test("liquid: one loop, and the backdrop it mounts runs none of its own", () => {
  const js = liquid();
  assert.equal((js.match(/startLoop\(/g) || []).length, 1, "one requestAnimationFrame loop");
  assert.ok(!js.includes("startVisibleLoop("), "no second loop of its own");
  assert.ok(js.includes(MOUNT), "the view's own layer, not a bare mountBackdrop call");
  assert.equal((js.match(/mountBackdrop\(/g) || []).length, 1);
  assert.match(mountLine(js), /stepped: true/, "no drift loop of its own");
});

test("liquid: the drift is posed before the frame can return early", () => {
  const js = liquid();
  assert.ok(js.includes(`startLoop((now) => {\n${STEP}`), "posed first thing in a frame the view draws");
  // a paused song draws no lyrics at all (the loop returns), but the fields keep drifting above it
  assert.ok(js.indexOf("backLayer.step(now)") < js.indexOf("if (!sceneDirty && index === drawnIndex"),
    "posed before the view decides it has nothing to draw");
  assert.match(js, /const DRIFT_STEP_MS = 1000 \/ 30;/, "the clock the backdrop's own loop ran on");
});

test("liquid: the backdrop keeps the look it had", () => {
  assert.match(mountLine(liquid()), /reduced: \(\) => reduced, stepped: true \}\);/,
    "reduced motion still stops the drift, and the layer is still the view's only one");
});
