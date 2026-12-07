// Run: node --test tests/test_ribbon_frames.mjs
// Ribbon's frame pacing: the view draws in one loop, and its slow background drift takes its
// poses in that loop too (two 30 Hz clocks fill every frame of a 60 Hz screen: see
// web/shared/backdrop.js and the Album view).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRIFT_FPS, DRIFT_STEP_MS, driftDue } from "../web/views/ribbon/clock.js";

const ribbon = () => readFileSync(new URL("../web/views/ribbon/ribbon.js", import.meta.url), "utf8");

test("the drift's clock: 30 poses a second, one per frame of a 30 Hz loop", () => {
  assert.equal(DRIFT_FPS, 30);
  assert.equal(DRIFT_STEP_MS, 1000 / 30);
  // a 60 Hz loop: every other frame, as the backdrop's own 30 Hz gate did
  let at = -1e9, poses = 0;
  for (let i = 0; i < 60; i++) {
    const now = (i * 1000) / 60;
    if (driftDue(now, at)) { at = now; poses++; }
  }
  assert.equal(poses, 30);
  // a 30 Hz loop (Balanced's cap): every frame, never skipped
  at = -1e9; poses = 0;
  for (let i = 0; i < 30; i++) {
    const now = (i * 1000) / 30;
    if (driftDue(now, at)) { at = now; poses++; }
  }
  assert.equal(poses, 30);
});

test("the drift's clock: not twice in one frame, not slower than 30 a second", () => {
  assert.equal(driftDue(0, 0), false, "just posed");
  assert.equal(driftDue(DRIFT_STEP_MS - 4.001, 0), false, "a hair too early");
  assert.equal(driftDue(DRIFT_STEP_MS - 4, 0), true, "the slack that absorbs 60 Hz jitter");
  assert.equal(driftDue(DRIFT_STEP_MS, 0), true);
  assert.equal(driftDue(60000, 0), true, "a long gap catches up with one pose, not a burst");
  // every pose from a 60 Hz clock is at least a step (less the slack) after the one before
  let at = 0;
  for (let i = 1; i < 600; i++) {
    const now = (i * 1000) / 60;
    if (driftDue(now, at)) {
      assert.ok(now - at >= DRIFT_STEP_MS - 4, `pose at ${now} after ${at}`);
      at = now;
    }
  }
});

test("the view draws in one loop, and the drift is posed in a frame it draws", () => {
  const js = ribbon();
  assert.match(js, /createBackdrop\(\{ still: bdStill, stepped: true \}\)/, "no loop of its own");
  assert.ok(!js.includes("mountBackdrop("), "the layer is this view's, stepped by its own frame");
  assert.equal((js.match(/startVisibleLoop\(/g) || []).length, 1, "one requestAnimationFrame loop");
  const frame = js.slice(js.indexOf("function frame(now)"), js.indexOf("const cardClock"));
  const gate = frame.indexOf("if (!gate(now)) return;");
  const step = frame.indexOf("backLayer.step(now)");
  assert.ok(gate > 0 && step > gate, "the drift is posed only on a frame the view draws");
  assert.match(frame, /if \(driftDue\(now, driftAt\)\) \{ driftAt = now; backLayer\.step\(now\); \}/,
    "and at 30 Hz, never twice in one frame");
});

test("the canvas is drawn only on the frames the gate lets through", () => {
  const js = ribbon();
  const frame = js.slice(js.indexOf("function frame(now)"), js.indexOf("const cardClock"));
  const gate = frame.indexOf("if (!gate(now)) return;");
  assert.ok(gate > 0);
  assert.ok(frame.indexOf("ctx.clearRect(") > gate, "the trail is cleared after the gate");
  assert.ok(frame.indexOf("gate.setFps(quietCap(") < gate, "the cap is set before the gate is asked");
});

test("the backdrop keeps the look it had: still, url override, settings, track, playback", () => {
  const js = ribbon();
  assert.match(js, /const bdStill = params\.has\("still"\) && params\.get\("still"\) !== "0";/);
  assert.match(js, /const bdUrlMode = backgroundsFor\("ribbon"\)\.includes\(params\.get\("bg"\)\) \? params\.get\("bg"\) : null;/);
  assert.match(js, /mode: bdUrlMode \|\| backgroundMode\(ag\.settings, "ribbon"\), track: ag\.track,/);
  for (const ev of ["settings", "track", "playback"]) {
    assert.match(js, new RegExp(`ag\\.on\\("${ev}", syncBackdrop\\)`), `${ev} re-syncs the backdrop`);
  }
  assert.match(js, /mq\.addEventListener\("change", syncBackdrop\)/, "reduced motion re-syncs it too");
});
