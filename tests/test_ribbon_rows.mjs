// Run: node --test tests/test_ribbon_rows.mjs
// Ribbon's multiline spacing (AG31, AG33): a long line is set on consecutive curves, one row each,
// and a row must leave room for its own glyphs plus the lift the word being sung takes. The rows
// keep the 1.5 em spacing — and the type keeps the size — ordinary lyrics have always had; the lift
// of the sung word gives way instead, so it never reaches the row above it.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  ROW_FIT_INK, ROW_GAP, ROW_INK, ROW_LIFT, ROW_SPREAD_MAX, rowFit, rowGap, rowLift,
} from "../web/views/ribbon/rows.js";

const ribbon = () => readFileSync(new URL("../web/views/ribbon/ribbon.js", import.meta.url), "utf8");

// What origin/develop spaced its rows by, and the em it fitted a line of rows to.
const OLD_GAP = 1.5;
const OLD_FIT = (n) => (Math.max(1, n) - 1) * 1.5 + 1.25;

test("ordinary lyrics are spaced and set exactly as they were before the fix", () => {
  assert.equal(ROW_GAP, OLD_GAP, "1.5 em between rows, as origin/develop had it");
  assert.equal(ROW_FIT_INK, 1.25, "and a row's own 1.25 em in the height the type is fitted to");
  for (let n = 1; n <= 5; n += 1) {
    assert.equal(rowFit(n), OLD_FIT(n), `${n} rows`);
    // Landscape keeps the plain spacing, whatever the screen: no row is pushed anywhere.
    assert.equal(rowGap(n, 40, { portrait: false, H: 900, reserve: 100, A: 45 }), 40 * OLD_GAP);
  }
  assert.equal(rowGap(1, 40, { portrait: false, H: 900, reserve: 100, A: 45 }), 40 * OLD_GAP);
});

test("portrait spreads the rows as it did, and never closer than the plain spacing", () => {
  const fs = 40;
  const target = (n) => Math.min(0.78, 0.2 + 0.13 * n) * (1200 - 120);
  const spread = rowGap(3, fs, { portrait: true, H: 1200, reserve: 120, A: 24 });
  assert.equal(spread, Math.min(ROW_SPREAD_MAX * fs, (target(3) - 2 * 24 - 1.25 * fs) / 2),
    "the old portrait figure, from the old numbers");
  for (let n = 2; n <= 5; n += 1) {
    for (const frame of [{ H: 1200, reserve: 120, A: 24 }, { H: 300, reserve: 200, A: 400 }, { H: 2400, reserve: 0, A: 0 }]) {
      const gap = rowGap(n, fs, { portrait: true, ...frame });
      assert.ok(gap >= ROW_GAP * fs, `never closer than 1.5 em: ${gap}`);
      assert.ok(gap <= ROW_SPREAD_MAX * fs, "and never wider than the spread allows");
    }
  }
});

test("a lifted word stays inside the room the spacing leaves, so it cannot reach the row above", () => {
  assert.equal(ROW_LIFT, ROW_GAP - ROW_INK, "the air over a row's ink");
  for (const fs of [12, 40, 80, 200]) {
    for (const lf of [0, 0.5, 1, 1.4]) {
      const rise = rowLift(lf * 0.17, fs);   // ribbon.js's LIFT, and the spring's overshoot
      assert.ok(rise >= 0);
      // The row's ink, the lifted word's ink and the row above's ink never share a line.
      assert.ok(ROW_INK === 0 || rise + ROW_INK * fs <= ROW_GAP * fs + 1e-9,
        `${fs} px at ${lf}: ${rise.toFixed(2)} px of lift, ${(ROW_GAP - ROW_INK) * fs} px of air`);
    }
  }
  assert.ok(Math.abs(rowLift(0.17, 80) - 8) < 1e-9, "held to the air: 0.1 em of 80 px");
  assert.equal(rowLift(1e-9, 80), 1e-9 * 80, "a lift smaller than the air is the lift it asks for");
  assert.equal(rowLift(-1, 80), 0, "no lift below zero");
});

test("the view spaces its rows and fits its type by these numbers, and lifts by them too", () => {
  const js = ribbon();
  assert.match(js, /import \{ rowFit, rowGap, rowLift \} from "\.\/rows\.js"/);
  assert.match(js, /const fsH = \(0\.86 \* \(H - reserve\) - 2 \* A\) \/ rowFit\(cnt\)/,
    "the vertical fit uses the room a row takes");
  assert.match(js, /rowGap\(n, plan\.fs, \{ portrait, H, reserve, A \}\)/, "and the rows are spaced by it");
  assert.match(js, /const px = rowLift\(lf \* LIFT, w\.row\.fs, w\.row\.idx\)/, "and the lift is held to the air between rows");
  assert.doesNotMatch(js, /function rowGap/, "the view keeps no spacing of its own");
  assert.doesNotMatch(js, /\* 1\.75/, "nor the old widened spacing");
});

test("AG31: the top row keeps Ribbon's full lift", () => {
  assert.equal(rowLift(0.17, 100, 0), 17);
  assert.ok(rowLift(0.17, 100, 1) < 11);
});
