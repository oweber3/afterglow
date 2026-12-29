// Run: node --test tests/test_bubbles_frames.mjs
// Bubbles' frame pacing: with a "color" or "cover" background the backdrop's drifting fields take
// their poses in this view's own frame loop (shared/backdrop.js `stepped`), never in a second
// requestAnimationFrame loop. Two 30 Hz clocks out of phase fill every frame of a 60 Hz screen, so
// the page draws twice as often for the same picture (see the top of that file).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MOUNT = 'const backLayer = mountBackdrop(ag, "bubbles", ';
const bubbles = () => readFileSync(new URL("../web/views/bubbles/bubbles.js", import.meta.url), "utf8")
  .replace(/\r\n/g, "\n");
const mountLine = (js) => js.slice(js.indexOf(MOUNT), js.indexOf("\n", js.indexOf(MOUNT)));

test("bubbles: one loop, and the backdrop it mounts runs none of its own", () => {
  const js = bubbles();
  assert.equal((js.match(/startVisibleLoop\(/g) || []).length, 1, "one requestAnimationFrame loop");
  assert.ok(js.includes(MOUNT), "the view's own layer, not a bare mountBackdrop call");
  assert.equal((js.match(/mountBackdrop\(/g) || []).length, 1);
  assert.match(mountLine(js), /stepped: true/, "no drift loop of its own");
});

test("bubbles: the drift is posed after the frame gate, at 30 Hz", () => {
  const js = bubbles();
  const gate = js.indexOf("if (!gate(now)) return;");
  assert.ok(gate > 0, "the loop still skips the frames it does not draw");
  const frame = js.slice(gate);
  assert.ok(frame.indexOf("backLayer.step(now)") < frame.indexOf("updateHeader();"),
    "posed on a frame the view draws, never one it skips");
  assert.match(frame, /if \(now - driftAt >= DRIFT_STEP_MS - 4\) \{ driftAt = now; backLayer\.step\(now\); \}/,
    "one pose per 33 ms, never twice in one frame");
  assert.match(js, /const DRIFT_STEP_MS = 1000 \/ 30;/, "the clock the backdrop's own loop ran on");
});

test("bubbles: the backdrop keeps the look it had", () => {
  const opts = mountLine(bubbles());
  assert.match(opts, /reduced,/, "reduced motion still stops the drift");
  assert.match(opts, /modeFor: \(\) => \{ const m = bgOpt\.get\(\); return m === "color" \|\| m === "pools" \|\| m === "cover" \? m : "black"; \}/,
    "still \"color\", \"pools\" and \"cover\" only, the rest is this view's own background");
});
