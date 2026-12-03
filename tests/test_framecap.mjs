import { test } from "node:test";
import assert from "node:assert/strict";
import { createGate, parseFps, frameCap, DEFAULT_FPS } from "../web/shared/framecap.js";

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
