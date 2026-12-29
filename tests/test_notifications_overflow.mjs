// Run: node --test tests/test_notifications_overflow.mjs
// A Notifications widget line the text block cannot hold (AG30, AG33): the word wrap only breaks
// between words, so an extreme line is broken into its characters and set at the smallest size. It
// keeps every row: the widget shows the window of rows that holds the word being sung, moving it as
// the song goes, and a line's tail is never traded for an ellipsis it would keep for its whole life.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import {
  KIND, METRICS, RULES, buildPlan, fitLine, itemText, measuredLine, splitWide, widgetType, windowRows,
} from "../web/views/notifications/plan.js";

// A deterministic stand-in for canvas text: widths scale with the font size, not the glyphs.
const measure = (text, type) => String(text).length * type.size * 0.55;

// Made-up lyrics only. One line with a word in it no row can hold, and one with far more words than
// the widget's block has rows.
const UNSHATTERED = "harbourlightkeeper".repeat(5);   // 90 letters, no space to wrap at
const MANY = Array.from({ length: 40 }, (_, index) => `lantern${index}`);

const wordsOf = (parts) => parts.map((text, index) => ({ text, start: 1 + index * 0.4, end: 1.35 + index * 0.4 }));

const rowsInBlock = () => Math.max(1, Math.floor(RULES.widgetMaxTextHeight / widgetType(RULES.widgetSizes.at(-1)).lineHeight));

const rowOf = (layout, word) => Math.round(word.y / layout.type.lineHeight);

const inBlock = (layout) => {
  assert.ok(layout.size.height <= RULES.widgetMaxTextHeight,
    `${layout.size.height} > ${RULES.widgetMaxTextHeight}`);
  assert.ok(layout.size.width <= METRICS.widgetTextWidth + 1e-9,
    `${layout.size.width} > ${METRICS.widgetTextWidth}`);
  for (const word of layout.words) {
    assert.ok(word.x + word.width <= METRICS.widgetTextWidth + 1e-9, "every word inside the column");
    assert.ok(word.y + layout.type.lineHeight <= RULES.widgetMaxTextHeight + 1e-9, "every row inside the block");
  }
};

const painter = () => readFileSync(new URL("../web/views/notifications/paint.js", import.meta.url), "utf8");

test("a word wider than the column is measured as its characters, with no spaces between them", () => {
  const type = widgetType(16);
  const measured = measuredLine(
    [{ text: "hold", start: 1, end: 1.35 }, { text: UNSHATTERED, start: 2, end: 2.35 }],
    type, measure,
  );
  const split = splitWide(measured, METRICS.widgetTextWidth, measure);
  assert.equal(split.words.length, 1 + UNSHATTERED.length, "the short word is left whole");
  assert.equal(split.words.slice(1).map((word) => word.text).join(""), UNSHATTERED);
  assert.ok(split.widths.every((width) => width <= METRICS.widgetTextWidth));
  assert.equal(split.gaps[1], measure(" ", type), "one space between the two words");
  assert.ok(split.gaps.slice(2).every((gap) => gap === 0), "and none inside the broken word");
  assert.ok(split.words.slice(2).every((word) => word.joined === true));
  assert.equal(split.words[1].start, 2, "each piece keeps the word's own timing");
  assert.equal(split.words[1].end, 2.35);
  // A line whose words all fit is left exactly as it was measured.
  const plain = measuredLine([{ text: "hold", start: 1, end: 1.35 }], type, measure);
  assert.equal(splitWide(plain, METRICS.widgetTextWidth, measure).words.length, 1);
});

test("a line with a word no row can hold still fits the widget's column", () => {
  const fit = fitLine(wordsOf([UNSHATTERED]), KIND.widget, measure);
  assert.equal(fit.body.type.size, RULES.widgetSizes[RULES.widgetSizes.length - 1], "the smallest size");
  inBlock(fit.body);
  assert.equal(fit.body.words.map((word) => word.text).join(""), UNSHATTERED, "the whole word is drawn");
  assert.equal(fit.body.rows.map((row) => row.text).join(""), UNSHATTERED);
  assert.equal(itemText({ words: fit.body.words }).indexOf(" "), -1, "and read back as one word");
});

test("a line taller than the block keeps every word, and nothing is cut off with an ellipsis", () => {
  const fit = fitLine(wordsOf(MANY), KIND.widget, measure);
  assert.equal(fit.body.type.size, RULES.widgetSizes[RULES.widgetSizes.length - 1], "the smallest size");
  assert.ok(fit.body.rows.length > rowsInBlock(), `taller than the block: ${fit.body.rows.length} rows`);
  assert.ok(fit.body.size.width <= METRICS.widgetTextWidth + 1e-9, "and no wider than its column");
  assert.deepEqual(fit.body.words.map((word) => word.text), MANY, "every word of the line, in order");
  for (const row of fit.body.rows) assert.equal(row.text.endsWith("…"), false, `no ellipsis: "${row.text}"`);
  assert.equal(itemText({ words: fit.body.words }), MANY.join(" "), "and the text read back is the whole line");
});

test("the window of rows follows the word being sung, so a late word is shown at its time", () => {
  const fit = fitLine(wordsOf(MANY), KIND.widget, measure);
  const layout = fit.body;
  const rows = rowsInBlock();
  const window = (position) => windowRows(layout, RULES.widgetMaxTextHeight, position);
  const holds = (seen, word) => rowOf(layout, word) >= seen.first && rowOf(layout, word) < seen.first + seen.count;

  const opening = window(0);
  assert.deepEqual([opening.first, opening.count], [0, rows], "the block starts at the top of the line");
  assert.equal(opening.above, false, "nothing is hidden above it");
  assert.equal(opening.below, true, "the rest of the line is below");

  // Every word of the line is inside the window at the moment it is sung.
  for (const word of layout.words) {
    assert.ok(holds(window(word.start + 0.01), word), `${word.text} is on screen at ${word.start.toFixed(2)} s`);
  }

  const late = layout.words.at(-1);
  const end = window(late.end);
  assert.deepEqual([end.first, end.count], [layout.rows.length - rows, rows], "the last rows, at the end");
  assert.equal(end.above, true, "the top of the line has given way");
  assert.equal(end.below, false);
  assert.ok(window(late.end).first > opening.first, "the window moved as the song went on");
});

test("the window never grows past the block, and a line that fits is shown whole", () => {
  const long = fitLine(wordsOf(MANY), KIND.widget, measure).body;
  for (const position of [-5, 0, 3, 7.5, 20, 100]) {
    const seen = windowRows(long, RULES.widgetMaxTextHeight, position);
    assert.ok(seen.count <= rowsInBlock() && seen.count >= 1, `${seen.count} rows`);
    assert.ok(seen.first >= 0 && seen.first + seen.count <= long.rows.length, "inside the layout");
  }
  const short = fitLine(wordsOf(["hold", "on"]), KIND.widget, measure).body;
  assert.deepEqual(windowRows(short, RULES.widgetMaxTextHeight, 1.2),
    { first: 0, count: short.rows.length, above: false, below: false }, "a short line is shown whole");
});

test("the plan's own item carries the whole line, which is what a screen reader reads", async () => {
  const plan = buildPlan([wordsOf(MANY)], { measure });
  assert.equal(plan.items[0].kind, KIND.widget, "a song's first long line is a widget");
  const item = plan.items[0];
  assert.deepEqual(item.words, item.head.words.concat(item.body.words));
  assert.equal(itemText(item), MANY.join(" "), "the whole line, not the window the screen shows");
  // The view says exactly that, and the painter shows a window of the same layout.
  const js = readFileSync(new URL("../web/views/notifications/notifications.js", import.meta.url), "utf8");
  assert.match(js, /speak\(\s*item \? itemText\(item\)/, "the live region carries the whole line");
  const paint = painter();
  assert.match(paint, /windowRows\(item\.body, RULES\.widgetMaxTextHeight, this\.position\)/,
    "the widget draws the rows the sung word is in");
  assert.match(paint, /this\.drawWords\(item\.body, \{ x: METRICS\.widgetTextX, y: top \}, view\)/,
    "and only those");
});

test("every row the plan keeps is a row of the line, drawn when its words are sung", () => {
  const fit = fitLine(wordsOf(MANY), KIND.widget, measure);
  const drawn = fit.body.rows.map((row) => row.text);
  assert.equal(drawn.length, fit.body.size.height / fit.body.type.lineHeight, "the rows are the layout");
  assert.ok(drawn.every((text) => text.length > 0));
  assert.equal(drawn.join(" ").split(/\s+/).join(" "), MANY.join(" "), "and together they are the whole line");
});

test("AG30: a single tall word visits every widget row before the next word starts", () => {
  const layout = fitLine([{ text: UNSHATTERED.repeat(4), start: 1, end: 5 },
    { text: "done", start: 5, end: 6 }], KIND.widget, measure).body;
  const seen = new Set();
  for (let i = 0; i <= 400; i++) {
    const win = windowRows(layout, RULES.widgetMaxTextHeight, 1 + i / 100);
    for (let j = 0; j < win.count; j++) seen.add(win.first + j);
  }
  assert.ok(layout.rows.length > 8);
  assert.equal(seen.size, layout.rows.length);
});
