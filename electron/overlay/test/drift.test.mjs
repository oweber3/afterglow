// Drift's light: one smooth field round the screen edge (glow.mjs), drawn per pixel by a
// WebGL shader in overlay.mjs, or by the same formulas on the CPU without WebGL. These
// tests hold the field to what the eye needs: no steps or creases anywhere (the old drift
// scaled a quarter-resolution polygon up, and its glow showed blocks), a line that keeps
// its thickness and colour round the corners, nothing drawn at the strips' inner edge,
// and the shader using the same numbers as the reference here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DRIFT, DRIFT_WAVES, driftPath, driftLocate, driftLevel, driftShade, driftField,
  driftWaveOffsets, driftColorShift, driftSample, driftPhases, frameRate, OUT_RATE,
} from "../../../web/shared/overlay/glow.mjs";

const SCREENS = [[2560, 1440], [1920, 1080], [1440, 900], [800, 600]];
const wrapGap = (a, b) => { const g = Math.abs(a - b); return Math.min(g, 1 - g); };
const offsets = driftWaveOffsets(0.31, 4200, driftPhases(0));

test("the line is a rounded rectangle DRIFT.margin in, and u runs once round it", () => {
  for (const [w, h] of SCREENS) {
    const p = driftPath(w, h);
    const r = p.r;
    assert.ok(Math.abs(p.perim - (2 * (p.W + p.H) - 8 * r + 2 * Math.PI * r)) < 1e-6, `${w}x${h}: perimeter`);
    // Clockwise from the middle of the right edge: bottom middle a quarter, left middle half...
    const at = (x, y) => driftLocate(p, x, y);
    assert.ok(Math.abs(at(w - DRIFT.margin, h / 2 + 0.001).u) < 1e-4);
    assert.ok(Math.abs(at(w / 2, h - DRIFT.margin).u - (p.sB + p.W / 2 - r) / p.perim) < 1e-9);
    assert.ok(Math.abs(at(DRIFT.margin, h / 2).u - 0.5) < 1e-9, `${w}x${h}: left middle is half way`);
    assert.ok(Math.abs(at(w / 2, DRIFT.margin).u - 0.75) < 1e-9, `${w}x${h}: top middle is three quarters`);
    // d: 0 on the line, negative towards the screen edge, positive inward.
    assert.ok(Math.abs(at(w / 2, DRIFT.margin).d) < 1e-9);
    assert.ok(Math.abs(at(w / 2, 0).d + DRIFT.margin) < 1e-9);
    assert.ok(Math.abs(at(w / 2, 20).d - (20 - DRIFT.margin)) < 1e-9);
  }
  assert.equal(driftPath(50, 50), null, "too small: no line");
});

test("u has no jumps anywhere in the strips: along every edge and round every corner", () => {
  for (const [w, h] of SCREENS) {
    const p = driftPath(w, h);
    const lines = [];
    for (let k = 0; k < DRIFT.depth; k += 3) {
      lines.push([(t) => [t * w, k], w], [(t) => [t * w, h - 1 - k], w], [(t) => [k, t * h], h], [(t) => [w - 1 - k, t * h], h]);
    }
    for (const [at, len] of lines) {
      const n = len * 4; // quarter-pixel steps
      let prev = null;
      for (let i = 0; i <= n; i++) {
        const [x, y] = at(i / n);
        const { u } = driftLocate(p, x, y);
        if (prev !== null) {
          const gapPx = wrapGap(u, prev) * p.perim;
          assert.ok(gapPx < 1.6, `${w}x${h}: u jumps ${gapPx.toFixed(2)} px at (${x.toFixed(1)}, ${y.toFixed(1)})`);
        }
        prev = u;
      }
    }
  }
});

test("the waves are driftSample's: the same level at every u", () => {
  const phases = driftPhases(7);
  for (const [pos, t] of [[0, 0], [0.42, 9000], [0.97, 123456]]) {
    const offs = driftWaveOffsets(pos, t, phases);
    assert.equal(offs.length, DRIFT_WAVES.length);
    for (let i = 0; i <= 200; i++) {
      const u = i / 200;
      assert.ok(Math.abs(driftLevel(u, offs) - driftSample(u, pos, t, phases).level) < 1e-9);
    }
  }
  assert.ok(Math.abs(driftLevel(0, offsets) - driftLevel(1, offsets)) < 1e-9, "the waves meet round the lap");
  assert.equal(driftColorShift(0, 0), 0);
});

test("the line: as wide and bright as driftSample says, thicker with the border setting, crisp", () => {
  for (const level of [0, 0.3, 1]) {
    // driftSample's formulas for that level.
    const alpha = 0.015 + 0.985 * Math.pow(level, 1.5), hw = 0.35 + 2.85 * Math.pow(level, 1.15);
    assert.ok(Math.abs(driftShade(0, level).core - alpha * Math.min(1, hw + 0.5)) < 1e-9, `level ${level}: on the line`);
    assert.equal(driftShade(hw + 0.5, level).core, 0, "nothing past its edge (one device pixel of anti-aliasing)");
    if (hw >= 0.5) assert.ok(Math.abs(driftShade(hw - 0.5, level).core - alpha) < 1e-9, "full strength inside it");
  }
  assert.ok(driftShade(2, 0.8, 8 / 6).core > driftShade(2, 0.8, 4 / 6).core, "border 8 draws a thicker line than border 4");
  // On a 2x screen the anti-aliasing is half a px: the edge is sharper.
  const hw = 0.35 + 2.85 * Math.pow(0.8, 1.15);
  assert.ok(driftShade(hw + 0.3, 0.8, 1, 0.5).core < driftShade(hw + 0.3, 0.8, 1, 1).core);
  // The middle of a bright stretch runs to white; a dim one does not.
  assert.ok(driftShade(0, 1).hot > 0.4 && driftShade(0, 0.05).hot < 0.03);
});

test("the glow falls off smoothly and is gone at the strips' inner edge", () => {
  const inner = DRIFT.depth - DRIFT.margin;
  for (const bw of [4 / 6, 1, 8 / 6]) {
    for (const level of [0, 0.25, 0.6, 1]) {
      let prev = driftShade(-DRIFT.margin, level, bw).glow;
      for (let d = -DRIFT.margin + 0.05; d <= inner; d += 0.05) {
        const g = driftShade(d, level, bw).glow;
        assert.ok(Math.abs(g - prev) < 0.02, `bw ${bw}, level ${level}: a step of ${(g - prev).toFixed(3)} at d ${d.toFixed(2)}`);
        if (d > 0.5) assert.ok(g <= prev + 1e-12, `bw ${bw}, level ${level}: the glow only fades inward (d ${d.toFixed(2)})`);
        prev = g;
      }
      assert.ok(driftShade(inner, level, bw).glow < 1e-9, "nothing at the strips' inner edge");
      assert.ok(driftShade(inner - 6, level, bw).glow < 0.05, "next to nothing just before it");
    }
  }
  // It does reach in: a bright stretch lights the screen well past the line.
  assert.ok(driftShade(10, 1).glow > 0.15);
});

test("no blocks: along the edges, the light changes by under 1/255 per pixel", () => {
  // The old drift's glow came in visible steps about 60 px apart, up to 14/255 high. (Round
  // the corners the distance from the line changes too: the corner test covers those.)
  for (const [w, h] of [[2560, 1440], [1920, 1080]]) {
    const p = driftPath(w, h);
    for (let y = 0; y < DRIFT.depth; y += 1) {
      let prev = null, worst = 0;
      for (let x = p.turn + DRIFT.margin; x < w - p.turn - DRIFT.margin; x += 1) {
        const f = driftField(p, x + 0.5, y + 0.5, offsets);
        const a = 1 - (1 - f.glow) * (1 - f.core);
        if (prev !== null && f.core === 0) worst = Math.max(worst, Math.abs(a - prev));
        prev = f.core === 0 ? a : null;
      }
      assert.ok(worst * 255 < 1, `${w}x${h}, row ${y}: the glow steps by ${(worst * 255).toFixed(2)}/255`);
    }
  }
});

test("the corners: the line keeps its thickness and the glow has no crease", () => {
  const p = driftPath(1920, 1080);
  // Round the bottom-right corner, at a fixed distance inward from the line, the light
  // changes smoothly with the angle.
  const cx = p.R - p.r, cy = p.B - p.r;
  for (const d of [-4, 0, 3, 8, 13]) { // (deeper than the radius, the lines of equal d meet square)
    let prev = null;
    for (let i = 0; i <= 400; i++) {
      const a = (i / 400) * (Math.PI / 2);
      const rr = p.r - d;
      const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
      const f = driftField(p, x, y, offsets);
      assert.ok(Math.abs(f.d - d) < 1e-6, "d is the distance from the rounded line");
      const v = 1 - (1 - f.glow) * (1 - f.core);
      if (prev !== null) assert.ok(Math.abs(v - prev) < 0.01, `d ${d}: a step of ${(v - prev).toFixed(4)} at ${(a * 180 / Math.PI).toFixed(1)} deg`);
      prev = v;
    }
  }
});

test("the shader is the reference: overlay.mjs uses glow.mjs's numbers", () => {
  const js = readFileSync(new URL("../../../web/shared/overlay/overlay.mjs", import.meta.url), "utf8");
  const glow = readFileSync(new URL("../../../web/shared/overlay/glow.mjs", import.meta.url), "utf8");
  const shade = glow.slice(glow.indexOf("export function driftShade("), glow.indexOf("// The whole of it for one pixel"));
  const fs = js.slice(js.indexOf("const DRIFT_FS"), js.indexOf("const DRIFT_UNIFORMS"));
  assert.ok(fs.length > 500, "the fragment shader is in overlay.mjs");
  for (const n of ["0.015 + 0.985", "0.35 + 2.85", "2.0 + 1.6 * hw", "3.0 + 1.6 * hw", "0.7 * ", "0.3 * ", "hw * 0.7", "level * 0.5", "- 12"]) {
    assert.ok(shade.includes(n), `glow.mjs driftShade has ${n}`);
    assert.ok(fs.includes(n), `the shader has ${n} too`);
  }
  assert.match(fs, /\+ 0\.62\) \/ 1\.32/, "the waves' level, as driftLevel");
  assert.match(js, /DRIFT_WAVES\s*\n?\s*\.map\(\(w, k\) => `\$\{w\.amp/, "the waves come from DRIFT_WAVES");
  // WebGL first, the CPU copy without it, and never the old scaled-up 2D blur chain.
  assert.match(js, /getContext\("webgl"/);
  assert.match(js, /failIfMajorPerformanceCaveat/);
  assert.match(js, /webglcontextlost/);
  assert.doesNotMatch(js, /createConicGradient|driftScratch/, "the old 2D path is gone");
});

test("drift on the GPU glides at DRIFT.outRate; everything else keeps the cap", () => {
  const out = (over = {}) => ({ drift: 1, reduced: false, settled: false, ...over });
  assert.equal(DRIFT.outRate, 60);
  assert.equal(frameRate(out()), 60);
  assert.equal(frameRate(out(), { gpu: false }), OUT_RATE, "the CPU fallback stays at the cap");
  assert.equal(frameRate(out({ drift: 0 })), OUT_RATE, "other styles: the cap");
  assert.equal(frameRate(out({ drift: 0.4 })), 60, "fading in or out, drift still glides");
  assert.equal(frameRate(out({ reduced: true })), OUT_RATE, "reduced motion: nothing glides");
  assert.equal(frameRate(out({ settled: true })), OUT_RATE);
  assert.equal(frameRate(out(), { base: 10, fixed: true }), 10, "?rate= wins");
});
