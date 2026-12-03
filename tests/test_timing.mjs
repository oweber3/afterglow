import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentLine, currentWord, wordTimings, wordWeight, lineIndexAt, timingAt,
  MS_PER_WORD, MS_PER_LETTER, WORD_LEAD_MS,
} from "../web/shared/timing.js";

// Estimated sung time of a text under the exported constants.
const estOf = (text) => text.split(/\s+/).filter(Boolean).reduce(
  (a, w) => a + MS_PER_WORD + MS_PER_LETTER * (w.match(/[\p{L}\p{N}]/gu) || []).length, 0);
const NO_LEAD = { leadMs: 0 };
// Fast lines: spans shorter than the estimate, so words fill the whole span.
const SPAN0 = Math.floor(estOf("hello brave world") * 0.8);
const SPAN2 = Math.floor(estOf("a bc") * 0.8);
const LINES = [
  { start_ms: 1000, end_ms: 1000 + SPAN0, text: "hello brave world" },
  { start_ms: 1000 + SPAN0, end_ms: 4000 + SPAN0, text: "" },
  { start_ms: 4000 + SPAN0, end_ms: 4000 + SPAN0 + SPAN2, text: "a bc" },
];
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("word weight is letters + 2", () => {
  assert.equal(wordWeight("a"), 3);
  assert.equal(wordWeight("hello"), 7);
  assert.equal(wordWeight("don't"), 6); // punctuation does not count
  assert.equal(wordWeight("..."), 2);
  assert.equal(wordWeight("café"), 6); // unicode letters count
});

test("wordTimings split the line by weight and tile it exactly", () => {
  const w = wordTimings(LINES[0], NO_LEAD); // weights 7, 7, 7
  assert.equal(w.length, 3);
  near(w[0].start_ms, 1000);
  near(w[0].end_ms, 1000 + SPAN0 / 3);
  assert.equal(w[2].end_ms, 1000 + SPAN0);
  const u = wordTimings(LINES[2], NO_LEAD); // weights 3, 4
  near(u[0].end_ms, LINES[2].start_ms + (SPAN2 * 3) / 7);
  assert.equal(u[0].end_ms, u[1].start_ms);
  assert.equal(u[1].end_ms, LINES[2].end_ms);
});

test("wordTimings of a gap line or null is empty", () => {
  assert.deepEqual(wordTimings(LINES[1]), []);
  assert.deepEqual(wordTimings({ start_ms: 0, end_ms: 10, text: "   " }), []);
  assert.deepEqual(wordTimings(null), []);
});

test("currentLine before the first line", () => {
  const r = currentLine(LINES, 999);
  assert.equal(r.index, -1);
  assert.equal(r.line, null);
  assert.equal(r.progress, 0);
  assert.equal(currentLine(LINES, -5000).index, -1);
});

test("currentLine at boundaries and progress 0..1", () => {
  let r = currentLine(LINES, 1000);
  assert.equal(r.index, 0);
  assert.equal(r.progress, 0);
  r = currentLine(LINES, 1000 + SPAN0 / 2);
  assert.equal(r.index, 0);
  near(r.progress, 0.5);
  r = currentLine(LINES, 1000 + SPAN0 - 1);
  assert.equal(r.index, 0);
  assert.ok(r.progress > 0.99 && r.progress < 1);
  assert.equal(currentLine(LINES, 1000 + SPAN0).index, 1); // end is exclusive
});

test("gap lines are reported as gaps", () => {
  const r = currentLine(LINES, 2500 + SPAN0);
  assert.equal(r.index, 1);
  assert.equal(r.gap, true);
  near(r.progress, 0.5);
  assert.equal(currentLine(LINES, 1000).gap, false);
});

test("after the last line stays on it with progress 1", () => {
  const r = currentLine(LINES, 12000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  assert.equal(currentLine(LINES, LINES[2].end_ms).progress, 1);
});

test("empty / missing lines array", () => {
  for (const l of [[], null, undefined]) {
    const r = currentLine(l, 5000);
    assert.equal(r.index, -1);
    assert.equal(r.line, null);
    assert.equal(r.progress, 0);
    assert.equal(lineIndexAt(l, 5000), -1);
    const t = timingAt(l, 5000);
    assert.equal(t.lineIndex, -1);
    assert.equal(t.wordIndex, -1);
  }
});

test("zero-length line has progress 1 once reached", () => {
  const z = [{ start_ms: 100, end_ms: 100, text: "x" }];
  assert.equal(currentLine(z, 100).progress, 1);
});

test("currentWord walks the words", () => {
  const line = LINES[0];
  const w = wordTimings(line);
  let r = currentWord(line, 1000);
  assert.equal(r.index, 0);
  assert.equal(r.progress, 0);
  assert.equal(r.word.text, "hello");
  r = currentWord(line, (w[0].start_ms + w[0].end_ms) / 2);
  assert.equal(r.index, 0);
  near(r.progress, 0.5, 1e-6);
  r = currentWord(line, (w[1].start_ms + w[1].end_ms) / 2);
  assert.equal(r.index, 1);
  assert.equal(r.word.text, "brave");
  r = currentWord(line, w[2].start_ms + 1);
  assert.equal(r.index, 2);
  assert.equal(r.word.text, "world");
  assert.equal(r.words.length, 3);
});

test("currentWord uses the weighting, not equal splits", () => {
  const line = LINES[2]; // "a" weight 3, "bc" weight 4: boundary at 3/7 of the span
  const b = wordTimings(line)[0].end_ms;
  assert.equal(currentWord(line, b - 1).index, 0);
  assert.equal(currentWord(line, b + 1).index, 1);
  near(wordTimings(line, NO_LEAD)[0].end_ms, line.start_ms + (SPAN2 * 3) / 7, 1e-6);
  assert.ok(b < line.start_ms + (SPAN2 * 3) / 7); // lead moves it earlier
});

test("currentWord before the line, after the line, gap, null", () => {
  let r = currentWord(LINES[0], 500);
  assert.equal(r.index, -1);
  assert.equal(r.word, null);
  assert.equal(r.progress, 0);
  r = currentWord(LINES[0], 8000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  r = currentWord(LINES[1], 2500 + SPAN0);
  assert.equal(r.index, -1);
  assert.deepEqual(r.words, []);
  r = currentWord(null, 4000);
  assert.equal(r.index, -1);
});

test("timingAt combines line and word", () => {
  const w = wordTimings(LINES[0]);
  const t = timingAt(LINES, (w[1].start_ms + w[1].end_ms) / 2);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordIndex, 1);
  assert.equal(timingAt(LINES, 20000).inLine, false);
});

test("single-word line spans the whole line", () => {
  const l = { start_ms: 0, end_ms: estOf("Oh") - 50, text: "Oh" };
  near(currentWord(l, l.end_ms / 4).progress, 0.25);
});

// ---- sung-duration estimate ----

// The pre-change algorithm, for comparing.
function oldTimings(line) {
  const words = line.text.split(/\s+/).filter(Boolean);
  const weights = words.map(wordWeight);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = line.end_ms - line.start_ms;
  let acc = 0;
  return words.map((text, i) => {
    const start = line.start_ms + (span * acc) / total;
    acc += weights[i];
    const end = i === words.length - 1 ? line.start_ms + span : line.start_ms + (span * acc) / total;
    return { text, start_ms: start, end_ms: end };
  });
}
const estimateOf = estOf;
const HOLD = "hold me close tonight";

test("constants are exported", () => {
  assert.ok(MS_PER_WORD > 0);
  assert.ok(MS_PER_LETTER > 0);
  assert.ok(WORD_LEAD_MS > 0);
});

test("a slow 4-word line finishes its words early", () => {
  const est = estOf(HOLD);
  const line = { start_ms: 10000, end_ms: 10000 + est * 6, text: HOLD };
  const w = wordTimings(line, NO_LEAD);
  assert.equal(w.length, 4);
  assert.equal(w[0].start_ms, 10000);
  const sung = w[3].end_ms - 10000;
  assert.ok(sung >= est && sung <= est * 1.15 + 1e-9, `sung ${sung}`);
  assert.ok(sung < est * 6 / 3);
  for (let i = 1; i < 4; i++) assert.equal(w[i].start_ms, w[i - 1].end_ms); // tiles
  // with the default lead the words still tile and the end is unchanged
  const d = wordTimings(line);
  assert.equal(d[3].end_ms, w[3].end_ms);
  for (let i = 1; i < 4; i++) assert.equal(d[i].start_ms, d[i - 1].end_ms);
});

test("fast lines (span <= estimate) match the old behaviour when lead is 0", () => {
  for (const line of [
    { start_ms: 0, end_ms: Math.floor(estOf(HOLD) * 0.7), text: HOLD },
    { start_ms: 500, end_ms: 500 + Math.floor(estOf("oh") * 0.8), text: "oh" },
    { start_ms: 0, end_ms: 0, text: "x" },
    { start_ms: 100, end_ms: 100 + estOf("a bc"), text: "a bc" },
  ]) {
    assert.deepEqual(wordTimings(line, NO_LEAD), oldTimings(line));
  }
});

test("the last word holds at progress 1 until end_ms and beyond", () => {
  const span = estOf(HOLD) * 6;
  const line = { start_ms: 0, end_ms: span, text: HOLD };
  const w = wordTimings(line);
  const end = w[3].end_ms;
  assert.ok(end < span);
  let r = currentWord(line, end + 1);
  assert.equal(r.index, 3);
  assert.equal(r.progress, 1);
  r = currentWord(line, span - 1);
  assert.equal(r.index, 3);
  assert.equal(r.progress, 1);
  const lines = [line, { start_ms: span, end_ms: span + 1000, text: "next" }];
  const t = timingAt(lines, span - 100);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordProgress, 1);
  near(currentLine(lines, span / 2).progress, 0.5); // line semantics unchanged
  assert.equal(currentLine(lines, span).index, 1);
});

test("every word starts no later than under the old algorithm", () => {
  const text = "so tell me what you want, what you really really want";
  const est = estOf(text);
  for (const f of [0.3, 0.7, 1, 2, 6, 20]) {
    const span = Math.round(est * f);
    const line = { start_ms: 2000, end_ms: 2000 + span, text };
    const a = wordTimings(line), b = oldTimings(line);
    a.forEach((x, i) => {
      assert.ok(x.start_ms <= b[i].start_ms + 1e-9, `span ${span} word ${i}`);
      assert.ok(x.end_ms <= line.end_ms + 1e-9);
    });
  }
});

test("options override the constants", () => {
  const line = { start_ms: 0, end_ms: 200000, text: "one two" };
  const a = wordTimings(line, { msPerWord: 500, msPerLetter: 100, leadMs: 0 });
  const est = 2 * 500 + 6 * 100;
  const sung = a[1].end_ms;
  assert.ok(sung > est && sung <= est * 1.15 + 1e-9, `sung ${sung}`);
  const b = wordTimings(line, NO_LEAD);
  assert.ok(b[1].end_ms < sung);
});

test("a single held word may run past its share, capped at 1.15x estimate", () => {
  const line = { start_ms: 0, end_ms: 10000, text: "Oh" };
  const w = wordTimings(line);
  near(w[0].end_ms, estimateOf("Oh") * 1.15);
});

// ---- visual lead ----

test("lead shifts later words earlier, tiles, first word fixed", () => {
  const line = { start_ms: 1000, end_ms: 1000 + estOf(HOLD) * 6, text: HOLD };
  const a = wordTimings(line, NO_LEAD), b = wordTimings(line);
  assert.equal(b[0].start_ms, 1000);
  assert.equal(b[3].end_ms, a[3].end_ms);
  for (let i = 1; i < 4; i++) {
    const shift = a[i].start_ms - b[i].start_ms;
    const cap = Math.min(WORD_LEAD_MS, 0.4 * (a[i - 1].end_ms - a[i - 1].start_ms));
    near(shift, cap, 1e-6);
    assert.equal(b[i].start_ms, b[i - 1].end_ms);
  }
});

test("lead is capped at 40% of the previous word", () => {
  const line = { start_ms: 0, end_ms: 100000, text: "a b" };
  const a = wordTimings(line, NO_LEAD);
  const b = wordTimings(line, { leadMs: 100000 });
  near(b[1].start_ms, a[1].start_ms - 0.4 * (a[0].end_ms - a[0].start_ms), 1e-6);
});

test("fast lines get the same lead rule; leadMs overrides", () => {
  const line = { start_ms: 0, end_ms: Math.floor(estOf(HOLD) * 0.7), text: HOLD };
  const a = wordTimings(line, NO_LEAD), b = wordTimings(line);
  assert.equal(b[0].start_ms, 0);
  assert.equal(b[3].end_ms, line.end_ms);
  for (let i = 1; i < 4; i++) {
    near(a[i].start_ms - b[i].start_ms,
      Math.min(WORD_LEAD_MS, 0.4 * (a[i - 1].end_ms - a[i - 1].start_ms)), 1e-6);
  }
  const c = wordTimings(line, { leadMs: 10 });
  near(a[1].start_ms - c[1].start_ms, Math.min(10, 0.4 * (a[0].end_ms - a[0].start_ms)), 1e-6);
});
