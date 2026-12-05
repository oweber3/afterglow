import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { glowDue, GLOW_STEP_MS } from "../web/views/album/motion.js";

// count how many frames of a loop at `hz` (with optional jitter) write the glow in one second
function writesPerSecond(hz, jitter = 0) {
  let last = -1e9, n = 0;
  for (let i = 0; i < hz; i++) {
    const now = i * (1000 / hz) + (i % 2 ? jitter : -jitter);
    if (glowDue(now, last)) { last = now; n++; }
  }
  return n;
}

test("the glow is written at 30 Hz from a 60 Hz loop, every other frame", () => {
  assert.equal(writesPerSecond(60), 30);
  assert.equal(writesPerSecond(60, 1.5), 30);
});

test("faster loops (ProMotion 120 Hz) still write about 30 times a second", () => {
  const n = writesPerSecond(120);
  assert.ok(n >= 29 && n <= 31, `${n}`);
});

test("a slow loop writes on every frame", () => {
  assert.equal(writesPerSecond(30), 30);
  assert.equal(writesPerSecond(20), 20);
  assert.ok(GLOW_STEP_MS > 30 && GLOW_STEP_MS < 34);
});

test("album.js spaces out the glow writes but still smooths every frame", () => {
  const js = readFileSync(new URL("../web/views/album/album.js", import.meta.url), "utf8");
  const fn = js.slice(js.indexOf("function motionFrame"), js.indexOf("const coverEl"));
  assert.ok(fn.indexOf("smoothStep(") < fn.indexOf("glowDue("), "the level is smoothed before the gate");
  assert.ok(fn.indexOf("glowDue(") < fn.indexOf('setStyle(glowsEl, "transform"'), "the gate is before the write");
});
