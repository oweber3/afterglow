// Run: node --test tests/test_eclipse_wrap.mjs
// Eclipse's long lines (AG29): a line that does not fit one row is set no smaller than the readable
// minimum and wraps onto more rows instead, and the line after it steps down over the rows it became.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import {
  LYRIC_LINE_HEIGHT, LYRIC_MIN, fitLyric, fitTextSize, lyricPitch, minLyricSize,
} from "../web/views/eclipse/text.js";

// Made-up lyrics only: a line as long as a paragraph, and one with no spaces to break it at.
const PARAGRAPH = "The lantern keeper counts the boats that never come back in "
  + "and writes their names along the harbour wall in chalk until the morning takes them";
const UNSHATTERED = "Harbourlightkeepercountingtheboatsthatnevercomebackinagain";

const measureAt = (text, size) => text.length * size * 0.5;   // a stand-in advance, as wide as it gets

test("the readable minimum is a share of the height, kept between 16 and 40 px", () => {
  assert.equal(LYRIC_MIN.ofHeight, 0.032);
  assert.equal(minLyricSize(1080), 1080 * 0.032);
  assert.equal(minLyricSize(300), LYRIC_MIN.smallest, "a small window keeps the app's smallest size");
  assert.equal(minLyricSize(2160), LYRIC_MIN.largest, "a huge one does not set a long line in giant type");
  assert.ok(minLyricSize(720) > 15, "never the 11 px a shrunken line used to fall to");
});

test("a line that fits one row is set exactly as it was, until the minimum", () => {
  for (const [width, height] of [[2560, 1440], [1920, 1080], [1080, 1920]]) {
    const preferred = height * 0.085;
    const minimum = Math.min(preferred, minLyricSize(height));
    for (const share of [0.9, 0.95, 1, 1.05]) {
      const measured = measureAt(PARAGRAPH, preferred) * share;
      const fitted = fitTextSize(preferred, width, measured);
      assert.equal(fitLyric(preferred, width, height, measured), Math.max(minimum, fitted),
        `${width}x${height} at ${share}`);
    }
  }
});

test("a line too long for one row stops at the minimum and wraps instead", () => {
  for (const [width, height] of [[1920, 1080], [1280, 800], [640, 480]]) {
    const preferred = height * 0.085;
    const minimum = minLyricSize(height);
    for (const line of [PARAGRAPH.repeat(2), UNSHATTERED.repeat(3)]) {
      const measured = measureAt(line, preferred);
      const size = fitLyric(preferred, width, height, measured);
      assert.equal(size, Math.min(preferred, minimum), `${width}x${height}: the readable minimum`);
      assert.ok(size >= LYRIC_MIN.smallest, "never below the app's smallest size");
      // The wrapped rows: what the line needs is what the view lets it wrap into.
      const needed = (measured * (size / preferred)) / (width * 0.86);
      const rows = Math.ceil(needed - 1e-9);
      assert.ok(rows >= 2, `it wraps (${rows} rows)`);
      assert.ok(rows * size * LYRIC_LINE_HEIGHT <= height * 0.75, `the block stays on screen: ${rows}`);
    }
  }
});

test("the next line steps down over every row, and never into the line above it", () => {
  const size = 60, nextSize = size * 0.48;
  const one = lyricPitch(size, 1, nextSize, 1);
  assert.ok(Math.abs(one - size * 1.12) < size * 0.04, "one row keeps the pitch of before");
  for (let rows = 1; rows <= 6; rows += 1) {
    const pitch = lyricPitch(size, rows, nextSize, 1);
    // Both blocks are centred, so a row added above the centre moves the pitch by half a row.
    assert.ok(Math.abs(pitch - lyricPitch(size, 1, nextSize, 1) - ((rows - 1) * size * LYRIC_LINE_HEIGHT) / 2) < 1e-9,
      "every row adds its own height");
    // Both blocks are centred on their pitch: the next one's top must clear this one's bottom.
    const currentBottom = (rows * size * LYRIC_LINE_HEIGHT) / 2;
    const nextTop = pitch - (nextSize * LYRIC_LINE_HEIGHT) / 2;
    assert.ok(nextTop > currentBottom, `${rows} rows: ${nextTop} > ${currentBottom}`);
  }
  // A next line that wraps as well still clears, because both blocks count their own rows.
  const wrapped = lyricPitch(size, 3, nextSize, 2);
  assert.ok(wrapped - (2 * nextSize * LYRIC_LINE_HEIGHT) / 2 > (3 * size * LYRIC_LINE_HEIGHT) / 2);
});

test("the stylesheet lets a line wrap, and breaks a line with no spaces at all", () => {
  const css = readFileSync(new URL("../web/views/eclipse/eclipse.css", import.meta.url), "utf8");
  const span = css.slice(css.indexOf(".lyric-current > span"), css.indexOf(".lyric-current > span") + 400);
  assert.match(span, /white-space:\s*pre-wrap/, "a fitted line may take more than one row");
  assert.match(span, /overflow-wrap:\s*anywhere/, "and a word with no space in it breaks between letters");
  assert.match(span, /min-width:\s*0/, "the span is allowed to be narrower than its text");
  assert.doesNotMatch(css, /white-space:\s*pre\s*[;}]/, "nothing keeps the lyrics on one row any more");
});
