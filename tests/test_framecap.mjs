import { test } from "node:test";
import assert from "node:assert/strict";
import { createGate, parseFps, frameCap, quietCap, hasFpsOverride, frameCapExplicit, DEFAULT_FPS, QUIET_FPS } from "../web/shared/framecap.js";

// Simulate `seconds` of a display at `hz`; returns rendered timestamps.
function run(hz, seconds, { jitter = 0, fps = 60, start = 1000, skip = null, seed = 1 } = {}) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 - 0.5; };
  const gate = createGate(fps);
  const out = [];
  const p = 1000 / hz;
  for (let i = 0; i * p < seconds * 1000; i++) {
    const t = start + i * p + rnd() * 2 * jitter;
    if (skip && skip(i * p)) continue;
    if (gate(t)) out.push(t);
  }
  return out;
}
const spacing = (a) => a.slice(1).map((v, i) => v - a[i]);
const perSec = (a, sec) => a.length / sec;

for (const hz of [240, 200, 180, 165, 144, 120]) {
  test(`${hz} Hz renders at or just under 60`, () => {
    const r = run(hz, 10);
    const rate = perSec(r, 10);
    assert.ok(rate <= 60.2 && rate >= 55, `rate ${rate}`);
    const sp = spacing(r);
    assert.ok(Math.max(...sp) < 25, `max ${Math.max(...sp)}`);
    assert.ok(Math.min(...sp) > 8, `min ${Math.min(...sp)}`);
  });
}
test("240/180/120 Hz evenly spaced exactly every Nth refresh", () => {
  for (const [hz, n] of [[240, 4], [180, 3], [120, 2]]) {
    const sp = spacing(run(hz, 5));
    const want = (1000 / hz) * n;
    for (const d of sp) assert.ok(Math.abs(d - want) < 0.01, `${hz}: ${d} vs ${want}`);
  }
});
test("200 Hz: spacing is 15 or 20 ms only", () => {
  const sp = spacing(run(200, 5));
  assert.ok(Math.max(...sp) <= 20.01 && Math.min(...sp) >= 14.99);
});
test("144 and 165 Hz as even as possible", () => {
  for (const hz of [144, 165]) {
    const sp = spacing(run(hz, 5));
    const p = 1000 / hz;
    assert.ok(Math.max(...sp) - Math.min(...sp) <= p + 0.01, `${hz} spread`);
  }
});
test("60 Hz and below render every frame", () => {
  for (const hz of [60, 59.94, 50, 30]) {
    const r = run(hz, 5);
    assert.equal(r.length, Math.ceil(5 * hz), `${hz}`);
  }
});
test("60 Hz with jitter never drops to 30", () => {
  for (const j of [1, 2]) {
    const r = run(60, 20, { jitter: j });
    const rate = perSec(r, 20);
    assert.ok(rate > 59 && rate <= 60.1, `jitter ${j}: ${rate}`);
    assert.ok(Math.max(...spacing(r)) < 25);
  }
});
test("higher refresh with jitter stays near 60 and never above", () => {
  for (const hz of [240, 144, 165]) {
    const r = run(hz, 20, { jitter: 0.5 });
    const rate = perSec(r, 20);
    assert.ok(rate <= 60.1 && rate > 55, `${hz}: ${rate}`);
  }
});
test("2 s gap: resumes with one frame, no burst", () => {
  for (const hz of [240, 60]) {
    const r = run(hz, 8, { skip: (t) => t >= 2000 && t < 4000 });
    const sp = spacing(r).filter((d) => d < 100);
    assert.ok(Math.min(...sp) > 8, `${hz} min ${Math.min(...sp)}`);
    const after = r.filter((t) => t > 1000 + 4500);
    assert.ok(perSec(after, 3.5) <= 60.5);
    assert.ok(r.some((t) => t >= 1000 + 4000 && t < 1000 + 4030), "resumes at once");
  }
});
test("single 100 ms slow frame: no catch-up burst", () => {
  for (const hz of [240, 144, 60]) {
    const r = run(hz, 6, { skip: (t) => t > 2000 && t < 2100 });
    assert.ok(Math.min(...spacing(r)) > 8, `${hz}`);
    assert.ok(perSec(r, 6) <= 60.1);
  }
});
test("fps override: 30 and 120", () => {
  assert.ok(Math.abs(perSec(run(240, 10, { fps: 30 }), 10) - 30) < 0.5);
  assert.ok(Math.abs(perSec(run(240, 10, { fps: 120 }), 10) - 120) < 1);
});
test("cap off renders every frame", () => {
  assert.equal(run(240, 2, { fps: Infinity }).length, 480);
});
test("parseFps", () => {
  assert.equal(parseFps(""), 60);
  assert.equal(parseFps("?x=1"), 60);
  assert.equal(parseFps("?fps=30"), 30);
  assert.equal(parseFps("?fps=120"), 120);
  assert.equal(parseFps("?fps=0"), Infinity);
  assert.equal(parseFps("?fps=max"), Infinity);
  assert.equal(parseFps("?fps=MAX"), Infinity);
  for (const bad of ["abc", "-5", "", "NaN", "1e9", "12px", "Infinity"]) assert.equal(parseFps("?fps=" + bad), 60, bad);
  assert.equal(parseFps(undefined), 60);
});
test("frameCap defaults to 60 without a location", () => {
  assert.equal(frameCap(), DEFAULT_FPS);
});

// setFps: the rate changes on the fly, without a burst or a stall at the switch.
function runSwitching(hz, plan) {
  // plan: [[seconds, fps], ...]
  const gate = createGate(plan[0][1]);
  const p = 1000 / hz;
  const out = [];
  let t = 1000, end = 1000;
  for (const [sec, fps] of plan) {
    gate.setFps(fps);
    end += sec * 1000;
    const seg = [];
    for (; t < end; t += p) if (gate(t)) seg.push(t);
    out.push(seg);
  }
  return out;
}
test("setFps: 60 -> 30 -> 60 on a 240 Hz screen", () => {
  const [a, b, c] = runSwitching(240, [[3, 60], [3, QUIET_FPS], [3, 60]]);
  assert.ok(Math.abs(a.length / 3 - 60) < 1, `a ${a.length / 3}`);
  assert.ok(Math.abs(b.length / 3 - 30) < 1, `b ${b.length / 3}`);
  assert.ok(Math.abs(c.length / 3 - 60) < 1, `c ${c.length / 3}`);
  const all = [...a, ...b, ...c];
  const sp = spacing(all);
  assert.ok(Math.max(...sp) < 34.5, `no stall: ${Math.max(...sp)}`);
  assert.ok(Math.min(...sp) > 16, `no burst: ${Math.min(...sp)}`);
});
test("setFps(Infinity) lifts the cap, and a finite rate brings it back", () => {
  const [a, b] = runSwitching(240, [[2, Infinity], [2, 60]]);
  assert.ok(a.length / 2 > 230, `uncapped ${a.length / 2}`);
  assert.ok(Math.abs(b.length / 2 - 60) < 1, `capped ${b.length / 2}`);
});
test("gate.fps() reports the current cap; setFps with the same value changes nothing", () => {
  const g = createGate(60);
  assert.equal(g.fps(), 60);
  g.setFps(0);
  assert.equal(g.fps(), Infinity);
  g.setFps(30);
  assert.equal(g.fps(), 30);
});
test("quietCap: 30 while paused, the page cap while playing, never above a lower cap", () => {
  assert.equal(quietCap(true, 60), 60);
  assert.equal(quietCap(false, 60), QUIET_FPS);
  assert.equal(quietCap(false, 24), 24);
  assert.equal(quietCap(false, Infinity), QUIET_FPS);
  assert.equal(quietCap(true, Infinity), Infinity);
});
test("an explicit ?fps= override holds while paused (?fps=0 / max stay uncapped)", () => {
  assert.equal(quietCap(false, parseFps("?fps=0"), hasFpsOverride("?fps=0")), Infinity);
  assert.equal(quietCap(false, parseFps("?fps=max"), hasFpsOverride("?fps=max")), Infinity);
  assert.equal(quietCap(false, parseFps("?fps=120"), hasFpsOverride("?fps=120")), 120);
  assert.equal(quietCap(false, parseFps("?fps=24"), hasFpsOverride("?fps=24")), 24);
  assert.equal(quietCap(true, parseFps("?fps=0"), hasFpsOverride("?fps=0")), Infinity);
  // No (valid) override: the automatic paused cap applies.
  assert.equal(quietCap(false, parseFps(""), hasFpsOverride("")), QUIET_FPS);
  assert.equal(quietCap(false, parseFps("?fps=abc"), hasFpsOverride("?fps=abc")), QUIET_FPS);
});
test("hasFpsOverride: only a value parseFps accepts counts", () => {
  for (const q of ["?fps=0", "?fps=max", "?fps=MAX", "?fps=30", "?fps=144.5", "?a=1&fps=90"]) assert.equal(hasFpsOverride(q), true, q);
  for (const q of ["", "?", "?fps=", "?fps=abc", "?fps=-5", "?fps=0.0", "?x=0"]) assert.equal(hasFpsOverride(q), false, q);
  assert.equal(frameCapExplicit(), false); // no location in node
});
test("ambientCap: balanced caps ambient motion at BALANCED_FPS, full changes nothing", async () => {
  const { ambientCap } = await import("../web/shared/framecap.js");
  const { BALANCED_FPS } = await import("../web/shared/quality.js");
  assert.equal(BALANCED_FPS, 30);
  assert.equal(ambientCap("balanced", 60, false), 30);
  assert.equal(ambientCap("balanced", Infinity, false), 30);
  assert.equal(ambientCap("balanced", 24, false), 24); // never raises a lower cap
  assert.equal(ambientCap("full", 60, false), 60);
  assert.equal(ambientCap("full", Infinity, false), Infinity);
  assert.equal(ambientCap(undefined, 60, false), 60);
  assert.equal(ambientCap("auto", 60, false), 60); // only a resolved level counts
  // An explicit ?fps= wins, as with quietCap.
  assert.equal(ambientCap("balanced", parseFps("?fps=120"), hasFpsOverride("?fps=120")), 120);
  assert.equal(ambientCap("balanced", parseFps("?fps=max"), hasFpsOverride("?fps=max")), Infinity);
  // Combined with the paused cap.
  assert.equal(ambientCap("balanced", quietCap(true, 60, false), false), 30);
  assert.equal(ambientCap("full", quietCap(false, 60, false), false), QUIET_FPS);
  assert.equal(ambientCap("balanced"), 30); // defaults: node has no location, cap 60
});

// ---- the whole view follows Settings > Quality ----
import { capForQuality, setRenderQuality, followQuality, frameGate as fgQ, frameCap as fcQ } from "../web/shared/framecap.js";
import { readFileSync as readQ, readdirSync as dirQ } from "node:fs";

test("capForQuality: balanced caps the page at 30 fps unless the URL set the rate", () => {
  assert.equal(capForQuality(60, "full", false), 60);
  assert.equal(capForQuality(60, "balanced", false), 30);
  assert.equal(capForQuality(24, "balanced", false), 24);
  assert.equal(capForQuality(Infinity, "balanced", true), Infinity);
  assert.equal(capForQuality(120, "balanced", true), 120);
});

test("gates made by frameGate() change rate with the quality level", () => {
  const g = fgQ();
  assert.equal(g.fps(), 60);
  setRenderQuality("balanced");
  assert.equal(fcQ(), 30);
  assert.equal(g.fps(), 30);
  setRenderQuality("full");
  assert.equal(g.fps(), 60);
});

test("followQuality reads the setting now and on every settings message", () => {
  const handlers = [];
  const ag = { settings: { render_quality: "balanced" }, on: (type, fn) => { if (type === "settings") handlers.push(fn); } };
  const g = fgQ();
  followQuality(ag);
  assert.equal(g.fps(), 30);
  ag.settings = { render_quality: "full" };
  handlers.forEach((fn) => fn());
  assert.equal(g.fps(), 60);
});

test("followQuality announces the settings again when the app reports a power change", () => {
  let fire = null, report = { onBattery: false, hot: false };
  const had = Object.prototype.hasOwnProperty.call(globalThis, "afterglow");
  const saved = globalThis.afterglow;
  globalThis.afterglow = { power: { get: () => report, onChange: (fn) => { fire = fn; return () => {}; } } };
  try {
    const emitted = [];
    const ag = { settings: { render_quality: "auto" }, on: () => {}, _emit: (type, s) => emitted.push([type, s]) };
    followQuality(ag);
    assert.equal(typeof fire, "function", "subscribed to the power bridge");
    report = { onBattery: true, hot: false };
    fire(report);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0][0], "settings");
    assert.equal(emitted[0][1], ag.settings);
  } finally {
    if (had) globalThis.afterglow = saved; else delete globalThis.afterglow;
  }
});

test("every view follows the Quality setting", () => {
  const dir = new URL("../web/views/", import.meta.url);
  for (const v of dirQ(dir).filter((d) => !d.startsWith("."))) {
    const js = readQ(new URL(`${v}/${v}.js`, dir), "utf8");
    assert.match(js, /followQuality\(ag\);/, `${v}.js`);
  }
});
