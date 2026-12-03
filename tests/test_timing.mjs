import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentLine, currentWord, wordTimings, wordWeight, lineIndexAt, timingAt,
  MS_PER_WORD, MS_PER_LETTER,
} from "../web/shared/timing.js";

const LINES = [
  { start_ms: 1000, end_ms: 2000, text: "hello brave world" },
  { start_ms: 2000, end_ms: 4000, text: "" },
  { start_ms: 4000, end_ms: 4400, text: "a bc" },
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
  const w = wordTimings(LINES[0]); // weights 7, 7, 7
  assert.equal(w.length, 3);
  near(w[0].start_ms, 1000);
  near(w[0].end_ms, 1000 + 1000 / 3);
  assert.equal(w[2].end_ms, 2000);
  const u = wordTimings(LINES[2]); // weights 3, 4 over 400 ms
  near(u[0].end_ms, 4000 + (400 * 3) / 7);
  assert.equal(u[0].end_ms, u[1].start_ms);
  assert.equal(u[1].end_ms, 4400);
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
  r = currentLine(LINES, 1500);
  assert.equal(r.index, 0);
  near(r.progress, 0.5);
  r = currentLine(LINES, 1999);
  assert.equal(r.index, 0);
  assert.ok(r.progress > 0.99 && r.progress < 1);
  assert.equal(currentLine(LINES, 2000).index, 1); // end is exclusive
});

test("gap lines are reported as gaps", () => {
  const r = currentLine(LINES, 3000);
  assert.equal(r.index, 1);
  assert.equal(r.gap, true);
  near(r.progress, 0.5);
  assert.equal(currentLine(LINES, 1500).gap, false);
});

test("after the last line stays on it with progress 1", () => {
  const r = currentLine(LINES, 12000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  assert.equal(currentLine(LINES, 4400).progress, 1);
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
  const line = LINES[0]; // 3 equal words of 333.3 ms from 1000
  let r = currentWord(line, 1000);
  assert.equal(r.index, 0);
  assert.equal(r.progress, 0);
  assert.equal(r.word.text, "hello");
  r = currentWord(line, 1000 + 166.6666667);
  assert.equal(r.index, 0);
  near(r.progress, 0.5, 1e-6);
  r = currentWord(line, 1500);
  assert.equal(r.index, 1);
  assert.equal(r.word.text, "brave");
  r = currentWord(line, 1900);
  assert.equal(r.index, 2);
  assert.equal(r.word.text, "world");
  assert.equal(r.words.length, 3);
});

test("currentWord uses the weighting, not equal splits", () => {
  const line = LINES[2]; // "a" weight 3, "bc" weight 4 over 400 ms -> boundary at 4000+171.4
  assert.equal(currentWord(line, 4170).index, 0);
  assert.equal(currentWord(line, 4172).index, 1);
});

test("currentWord before the line, after the line, gap, null", () => {
  let r = currentWord(LINES[0], 500);
  assert.equal(r.index, -1);
  assert.equal(r.word, null);
  assert.equal(r.progress, 0);
  r = currentWord(LINES[0], 8000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  r = currentWord(LINES[1], 3000);
  assert.equal(r.index, -1);
  assert.deepEqual(r.words, []);
  r = currentWord(null, 4000);
  assert.equal(r.index, -1);
});

test("timingAt combines line and word", () => {
  const t = timingAt(LINES, 1500);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordIndex, 1);
  near(t.lineProgress, 0.5);
  assert.equal(timingAt(LINES, 20000).inLine, false);
});

test("single-word line spans the whole line", () => {
  const l = { start_ms: 0, end_ms: 100, text: "Oh" };
  near(currentWord(l, 25).progress, 0.25);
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
const estimateOf = (text) => text.split(/\s+/).reduce(
  (a, w) => a + MS_PER_WORD + MS_PER_LETTER * (w.match(/[\p{L}\p{N}]/gu) || []).length, 0);

test("constants are exported", () => {
  assert.equal(MS_PER_WORD, 140);
  assert.equal(MS_PER_LETTER, 55);
});

test("a slow 4-word line finishes its words early", () => {
  const line = { start_ms: 10000, end_ms: 18000, text: "hold me close tonight" };
  const w = wordTimings(line);
  assert.equal(w.length, 4);
  assert.equal(w[0].start_ms, 10000);
  const sung = w[3].end_ms - 10000;
  assert.ok(sung >= 1500 && sung <= 2300, `sung ${sung}`);
  for (let i = 1; i < 4; i++) assert.equal(w[i].start_ms, w[i - 1].end_ms); // tiles
  const est = estimateOf(line.text);
  assert.ok(sung <= est * 1.15 + 1e-9);
});

test("fast lines (span <= estimate) are identical to the old behaviour", () => {
  for (const line of [
    { start_ms: 0, end_ms: 900, text: "hold me close tonight" },
    { start_ms: 500, end_ms: 700, text: "oh" },
    { start_ms: 0, end_ms: 0, text: "x" },
    { start_ms: 100, end_ms: 100 + estimateOf("a bc"), text: "a bc" },
  ]) {
    assert.deepEqual(wordTimings(line), oldTimings(line));
  }
});

test("the last word holds at progress 1 until end_ms and beyond", () => {
  const line = { start_ms: 0, end_ms: 8000, text: "hold me close tonight" };
  const w = wordTimings(line);
  const end = w[3].end_ms;
  assert.ok(end < 8000);
  let r = currentWord(line, end + 1);
  assert.equal(r.index, 3);
  assert.equal(r.progress, 1);
  r = currentWord(line, 7999);
  assert.equal(r.index, 3);
  assert.equal(r.progress, 1);
  const lines = [line, { start_ms: 8000, end_ms: 9000, text: "next" }];
  const t = timingAt(lines, 7000);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordProgress, 1);
  near(currentLine(lines, 4000).progress, 0.5); // line semantics unchanged
  assert.equal(currentLine(lines, 8000).index, 1);
});

test("every word starts no later than under the old algorithm", () => {
  for (const span of [300, 900, 1500, 3000, 8000, 30000]) {
    const line = { start_ms: 2000, end_ms: 2000 + span, text: "so tell me what you want, what you really really want" };
    const a = wordTimings(line), b = oldTimings(line);
    a.forEach((x, i) => {
      assert.ok(x.start_ms <= b[i].start_ms + 1e-9, `span ${span} word ${i}`);
      assert.ok(x.end_ms <= line.end_ms + 1e-9);
    });
  }
});

test("options override the constants", () => {
  const line = { start_ms: 0, end_ms: 20000, text: "one two" };
  const a = wordTimings(line, { msPerWord: 500, msPerLetter: 100 });
  const est = 2 * 500 + 6 * 100;
  const sung = a[1].end_ms;
  assert.ok(sung > est && sung <= est * 1.15 + 1e-9, `sung ${sung}`);
  const b = wordTimings(line);
  assert.ok(b[1].end_ms < sung);
});

test("a single held word may run past its share, capped at 1.15x estimate", () => {
  const line = { start_ms: 0, end_ms: 10000, text: "Oh" };
  const w = wordTimings(line);
  near(w[0].end_ms, estimateOf("Oh") * 1.15);
});
