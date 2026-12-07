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

// Frames of one second of a `hz` loop on which the glow or the backdrop's drift writes something,
// when the drift's clock begins `offsetFrames` frames after the glow's. 0 = one shared clock (the
// glow and the drift write in the same frame); 1 = two 30 Hz grids of their own, as they were
// (the glow's clock, and the backdrop's own loop, which started a frame later).
function ambientFrames(hz, offsetFrames) {
  const step = 1000 / hz;
  let glowAt = -1e9, driftAt = -1e9, n = 0;
  for (let i = 0; i < hz; i++) {
    const now = i * step;
    let wrote = false;
    if (glowDue(now, glowAt)) { glowAt = now; wrote = true; }
    if (i >= offsetFrames) {
      const t = now - offsetFrames * step;
      if (glowDue(t, driftAt)) { driftAt = t; wrote = true; }
    }
    if (wrote) n++;
  }
  return n;
}

test("one ambient clock writes on half the frames of a 60 Hz screen; two grids of their own fill every frame", () => {
  assert.equal(ambientFrames(60, 0), 30, "glow and drift in the same frame");
  assert.equal(ambientFrames(60, 1), 60, "a write on every frame: the compositor composites the screen twice as often");
});

test("album.js spaces out the glow writes but still smooths every frame", () => {
  const js = readFileSync(new URL("../web/views/album/album.js", import.meta.url), "utf8");
  const fn = js.slice(js.indexOf("function motionFrame"), js.indexOf("const coverEl"));
  assert.ok(fn.indexOf("smoothStep(") < fn.indexOf("if (!due)"), "the level is smoothed before the gate");
  assert.ok(fn.indexOf("if (!due)") < fn.indexOf('setStyle(glowsEl, "transform"'), "the gate is before the write");
});

// The glow and the backdrop's drifting colour fields are both slow motion, and both are written in
// the same frame: two 30 Hz grids of their own would fill every frame of a 60 Hz screen, and the
// compositor then composites the screen twice as often for the same picture.
test("album.js writes the glow and the backdrop drift in one frame (one 30 Hz clock)", () => {
  const js = readFileSync(new URL("../web/views/album/album.js", import.meta.url), "utf8");
  const frame = js.slice(js.indexOf("function frame(now)"), js.indexOf('ag.on("track"'));
  assert.match(frame, /const ambient = glowDue\(now, ambientAt\)/, "one ambient clock");
  assert.match(frame, /motionFrame\(now, dt, ambient\)/, "the glow follows it");
  assert.match(frame, /if \(ambient\) backLayer\.step\(now\)/, "and so does the drift, in the same frame");
  assert.match(js, /createBackdrop\(\{ still: bdStill, stepped: true \}\)/, "the backdrop runs no loop of its own");
  assert.equal((js.match(/startVisibleLoop\(/g) || []).length, 1, "one loop for the whole view");
});
