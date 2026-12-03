import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentLine, currentWord, wordTimings, wordWeight, lineIndexAt, timingAt,
} from "../web/shared/timing.js";

const LINES = [
  { start_ms: 1000, end_ms: 3000, text: "hello brave world" },
  { start_ms: 3000, end_ms: 5000, text: "" },
  { start_ms: 5000, end_ms: 9000, text: "a bc" },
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
  near(w[0].end_ms, 1000 + 2000 / 3);
  assert.equal(w[2].end_ms, 3000);
  const u = wordTimings(LINES[2]); // weights 3, 4 over 4000 ms
  near(u[0].end_ms, 5000 + (4000 * 3) / 7);
  assert.equal(u[0].end_ms, u[1].start_ms);
  assert.equal(u[1].end_ms, 9000);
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
  r = currentLine(LINES, 2000);
  assert.equal(r.index, 0);
  near(r.progress, 0.5);
  r = currentLine(LINES, 2999);
  assert.equal(r.index, 0);
  assert.ok(r.progress > 0.99 && r.progress < 1);
  assert.equal(currentLine(LINES, 3000).index, 1); // end is exclusive
});

test("gap lines are reported as gaps", () => {
  const r = currentLine(LINES, 4000);
  assert.equal(r.index, 1);
  assert.equal(r.gap, true);
  near(r.progress, 0.5);
  assert.equal(currentLine(LINES, 2000).gap, false);
});

test("after the last line stays on it with progress 1", () => {
  const r = currentLine(LINES, 12000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  assert.equal(currentLine(LINES, 9000).progress, 1);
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
  const line = LINES[0]; // 3 equal words of 666.67 ms from 1000
  let r = currentWord(line, 1000);
  assert.equal(r.index, 0);
  assert.equal(r.progress, 0);
  assert.equal(r.word.text, "hello");
  r = currentWord(line, 1000 + 333.3333333);
  assert.equal(r.index, 0);
  near(r.progress, 0.5, 1e-6);
  r = currentWord(line, 1700);
  assert.equal(r.index, 1);
  assert.equal(r.word.text, "brave");
  r = currentWord(line, 2900);
  assert.equal(r.index, 2);
  assert.equal(r.word.text, "world");
  assert.equal(r.words.length, 3);
});

test("currentWord uses the weighting, not equal splits", () => {
  const line = LINES[2]; // "a" weight 3, "bc" weight 4 over 4000 ms -> boundary at 5000+1714.28
  assert.equal(currentWord(line, 6700).index, 0);
  assert.equal(currentWord(line, 6720).index, 1);
});

test("currentWord before the line, after the line, gap, null", () => {
  let r = currentWord(LINES[0], 500);
  assert.equal(r.index, -1);
  assert.equal(r.word, null);
  assert.equal(r.progress, 0);
  r = currentWord(LINES[0], 8000);
  assert.equal(r.index, 2);
  assert.equal(r.progress, 1);
  r = currentWord(LINES[1], 4000);
  assert.equal(r.index, -1);
  assert.deepEqual(r.words, []);
  r = currentWord(null, 4000);
  assert.equal(r.index, -1);
});

test("timingAt combines line and word", () => {
  const t = timingAt(LINES, 2000);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordIndex, 1);
  near(t.lineProgress, 0.5);
  assert.equal(timingAt(LINES, 20000).inLine, false);
});

test("single-word line spans the whole line", () => {
  const l = { start_ms: 0, end_ms: 1000, text: "Oh" };
  near(currentWord(l, 250).progress, 0.25);
});
