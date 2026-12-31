import { test } from "node:test";
import assert from "node:assert/strict";
import { wordTimings } from "../web/shared/timing.js";
import {
  driftDue,
  DRIFT_STEP_MS,
  DROP_MS,
  FADE_MS,
  ROW_EXIT_STAGGER_MS,
  spring,
  squashImpulse,
  wordEntryState,
  wordRippleState,
  wordSettle,
} from "../web/views/cascade/spring.js";
import {
  computeCascadeState,
  computeVerticalPositions,
  ECHO_OPACITY,
  ECHO_SCALE,
  luminance,
  pickColors,
  planCascadeRows,
  rowExitProgress,
  underlineProgressForRow,
  viewportMetrics,
  wordGroups,
} from "../web/views/cascade/layout.js";

const w = (text, start_ms, end_ms) =>
  end_ms === undefined ? { text, start_ms } : { text, start_ms, end_ms };

// --- spring, squash, rebound & ripple physics --------------------------------

test("spring returns 0 at <= 0, overshoots > 1, and settles near 1", () => {
  assert.equal(spring(0), 0);
  assert.equal(spring(-50), 0);
  const peak = Math.max(...[50, 100, 140, 180, 220, 260].map((t) => spring(t)));
  assert.ok(peak > 1.0, `expected overshoot > 1, got ${peak}`);
  assert.ok(Math.abs(spring(1200) - 1) < 0.002);
});

test("word arrival drops, squashes on landing, and has one clear rebound", () => {
  assert.equal(wordEntryState(0).visible, false);
  assert.equal(wordEntryState(-20).visible, false);

  const midFall = wordEntryState(40);
  assert.equal(midFall.visible, true);
  assert.ok(midFall.yEm < -0.15, `expected above baseline at 40 ms, got ${midFall.yEm}`);
  assert.ok(midFall.op > 0 && midFall.op < 1);
  assert.ok(midFall.blurNorm > 0);

  const at80 = wordEntryState(80);
  assert.equal(at80.yEm, 0);
  assert.ok(at80.sy < 1 && at80.sx > 1);

  const at120 = wordEntryState(120);
  assert.ok(Math.abs(at120.sy - 0.89) < 0.015, `expected sy ~0.89, got ${at120.sy}`);
  assert.ok(Math.abs(at120.sx - 1.065) < 0.015, `expected sx ~1.065, got ${at120.sx}`);
  assert.equal(at120.op, 1);

  const at280 = wordEntryState(280);
  assert.ok(at280.sy > 1.015, `expected clear rebound sy > 1.015 at 280 ms, got ${at280.sy}`);
  assert.ok(at280.yEm < 0, `expected slight vertical rebound lift, got ${at280.yEm}`);

  const settled = wordEntryState(650);
  assert.deepEqual(settled, { visible: true, yEm: 0, sx: 1, sy: 1, op: 1, blurNorm: 0 });
  assert.equal(squashImpulse(0), 0);
});

test("wordRippleState spreads after landing, is stronger on last word, and stops in reduced motion", () => {
  assert.equal(wordRippleState(1000, 1000, false).active, false);
  assert.equal(wordRippleState(1000 + DROP_MS, 1000, false).active, false);

  const normal = wordRippleState(1150, 1000, false);
  const last = wordRippleState(1150, 1000, true);
  assert.equal(normal.active, true);
  assert.ok(normal.scaleX > 1 && normal.opacity > 0);
  assert.ok(last.scaleX > normal.scaleX && last.opacity > normal.opacity);

  assert.equal(wordRippleState(1150, 1000, true, true).active, false);
  assert.equal(wordRippleState(1600, 1000, true).active, false);
});

test("reduced motion suppresses drop, squash, and blur and fades over 120 ms", () => {
  for (const t of [20, 60, 120, 200]) {
    const s = wordEntryState(t, true);
    assert.equal(s.yEm, 0);
    assert.equal(s.sx, 1);
    assert.equal(s.sy, 1);
    assert.equal(s.blurNorm, 0);
  }
  assert.ok(Math.abs(wordEntryState(60, true).op - 0.5) < 0.01);
  assert.equal(wordEntryState(FADE_MS, true).op, 1);
  assert.equal(wordSettle(1000, 1000, true), 0);
  assert.equal(wordSettle(1000 + FADE_MS, 1000, true), 1);
});

// --- word grouping -----------------------------------------------------------

test("wordGroups keeps syllables unbreakable and aligns indices with wordTimings", () => {
  const line = {
    start_ms: 0,
    end_ms: 4000,
    text: "Paper lan-terns glow, brightly",
    words: [
      w("Paper", 0),
      w("lan-", 500),
      w("terns", 900),
      w("glow", 1500),
      w(",", 1900),
      w("brightly", 2200),
    ],
  };
  const ts = wordTimings(line);
  const gs = wordGroups(line.text, ts);
  assert.deepEqual(
    gs.map((g) => g.map((e) => e.text)),
    [["Paper"], ["lan-", "terns"], ["glow", ","], ["brightly"]]
  );
  assert.deepEqual(gs.flat().map((e) => e.ti), [0, 1, 2, 3, 4, 5]);
});

test("wordGroups handles unmatched tokens without falsely merging", () => {
  const gs = wordGroups("alpha beta", [w("missing", 0, 500), w("alpha", 500, 1000)]);
  assert.deepEqual(
    gs.map((g) => g.map((e) => e.text)),
    [["missing"], ["alpha"]]
  );
});

// --- colors ------------------------------------------------------------------

test("pickColors builds gradient accents and bright distinct row tints from palette", () => {
  const c0 = pickColors({ color: "#8a4fff", palette: ["#8a4fff", "#4b2a99", "#d9b8ff"] });
  assert.equal(c0.accent, "#8a4fff");
  assert.equal(c0.underline, "#d9b8ff");
  assert.notEqual(c0.accentLight, c0.accent);
  assert.notEqual(c0.rowTint0, c0.rowTint1);
  assert.ok(luminance(c0.rowTint0) > 0.75);
  assert.ok(luminance(c0.rowTint1) > 0.70);

  const cFallback = pickColors({ color: "#2ec4b6", palette: [] });
  assert.equal(cFallback.accent, "#2ec4b6");
  assert.equal(cFallback.underline, "#2ec4b6");
});

// --- cascade row planning ----------------------------------------------------

test("portrait four-word line uses two rows of two words at ~82-88% width", () => {
  const fourWords = [470, 410, 470, 440]; // e.g. "Nobody's rushing nobody's restless"
  const port = planCascadeRows(fourWords, 1080, 1920);
  assert.equal(port.rows.length, 2, `expected 2 rows in portrait, got ${port.rows.length}`);
  assert.deepEqual(port.rows, [[0, 1], [2, 3]]);
  assert.ok(port.blockW >= 1080 * 0.80 && port.blockW <= 1080 * 0.88);
  assert.ok(port.x0 >= 0 && port.x0 + port.blockW <= 1080 + 0.5);
});

test("portrait still uses more rows when words are genuinely long, and never clips", () => {
  const fourLongWords = [780, 740, 790, 760];
  const port = planCascadeRows(fourLongWords, 1080, 1920);
  assert.ok(port.rows.length >= 3 && port.rows.length <= 4);
  assert.ok(port.x0 >= 0 && port.x0 + port.blockW <= 1080 + 0.5);
});

test("landscape fills ~70-80% width on typical lines and never clips very long lines", () => {
  const typical = [340, 460, 160, 170, 320, 410];
  const land = planCascadeRows(typical, 2560, 1440);
  assert.ok(land.rows.length >= 2 && land.rows.length <= 3);
  assert.ok(land.blockW >= 2560 * 0.68 && land.blockW <= 2560 * 0.82);

  const veryLong = Array.from({ length: 16 }, () => 360);
  for (const [W, H] of [[2560, 1440], [1080, 1920]]) {
    const plan = planCascadeRows(veryLong, W, H);
    assert.ok(plan.rows.length >= 1 && plan.rows.length <= 4);
    assert.ok(plan.x0 >= 0 && plan.x0 + plan.blockW <= W + 0.5);
    assert.ok(plan.blockH <= H * 0.5);
  }

  const giantWord = [3200];
  const single = planCascadeRows(giantWord, 1080, 1920);
  assert.equal(single.rows.length, 1);
  assert.ok(single.x0 >= 0 && single.x0 + single.blockW <= 1080 + 0.5);
});

// --- vertical placement & staggered exit -------------------------------------

test("computeVerticalPositions places active block near 44% and clears 0.55x echo below", () => {
  for (const [W, H] of [[2560, 1440], [1080, 1920]]) {
    const minDim = Math.min(W, H);
    const maxBlockH = viewportMetrics(W, H).maxBlockH;
    const vp = computeVerticalPositions(maxBlockH, maxBlockH, H, minDim);
    assert.ok(Math.abs(vp.activeCenter / H - 0.44) <= 0.12);
    const activeBottom = vp.activeTop + maxBlockH;
    const echoTop = vp.echoCenter - 0.5 * ECHO_SCALE * maxBlockH;
    const echoBottom = vp.echoCenter + 0.5 * ECHO_SCALE * maxBlockH;
    assert.ok(echoTop > activeBottom, `echoTop (${echoTop}) must clear activeBottom (${activeBottom})`);
    assert.ok(echoBottom <= H * 0.96 + 0.01, `echoBottom (${echoBottom}) must stay in viewport ${H}`);
  }
});

test("rowExitProgress staggers top row first", () => {
  const exitAt = 10000;
  const pos = exitAt + ROW_EXIT_STAGGER_MS * 1.5;
  const r0 = rowExitProgress(pos, exitAt, 0, false);
  const r1 = rowExitProgress(pos, exitAt, 1, false);
  const r2 = rowExitProgress(pos, exitAt, 2, false);
  assert.ok(r0 > r1 && r1 > 0 && r2 === 0);
});

// --- underline progress ------------------------------------------------------

test("underlineProgressForRow advances word-by-word and pauses cleanly between words", () => {
  const rowWords = [
    { left: 0, right: 200, start_ms: 1000, end_ms: 1500 },
    { left: 230, right: 500, start_ms: 1800, end_ms: 2400 },
  ];
  assert.equal(underlineProgressForRow(rowWords, 500, 900), 0);
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 1250) - 0.2) < 1e-6);
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 1650) - 0.4) < 1e-6);
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 2100) - 0.7) < 1e-6);
  assert.equal(underlineProgressForRow(rowWords, 500, 2400), 1);
});

// --- cascade line state machine ---------------------------------------------

test("computeCascadeState handles pre-first-line, echo tail-fade, back-to-back line change, and gaps", () => {
  const lines = [
    { start_ms: 6000, end_ms: 10000, text: "First line here" },
    { start_ms: 10000, end_ms: 12000, text: "Second back to back" },
    { start_ms: 12000, end_ms: 15000, text: "Third back to back" },
    { start_ms: 15000, end_ms: 18000, text: "" },
    { start_ms: 18000, end_ms: 22000, text: "After the gap" },
  ];

  // Before first line: idle line only, pointing to line 0.
  const pre = computeCascadeState(lines, 3000, false);
  assert.equal(pre.visibleLines.length, 0);
  assert.equal(pre.idle.visible, true);
  assert.equal(pre.idle.targetLineIndex, 0);

  // Mid-line: echo visible at full ECHO_OPACITY; late-line: echo sinks & fades out before exitAt.
  const midLine1 = computeCascadeState(lines, 10400, false);
  const echoEarly = midLine1.visibleLines.find((v) => v.index === 0);
  assert.equal(echoEarly.opacity, ECHO_OPACITY);
  assert.equal(echoEarly.extraSinkFrac, 0);

  const lateLine1 = computeCascadeState(lines, 11700, false);
  const echoLate = lateLine1.visibleLines.find((v) => v.index === 0);
  assert.ok(echoLate && echoLate.opacity < ECHO_OPACITY && echoLate.extraSinkFrac > 0);

  // Back-to-back transition around line 2 starting at 12000 ms: -100, 0, +100, +250 ms.
  const m100 = computeCascadeState(lines, 11900, false);
  const line1AtM100 = m100.visibleLines.find((v) => v.index === 1);
  assert.ok(line1AtM100 && line1AtM100.role === "echo" && line1AtM100.exitAt < 11900);
  assert.ok(!m100.visibleLines.some((v) => v.index === 0), "previous echo should already be cleared");

  const at0 = computeCascadeState(lines, 12000, false);
  assert.ok(at0.visibleLines.some((v) => v.index === 1 && v.role === "echo"));
  assert.ok(at0.visibleLines.some((v) => v.index === 2 && v.role === "active"));

  const p250 = computeCascadeState(lines, 12250, false);
  assert.equal(p250.visibleLines.length, 2);

  // Mid-gap (16500): only idle line targeting line 4.
  const gap = computeCascadeState(lines, 16500, false);
  assert.equal(gap.visibleLines.length, 0);
  assert.equal(gap.idle.visible, true);
  assert.equal(gap.idle.targetLineIndex, 4);

  // Line right after gap (18500): no stale pre-gap echo from line 2.
  const afterGap = computeCascadeState(lines, 18500, false);
  assert.deepEqual(afterGap.visibleLines.map((v) => v.index), [4]);

  // Reduced motion line change at +0 ms keeps the echo softly visible without blacking out.
  const redAt0 = computeCascadeState(lines, 12000, true);
  const redEcho = redAt0.visibleLines.find((v) => v.index === 1 && v.role === "echo");
  assert.ok(redEcho && redEcho.opacity > 0 && redEcho.opacity < ECHO_OPACITY);
});

test("cascade: the glow, ripples, head and shimmer leave the page while invisible (no idle layers)", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (name) => readFileSync(new URL(`../web/views/cascade/${name}`, import.meta.url), "utf8");
  const js = read("cascade.js");
  const css = read("cascade.css");
  assert.match(css, /\.tok-glow\.off, \.u-shimmer\.off, \.u-head\.off, \.u-ripple\.off \{ display: none; \}/);
  assert.match(js, /function setFade\(obj, prop, el, val\) \{[^}]*classList\.toggle\("off", val === "0"\)/);
  for (const el of ["tok.glow", "tok.ripple", "r.uHead", "r.uShimmer"]) {
    assert.doesNotMatch(js, new RegExp(`setStyle\\([^)]*${el.replace(".", "\\.")}, "opacity"`), `${el} fades with setFade`);
  }
  // they start out of the page: invisible until the first frame says otherwise
  for (const cls of ["tok-glow off", "u-shimmer off", "u-head off", "u-ripple off", "u-ripple last off"]) {
    assert.ok(js.includes(`"${cls}"`), cls);
  }
});

// --- one clock: the backdrop's drift steps in the view's own frames --------------------------

test("driftDue: every other 60 Hz frame, every frame at 30 fps", () => {
  assert.equal(DRIFT_STEP_MS, 1000 / 30);
  const hits = (frames, step) => {
    const out = [];
    let last = -1e9;
    for (let i = 0; i < frames; i++) {
      const now = i * step;
      if (driftDue(now, last)) { out.push(now); last = now; }
    }
    return out;
  };
  // 60 Hz: half the frames, evenly — the drift moves at 30 Hz where the view draws at 60
  const at60 = hits(24, 1000 / 60);
  assert.equal(at60.length, 12);
  for (let i = 1; i < at60.length; i++) assert.ok(Math.abs(at60[i] - at60[i - 1] - 1000 / 30) < 0.01);
  // 30 fps (Balanced, and any loop the cap slows down): every frame, so no frame is drawn for nothing
  assert.equal(hits(12, 1000 / 30).length, 12);
  // a dropped frame steps once, later, never twice in a row; time never runs backwards
  assert.equal(driftDue(50, 0), true);
  assert.equal(driftDue(16, 0), false);
  assert.equal(driftDue(0, 50), false);
});

test("cascade: the backdrop drifts in the view's frame loop, not in a loop of its own", async () => {
  const { readFileSync } = await import("node:fs");
  const js = readFileSync(new URL("../web/views/cascade/cascade.js", import.meta.url), "utf8");
  assert.match(js, /createBackdrop\(\{ still: STILL, stepped: true \}\)/);
  assert.match(js, /if \(driftDue\(now, driftAt\)\) \{/);
  assert.match(js, /backLayer\.step\(now\)/);
  assert.doesNotMatch(js, /mountBackdrop[,(]/, "a second requestAnimationFrame loop draws other frames too");
  // ...and it keeps the wiring mountBackdrop gives every view: the setting or ?bg=, the track, playback
  assert.match(js, /mode: bdUrlMode \|\| backgroundMode\(ag\.settings, "cascade"\)/);
  assert.match(js, /ag\.on\("playback", syncBackLayer\)/);
});

test("cascade: paused, the view draws at the quiet cap like its siblings", async () => {
  const { readFileSync } = await import("node:fs");
  const js = readFileSync(new URL("../web/views/cascade/cascade.js", import.meta.url), "utf8");
  assert.match(js, /gate\.setFps\(quietCap\(!!\(ag\.playback && ag\.playback\.playing\)\)\)/);
});

test("a word that waited in gray brightens in its place: no drop, no blur, never fainter than it was", () => {
  assert.equal(wordEntryState(-20, false, true).visible, false);
  for (const reduced of [false, true]) {
    for (const ms of [1, 20, 40, 62, 90, 130, 640]) {
      const st = wordEntryState(ms, reduced, true);
      assert.equal(st.blurNorm, 0);
      assert.ok(st.yEm > -0.1, `no drop at ${ms} ms`);
      assert.ok(st.op >= 0.4, `opacity ${st.op} at ${ms} ms`);
    }
  }
});
