// Run: node --test tests/test_ribbon_rows.mjs
// Ribbon's multiline spacing (AG31): a long line is set on consecutive curves, one row each, and a
// row must leave room for its own glyphs plus the lift the word being sung takes. At the 1.5 em the
// view spaced rows by, a lifted word reached into the row above it.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { ROW_GAP, ROW_INK, ROW_LIFT, ROW_SPREAD_MAX, rowFit, rowGap } from "../web/views/ribbon/rows.js";

const ribbon = () => readFileSync(new URL("../web/views/ribbon/ribbon.js", import.meta.url), "utf8");

// A row's ink, and the lift of a word under the row above it: the closest two rows may come.
const NEEDED = ROW_INK + ROW_LIFT;

test("rows are spaced by a row's ink and the lift of the word under them", () => {
  assert.ok(ROW_GAP >= NEEDED, `${ROW_GAP} >= ${NEEDED}`);
  assert.ok(ROW_GAP - NEEDED < 0.25, "and the air above it is not half the screen");
  // The spacing the view used: it leaves a lifted word overlapping the row above by a fifth of its ink.
  const overlapping = 1.5 - NEEDED;
  assert.ok(overlapping < 0, `1.5 em leaves ${overlapping.toFixed(2)} em: a word reaches the row above`);
});

test("two rows never come closer than that, in either orientation", () => {
  const frame = (portrait, extra = {}) => ({ portrait, H: 900, reserve: 100, A: 45, ...extra });
  for (const fs of [12, 40, 80, 200]) {
    for (let n = 2; n <= 6; n += 1) {
      for (const portrait of [false, true]) {
        const gap = rowGap(n, fs, frame(portrait));
        assert.ok(gap >= ROW_GAP * fs, `${portrait ? "portrait" : "landscape"}, ${n} rows at ${fs}: ${gap}`);
        assert.ok(gap <= ROW_SPREAD_MAX * fs, "and portrait never spreads them further than it means to");
      }
    }
  }
  // A screen too short for the portrait spread, and a wave taller than the room: still no closer.
  const tight = { portrait: true, H: 300, reserve: 200, A: 400 };
  for (const n of [2, 3, 4]) assert.equal(rowGap(n, 40, tight), ROW_GAP * 40);
  assert.equal(rowGap(1, 40, frame(false)), ROW_GAP * 40, "a single row is spaced as a pair is");
});

test("portrait still spreads a 3-row line out, and no further than it means to", () => {
  const fs = 40;
  const spread = rowGap(3, fs, { portrait: true, H: 1200, reserve: 120, A: 24 });
  assert.ok(spread > ROW_GAP * fs, "a portrait line fills the middle of the height");
  assert.equal(spread, ROW_SPREAD_MAX * fs, "up to the widest spread it allows");
  const roomy = rowGap(2, fs, { portrait: true, H: 2400, reserve: 0, A: 0 });
  assert.equal(roomy, ROW_SPREAD_MAX * fs);
});

test("the height a line of rows takes is the same figure the type is fitted to", () => {
  assert.equal(rowFit(1), ROW_INK);
  assert.equal(rowFit(2), ROW_GAP + ROW_INK);
  assert.equal(rowFit(3), 2 * ROW_GAP + ROW_INK);
  // The rows' own block: (n - 1) gaps, and one row's ink.
  for (let n = 1; n <= 5; n += 1) {
    assert.ok(Math.abs(rowFit(n) - ((n - 1) * ROW_GAP + ROW_INK)) < 1e-9);
    assert.ok(rowFit(n + 1) > rowFit(n), "more rows take more room");
    assert.ok(rowFit(n) <= n * ROW_GAP + ROW_INK + 1e-9);
  }
});

test("the view spaces its rows and fits its type by these numbers", () => {
  const js = ribbon();
  assert.match(js, /import \{ rowFit, rowGap \} from "\.\/rows\.js"/);
  assert.match(js, /const fsH = \(0\.86 \* \(H - reserve\) - 2 \* A\) \/ rowFit\(cnt\)/,
    "the vertical fit uses the room a row needs");
  assert.match(js, /rowGap\(n, plan\.fs, \{ portrait, H, reserve, A \}\)/, "and the rows are spaced by it");
  assert.doesNotMatch(js, /function rowGap/, "the view no longer keeps its own 1.5 em spacing");
  assert.doesNotMatch(js, /\* 1\.5 \+ 1\.25/, "nor its old vertical budget");
});
