import { test } from "node:test";
import assert from "node:assert/strict";
import { wordTimings } from "../web/shared/timing.js";
import {
  FADE_MS,
  spring,
  squashImpulse,
  wordEntryState,
  wordSettle,
} from "../web/views/cascade/spring.js";
import {
  computeCascadeState,
  computeVerticalPositions,
  pickColors,
  planCascadeRows,
  underlineProgressForRow,
  viewportMetrics,
  wordGroups,
} from "../web/views/cascade/layout.js";

const w = (text, start_ms, end_ms) =>
  end_ms === undefined ? { text, start_ms } : { text, start_ms, end_ms };

// --- spring & word arrival physics -------------------------------------------

test("spring returns 0 at <= 0, overshoots > 1, and settles near 1", () => {
  assert.equal(spring(0), 0);
  assert.equal(spring(-50), 0);
  const peak = Math.max(...[50, 100, 140, 180, 220, 260].map((t) => spring(t)));
  assert.ok(peak > 1.0, `expected overshoot > 1, got ${peak}`);
  assert.ok(Math.abs(spring(1200) - 1) < 0.002);
});

test("word arrival drops, squashes to ~0.90/1.06 around 120 ms, and springs back", () => {
  assert.equal(wordEntryState(0).visible, false);
  assert.equal(wordEntryState(-20).visible, false);

  const midFall = wordEntryState(40);
  assert.equal(midFall.visible, true);
  assert.ok(midFall.yEm < -0.1, `expected above baseline at 40 ms, got ${midFall.yEm}`);
  assert.ok(midFall.op > 0 && midFall.op < 1);
  assert.ok(midFall.blurNorm > 0);

  const at80 = wordEntryState(80);
  assert.equal(at80.yEm, 0);
  assert.ok(at80.sy < 1 && at80.sx > 1);

  const at120 = wordEntryState(120);
  assert.ok(Math.abs(at120.sy - 0.90) < 0.01, `expected sy ~0.90, got ${at120.sy}`);
  assert.ok(Math.abs(at120.sx - 1.06) < 0.01, `expected sx ~1.06, got ${at120.sx}`);
  assert.equal(at120.op, 1);

  const at200 = wordEntryState(200);
  assert.ok(at200.sy > at120.sy && at200.sy < 1.0);

  const at300 = wordEntryState(300);
  assert.ok(at300.sy > 1.0 && at300.sy < 1.03);

  const settled = wordEntryState(650);
  assert.deepEqual(settled, { visible: true, yEm: 0, sx: 1, sy: 1, op: 1, blurNorm: 0 });
  assert.equal(squashImpulse(0), 0);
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

test("pickColors uses track.color and selects visible secondary palette entry", () => {
  const c0 = pickColors({ color: "#8a4fff", palette: ["#8a4fff", "#4b2a99", "#d9b8ff"] });
  assert.equal(c0.accent, "#8a4fff");
  assert.equal(c0.underline, "#d9b8ff");

  const cFallback = pickColors({ color: "#2ec4b6", palette: [] });
  assert.equal(cFallback.accent, "#2ec4b6");
  assert.equal(cFallback.underline, "#2ec4b6");
});

// --- cascade row planning ----------------------------------------------------

test("planCascadeRows stays in 1..4 rows, never clips, and portrait uses more shorter rows", () => {
  // Approximate widths at 100 px (~55 px per char).
  const medium = [320, 440, 180, 170, 310, 420]; // e.g. 6-word medium line
  const land = planCascadeRows(medium, 2560, 1440);
  const port = planCascadeRows(medium, 1080, 1920);

  assert.ok(land.rows.length >= 1 && land.rows.length <= 4);
  assert.ok(port.rows.length >= 1 && port.rows.length <= 4);
  assert.ok(port.rows.length > land.rows.length,
    `expected portrait (${port.rows.length}) > landscape (${land.rows.length}) rows`);
  assert.ok(Math.max(...port.rowWidths) < Math.max(...land.rowWidths));

  const mLand = viewportMetrics(2560, 1440);
  const mPort = viewportMetrics(1080, 1920);
  assert.ok(land.x0 >= 0 && land.x0 + land.blockW <= 2560);
  assert.ok(land.blockW <= mLand.maxBlockW + 0.5);
  assert.ok(land.blockH <= mLand.maxBlockH + 0.5);
  assert.ok(port.x0 >= 0 && port.x0 + port.blockW <= 1080);
  assert.ok(port.blockW <= mPort.maxBlockW + 0.5);
  assert.ok(port.blockH <= mPort.maxBlockH + 0.5);
});

test("planCascadeRows shrinks font for very long lines and giant single words without clipping", () => {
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

// --- vertical collision prevention ------------------------------------------

test("computeVerticalPositions prevents overlap between active 4-row line and 4-row echo", () => {
  for (const [W, H] of [[2560, 1440], [1080, 1920]]) {
    const minDim = Math.min(W, H);
    const maxBlockH = viewportMetrics(W, H).maxBlockH;
    const vp = computeVerticalPositions(maxBlockH, maxBlockH, H, minDim);
    const activeBottom = vp.activeTop + maxBlockH;
    const echoTop = vp.echoCenter - 0.4 * maxBlockH;
    const echoBottom = vp.echoCenter + 0.4 * maxBlockH;
    assert.ok(echoTop > activeBottom, `echoTop (${echoTop}) must clear activeBottom (${activeBottom})`);
    assert.ok(echoBottom <= H * 0.95 + 0.01, `echoBottom (${echoBottom}) must stay in viewport ${H}`);
  }
});

// --- underline progress ------------------------------------------------------

test("underlineProgressForRow advances word-by-word and pauses cleanly between words", () => {
  const rowWords = [
    { left: 0, right: 200, start_ms: 1000, end_ms: 1500 },
    { left: 230, right: 500, start_ms: 1800, end_ms: 2400 },
  ];
  assert.equal(underlineProgressForRow(rowWords, 500, 900), 0);
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 1250) - 0.2) < 1e-6);
  // Pause between word 0 end (1500) and word 1 start (1800) holds at 200 / 500 = 0.4.
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 1650) - 0.4) < 1e-6);
  // Halfway through word 1 (2100): (200 + 300 * 0.5) / 500 = 0.7.
  assert.ok(Math.abs(underlineProgressForRow(rowWords, 500, 2100) - 0.7) < 1e-6);
  assert.equal(underlineProgressForRow(rowWords, 500, 2400), 1);
});

// --- cascade line state machine ---------------------------------------------

test("computeCascadeState handles pre-first-line, back-to-back line change, and gaps", () => {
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

  // Back-to-back transition around line 2 starting at 12000 ms: -100, 0, +100, +250 ms.
  const m100 = computeCascadeState(lines, 11900, false);
  const line1AtM100 = m100.visibleLines.find((v) => v.index === 1);
  const line0AtM100 = m100.visibleLines.find((v) => v.index === 0);
  assert.ok(line1AtM100 && line1AtM100.role === "echo" && line1AtM100.sinkT > 0.1);
  assert.ok(line0AtM100 && line0AtM100.role === "echo-exit" && line0AtM100.opacity < 0.25);

  const at0 = computeCascadeState(lines, 12000, false);
  const line1At0 = at0.visibleLines.find((v) => v.index === 1);
  const line2At0 = at0.visibleLines.find((v) => v.index === 2);
  assert.ok(line1At0 && line1At0.sinkT > 0.9, `expected old line mostly clear at +0, got ${line1At0.sinkT}`);
  assert.ok(line2At0 && line2At0.role === "active");

  const p100 = computeCascadeState(lines, 12100, false);
  assert.ok(!p100.visibleLines.some((v) => v.index === 0), "previous echo should be gone by +100");
  assert.equal(p100.visibleLines.find((v) => v.index === 1)?.opacity, 0.25);

  const p250 = computeCascadeState(lines, 12250, false);
  assert.equal(p250.visibleLines.length, 2);

  // Mid-gap (16500): only idle line targeting line 4.
  const gap = computeCascadeState(lines, 16500, false);
  assert.equal(gap.visibleLines.length, 0);
  assert.equal(gap.idle.visible, true);
  assert.equal(gap.idle.targetLineIndex, 4);

  // Line right after gap (18500): no stale pre-gap echo from line 2!
  const afterGap = computeCascadeState(lines, 18500, false);
  assert.deepEqual(afterGap.visibleLines.map((v) => v.index), [4]);

  // Reduced motion line change at +0 ms keeps the echo softly visible without blacking out.
  const redAt0 = computeCascadeState(lines, 12000, true);
  const redEcho = redAt0.visibleLines.find((v) => v.index === 1 && v.role === "echo");
  assert.ok(redEcho && redEcho.opacity > 0 && redEcho.opacity < 0.25);
});
