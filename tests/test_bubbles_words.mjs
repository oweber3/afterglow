import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wordTimings } from "../web/shared/timing.js";

// bubbles.js touches the DOM on import, so load just its pure wordGroups() function.
const src = readFileSync(new URL("../web/views/bubbles/bubbles.js", import.meta.url), "utf8");
const m = /\/\/ <wordGroups>([\s\S]*?)\/\/ <\/wordGroups>/.exec(src);
assert.ok(m, "wordGroups markers not found in bubbles.js");
const { wordGroups } = await import(
  "data:text/javascript," + encodeURIComponent(m[1]));

const groupsOf = (line) => wordGroups(line.text, wordTimings(line));
const texts = (gs) => gs.map((g) => g.map((e) => e.text));
const w = (text, start_ms) => ({ text, start_ms });

test("plain line: one group per space-split word", () => {
  const line = { start_ms: 0, end_ms: 3000, text: "the quiet harbor" };
  const gs = groupsOf(line);
  assert.deepEqual(texts(gs), [["the"], ["quiet"], ["harbor"]]);
  assert.deepEqual(gs.flat().map((e) => e.ti), [0, 1, 2]);
});

test("line with words matching a space split", () => {
  const line = {
    start_ms: 1000, end_ms: 4000, text: "paper boats drift",
    words: [w("paper", 1000), w("boats", 1800), w("drift", 2600)],
  };
  assert.deepEqual(texts(groupsOf(line)), [["paper"], ["boats"], ["drift"]]);
});

test("a token holding two words stays one span, so spans match timings", () => {
  const line = {
    start_ms: 0, end_ms: 3000, text: "run along home",
    words: [w("run along", 0), w("home", 1500)],
  };
  const gs = groupsOf(line);
  assert.equal(gs.flat().length, wordTimings(line).length);
  assert.deepEqual(texts(gs), [["run along"], ["home"]]);
});

test("syllable tokens group into one unbreakable word", () => {
  const line = {
    start_ms: 0, end_ms: 4000, text: "Hello again my friend",
    words: [w("Hel", 0), w("lo", 400), w("a", 900), w("gain", 1100), w("my", 1800), w("friend", 2400)],
  };
  const gs = groupsOf(line);
  assert.deepEqual(texts(gs), [["Hel", "lo"], ["a", "gain"], ["my"], ["friend"]]);
  assert.deepEqual(gs.flat().map((e) => e.ti), [0, 1, 2, 3, 4, 5]);
});

test("gap line has no words", () => {
  assert.deepEqual(groupsOf({ start_ms: 0, end_ms: 2000, text: "" }), []);
});

test("punctuation stays with its word, split or standalone", () => {
  assert.deepEqual(texts(groupsOf({ start_ms: 0, end_ms: 2000, text: "well, okay!" })),
    [["well,"], ["okay!"]]);
  const line = {
    start_ms: 0, end_ms: 3000, text: "Wait, now...",
    words: [w("Wait", 0), w(",", 500), w("now", 900), w("...", 1500)],
  };
  assert.deepEqual(texts(groupsOf(line)), [["Wait", ","], ["now", "..."]]);
});

test("timings that do not appear in the text become separate words", () => {
  const line = {
    start_ms: 0, end_ms: 2000, text: "alpha beta",
    words: [w("alpha", 0), w("zeta", 800)],
  };
  assert.deepEqual(texts(groupsOf(line)), [["alpha"], ["zeta"]]);
});
