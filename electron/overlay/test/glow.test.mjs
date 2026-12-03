// Pure glow logic: level smoothing, springs, beat flare, cross-fade, pause fade.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULTS, DEFAULT_PALETTE, GlowModel, Crossfade, smoothLevel, springAt, springStep, paletteOf, easeInOut,
} from "../renderer/glow.mjs";

const PAL_A = ["#ff0000", "#00ff00", "#0000ff"];
const PAL_B = ["#111111", "#222222", "#333333"];
const track = (id, palette = PAL_A) => ({ id, title: "Made Up", palette, color: palette[0] });

// Run the model frame by frame (16 ms) from t0 to t1, calling onFrame(out, t).
function run(m, t0, t1, onFrame = () => {}, frameMs = 16) {
  let out;
  for (let t = t0; t <= t1; t += frameMs) {
    out = m.step(t);
    onFrame(out, t);
  }
  return out;
}

function playingModel(now = 0, opts) {
  const m = new GlowModel(opts);
  m.setConnected(true, now);
  m.setTrack(track("t1"), now);
  m.setPlayback(true, now);
  return m;
}

// -- level smoothing ------------------------------------------------------------------
test("smoothLevel: fast attack, slower release, no change for dt <= 0", () => {
  const up = smoothLevel(0, 1, 40, 40, 220);
  const down = smoothLevel(1, 0, 40, 40, 220);
  assert.ok(Math.abs(up - (1 - Math.exp(-1))) < 1e-9);
  assert.ok(1 - down < up, "release is slower than attack");
  assert.equal(smoothLevel(0.3, 1, 0), 0.3);
  assert.equal(smoothLevel(0.3, 1, -5), 0.3);
  let x = 0;
  for (let i = 0; i < 100; i++) x = smoothLevel(x, 0.8, 16);
  assert.ok(Math.abs(x - 0.8) < 1e-6, "converges to the target");
});

// -- springs ---------------------------------------------------------------------------
test("springAt overshoots slightly, then settles at 1", () => {
  let peak = 0;
  for (let t = 0; t <= 1000; t += 1) peak = Math.max(peak, springAt(t));
  assert.ok(peak > 1.05 && peak < 1.2, `peak ${peak}`);
  assert.equal(springAt(0), 0);
  assert.ok(Math.abs(springAt(800) - 1) < 0.01);
  // critically damped and overdamped never overshoot
  for (const damping of [2 * Math.sqrt(300), 60]) {
    let max = 0;
    for (let t = 0; t <= 2000; t += 5) max = Math.max(max, springAt(t, { stiffness: 300, damping }));
    assert.ok(max <= 1 + 1e-9);
  }
});

test("springStep matches the closed form", () => {
  let s = { x: 0, v: 0 };
  for (let t = 16; t <= 600; t += 16) {
    s = springStep(s, 1, 16, DEFAULTS.spring);
    assert.ok(Math.abs(s.x - springAt(t, DEFAULTS.spring)) < 0.01, `t=${t}: ${s.x} vs ${springAt(t)}`);
  }
});

test("springStep clamps huge frame gaps (no explosion after sleep)", () => {
  const s = springStep({ x: 0, v: 0 }, 1, 60000);
  assert.ok(Number.isFinite(s.x) && Math.abs(s.x) < 2);
});

// -- palettes and cross-fade -------------------------------------------------------------------
test("paletteOf: palette, then color, then default", () => {
  assert.deepEqual(paletteOf({ palette: PAL_A }), PAL_A);
  assert.deepEqual(paletteOf({ palette: ["#abc"], color: "#abc" }), ["#abc", "#abc", "#abc"]);
  assert.deepEqual(paletteOf({ color: "#123456" }), ["#123456", "#123456", "#123456"]);
  assert.deepEqual(paletteOf({ palette: ["red", "url(x)"] }), [...DEFAULT_PALETTE]);
  assert.equal(paletteOf(null), null);
});

test("crossfade: 800 ms, weights always sum to 1, eased", () => {
  const f = new Crossfade(800);
  f.set(PAL_A, 0);
  assert.deepEqual(f.weights(), [1, 0]);
  f.set(PAL_B, 1000);
  assert.deepEqual(f.weights(), [1, 0], "starts fully on the old palette");
  for (const t of [1100, 1400, 1600, 1799]) {
    f.advance(t);
    const [a, b] = f.weights();
    assert.ok(Math.abs(a + b - 1) < 1e-12);
    assert.ok(b > 0 && b < 1, `mid-fade at ${t}`);
  }
  f.advance(1400 + 0); // going back in time changes nothing
  f.advance(1800);
  assert.deepEqual(f.weights(), [0, 1]);
  assert.ok(f.done);
  assert.equal(f.palettes[0], null, "old slot is freed once the fade is done");
  f.advance(1400);
  assert.ok(Math.abs(easeInOut(0.5) - 0.5) < 1e-12);
});

test("crossfade: same palette again does nothing; a change mid-fade never jumps more than half", () => {
  const f = new Crossfade(800);
  f.set(PAL_A, 0);
  assert.equal(f.set(PAL_A.slice(), 10), false);
  f.set(PAL_B, 100);
  f.advance(300); // 25 % into A -> B
  const before = f.weights();
  const C = ["#444444", "#555555", "#666666"];
  f.set(C, 300);
  // B (25 %) is replaced by C at the same weight: A keeps 75 %.
  assert.deepEqual(f.weights(), before);
  assert.equal(f.palettes[f.target], C);
  f.advance(300 + 800);
  assert.ok(f.done);
  assert.deepEqual(f.palettes[f.target], C);
});

test("model: track change cross-fades over 800 ms; the first palette appears without a fade", () => {
  const m = playingModel(0);
  run(m, 0, 1000);
  let out = m.step(1000);
  assert.deepEqual(out.weights.map(Math.round), [1, 0]);
  m.setTrack(track("t2", PAL_B), 1000);
  out = run(m, 1016, 1400);
  assert.ok(out.weights[1] > 0.2 && out.weights[1] < 0.8, `mid ${out.weights}`);
  out = run(m, 1416, 1816);
  assert.deepEqual(out.weights, [0, 1]);
  assert.deepEqual(out.palettes[1], PAL_B);
});

// -- brightness --------------------------------------------------------------------------------
test("no audio at all: steady glow", () => {
  const m = playingModel(0);
  const out = run(m, 0, 3000);
  assert.ok(Math.abs(out.brightness - DEFAULTS.steady) < 1e-3);
  assert.equal(out.flare, 0);
  assert.equal(out.visibility, 1);
  assert.equal(out.settled, true, "nothing to animate: the frame loop can stop");
});

test("brightness follows the level with a springy overshoot, then settles", () => {
  const m = playingModel(0);
  run(m, 0, 1000);
  // Level jumps from silence to loud and stays there.
  let peak = -Infinity;
  for (let t = 1000; t <= 3000; t += 33) {
    m.setAudio({ level: 1, beat: false }, t);
    for (let f = t; f < t + 33; f += 11) peak = Math.max(peak, m.step(f).brightness);
  }
  const target = DEFAULTS.floor + DEFAULTS.range * 1;
  assert.ok(peak > target + 0.005, `overshoots: peak ${peak} target ${target}`);
  assert.ok(peak < target + 0.15, `only slightly: ${peak}`);
  const settled = m.step(3000).brightness;
  assert.ok(Math.abs(settled - target) < 0.01, `settles at ${settled}`);
});

test("quiet audio dims below the steady glow; audio stopping returns to steady", () => {
  const m = playingModel(0);
  for (let t = 0; t <= 2000; t += 33) {
    m.setAudio({ level: 0, beat: false }, t);
    m.step(t);
  }
  assert.ok(Math.abs(m.step(2000).brightness - DEFAULTS.floor) < 0.02);
  const out = run(m, 2016, 4000); // no more audio messages
  assert.ok(Math.abs(out.brightness - DEFAULTS.steady) < 0.01);
});

test("bad audio values are ignored safely", () => {
  const m = playingModel(0);
  m.setAudio({ level: "loud", beat: "yes" }, 0);
  m.setAudio({ level: 7 }, 10);
  m.setAudio(null, 20);
  const out = run(m, 0, 200);
  assert.ok(Number.isFinite(out.brightness));
  assert.equal(m.lastBeatMs, -Infinity, "beat must be literally true");
});

// -- flare -----------------------------------------------------------------------------------------
test("beat flare: quick rise with overshoot, gone before the next beat at 120 BPM", () => {
  const m = playingModel(0);
  run(m, 0, 500);
  m.setAudio({ level: 0.4, beat: true }, 500);
  let peak = 0;
  let peakAt = 0;
  let min = 0;
  run(m, 500, 1000, (out, t) => {
    if (out.flare > peak) { peak = out.flare; peakAt = t; }
    if (t > peakAt) min = Math.min(min, out.flare);
  }, 4);
  assert.ok(peak > 0.9, `peak ${peak}`);
  assert.ok(peak < 1.25, `overshoot stays slight: ${peak}`);
  assert.ok(peakAt - 500 < 150, `peaks fast (${peakAt - 500} ms)`);
  assert.ok(min < 0 && min > -0.25, `springs back past rest a little (${min})`);
  assert.ok(Math.abs(m.step(1000).flare) < 0.05, "settled within 500 ms");
});

test("beats closer than the minimum gap make one flare; no flare while paused", () => {
  const m = playingModel(0);
  m.setAudio({ level: 0.5, beat: true }, 100);
  m.setAudio({ level: 0.5, beat: true }, 150);
  assert.equal(m.lastBeatMs, 100);
  m.setAudio({ level: 0.5, beat: true }, 400);
  assert.equal(m.lastBeatMs, 400);
  m.setPlayback(false, 500);
  m.setAudio({ level: 0.5, beat: true }, 800);
  assert.equal(m.lastBeatMs, 400);
});

// -- reduced motion ----------------------------------------------------------------------------------
test("reduced motion: steady glow, no flare, no overshoot", () => {
  const m = playingModel(0);
  m.setReducedMotion(true);
  let max = 0;
  for (let t = 0; t <= 2000; t += 33) {
    m.setAudio({ level: t % 500 < 40 ? 1 : 0.1, beat: t % 500 < 33 }, t);
    const out = m.step(t);
    assert.equal(out.flare, 0);
    max = Math.max(max, out.brightness);
  }
  assert.ok(max <= DEFAULTS.steady + 1e-9, `never above steady: ${max}`);
  assert.ok(Math.abs(m.step(2000).brightness - DEFAULTS.steady) < 1e-3);
  assert.equal(m.lastBeatMs, -Infinity);
});

// -- show / fade timers ---------------------------------------------------------------------------------
test("fades in when playing, stays 5 s after pause, then fades out; resumes fade back in", () => {
  const m = playingModel(0);
  let out = run(m, 0, 300);
  assert.ok(out.visibility > 0 && out.visibility < 1, "fading in");
  out = run(m, 316, 1000);
  assert.equal(out.visibility, 1);

  m.setPlayback(false, 1000);
  out = run(m, 1000, 5990);
  assert.equal(out.visibility, 1, "still shown 4.99 s after pausing");
  assert.equal(out.wakeAtMs, 6000, "renderer is told when the timer fires");
  out = run(m, 6006, 6006 + 700);
  assert.ok(out.visibility < 1 && out.visibility > 0, "fading out");
  out = run(m, 6006 + 716, 6000 + DEFAULTS.fadeOutMs + 32);
  assert.equal(out.visibility, 0);
  assert.equal(out.shown, false);

  m.setPlayback(true, 8000);
  out = run(m, 8000, 8000 + DEFAULTS.fadeInMs + 32);
  assert.equal(out.visibility, 1);
});

test("a short pause does not fade; repeated paused messages don't restart the timer", () => {
  const m = playingModel(0);
  run(m, 0, 1000);
  m.setPlayback(false, 1000);
  run(m, 1000, 3000);
  m.setPlayback(false, 3000); // heartbeat while paused
  let out = run(m, 3016, 5990);
  assert.equal(out.visibility, 1);
  out = run(m, 6006, 6006 + 2000);
  assert.equal(out.visibility, 0, "5 s counted from the first pause");

  const m2 = playingModel(0);
  run(m2, 0, 1000);
  m2.setPlayback(false, 1000);
  run(m2, 1000, 4000);
  m2.setPlayback(true, 4000);
  out = run(m2, 4000, 12000);
  assert.equal(out.visibility, 1);
});

test("starting while paused, or with nothing playing, shows nothing", () => {
  const m = new GlowModel();
  m.setConnected(true, 0);
  m.setTrack(track("t1"), 0);
  m.setPlayback(false, 0);
  assert.equal(run(m, 0, 2000).visibility, 0);

  const n = new GlowModel();
  n.setConnected(true, 0);
  n.setTrack(null, 0);
  n.setPlayback(false, 0);
  assert.equal(run(n, 0, 2000).visibility, 0);
});

test("frame loop can rest: constant audio settles, stale audio and hidden state are timed", () => {
  const m = playingModel(0);
  let out;
  for (let t = 0; t <= 3000; t += 33) {
    m.setAudio({ level: 0.5, beat: false }, t);
    out = m.step(t);
  }
  assert.equal(out.settled, true, "steady level, nothing moving");
  assert.equal(out.wakeAtMs, 2970 + DEFAULTS.audioStaleMs + 1, "wake when audio goes stale");
  out = run(m, 3800, 5000);
  assert.ok(Math.abs(out.brightness - DEFAULTS.steady) < 1e-3, "back to the steady glow");

  m.setPlayback(false, 5000);
  run(m, 5000, 5000 + 5000 + DEFAULTS.fadeOutMs + 50);
  assert.equal(m.isHidden(12000), true);
  m.setAudio({ level: 0, beat: false }, 12000);
  out = m.step(12010);
  assert.equal(out.settled, true);
  assert.equal(out.wakeAtMs, null);
  m.setPlayback(true, 12100);
  assert.equal(m.isHidden(12100), false);
});

test("feed lost or track gone counts as paused: fade after 5 s", () => {
  const m = playingModel(0);
  run(m, 0, 1000);
  m.setConnected(false, 1000);
  assert.equal(run(m, 1000, 5900).visibility, 1);
  assert.equal(run(m, 5916, 8000).visibility, 0);

  const n = playingModel(0);
  run(n, 0, 1000);
  n.setTrack(null, 1000);
  assert.equal(run(n, 1000, 5900).visibility, 1);
  assert.equal(run(n, 5916, 8000).visibility, 0);
});
