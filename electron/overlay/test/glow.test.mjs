// Pure glow logic: level smoothing, springs, beat flare, cross-fade, pause fade.
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULTS, DEFAULT_PALETTE, GlowModel, Crossfade, smoothLevel, springAt, springStep, paletteOf, sidesOf, easeInOut,
  perimeterPoint, edgeHeads, normStyle, Ramp, pulseLayers, ambientLayers, energyOf,
  hexToOklab, oklabToHex, vivid, glowTone, mixOklab, ringStops, ambientColorAt, ambientRingStops, ambientEdgeStops,
  fadeAt, fadeStops, cometAt, layerDepths, LOOK,
  DRIFT_WAVES, driftPhases, driftSpeedAt, driftSample,
} from "../../../web/shared/overlay/glow.mjs";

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

// The original tests describe the pulse style; orbit tests pass { style: "orbit" }.
function playingModel(now = 0, opts = { style: "pulse" }) {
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

// -- orbit style: perimeter geometry --------------------------------------------------------------
const LAND = [2560, 1440];
const PORT = [1080, 1920];

function near(a, b) {
  assert.equal(a.edge, b.edge);
  assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

test("perimeterPoint: corners and edges, landscape and portrait, clockwise from top-left", () => {
  const [w, h] = LAND; // perimeter 8000
  near(perimeterPoint(0, w, h), { edge: "t", x: 0, y: 0 });
  near(perimeterPoint(1280 / 8000, w, h), { edge: "t", x: 1280, y: 0 });
  near(perimeterPoint(2560 / 8000, w, h), { edge: "r", x: 2560, y: 0 });
  near(perimeterPoint(0.5, w, h), { edge: "b", x: 2560, y: 1440 });
  near(perimeterPoint(0.75, w, h), { edge: "b", x: 560, y: 1440 });
  near(perimeterPoint(7000 / 8000, w, h), { edge: "l", x: 0, y: 1000 }); // 440 px up from the bottom-left corner
  near(perimeterPoint(1.25, w, h), perimeterPoint(0.25, w, h));
  near(perimeterPoint(-0.25, w, h), perimeterPoint(0.75, w, h));

  const [pw, ph] = PORT; // perimeter 6000
  near(perimeterPoint(1080 / 6000, pw, ph), { edge: "r", x: 1080, y: 0 });
  near(perimeterPoint(0.5, pw, ph), { edge: "b", x: 1080, y: 1920 });
  near(perimeterPoint(0.6, pw, ph), { edge: "b", x: 480, y: 1920 });
});

test("perimeterPoint: constant speed along the edges, not constant angle", () => {
  for (const [w, h] of [LAND, PORT]) {
    const n = 2000;
    const p = 2 * (w + h);
    let prev = perimeterPoint(0, w, h);
    const onEdge = { t: 0, r: 0, b: 0, l: 0 };
    for (let i = 1; i <= n; i++) {
      const pt = perimeterPoint(i / n, w, h);
      onEdge[pt.edge]++;
      const step = Math.abs(pt.x - prev.x) + Math.abs(pt.y - prev.y); // path length, also round a corner
      assert.ok(Math.abs(step - p / n) < 1e-6, `${w}x${h} step ${i}: ${step}`);
      prev = pt;
    }
    // Time on an edge is proportional to its length (a constant angle would give
    // the short edges far more than their share on a 16:9 or 9:16 screen).
    assert.ok(Math.abs(onEdge.t / n - w / p) < 0.002, `${w}x${h}: top ${onEdge.t / n} vs ${w / p}`);
    assert.ok(Math.abs(onEdge.r / n - h / p) < 0.002);
  }
});

test("edgeHeads: head distance per edge; a tail runs back round the corner", () => {
  const [w, h] = LAND; // 8000
  const e = edgeHeads((w + 100) / 8000, w, h); // head 100 px down the right edge
  assert.ok(Math.abs(e.r - 100) < 1e-6);
  assert.ok(Math.abs(e.t - (w + 100)) < 1e-6, "top edge: head is 100 px past its end, so the tail shows there");
  assert.ok(Math.abs(e.b - (8000 - h + 100)) < 1e-6, "bottom edge not reached yet (far round the lap)");
  const tail = 1200;
  const shows = (u, len) => u < len + tail;
  assert.equal(shows(e.r, h), true);
  assert.equal(shows(e.t, w), true);
  assert.equal(shows(e.b, w), false);
  assert.equal(shows(e.l, h), false);

  // Portrait: a 1200 px tail behind a head 100 px down the right edge covers
  // the whole (1080 px) top edge and reaches the top of the left edge.
  const [pw, ph] = PORT;
  const q = edgeHeads((pw + 100) / 6000, pw, ph);
  assert.equal(shows(q.t, pw), true);
  assert.ok(Math.abs(q.l - (pw + ph + 100)) < 1e-6);
  assert.equal(shows(q.l, ph), true);
});

// -- orbit style: speed, beat push, brightness ---------------------------------------------------
test("orbit: one lap per lapMs at base speed with no audio; never settles (it moves)", () => {
  const m = playingModel(0, { style: "orbit" });
  const out = run(m, 0, 3500, () => {}, 10);
  assert.ok(Math.abs(out.phase - 0.5) < 0.005, `phase ${out.phase}`);
  assert.equal(out.speed, 1);
  assert.equal(out.orbit, 1);
  assert.equal(out.settled, false);
  assert.ok(DEFAULTS.lapMs >= 6000 && DEFAULTS.lapMs <= 8000);
});

function pushCurve(opts, sensitivity) {
  const m = playingModel(0, opts);
  if (sensitivity !== undefined) m.setBeatSensitivity(sensitivity);
  run(m, 0, 1000);
  m.setAudio({ level: 0.5, beat: true }, 1000);
  const speeds = [];
  run(m, 1000, 1800, (out, t) => speeds.push([t - 1000, out.speed]), 4);
  return speeds;
}

test("beat push: springy speed-up, eases back with a slight dip, never below minSpeed", () => {
  const s = pushCurve({ style: "orbit" });
  const [peakAt, peak] = s.reduce((a, b) => (b[1] > a[1] ? b : a));
  assert.ok(peak > 1.4 && peak < 2.2, `peak speed ${peak}`);
  assert.ok(peakAt > 40 && peakAt < 250, `peaks at ${peakAt} ms`);
  const dip = Math.min(...s.filter(([t]) => t > peakAt).map(([, v]) => v));
  assert.ok(dip < 1 && dip > 0.85, `springs past base a little (${dip})`);
  assert.ok(Math.abs(s[s.length - 1][1] - 1) < 0.02, "back to base speed");
  assert.ok(s.every(([, v]) => v >= DEFAULTS.minSpeed));
});

test("beat sensitivity scales the push and the flare; 0 turns beats off", () => {
  const peak = (sens) => Math.max(...pushCurve({ style: "orbit" }, sens).map(([, v]) => v));
  assert.ok(peak(1) > peak(0.7) && peak(0.7) > peak(0.3));
  assert.equal(peak(0), 1);
  const m = playingModel(0);
  m.setBeatSensitivity(0.35);
  m.setAudio({ level: 0.5, beat: true }, 100);
  let fl = 0;
  run(m, 100, 400, (out) => { fl = Math.max(fl, out.flare); }, 4);
  assert.ok(fl > 0.4 && fl < 0.65, `half-strength flare ${fl}`);
});

test("orbit with reduced motion: no orbiting, steady glow", () => {
  const m = playingModel(0, { style: "orbit" });
  m.setReducedMotion(true);
  let out = run(m, 0, 2000);
  assert.equal(out.orbit, 0);
  const phase = out.phase;
  for (let t = 2000; t < 4000; t += 33) m.setAudio({ level: 1, beat: true }, t);
  out = run(m, 2000, 4000);
  assert.equal(out.phase, phase, "comets don't move");
  assert.equal(out.speed, 1);
  assert.ok(Math.abs(out.brightness - DEFAULTS.steady) < 1e-3);
});

// -- style switching and settings ---------------------------------------------------------------------
test("normStyle accepts orbit/pulse/drift/ambient only", () => {
  assert.equal(normStyle("orbit"), "orbit");
  assert.equal(normStyle(" Pulse "), "pulse");
  assert.equal(normStyle(" Drift "), "drift");
  assert.equal(normStyle(" Ambient "), "ambient");
  assert.equal(normStyle("rainbow"), null);
  assert.equal(normStyle(3), null);
});

test("style switch cross-fades over styleFadeMs, both ways, without jumps", () => {
  const m = playingModel(0, { style: "orbit" });
  run(m, 0, 1000);
  m.setStyle("pulse");
  const ws = [];
  run(m, 1000, 2000, (out) => ws.push(out.orbit), 16);
  assert.ok(ws[0] > 0.99);
  assert.equal(ws[ws.length - 1], 0);
  const mid = ws[Math.round(DEFAULTS.styleFadeMs / 2 / 16)];
  assert.ok(mid > 0.3 && mid < 0.7, `half-way ${mid}`);
  for (let i = 1; i < ws.length; i++) assert.ok(Math.abs(ws[i] - ws[i - 1]) < 0.06, "no pop");
  const doneAt = ws.findIndex((w) => w === 0) * 16;
  assert.ok(Math.abs(doneAt - DEFAULTS.styleFadeMs) <= 32, `done at ${doneAt}`);

  m.setStyle("orbit");
  assert.ok(run(m, 2000, 2350).orbit > 0.3);
  m.setStyle("bogus"); // ignored
  assert.equal(run(m, 2366, 3000).orbit, 1);

  const r = new Ramp(700, 0);
  r.advance(0, 1);
  assert.equal(r.advance(350), 0.5);
  assert.equal(r.done, false);
  assert.equal(r.advance(700), 1);
  assert.equal(r.done, true);
});

test("starting in a style shows it at once (no fade at startup); orbit is the default", () => {
  assert.equal(new GlowModel({ style: "pulse" }).step(0).orbit, 0);
  assert.equal(new GlowModel({ style: "orbit" }).step(0).orbit, 1);
  assert.equal(new GlowModel({ style: "drift" }).step(0).drift, 1);
  assert.equal(new GlowModel({ style: "drift" }).step(0).orbit, 0);
  assert.equal(new GlowModel({ style: "ambient" }).step(0).ambient, 1);
  assert.equal(new GlowModel({ style: "ambient" }).step(0).orbit, 0);
  assert.equal(new GlowModel({ style: "ambient" }).step(0).drift, 0);
  assert.equal(new GlowModel().step(0).orbit, 1);
  // Settings arriving before anything is on screen also apply at once.
  const m = new GlowModel();
  m.setReducedMotion(true);
  assert.equal(m.step(0).orbit, 0);
  const n = new GlowModel({ style: "pulse" });
  n.setStyle("orbit");
  assert.equal(n.step(0).orbit, 1);
});

test("glow_enabled false fades out; glow_brightness is clamped 0..1", () => {
  const m = playingModel(0, { style: "orbit" });
  assert.equal(run(m, 0, 1000).visibility, 1);
  m.setEnabled(false);
  assert.equal(run(m, 1016, 1016 + DEFAULTS.fadeOutMs + 32).visibility, 0);
  m.setEnabled(true);
  assert.equal(run(m, 2600, 2600 + DEFAULTS.fadeInMs + 32).visibility, 1);
  m.setBrightness(0.4);
  assert.equal(m.step(3300).gain, 0.4);
  m.setBrightness(7);
  assert.equal(m.step(3316).gain, 1);
  m.setBrightness("x");
  assert.equal(m.step(3332).gain, 1);
});

// -- pulse: level drives intensity and reach, beats roll in -----------------------------------------
const brightAt = (level) => DEFAULTS.floor + DEFAULTS.range * level;

test("pulse layers: wide dynamic range from quiet to loud, reach grows with the level", () => {
  const quiet = pulseLayers({ brightness: brightAt(0.1) });
  const mid = pulseLayers({ brightness: brightAt(0.5) });
  const loud = pulseLayers({ brightness: brightAt(0.9) });
  for (const k of ["core", "halo", "bloom"]) {
    assert.ok(quiet[k] < mid[k] && mid[k] < loud[k], `${k} rises with the level`);
  }
  assert.ok(loud.halo / quiet.halo > 4, `halo range ${quiet.halo} -> ${loud.halo}`);
  assert.ok(loud.bloom / quiet.bloom > 15, `bloom (reach) range ${quiet.bloom} -> ${loud.bloom}`);
  assert.ok(quiet.core >= 0.5, "the border itself never goes dark");
  assert.equal(quiet.flare, 0, "no beat: the widest layer is off");
  assert.ok(Math.abs(energyOf(brightAt(0.9)) - 1) < 1e-9);
  assert.ok(energyOf(brightAt(1.2)) <= 1.15, "spring overshoot is capped");
});

test("pulse layers: a beat lifts every layer, the widest only through the wave", () => {
  const rest = pulseLayers({ brightness: brightAt(0.5) });
  const near = pulseLayers({ brightness: brightAt(0.5), flare: 1, wave: 0 });
  const far = pulseLayers({ brightness: brightAt(0.5), flare: 0, wave: 1 });
  assert.ok(near.halo > rest.halo + 0.3 && near.core > rest.core);
  assert.equal(near.flare, 0);
  assert.ok(far.flare > 0.7 && far.bloom > rest.bloom);
  assert.equal(far.halo, rest.halo, "the wave leaves the near layers alone");
});

test("beat wave: peaks after the flare (rolls inward), settles before the next beat at 120 BPM", () => {
  const m = playingModel(0);
  run(m, 0, 500);
  m.setAudio({ level: 0.4, beat: true }, 500);
  let fPeak = [0, 0];
  let wPeak = [0, 0];
  run(m, 500, 1000, (out, t) => {
    if (out.flare > fPeak[0]) fPeak = [out.flare, t];
    if (out.wave > wPeak[0]) wPeak = [out.wave, t];
  }, 4);
  assert.ok(wPeak[0] > 0.85 && wPeak[0] < 1.05, `wave peak ${wPeak[0]}`);
  assert.ok(wPeak[1] - fPeak[1] >= 50, `wave ${wPeak[1] - 500} ms after the beat, flare ${fPeak[1] - 500} ms`);
  assert.ok(wPeak[1] - 500 < 200, "still reads as part of the beat");
  assert.ok(Math.abs(m.step(900).wave) < 0.05, "settled within 400 ms");
});

test("beat wave follows sensitivity (0 = none) and is off in reduced motion", () => {
  const peakWave = (sens, reduced = false) => {
    const m = playingModel(0);
    m.setBeatSensitivity(sens);
    m.setReducedMotion(reduced);
    m.setAudio({ level: 0.5, beat: true }, 100);
    let w = 0;
    run(m, 100, 500, (out) => { w = Math.max(w, out.wave); }, 4);
    return w;
  };
  assert.ok(peakWave(1) > peakWave(0.7) && peakWave(0.7) > peakWave(0.3));
  assert.equal(peakWave(0), 0);
  assert.equal(peakWave(1, true), 0);
});

test("the frame loop keeps running until the wave has settled", () => {
  const m = playingModel(0);
  run(m, 0, 1000);
  m.setAudio({ level: 0.5, beat: true }, 1000);
  let lastBusy = 0;
  for (let t = 1000; t <= 1600; t += 4) {
    m.setAudio({ level: 0.5, beat: false }, t);
    const out = m.step(t);
    if (!out.settled) lastBusy = t;
    if (Math.abs(out.wave) > 1e-3) assert.equal(out.settled, false);
  }
  assert.ok(lastBusy > 1000 + DEFAULTS.waveDelayMs + DEFAULTS.waveHoldMs);
});

// -- look: colours, falloff, comet profile, depths -------------------------------------------------------
const chroma = (hex) => Math.hypot(hexToOklab(hex)[1], hexToOklab(hex)[2]);
const hue = (hex) => Math.atan2(hexToOklab(hex)[2], hexToOklab(hex)[1]);

test("OKLab round trip", () => {
  for (const c of ["#000000", "#ffffff", "#8a4fff", "#ff9f1c", "#2ec4b6", "#123456"]) {
    assert.equal(oklabToHex(hexToOklab(c)), c);
  }
  assert.ok(Math.abs(hexToOklab("#ffffff")[0] - 1) < 1e-3);
  assert.match(oklabToHex([0.7, 0.4, 0.4]), /^#[0-9a-f]{6}$/, "out of gamut is brought into sRGB");
});

test("vivid: dark colours lifted, near-whites kept coloured, hue kept, greys stay grey", () => {
  for (const c of ["#4b2a99", "#0b6e6a", "#c4470a", "#d9b8ff", "#ffe0a3", "#bff5ee", "#8a4fff"]) {
    const v = vivid(c);
    const L = hexToOklab(v)[0];
    assert.ok(L >= LOOK.minL - 0.01 && L <= LOOK.maxL + 0.01, `${c} -> ${v} L ${L}`);
    assert.ok(chroma(v) >= LOOK.minChroma - 0.02, `${c} -> ${v} stays coloured`);
    assert.ok(Math.abs(hue(v) - hue(c)) < 0.12, `${c} -> ${v} keeps its hue`);
  }
  assert.ok(chroma(vivid("#808080")) < 0.01, "grey stays grey");
  assert.ok(chroma(vivid("#ffffff")) < 0.01 && hexToOklab(vivid("#ffffff"))[0] <= LOOK.maxL + 0.01, "white is toned down");
});

test("glowTone: deeper and more saturated than the line colour", () => {
  for (const c of ["#d9b8ff", "#ffe0a3", "#8a4fff", "#2ec4b6"]) {
    assert.ok(chroma(glowTone(c)) >= chroma(vivid(c)) - 0.01, c);
    assert.ok(hexToOklab(glowTone(c))[0] <= LOOK.glowL[1] + 0.01, c);
  }
});

test("mixOklab: ends are the inputs", () => {
  assert.equal(mixOklab("#8a4fff", "#ff9f1c", 0), "#8a4fff");
  assert.equal(mixOklab("#8a4fff", "#ff9f1c", 1), "#ff9f1c");
});

test("ringStops: palette evenly along the perimeter, angles increase, no seam", () => {
  const pal = ["#ff0000", "#00ff00", "#0000ff"];
  for (const [w, h] of [[2560, 1440], [1080, 1920]]) {
    const { fromDeg, stops } = ringStops(pal, w, h, 200, 48);
    assert.equal(fromDeg, 200);
    assert.equal(stops.length, 49);
    assert.equal(stops[0][1], 0);
    assert.equal(stops[48][1], 360);
    assert.equal(stops[0][0], stops[48][0], "starts and ends on the same colour");
    for (let i = 1; i < stops.length; i++) assert.ok(stops[i][1] >= stops[i - 1][1]);
    // each palette colour sits at an equal share of the perimeter (stops 0, 16, 32)
    assert.equal(stops[16][0], vivid(pal[1]));
    assert.equal(stops[32][0], vivid(pal[2]));
  }
  const g = ringStops(pal, 2560, 1440, 200, 48, glowTone);
  assert.equal(g.stops[16][0], glowTone(pal[1]));
});

test("fade: 1 at the edge, 0 at the depth with zero slope, never rising", () => {
  assert.equal(fadeAt(0), 1);
  assert.equal(fadeAt(1), 0);
  assert.ok(fadeAt(0.999) < 1e-5, "no hard inner edge");
  let prev = 2;
  for (let t = 0; t <= 1; t += 0.01) {
    assert.ok(fadeAt(t) <= prev);
    prev = fadeAt(t);
  }
  const st = fadeStops(20);
  assert.equal(st.length, 20);
  assert.deepEqual(st[0], [0, 1]);
  assert.equal(st[19][0], 1);
  assert.ok(st[1][0] < 1 / 19, "denser near the edge");
});

test("comet profile: soft tail start, brightest at the head, soft lead, no jumps", () => {
  const pal = ["#8a4fff", "#4b2a99", "#d9b8ff"];
  const T = 1584;
  const P = 95;
  assert.equal(cometAt(T, T, P, pal)[1], 0, "tail fades in from nothing");
  assert.equal(cometAt(-P, T, P, pal)[1], 0, "light ahead fades out");
  assert.equal(cometAt(0, T, P, pal)[1], 1);
  let prev = cometAt(-P, T, P, pal)[1];
  for (let o = -P + 1; o <= T; o += 1) {
    const a = cometAt(o, T, P, pal)[1];
    assert.ok(Math.abs(a - prev) < 0.05, `no jump at ${o}`);
    assert.ok(a <= 1);
    prev = a;
  }
  assert.ok(cometAt(T - 10, T, P, pal)[1] < 0.001, "zero slope at the tail end");
  const head = cometAt(0, T, P, pal)[0];
  assert.ok(chroma(head) > 0.05, "the head stays coloured (not white)");
});

test("layer depths: whole px, grow with the border width, sized to the screen", () => {
  const a = layerDepths(2560, 1440, 4);
  const b = layerDepths(2560, 1440, 6);
  const c = layerDepths(2560, 1440, 8);
  for (const d of [a, b, c, layerDepths(1080, 1920, 6)]) {
    for (const k of ["halo", "bloom", "flare"]) assert.ok(Number.isInteger(d[k]) && d[k] > 0);
    assert.ok(d.halo < d.bloom && d.bloom < d.flare);
  }
  assert.ok(a.bloom < b.bloom && b.bloom < c.bloom);
  assert.equal(b.bloom, 144, "border 6 on 2560x1440 keeps the original bloom depth");
});

test("ringStops: the colours run all the way round at any screen size and start angle", () => {
  const pal = ["#ff0000", "#00ff00", "#0000ff"];
  const sizes = [[3840, 2160], [1536, 864], [1280, 720], [1920, 1080], [2560, 1440], [1080, 1920], [1440, 2560]];
  for (let w = 600; w <= 3840; w += 37) sizes.push([w, Math.round(w * 0.5625)]);
  for (const [w, h] of sizes) {
    for (const from of [0, 1, 3, 4, 7, 90, 200, 271, 359]) {
      const { stops } = ringStops(pal, w, h, from, 48);
      assert.equal(stops[0][1], 0);
      let maxGap = 0;
      for (let i = 1; i < stops.length; i++) maxGap = Math.max(maxGap, stops[i][1] - stops[i - 1][1]);
      assert.ok(maxGap < 60, `${w}x${h} from ${from}: gap ${maxGap}`);
    }
  }
});

// -- drift style: travelling wave pattern, surging speed, presets, determinism, reduced motion --------
test("drift: pattern travels continuously around the perimeter and wraps smoothly", () => {
  const m = playingModel(0, { style: "drift" });
  let prevPos = 0;
  let totalTravel = 0;
  const out = run(m, 0, 12000, (o, t) => {
    assert.equal(o.drift, 1);
    assert.equal(o.orbit, 0);
    assert.equal(o.settled, false);
    if (t > 0) {
      let dp = o.driftPos - prevPos;
      if (dp < 0) dp += 1;
      assert.ok(dp > 0 && dp < 0.02, `smooth step at t=${t}: dp=${dp}`);
      totalTravel += dp;
    }
    prevPos = o.driftPos;
  }, 16);
  assert.ok(totalTravel > 0.8 && totalTravel < 1.8, `total travel in 12s: ${totalTravel}`);
  assert.ok(out.driftPos >= 0 && out.driftPos < 1);
  // Spatial sample wraps seamlessly at u=0 and u=1 and varies along its length
  const a0 = driftSample(0, out.driftPos, out.driftTimeMs, out.driftPhases);
  const a1 = driftSample(1, out.driftPos, out.driftTimeMs, out.driftPhases);
  assert.ok(Math.abs(a0.alpha - a1.alpha) < 1e-12 && Math.abs(a0.halfWidth - a1.halfWidth) < 1e-12);
  let minA = 1, maxA = 0, minW = 10, maxW = 0;
  for (let i = 0; i < 200; i++) {
    const s = driftSample(i / 200, out.driftPos, out.driftTimeMs, out.driftPhases);
    minA = Math.min(minA, s.alpha); maxA = Math.max(maxA, s.alpha);
    minW = Math.min(minW, s.halfWidth); maxW = Math.max(maxW, s.halfWidth);
  }
  assert.ok(minA < 0.1 && maxA > 0.75, `alpha spans dim troughs to bright swells: ${minA}..${maxA}`);
  assert.ok(minW < 0.6 && maxW > 2.4, `thickness varies: ${minW}..${maxW}`);
});

test("drift: speed surges and eases smoothly within bounds; Calm/Normal/Lively scale travel and surge", () => {
  const stats = (sens) => {
    const m = playingModel(0, { style: "drift", beatSensitivity: sens });
    const speeds = [];
    run(m, 0, DEFAULTS.driftSurgePeriodMs * 2, (o, t) => { if (t > 0) speeds.push(o.driftSpeed); }, 16);
    const min = Math.min(...speeds), max = Math.max(...speeds);
    let maxJump = 0;
    for (let i = 1; i < speeds.length; i++) maxJump = Math.max(maxJump, Math.abs(speeds[i] - speeds[i - 1]));
    return { min, max, maxJump, pos: m.driftPos };
  };
  const zero = stats(0);
  const calm = stats(0.3);
  const normal = stats(0.7);
  const lively = stats(1.0);
  assert.ok(Math.abs(zero.max - zero.min) < 1e-9 && zero.min > 0, "sensitivity 0 glides steadily with no surge");
  for (const s of [calm, normal, lively]) {
    assert.ok(s.min > 0 && s.max > s.min * 3, `surges cleanly: ${s.min}..${s.max}`);
    assert.ok(s.maxJump < 0.025, `smooth speed change per 16ms frame: ${s.maxJump}`);
  }
  assert.ok(calm.min < normal.min && normal.min < lively.min, "base speed grows Calm < Normal < Lively");
  assert.ok(calm.max < normal.max && normal.max < lively.max, "peak surge grows Calm < Normal < Lively");
  assert.ok(calm.pos < normal.pos && normal.pos < lively.pos, "overall travel distance grows Calm < Normal < Lively");
  assert.ok(Math.abs(driftSpeedAt(0, 0.7) - (0.032 + 0.25 * Math.pow(0.5, 2.5))) < 1e-9);
});

test("drift: deterministic with a fixed seed and unaffected by audio beats", () => {
  const runSeeded = (seed, startMs, withAudio = false) => {
    const m = playingModel(startMs, { style: "drift", seed });
    for (let t = startMs; t <= startMs + 4000; t += 16) {
      if (withAudio && t % 500 === 0) m.setAudio({ level: 1, beat: true }, t);
      m.step(t);
    }
    return m.step(startMs + 4016);
  };
  const a = runSeeded(42, 0, false);
  const b = runSeeded(42, 25000, true);
  const c = runSeeded(99, 0, false);
  assert.deepEqual(a.driftPhases, b.driftPhases);
  assert.equal(a.driftPos, b.driftPos);
  assert.equal(a.driftSpeed, b.driftSpeed);
  assert.equal(a.driftTimeMs, b.driftTimeMs);
  assert.notDeepEqual(a.driftPhases, c.driftPhases);
  assert.deepEqual(driftPhases(0), DRIFT_WAVES.map((w) => w.phase));
});

test("drift with reduced motion: line does not travel, settles to even glow", () => {
  const m = playingModel(0, { style: "drift" });
  run(m, 0, 1000);
  m.setReducedMotion(true);
  const outFade = run(m, 1016, 2000);
  assert.equal(outFade.drift, 0);
  assert.equal(outFade.driftSpeed, 0);
  assert.equal(outFade.settled, true);
  const posAtStop = outFade.driftPos;
  const tAtStop = outFade.driftTimeMs;
  for (let t = 2000; t <= 4000; t += 33) m.setAudio({ level: 1, beat: true }, t);
  const outLater = run(m, 2016, 4000);
  assert.equal(outLater.driftPos, posAtStop, "reduced motion does not travel");
  assert.equal(outLater.driftTimeMs, tAtStop, "reduced motion does not morph");
  assert.equal(outLater.driftSpeed, 0);
  assert.equal(outLater.settled, true);
});

test("drift style cross-fades cleanly to and from orbit and pulse", () => {
  const m = playingModel(0, { style: "orbit" });
  run(m, 0, 1000);
  m.setStyle("drift");
  const mid = run(m, 1016, 1350);
  assert.ok(mid.orbit > 0.2 && mid.orbit < 0.8 && mid.drift > 0.2 && mid.drift < 0.8);
  assert.ok(mid.orbit + mid.drift <= 1 + 1e-9);
  const done = run(m, 1366, 2000);
  assert.equal(done.orbit, 0);
  assert.equal(done.drift, 1);
  m.setStyle("pulse");
  const back = run(m, 2016, 3000);
  assert.equal(back.drift, 0);
  assert.equal(back.orbit, 0);
});

// -- ambient style: side-matched colours, still, zero steady work, fallback, cross-fades ----------
const SIDES_A = {
  top: ["#ff0000", "#ff0000", "#ff0000", "#ff0000", "#ff0000", "#ff0000"],
  right: ["#00ff00", "#00ff00", "#00ff00", "#00ff00", "#00ff00", "#00ff00"],
  bottom: ["#0000ff", "#0000ff", "#0000ff", "#0000ff", "#0000ff", "#0000ff"],
  left: ["#ffff00", "#ffff00", "#ffff00", "#ffff00", "#ffff00", "#ffff00"],
};
const SIDES_B = {
  top: ["#00ffff", "#00ffff", "#00ffff", "#00ffff", "#00ffff", "#00ffff"],
  right: ["#ff00ff", "#ff00ff", "#ff00ff", "#ff00ff", "#ff00ff", "#ff00ff"],
  bottom: ["#ff8800", "#ff8800", "#ff8800", "#ff8800", "#ff8800", "#ff8800"],
  left: ["#88ff00", "#88ff00", "#88ff00", "#88ff00", "#88ff00", "#88ff00"],
};

test("sidesOf: accepts valid clockwise 4-side palettes, rejects missing or invalid", () => {
  assert.deepEqual(sidesOf({ palette_sides: SIDES_A }), SIDES_A);
  assert.equal(sidesOf(null), null);
  assert.equal(sidesOf({}), null);
  assert.equal(sidesOf({ palette_sides: { ...SIDES_A, left: [] } }), null);
  assert.equal(sidesOf({ palette_sides: { top: ["#112233"], right: ["#112233"], bottom: ["#112233"] } }), null);
  assert.equal(sidesOf({ palette_sides: { ...SIDES_A, top: ["red"] } }), null);
});

test("ambientColorAt & ambientRingStops: places each side's colors on the matching edge and blends corners", () => {
  const [w, h] = [2560, 1440];
  assert.equal(ambientColorAt(SIDES_A, w * 0.5, w, h), vivid("#ff0000"), "top edge middle");
  assert.equal(ambientColorAt(SIDES_A, w + h * 0.5, w, h), vivid("#00ff00"), "right edge middle");
  assert.equal(ambientColorAt(SIDES_A, w + h + w * 0.5, w, h), vivid("#0000ff"), "bottom edge middle");
  assert.equal(ambientColorAt(SIDES_A, 2 * w + h + h * 0.5, w, h), vivid("#ffff00"), "left edge middle");

  // Top-right corner blends top[last] and right[0] smoothly from both approaches
  const atTR = ambientColorAt(SIDES_A, w, w, h);
  assert.equal(atTR, mixOklab(vivid("#ff0000"), vivid("#00ff00"), 0.5));
  assert.equal(ambientColorAt(SIDES_A, w - 0.001, w, h), atTR);

  for (const [sw, sh] of [[2560, 1440], [1080, 1920], [1920, 1243]]) {
    for (const from of [0, 90, 200]) {
      const { stops } = ambientRingStops(SIDES_A, sw, sh, from, 96);
      assert.equal(stops.length, 97);
      assert.equal(stops[0][1], 0);
      assert.equal(stops[96][1], 360);
      assert.equal(stops[0][0], stops[96][0], "seamless wrap");
      for (let i = 1; i < stops.length; i++) assert.ok(stops[i][1] >= stops[i - 1][1]);
    }
  }
  const g = ambientRingStops(SIDES_A, w, h, 200, 96, glowTone);
  assert.ok(g.stops.some(([c]) => c === glowTone("#ff0000")));

  // ambientEdgeStops: linear gradient along each edge, padded inside [21%, 79%] so endpoints match corners
  const GRAD_SIDES = {
    top: ["#ff0000", "#ff4400", "#ff8800", "#ffcc00", "#ffff00", "#88ff00"],
    right: ["#00ff00", "#00ff44", "#00ff88", "#00ffcc", "#00ffff", "#0088ff"],
    bottom: ["#0000ff", "#4400ff", "#8800ff", "#cc00ff", "#ff00ff", "#ff0088"],
    left: ["#ff0044", "#ff2222", "#ff4400", "#ff6600", "#ff8800", "#ffaa00"],
  };
  const inset = 144;
  const topEdge = ambientEdgeStops(GRAD_SIDES, "t", w, h, inset, 32, glowTone);
  assert.equal(topEdge.dir, "to right");
  assert.equal(topEdge.stops.length, 33);
  assert.equal(topEdge.stops[0][1], 21);
  assert.equal(topEdge.stops[32][1], 79);
  assert.equal(topEdge.stops[0][0], ambientColorAt(GRAD_SIDES, inset, w, h, glowTone));
  assert.equal(topEdge.stops[32][0], ambientColorAt(GRAD_SIDES, w - inset, w, h, glowTone));

  const botEdge = ambientEdgeStops(GRAD_SIDES, "b", w, h, inset, 24, glowTone);
  assert.equal(botEdge.dir, "to left");
  assert.equal(botEdge.stops[0][0], ambientColorAt(GRAD_SIDES, w + h + inset, w, h, glowTone));

  const fallbackEdge = ambientEdgeStops(PAL_A, "r", w, h, inset, 12, vivid);
  assert.equal(fallbackEdge.dir, "to bottom");
  assert.equal(fallbackEdge.stops.length, 13);
});

test("ambient: sleeps with no audio, ignores beat flashes, subtle level nudge when loud, still in reduced motion", () => {
  const m = new GlowModel({ style: "ambient" });
  m.setConnected(true, 0);
  m.setTrack({ id: "t1", palette: PAL_A, color: PAL_A[0], palette_sides: SIDES_A }, 0);
  m.setPlayback(true, 0);
  let out = run(m, 0, 1000);
  assert.equal(out.ambient, 1);
  assert.equal(out.orbit, 0);
  assert.equal(out.drift, 0);
  assert.deepEqual(out.sides[0], SIDES_A);
  assert.equal(out.settled, true);
  assert.equal(out.wakeAtMs, null);
  assert.deepEqual(ambientLayers(), { core: 1, halo: 0.95, bloom: 0.8 });
  assert.deepEqual(ambientLayers(out), { core: 1, halo: 0.95, bloom: 0.8 });

  // Feed 30 Hz loud audio and beats: zero beat flashes (flare/wave stay 0), halo/bloom nudge up gently
  for (let t = 1000; t <= 2500; t += 33) {
    m.setAudio({ level: 1, beat: t % 500 < 33 }, t);
    out = m.step(t);
    assert.equal(out.flare, 0);
    assert.equal(out.wave, 0);
  }
  const loud = ambientLayers(out);
  assert.equal(loud.core, 1);
  assert.ok(loud.halo > 0.95 && loud.halo <= 1, `loud halo ${loud.halo}`);
  assert.ok(loud.bloom > 0.8 && loud.bloom <= 0.95, `loud bloom ${loud.bloom}`);
  assert.equal(out.settled, true, "constant audio settles so JS loop rests");
  assert.equal(m.isAudioSettled(2500), true);

  // Quiet audio eases gently slightly below rest
  for (let t = 2533; t <= 4200; t += 33) {
    m.setAudio({ level: 0, beat: false }, t);
    out = m.step(t);
  }
  const quiet = ambientLayers(out);
  assert.equal(quiet.core, 1);
  assert.ok(quiet.halo < 0.95 && quiet.halo >= 0.88, `quiet halo ${quiet.halo}`);
  assert.ok(quiet.bloom < 0.8 && quiet.bloom >= 0.70, `quiet bloom ${quiet.bloom}`);

  // Audio stops -> returns to rest {1, 0.95, 0.8} and frame loop sleeps
  out = run(m, 4216, 6500);
  const rest = ambientLayers(out);
  assert.equal(rest.core, 1);
  assert.ok(Math.abs(rest.halo - 0.95) < 1e-4, `rest halo ${rest.halo}`);
  assert.ok(Math.abs(rest.bloom - 0.8) < 1e-4, `rest bloom ${rest.bloom}`);
  assert.equal(out.settled, true);
  assert.equal(out.wakeAtMs, null);

  // Reduced motion ignores audio completely and stays at rest
  m.setReducedMotion(true);
  assert.equal(m.ignoresAudio(), true);
  for (let t = 6000; t <= 7000; t += 33) {
    m.setAudio({ level: 1, beat: true }, t);
    out = m.step(t);
  }
  assert.deepEqual(ambientLayers(out), { core: 1, halo: 0.95, bloom: 0.8 });
  assert.equal(out.settled, true);
  assert.equal(out.wakeAtMs, null);
});

test("ambient: 800 ms cross-fade on track/sides change, fixed accent replaces sides, pause and style fades work", () => {
  const m = new GlowModel({ style: "ambient" });
  m.setConnected(true, 0);
  m.setTrack({ id: "t1", palette: PAL_A, color: PAL_A[0], palette_sides: SIDES_A }, 0);
  m.setPlayback(true, 0);
  run(m, 0, 1000);

  // Same 3-color palette, different palette_sides: still cross-fades over 800 ms
  m.setTrack({ id: "t2", palette: PAL_A, color: PAL_A[0], palette_sides: SIDES_B }, 1000);
  let out = run(m, 1016, 1400);
  assert.ok(out.weights[1] > 0.2 && out.weights[1] < 0.8, "cross-fading sides");
  assert.equal(out.settled, false);
  out = run(m, 1416, 1900);
  assert.deepEqual(out.weights, [0, 1]);
  assert.deepEqual(out.sides[1], SIDES_B);
  assert.equal(out.settled, true);

  // Fixed accent_color replaces cover sides (sides become null), cross-fades back on "album"
  m.setAccent({ accent_color: "#ff5a36" }, 2000);
  out = run(m, 2016, 2400);
  assert.ok(out.weights[0] > 0.2 && out.weights[0] < 0.8);
  out = run(m, 2416, 2900);
  assert.equal(out.sides[0], null);
  m.setAccent({ accent_color: "album" }, 3000);
  out = run(m, 3016, 3900);
  assert.deepEqual(out.sides[1], SIDES_B);

  // Reduced motion keeps ambient
  m.setReducedMotion(true);
  assert.equal(m.step(3916).ambient, 1);
  m.setReducedMotion(false);

  // Style cross-fade to/from orbit and pulse over 700 ms
  m.setStyle("orbit");
  out = run(m, 4000, 4350);
  assert.ok(out.ambient > 0.2 && out.ambient < 0.8 && out.orbit > 0.2 && out.orbit < 0.8);
  out = run(m, 4366, 4800);
  assert.equal(out.ambient, 0);
  assert.equal(out.orbit, 1);

  m.setStyle("ambient");
  out = run(m, 4816, 5600);
  assert.equal(out.ambient, 1);
  assert.equal(out.orbit, 0);
  assert.equal(out.settled, true);
});
