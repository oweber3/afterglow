// Run: node --test tests/test_liquid_wrap.mjs
// Liquid's long lines (AG29): the type stops at a readable floor, and a line that does not fit at it
// wraps into more rows instead of shrinking to about 11 px. A line longer than the band holds shows
// only the rows that fit, so nothing is ever drawn out of the band.
import assert from "node:assert/strict";
import test from "node:test";

import { BAND_HEIGHT, LINGER_MS, METRICS, buildScene } from "../web/views/liquid/stanza.js";

// A deterministic stand-in for canvas text: advance widths scale with the size, not the glyphs.
const measure = {
  width: (text, size) => String(text).length * size * 0.55,
  space: (size) => size * 0.3,
};

// Made-up lyrics only. A line of many words, a line with no space in it at all, and a line of CJK.
const LONG = Array.from({ length: 30 }, (_, index) => `lantern${index}`).join(" ");
const UNSHATTERED = "harbourlightkeepercountingtheboatsthatnevercomeback";
const CJK = "夜の海に灯がともる静かな港で君を待つ";

function lineOf(text, step = 0.4) {
  return text.split(" ").map((word, index) => ({ text: word, start: 1 + step * index, end: 1.3 + step * index }));
}

const FLOOR = 900 * METRICS.minSize * 1.1;   // at the height and lyrics size used here

function sceneOf(words, { width = 1440, height = 900, scale = 1.1 } = {}) {
  const band = height * BAND_HEIGHT;
  const scene = buildScene({
    words, canvas: { width, height }, band, scale, measure, nextStart: Infinity,
  });
  const budget = band * METRICS.maxBlock;
  const limit = Math.min(width * METRICS.rowWidth * scale, width * METRICS.widestRow);
  const widest = scene.rows.reduce((widestRow, [first, last]) => {
    let row = scene.space * Math.max(0, last - first - 1);
    for (let index = first; index < last; index += 1) row += scene.words[index].rect.width;
    return Math.max(widestRow, row);
  }, 0);
  return { scene, band, budget, limit, widest };
}

test("the type has a readable floor, well above the 11 px a long line used to fall to", () => {
  assert.equal(METRICS.minSize, 0.022);
  assert.equal(METRICS.fontSize / METRICS.minSize, 4, "a quarter of the screen's own figure");
  for (const [height, smallest] of [[900, 15], [1080, 19], [1440, 27]]) {
    assert.ok(height * METRICS.minSize >= smallest, `${height}: ${height * METRICS.minSize} px`);
  }
});

test("a line that fits is set as before: no more than the source's three rows", () => {
  const { scene, budget, limit, widest } = sceneOf(lineOf("Paint the quiet harbour every lamp still burning"));
  assert.ok(scene.fontSize > FLOOR, "well above the floor");
  assert.ok(scene.rows.length <= METRICS.maxRows);
  assert.ok(widest <= limit + 1e-9);
  assert.ok(scene.rows.length * scene.fontSize * METRICS.lineHeight <= budget);
});

test("an extreme line stops at the floor and wraps into more rows instead of shrinking", () => {
  for (const text of [LONG, UNSHATTERED.repeat(3), CJK.repeat(12)]) {
    const { scene, budget, limit, widest } = sceneOf(lineOf(text));
    assert.equal(scene.fontSize, FLOOR, "the readable floor, not 11 px");
    assert.ok(scene.rows.length > METRICS.maxRows, `it wrapped (${scene.rows.length} rows)`);
    assert.ok(scene.rows.length * scene.fontSize * METRICS.lineHeight <= budget + 1e-9,
      "the block stays inside the band");
    assert.ok(widest <= limit + 1e-9, `the rows stay inside the line's width: ${widest} <= ${limit}`);
    for (const drop of scene.words) {
      assert.ok(drop.rect.y >= 0 && drop.rect.y + drop.rect.height <= 900 * BAND_HEIGHT + 1e-9,
        "every word is inside the band");
      assert.ok(drop.rect.x >= 0 && drop.rect.x + drop.rect.width <= 1440 + 1e-9, "and on the screen");
    }
  }
});

test("no line is ever set below the floor, whatever it says and however big the screen", () => {
  for (const [width, height, scale] of [[1920, 1080, 1], [1280, 800, 0.8], [640, 360, 1.2], [800, 600, 1]]) {
    const floor = height * METRICS.minSize * scale;
    for (const text of [LONG, UNSHATTERED.repeat(6), `${CJK} ${CJK} ${CJK}`]) {
      const { scene, budget } = sceneOf(lineOf(text), { width, height, scale });
      assert.ok(scene.fontSize >= floor - 1e-9, `${width}x${height} at ${scale}: ${scene.fontSize} < ${floor}`);
      assert.ok(scene.rows.length * scene.fontSize * METRICS.lineHeight <= budget + 1e-9);
    }
  }
});

test("a line longer than the band holds shows only the rows that fit, and nothing past them", () => {
  const text = "夜".repeat(3000);
  const words = [{ text, start: 1, end: 6 }];
  const { scene, budget, limit, widest } = sceneOf(words, { width: 800, height: 600, scale: 1 });
  const floor = 600 * METRICS.minSize;
  const cap = Math.max(METRICS.maxRows, Math.floor(budget / (floor * METRICS.lineHeight)));
  assert.equal(scene.fontSize, floor, "the floor, however long the line is");
  assert.ok(scene.rows.length <= cap, `${scene.rows.length} rows, the band holds ${cap}`);
  assert.ok(scene.rows.length * scene.fontSize * METRICS.lineHeight <= budget + 1e-9);
  assert.ok(scene.words.length < text.length, "the rest of the line is not drawn");
  assert.ok(widest <= limit + 1e-9);
  // What is drawn is the line's own first characters, in order, and the melt still ends with the line.
  assert.equal(scene.words.map((drop) => drop.text).join(""), text.slice(0, scene.words.length));
  assert.equal(scene.meltEnd, 6 + LINGER_MS / 1000 - METRICS.vanishMargin);
});

test("a line the band holds keeps every word and its own melt", () => {
  const { scene } = sceneOf(lineOf(LONG));
  assert.equal(scene.words.length, 30, "every word of the line is drawn");
  assert.ok(scene.frame.width > 0 && scene.frame.height > 0, "its canvas covers the block");
  assert.ok(scene.meltStart > scene.words[0].start, "still a whole line of singing to do");
});
