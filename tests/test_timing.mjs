import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentLine, currentWord, wordTimings, wordWeight, lineIndexAt, timingAt, splitWords, singleLineAt,
  MS_PER_WORD, MS_PER_LETTER, WORD_LEAD_MS, REAL_WORD_LEAD_MS,
  SPREAD_FRACTION, MAX_SPREAD_FACTOR, adlibFlags,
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

// ---- lines that start together: shown together, joined as one line ----

// A made-up duet: a lead line and a backing line at the same moment, then a line after.
const SAME = [
  { start_ms: 4000, end_ms: 5200, text: "hold the flame" },
  { start_ms: 4000, end_ms: 4900, text: "(and the rain)" },
  { start_ms: 6000, end_ms: 7000, text: "after" },
];

test("a line that starts alone is handed back as itself", () => {
  assert.equal(singleLineAt(LINES, 0), LINES[0]);
  assert.equal(singleLineAt(LINES, 2), LINES[2]);
  assert.equal(singleLineAt(SAME, 2), SAME[2]);
  assert.equal(singleLineAt([], 0), null);
  assert.equal(singleLineAt(null, 0), null);
  assert.equal(currentLine(LINES, 1000).line, LINES[0], "the usual song shows the line itself");
});

test("lines that start together join into one line", () => {
  const j = singleLineAt(SAME, 1);
  assert.equal(j.text, "hold the flame (and the rain)");
  assert.equal(j.start_ms, 4000);
  assert.equal(j.end_ms, 5200, "it ends where the last of them ends");
  assert.equal(j.words, undefined, "no word timing: their words interleave in time");
  assert.equal(singleLineAt(SAME, 0).text, j.text, "either index of the pair joins the same line");
  // three at once join all three, whatever index the lookup lands on
  const three = [
    { start_ms: 0, end_ms: 900, text: "one" }, { start_ms: 0, end_ms: 800, text: "two" },
    { start_ms: 0, end_ms: 700, text: "three" }, { start_ms: 900, end_ms: 1000, text: "four" },
  ];
  assert.equal(singleLineAt(three, 0).text, "one two three");
  assert.equal(singleLineAt(three, 2).text, "one two three");
  assert.equal(singleLineAt(three, 2).end_ms, 900);
});

test("currentLine shows the simultaneous lines and keeps its index", () => {
  const r = currentLine(SAME, 4500);
  assert.equal(r.index, 1, "the latest started line, as ever: index-based looks are unchanged");
  assert.equal(r.line.text, "hold the flame (and the rain)");
  near(r.progress, (4500 - 4000) / 1200, 1e-9);   // through the joined line, not the last of the pair
  assert.equal(r.gap, false);
  assert.equal(currentLine(SAME, 4000).progress, 0);
  assert.equal(currentLine(SAME, 5200).progress, 1);
  assert.equal(currentLine(SAME, 6000).line, SAME[2], "a line after starts alone again");
});

test("a gap line that starts with a line of words is no gap", () => {
  const g = [{ start_ms: 0, end_ms: 2000, text: "" }, { start_ms: 0, end_ms: 1500, text: "out of the dark" }];
  const r = currentLine(g, 500);
  assert.equal(r.gap, false);
  assert.equal(r.line.text, "out of the dark");
  assert.equal(r.line.end_ms, 2000, "the joined line spans both");
});

test("timingAt walks the words of both simultaneous lines", () => {
  const t = timingAt(SAME, 4700);
  assert.equal(t.lineIndex, 1);
  assert.equal(t.line.text, "hold the flame (and the rain)");
  assert.deepEqual(t.words.map((w) => w.text), ["hold", "the", "flame", "(and", "the", "rain)"]);
  assert.ok(t.wordIndex >= 0 && t.wordIndex < t.words.length);
  assert.equal(t.inLine, true);
  assert.equal(timingAt(SAME, 5199).inLine, true, "in line until the joined line ends");
  assert.equal(timingAt(SAME, 5200).inLine, false);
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

test("a slow 4-word line spreads its words over most of the line", () => {
  const est = estOf(HOLD);
  const span = est * 2.5;                       // slow, but under the 3x cap
  const line = { start_ms: 10000, end_ms: 10000 + span, text: HOLD };
  const w = wordTimings(line, NO_LEAD);
  assert.equal(w.length, 4);
  assert.equal(w[0].start_ms, 10000);
  const base = SPREAD_FRACTION * span;
  near(w[3].start_ms - 10000, (base * (wordWeight("hold") + wordWeight("me") + wordWeight("close")))
    / HOLD.split(" ").reduce((a, x) => a + wordWeight(x), 0));
  const sung = w[3].end_ms - 10000;
  assert.ok(sung > base && sung <= base * 1.15 + 1e-9, `sung ${sung}`);
  assert.ok(sung < span);                       // the line still holds briefly at the end
  for (let i = 1; i < 4; i++) assert.equal(w[i].start_ms, w[i - 1].end_ms); // tiles
  // with the default lead the words still tile and the end is unchanged
  const d = wordTimings(line);
  assert.equal(d[3].end_ms, w[3].end_ms);
  for (let i = 1; i < 4; i++) assert.equal(d[i].start_ms, d[i - 1].end_ms);
});

test("a very long line spreads its words over at most 3x the estimate", () => {
  const est = estOf(HOLD);
  const line = { start_ms: 0, end_ms: est * 40, text: HOLD };  // no gap line before a long instrumental
  const w = wordTimings(line, NO_LEAD);
  const sung = w[3].end_ms;
  assert.ok(sung > MAX_SPREAD_FACTOR * est && sung <= MAX_SPREAD_FACTOR * est * 1.15 + 1e-9, `sung ${sung}`);
});

test("a line just longer than the estimate stays at the estimate's pace or slower", () => {
  const est = estOf(HOLD);
  const line = { start_ms: 0, end_ms: est * 1.2, text: HOLD };  // 0.7 * span < estimate
  const w = wordTimings(line, NO_LEAD);
  assert.ok(w[3].end_ms >= est && w[3].end_ms <= est * 1.15 + 1e-9);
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
  const base = MAX_SPREAD_FACTOR * est;  // 200 s line: the cap applies
  const sung = a[1].end_ms;
  assert.ok(sung > base && sung <= base * 1.15 + 1e-9, `sung ${sung}`);
  const b = wordTimings(line, NO_LEAD);
  assert.ok(b[1].end_ms < sung);
});

test("a single held word may run past its share, capped at 1.15x its spread", () => {
  const line = { start_ms: 0, end_ms: 10000, text: "Oh" };
  const w = wordTimings(line);
  near(w[0].end_ms, MAX_SPREAD_FACTOR * estimateOf("Oh") * 1.15);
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

// ---- real word timing from the server (line.words) ----

// Made-up line as the server sends it: words trimmed, end_ms filled in.
const REAL = {
  start_ms: 10000, end_ms: 16000, sung_end_ms: 12800, text: "Lanterns drift on water",
  words: [
    { text: "Lanterns", start_ms: 10040, end_ms: 10700 },
    { text: "drift", start_ms: 10700, end_ms: 11300 },
    { text: "on", start_ms: 11300, end_ms: 11350 },   // 50 ms word
    { text: "water", start_ms: 11350, end_ms: 12800 },
  ],
};

test("real words are used exactly (no lead)", () => {
  const w = wordTimings(REAL, NO_LEAD);
  assert.deepEqual(w, REAL.words);
  assert.equal(REAL_WORD_LEAD_MS, 40);
});

test("real words: constant lead after the first, capped so words never overlap", () => {
  const w = wordTimings(REAL);
  assert.equal(w.length, 4);
  assert.equal(w[0].start_ms, 10040);                  // first word: exact
  near(w[1].start_ms, 10700 - REAL_WORD_LEAD_MS);
  near(w[3].start_ms, 11350 - 0.4 * 50);              // capped by the 50 ms word
  near(w[2].start_ms, 11300 - REAL_WORD_LEAD_MS);
  assert.equal(w[3].end_ms, 12800);                    // last word ends at the sung end
  for (let i = 1; i < w.length; i++) {
    assert.equal(w[i - 1].end_ms, w[i].start_ms);
    assert.ok(w[i].start_ms >= w[i - 1].start_ms);
  }
  assert.deepEqual(wordTimings(REAL, { leadMs: 0 }), REAL.words);
});

test("real words: currentWord and timingAt", () => {
  const w = wordTimings(REAL);
  let r = currentWord(REAL, 9999);
  assert.equal(r.index, -1);
  r = currentWord(REAL, 10010);                         // line started, first word not yet
  assert.equal(r.index, 0);
  assert.equal(r.progress, 0);
  r = currentWord(REAL, (w[1].start_ms + w[1].end_ms) / 2);
  assert.equal(r.index, 1);
  assert.equal(r.word.text, "drift");
  near(r.progress, 0.5, 1e-9);
  // after the sung end: holds the last word at progress 1 until end_ms
  for (const pos of [12801, 15999]) {
    r = currentWord(REAL, pos);
    assert.equal(r.index, 3);
    assert.equal(r.progress, 1);
  }
  const lines = [REAL, { start_ms: 16000, end_ms: 17000, text: "next" }];
  const t = timingAt(lines, 14000);
  assert.equal(t.lineIndex, 0);
  assert.equal(t.inLine, true);
  assert.equal(t.wordIndex, 3);
  assert.equal(t.wordProgress, 1);
  assert.equal(t.words.length, 4);
  near(currentLine(lines, 13000).progress, 0.5);       // line semantics unchanged
});

test("server words that tokenise differently from a space split", () => {
  const line = {
    start_ms: 0, end_ms: 3000, sung_end_ms: 2000, text: "Don't-stop, now",
    words: [
      { text: "Don't-", start_ms: 0, end_ms: 400 },
      { text: "stop,", start_ms: 400, end_ms: 1200 },
      { text: "now", start_ms: 1200, end_ms: 2000 },
    ],
  };
  assert.equal(splitWords(line.text).length, 2);
  assert.deepEqual(splitWords(line), ["Don't-", "stop,", "now"]);
  const w = wordTimings(line);
  assert.deepEqual(w.map((x) => x.text), splitWords(line));
  const r = currentWord(line, 1500);
  assert.equal(r.index, 2);
  assert.equal(r.word.text, "now");
  assert.equal(r.words.length, 3);
  assert.deepEqual(timingAt([line], 500).words.map((x) => x.text), ["Don't-", "stop,", "now"]);
});

test("splitWords of a line without words, and of a string, is the space split", () => {
  assert.deepEqual(splitWords({ text: " a  bc " }), ["a", "bc"]);
  assert.deepEqual(splitWords(" a  bc "), ["a", "bc"]);
  assert.deepEqual(splitWords(null), []);
  assert.deepEqual(splitWords({ text: "", words: [] }), []);
});

test("unusable server words fall back to the estimate", () => {
  const base = { start_ms: 0, end_ms: 3000, text: "one two" };
  const est = wordTimings(base);
  for (const words of [
    [],
    [{ text: "one", start_ms: 500 }, { text: "two", start_ms: 100 }],     // out of order
    [{ text: "one", start_ms: 0 }, { text: "  ", start_ms: 100 }],        // empty text
    [{ text: "one", start_ms: 0 }, { text: "two", start_ms: NaN }],
    "nope",
  ]) {
    assert.deepEqual(wordTimings({ ...base, words }), est);
  }
});

test("real words without end_ms end at the next word, then sung_end_ms", () => {
  const line = { start_ms: 0, end_ms: 5000, sung_end_ms: 1500, text: "a b",
    words: [{ text: "a", start_ms: 0 }, { text: "b", start_ms: 600 }] };
  assert.deepEqual(wordTimings(line, NO_LEAD), [
    { text: "a", start_ms: 0, end_ms: 600 }, { text: "b", start_ms: 600, end_ms: 1500 }]);
  const noSung = { ...line, sung_end_ms: undefined };
  assert.equal(wordTimings(noSung, NO_LEAD)[1].end_ms, 5000);
});

test("no words but sung_end_ms: the estimate fills [start_ms, sung_end_ms]", () => {
  const line = { start_ms: 1000, end_ms: 1000 + estOf(HOLD) * 6, sung_end_ms: 3000, text: HOLD };
  const w = wordTimings(line, NO_LEAD);
  assert.equal(w.length, 4);
  assert.equal(w[0].start_ms, 1000);
  assert.equal(w[3].end_ms, 3000);
  // same split as a line that really ended at the sung end
  assert.deepEqual(w, oldTimings({ start_ms: 1000, end_ms: 3000, text: HOLD }));
  const d = wordTimings(line);                         // default estimate lead still applies
  assert.equal(d[3].end_ms, 3000);
  assert.ok(d[1].start_ms < w[1].start_ms);
  // held at progress 1 after the sung end, until end_ms
  const r = currentWord(line, 3500);
  assert.equal(r.index, 3);
  assert.equal(r.progress, 1);
  // a sung_end_ms past end_ms is capped at end_ms
  const over = { start_ms: 0, end_ms: 1000, sung_end_ms: 9000, text: "a b" };
  assert.equal(wordTimings(over, NO_LEAD)[1].end_ms, 1000);
});

// ---- background vocals (ad-libs) ----

test("adlibFlags marks the words inside parentheses", () => {
  const words = "Lanterns burn so bright (yeah, yeah) all night".split(" ");
  assert.deepEqual(adlibFlags(words), [false, false, false, false, true, true, false, false]);
  assert.deepEqual(adlibFlags(["(Ooh)"]), [true]);
  assert.deepEqual(adlibFlags("(Ooh, ooh) and (hey)".split(" ")), [true, true, false, true]);
  // an unclosed bracket marks nothing from where it opened
  assert.deepEqual(adlibFlags("(oh no and on".split(" ")), [false, false, false, false]);
  assert.deepEqual(adlibFlags("(hey) then (oh no".split(" ")), [true, false, false, false]);
  assert.deepEqual(adlibFlags([]), []);
});

test("wordTimings flags ad-libs, for estimated and real words", () => {
  const est = wordTimings({ start_ms: 0, end_ms: 4000, text: "Hold the flame (yeah)" });
  assert.deepEqual(est.map((w) => !!w.adlib), [false, false, false, true]);
  assert.ok(!("adlib" in est[0]));
  const real = wordTimings({
    start_ms: 0, end_ms: 4000, sung_end_ms: 3000, text: "Hold on (hey)",
    words: [{ text: "Hold", start_ms: 0 }, { text: "on", start_ms: 800 }, { text: "(hey)", start_ms: 2000 }],
  });
  assert.deepEqual(real.map((w) => !!w.adlib), [false, false, true]);
  assert.equal(real[2].start_ms, 2000 - REAL_WORD_LEAD_MS); // times unchanged
});

test("an estimated ad-lib gets a short beat, the main words the rest", () => {
  const plain = wordTimings({ start_ms: 0, end_ms: 600, text: "Hold the flame" }, NO_LEAD);
  const withAd = wordTimings({ start_ms: 0, end_ms: 600, text: "Hold the flame (yeah)" }, NO_LEAD);
  const share = (ws, i) => ws[i].end_ms - ws[i].start_ms;
  assert.ok(share(withAd, 3) < share(withAd, 0));
  assert.ok(share(withAd, 3) < 600 * 0.1 + 1e-9, `ad-lib share ${share(withAd, 3)}`);
  assert.ok(withAd[2].end_ms > plain[2].end_ms * 0.85);
});

test("a bracket inside a word is not an ad-lib", () => {
  assert.deepEqual(adlibFlags("my friend(s) are here (yeah)".split(" ")), [false, false, false, false, true]);
  assert.deepEqual(adlibFlags(['"(Hey)"', "you"]), [true, false]);
});

test("a line that is all ad-lib keeps the normal pace", () => {
  const all = { start_ms: 0, end_ms: 19000, text: "(Ooh, ooh)" };
  const bare = { start_ms: 0, end_ms: 19000, text: "Ooh, ooh" };
  const a = wordTimings(all, NO_LEAD), b = wordTimings(bare, NO_LEAD);
  assert.deepEqual(a.map((w) => [w.start_ms, w.end_ms]), b.map((w) => [w.start_ms, w.end_ms]));
  assert.ok(a.every((w) => w.adlib));
});
