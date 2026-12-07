import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ambientDue, AMBIENT_STEP_MS } from "../web/views/constellation/ambient.js";
import { fieldPose } from "../web/shared/backdrop.js";

const js = readFileSync(new URL("../web/views/constellation/constellation.js", import.meta.url), "utf8");

// count how many frames of a loop at `hz` (with optional jitter) take a new pose in one second
function posesPerSecond(hz, jitter = 0) {
  let last = -1e9, n = 0;
  for (let i = 0; i < hz; i++) {
    const now = i * (1000 / hz) + (i % 2 ? jitter : -jitter);
    if (ambientDue(now, last)) { last = now; n++; }
  }
  return n;
}

test("the background's fields take a new pose at 30 Hz from a 60 Hz loop, every other frame", () => {
  assert.equal(posesPerSecond(60), 30);
  assert.equal(posesPerSecond(60, 1.5), 30);
  assert.ok(AMBIENT_STEP_MS > 30 && AMBIENT_STEP_MS < 34, "a 30 Hz step");
});

test("faster loops (ProMotion 120 Hz) also pose about 30 times a second", () => {
  const n = posesPerSecond(120);
  assert.ok(n >= 29 && n <= 31, `${n}`);
});

test("a slower loop (Balanced's 30 fps) poses on every frame it draws", () => {
  assert.equal(posesPerSecond(30), 30);
  assert.equal(posesPerSecond(20), 20);
});

// Frames of one second of a `hz` loop on which something writes the screen: the view's canvas, and
// the background's fields, when the fields' clock begins `offsetFrames` frames after the view's
// (0 = one shared clock; 1 = the background's own loop, which started a frame later).
function writtenFrames(hz, offsetFrames) {
  const step = 1000 / hz;
  let viewAt = -1e9, fieldAt = -1e9, n = 0;
  for (let i = 0; i < hz; i++) {
    const now = i * step;
    let wrote = false;
    if (ambientDue(now, viewAt)) { viewAt = now; wrote = true; }
    if (i >= offsetFrames) {
      const t = now - offsetFrames * step;
      if (ambientDue(t, fieldAt)) { fieldAt = t; wrote = true; }
    }
    if (wrote) n++;
  }
  return n;
}

test("two 30 Hz clocks of their own fill every frame of a 60 Hz screen; one writes every other frame", () => {
  assert.equal(writtenFrames(60, 0), 30, "the view's clock and the fields' in the same frame");
  assert.equal(writtenFrames(60, 1), 60, "out of phase: the compositor paints the screen twice as often");
});

test("constellation.js steps the background's drift from its own loop, with one 30 Hz clock", () => {
  const frame = js.slice(js.indexOf("function frame(now)"), js.indexOf("startVisibleLoop(frame)"));
  assert.match(frame, /const ambient = ambientDue\(now, ambientAt\)/, "one ambient clock");
  assert.match(frame, /if \(ambient\) backLayer\.step\(now\)/, "the drift takes its pose in that frame");
  assert.match(js, /createBackdrop\(\{ still: bdStill, stepped: true \}\)/, "the background runs no loop of its own");
  assert.doesNotMatch(js, /mountBackdrop\(/, "mountBackdrop would give it one");
  assert.equal((js.match(/startVisibleLoop\(/g) || []).length, 1, "one loop for the whole view");
});

// The whole point of the change: the background's fields are written in the frames the view draws,
// and their poses are the ones they had at the same moment before (only the frames they land on
// changed), so the drifting look is untouched.
test("constellation.js poses the fields at the same times as before (`now`, not a frame count)", () => {
  const tail = js.slice(js.indexOf("const bdStill = params.has"));
  assert.match(tail, /const bdStill = params\.has\("still"\) && params\.get\("still"\) !== "0"/, "?still freezes the drift, as mountBackdrop did");
  assert.match(tail, /backgroundsFor\("constellation"\)\.includes\(bdBg\)/, "?bg= still overrides the setting");
  assert.match(tail, /mode: bdUrlMode \|\| backgroundMode\(ag\.settings, "constellation"\)/, "the setting otherwise");
  assert.match(tail, /playing: !\(ag\.playback && ag\.playback\.playing === false\)/, "the video follows playback");
  // A pose is a function of the absolute time it is given: drawing half as many frames changes
  // which frames show a pose, not where the fields are at a given moment.
  assert.notDeepEqual(fieldPose(0, 1000), fieldPose(0, 5000));
});
