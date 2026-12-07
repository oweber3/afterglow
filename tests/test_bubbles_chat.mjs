// The Bubbles view's chat details (web/views/bubbles/options.js): who sits on which side
// (bubbles_duet_sides, bubbles_pause_sides), the time stamps (bubbles_timestamp) and backing
// vocals (bubbles_backing). Run: node --test tests/test_bubbles_chat.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  OPTIONS, readOptions, sidePlan, stampPlan, sungEndOf, seeded01, songSeed, appearsEarly, backingBubble,
  SIDE_GAP_MS, SIDE_RUN, SIDE_CHANCE, STAMP_GAP_MS,
} from "../web/views/bubbles/options.js";

// Invented lines (no real lyric text): [start, end, singer] in ms, singer as the lyrics give
// it (1 or 2 for a duet's two voices, 0 or missing for both).
const lines = (rows) => rows.map(([start, end, singer]) => ({ start_ms: start, end_ms: end, singer }));
const spaced = (n, gap) => lines(Array.from({ length: n }, (_, i) => [i * gap, i * gap + gap * 0.8]));
const runsOf = (sides) => {
  const runs = [];
  let run = 1;
  for (let i = 1; i < sides.length; i++) {
    if (sides[i] === sides[i - 1]) run += 1;
    else { runs.push(run); run = 1; }
  }
  return runs.concat(run);
};

test("the four chat options: defaults, the settings, the URL overrides", () => {
  const d = readOptions({}, new URLSearchParams(""));
  assert.deepEqual([d.duet, d.backing, d.stamp, d.pause], [true, false, false, false]);
  const s = readOptions({
    bubbles_duet_sides: false, bubbles_backing: true, bubbles_timestamp: true, bubbles_pause_sides: true,
  }, new URLSearchParams(""));
  assert.deepEqual([s.duet, s.backing, s.stamp, s.pause], [false, true, true, true]);
  const u = readOptions({ bubbles_duet_sides: false }, new URLSearchParams("duet=1&backing=0&stamp=1&pause=1"));
  assert.deepEqual([u.duet, u.backing, u.stamp, u.pause], [true, false, true, true]);
  const kinds = Object.fromEntries(OPTIONS.map((o) => [o.key, [o.kind, o.default]]));
  assert.deepEqual(kinds.bubbles_duet_sides, ["toggle", true]);
  assert.deepEqual(kinds.bubbles_backing, ["toggle", false]);
  assert.deepEqual(kinds.bubbles_timestamp, ["toggle", false]);
  assert.deepEqual(kinds.bubbles_pause_sides, ["toggle", false]);
});

test("without pause sides, the lines alternate as before", () => {
  const rows = lines([[1000, 2000], [2200, 3000], [3200, 4000], [4200, 5000], [5200, 6000]]);
  assert.deepEqual(sidePlan(rows), [0, 1, 0, 1, 0]);
  assert.deepEqual(sidePlan(rows, { pauseSides: false, seed: 3 }), [0, 1, 0, 1, 0]);
  assert.deepEqual(sidePlan([]), []);
});

test("a duet gives each singer a side, and pause sides leaves a duet alone", () => {
  const duet = lines([[1000, 2000, 1], [2200, 3000, 2], [3200, 4000, 1], [4200, 5000, 0], [5200, 6000, 2]]);
  assert.deepEqual(sidePlan(duet, { duet: true }), [0, 1, 0, 0, 1]);
  assert.deepEqual(sidePlan(duet, { duet: true, duetSides: true, pauseSides: true, seed: 9 }), [0, 1, 0, 0, 1],
    "the singers' sides win over the pause rule");
});

test("duet sides off: laid out exactly as if the lyrics were not a duet", () => {
  const duet = lines([[1000, 2000, 2], [2200, 3000, 2], [3200, 4000, 1], [4200, 5000, 2]]);
  assert.deepEqual(sidePlan(duet, { duet: true, duetSides: false }), [0, 1, 0, 1]);
  assert.deepEqual(sidePlan(duet, { duet: true, duetSides: false, pauseSides: true, seed: 5 }),
    sidePlan(duet, { duet: false, pauseSides: true, seed: 5 }), "the pause rule applies instead");
});

test("sides by pause: a pause flips the side", () => {
  // three lines 100 ms apart, then 1.5 s of quiet, then two quick ones again
  const rows = lines([[0, 1000], [1100, 2000], [2100, 3000], [4500, 5500], [5600, 6500]]);
  const sides = sidePlan(rows, { pauseSides: true, seed: 11 });
  assert.equal(sides[0], 0);
  for (let i = 1; i < rows.length; i++) {
    const quiet = rows[i].start_ms - rows[i - 1].end_ms;
    if (quiet >= SIDE_GAP_MS) assert.notEqual(sides[i], sides[i - 1], `line ${i}: a pause of ${quiet} ms flipped the side`);
  }
  // the same over longer, mixed songs: every pause that marks a gap flips
  for (let seed = 0; seed < 20; seed++) {
    const mixed = lines([[0, 800], [900, 1700], [1800, 2600], [5000, 5600], [5700, 6300], [6400, 7000], [9000, 9500]]);
    const plan = sidePlan(mixed, { pauseSides: true, seed });
    for (let i = 1; i < mixed.length; i++) {
      if (mixed[i].start_ms - mixed[i - 1].end_ms >= SIDE_GAP_MS) assert.notEqual(plan[i], plan[i - 1], `seed ${seed}, line ${i}`);
    }
  }
});

test("sides by pause: never more than three lines in a row on one side", () => {
  const rows = spaced(40, 1000);   // no pause is ever 0.7 s long: only the coin and the run rule decide
  let sawThree = false;
  for (let seed = 0; seed < 40; seed++) {
    const sides = sidePlan(rows, { pauseSides: true, seed });
    assert.equal(sides[0], 0);
    for (const run of runsOf(sides)) {
      assert.ok(run <= SIDE_RUN, `seed ${seed}: ${run} in a row`);
      if (run === SIDE_RUN) sawThree = true;
    }
    assert.ok(sides.includes(0) && sides.includes(1), `seed ${seed}: both sides are used`);
  }
  assert.ok(sawThree, "three in a row happens, and is the most");
  // a plain alternation never runs longer than one
  for (const run of runsOf(sidePlan(rows))) assert.equal(run, 1);
});

test("the coin is seeded from the song: a song always looks the same", () => {
  const rows = spaced(24, 900);
  const a = sidePlan(rows, { pauseSides: true, seed: songSeed("mock-track-a") });
  assert.deepEqual(a, sidePlan(rows, { pauseSides: true, seed: songSeed("mock-track-a") }));
  const b = sidePlan(rows, { pauseSides: true, seed: songSeed("mock-track-b") });
  assert.notDeepEqual(a, b, "another song lays out differently");
  assert.notEqual(songSeed("mock-track-a"), songSeed("mock-track-b"));
  assert.deepEqual(a, sidePlan(spaced(24, 900), { pauseSides: true, seed: songSeed("mock-track-a") }), "same lines, same sides");
});

test("the hash is unsigned: both coin outcomes happen", () => {
  for (let i = 0; i < 1000; i++) {
    const v = seeded01(i * 7919);
    assert.ok(v >= 0 && v < 1, `${i}: ${v} is a fraction`);
  }
  // the concept's first try kept the sign: half the values were negative, so every coin
  // "fired" and the side rule never showed. Values past 2^31 keep both outcomes now.
  const big = Array.from({ length: 400 }, (_, i) => 2 ** 31 + i * 104729);
  const coin = big.map((n) => seeded01(n));
  assert.ok(coin.some((v) => v < SIDE_CHANCE), "some coins fire");
  assert.ok(coin.some((v) => v >= SIDE_CHANCE), "most do not");
  // and a whole song uses both sides
  const sides = sidePlan(spaced(30, 1000), { pauseSides: true, seed: songSeed("mock-track-c") });
  assert.ok(sides.includes(0) && sides.includes(1));
});

test("time stamps: the first bubble, and after 12 s of quiet", () => {
  assert.equal(STAMP_GAP_MS, 12000);
  assert.deepEqual(stampPlan(lines([[4000, 7000], [7200, 10000], [10200, 13000], [50000, 52000], [52100, 54000]])),
    [true, false, false, true, false]);
  assert.deepEqual(stampPlan([]), []);
  // 11.999 s is not enough, 12 s is
  assert.deepEqual(stampPlan(lines([[0, 1000], [11999 + 1000, 15000]])), [true, false]);
  assert.deepEqual(stampPlan(lines([[0, 1000], [12000 + 1000, 15000]])), [true, true]);
  // the first line is stamped wherever the song starts, and quiet between gap lines counts too
  assert.deepEqual(stampPlan(lines([[30000, 31000]])), [true]);
  assert.deepEqual(stampPlan(lines([[0, 20000], [21000, 22000]])), [true, false]);
});

test("backing vocals off: no bubble of its own, and no early appearance", () => {
  const withBacking = {
    start_ms: 5000, end_ms: 9000, text: "made up words here",
    bg: { start_ms: 3500, end_ms: 8000, text: "oooh", words: [{ text: "oooh", start_ms: 3500, end_ms: 8000 }] },
  };
  assert.equal(backingBubble(withBacking, false), false, "no smaller bubble");
  assert.equal(backingBubble(withBacking, true), true);
  assert.equal(backingBubble({ start_ms: 0, end_ms: 1000 }, true), false, "a line with no backing vocal");
  assert.equal(backingBubble({ start_ms: 0, end_ms: 1000, bg: { start_ms: 0, end_ms: 900, words: [] } }, true), false,
    "an entry with no words has nothing to show");
  assert.equal(appearsEarly(withBacking, 3600, false), false, "the line waits for its own words");
  assert.equal(appearsEarly(withBacking, 4999, false), false);
  assert.equal(appearsEarly(withBacking, 3600, true), true, "with backing vocals on, the line comes in early");
  assert.equal(appearsEarly(withBacking, 3400, true), false, "but not before its backing vocal starts");
  assert.equal(appearsEarly({ start_ms: 0, end_ms: 1000 }, 500, true), false);
  // the view asks exactly these two questions (bubbles.js)
  const js = readFileSync(new URL("../web/views/bubbles/bubbles.js", import.meta.url), "utf8");
  assert.match(js, /appearsEarly\(lines\[i\], pos, backing\)/);
  assert.match(js, /backingBubble\(line, opts && opts\.backing\)/);
});

test("pauses and stamps count from the sung end, not the display end", () => {
  // made-up lines: sung until 2.0 s, displayed until the next line starts
  const a = { start_ms: 0, end_ms: 3000, sung_end_ms: 2000 };
  assert.equal(sungEndOf(a), 2000);
  assert.equal(sungEndOf({ start_ms: 0, end_ms: 3000, words: [{ start_ms: 0, end_ms: 1500 }] }), 1500);
  assert.equal(sungEndOf({ start_ms: 0, end_ms: 3000 }), 3000);
  assert.equal(sungEndOf({ start_ms: 0, end_ms: 3000, sung_end_ms: 9000 }), 3000);
  // a 1 s sung pause flips the side even though the display gap is zero
  assert.deepEqual(sidePlan([a, { start_ms: 3000, end_ms: 4000 }], { pauseSides: true, seed: 1 }).slice(0, 2), [0, 1]);
  // 12 s of real quiet earns a stamp even though the display gap is only 11 s
  assert.deepEqual(stampPlan([a, { start_ms: 14000, end_ms: 15000 }]), [true, true]);
});
