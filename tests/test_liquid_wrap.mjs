// Run: node --test tests/test_liquid_wrap.mjs
// Liquid's long lines (AG29, AG33): the type stops at a readable floor, and a line that does not fit
// at it wraps into more rows instead of shrinking to about 11 px. A line longer than the band keeps
// every row: the view shifts the block so the band shows the rows that hold the word being sung, so
// the line pours through the band as it is sung and nothing is ever drawn outside it.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { BAND_HEIGHT, LINGER_MS, METRICS, buildScene, scrollAt } from "../web/views/liquid/stanza.js";

// A deterministic stand-in for canvas text: advance widths scale with the size, not the glyphs.
const measure = {
  width: (text, size) => String(text).length * size * 0.55,
  space: (size) => size * 0.3,
};

// Made-up lyrics only. A line of many words, a line with no space in it at all, and a line of CJK.
const LONG = Array.from({ length: 30 }, (_, index) => `lantern${index}`).join(" ");
// The line the widget's own report starts from: forty words on a phone held upright.
const CROWDED = Array.from({ length: 40 }, (_, index) => `lantern${index}`).join(" ");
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
    assert.equal(scrollAt(scene, 1), 0, "a line the band holds is not scrolled at all");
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
      const { scene } = sceneOf(lineOf(text), { width, height, scale });
      assert.ok(scene.fontSize >= floor - 1e-9, `${width}x${height} at ${scale}: ${scene.fontSize} < ${floor}`);
      assert.ok(scene.words.length > 0 && scene.rows.length > 0, "and something is drawn of it");
    }
  }
});

test("a line taller than the band keeps every row, and scrolls through the band as it is sung", () => {
  const text = "夜".repeat(3000);
  const words = [{ text, start: 1, end: 6 }];
  const { scene, band, limit, widest } = sceneOf(words, { width: 800, height: 600, scale: 1 });
  const floor = 600 * METRICS.minSize;
  assert.equal(scene.fontSize, floor, "the floor, however long the line is");
  assert.equal(scene.words.map((drop) => drop.text).join(""), text, "every character of the line is kept");
  assert.equal(scene.rows.reduce((all, row) => all + (row[1] - row[0]), 0), text.length, "all of its characters");
  assert.ok(scene.blockHeight > band, "taller than the band it pours into");
  assert.ok(widest <= limit + 1e-9);
  // The block moves from its top to its bottom over the line's own time, so every row is shown.
  const reach = (scene.blockHeight - band) / 2;
  assert.equal(scrollAt(scene, 0.5), reach, "before the line: its top at the band's");
  assert.equal(scrollAt(scene, 6.5), -reach, "by the end: its bottom at the band's");
  assert.ok(scrollAt(scene, 2.2) > -reach && scrollAt(scene, 2.2) < reach, "and it moves with the song between");
  // What is drawn is the line's own characters, in order, and the melt still ends with the line.
  assert.equal(scene.meltEnd, 6 + LINGER_MS / 1000 - METRICS.vanishMargin);
});

test("a late word of a crowded line is inside the band at the moment it is sung", () => {
  const words = lineOf(CROWDED);
  const { scene, band } = sceneOf(words, { width: 420, height: 900, scale: 1.1 });
  // Nothing of the line is dropped: laid out as its letters, it is the whole line, in order.
  assert.equal(scene.words.map((drop) => drop.text).join(""), CROWDED.replace(/ /g, ""), "every letter kept");
  assert.ok(scene.blockHeight > band, `taller than the band: ${scene.blockHeight.toFixed(0)} > ${band.toFixed(0)}`);
  for (const drop of scene.words) {
    const top = drop.rect.y + scrollAt(scene, drop.start);
    assert.ok(top >= -1e-6 && top + drop.rect.height <= band + 1e-6,
      `"${drop.text}" at ${drop.start.toFixed(1)} s: ${top.toFixed(0)}..${(top + drop.rect.height).toFixed(0)} of ${band.toFixed(0)}`);
  }
  // The end of the line, sung last, is on screen at its own time.
  const last = scene.words.at(-1);
  const window = last.rect.y + scrollAt(scene, last.start);
  assert.ok(window + last.rect.height <= band + 1e-6, "the last letter has its row inside the band");
  // The window moves forward with the song, and the same moment draws the same picture.
  assert.ok(scrollAt(scene, 1) > scrollAt(scene, 10), "the block scrolls up as the line goes on");
  assert.equal(scrollAt(scene, 10), scrollAt(scene, 10), "pure: a seek lands where it should");
});

test("the view draws the block at the window's own shift", () => {
  const js = readFileSync(new URL("../web/views/liquid/liquid.js", import.meta.url), "utf8");
  assert.match(js, /meltAt, rgbOf, scrollAt, smooth,/, "the view takes the scroll from stanza.js");
  assert.match(js, /const scroll = scrollAt\(scene, position\);\s*\r?\n\s*if \(scroll\) ctx\.translate\(0, scroll\);/,
    "and moves everything it draws by it, inside the band's clip");
});

test("a line the band holds keeps every word and its own melt", () => {
  const { scene } = sceneOf(lineOf(LONG));
  assert.equal(scene.words.length, 30, "every word of the line is drawn");
  assert.ok(scene.frame.width > 0 && scene.frame.height > 0, "its canvas covers the block");
  assert.ok(scene.meltStart > scene.words[0].start, "still a whole line of singing to do");
});

test("AG29: each repeated start inside a longer Liquid line reaches the band", () => {
  const scene = { rowStarts: [0, 1, 1, 1, 4, 4], words: [{ start: 0, end: 6 }],
    blockHeight: 120, band: 20, lineHeight: 20, rows: Array(6) };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 2].map(t => scrollAt(scene, t)), [50, 30, 10, -10, -30, -50, 10]);
});
