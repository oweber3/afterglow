// Run: node --test tests/test_notifications_overflow.mjs
// A Notifications widget line nothing else can hold (AG30): the word wrap only breaks between
// words, and the text block only holds so many rows, so an extreme line is broken up, clamped to
// the rows that fit and ended with an ellipsis — never drawn past its column or under the header.
import assert from "node:assert/strict";
import test from "node:test";

import {
  KIND, METRICS, RULES, fitLine, itemText, measuredLine, splitWide, widgetType,
} from "../web/views/notifications/plan.js";

// A deterministic stand-in for canvas text: widths scale with the font size, not the glyphs.
const measure = (text, type) => String(text).length * type.size * 0.55;

// Made-up lyrics only. One line with a word in it no row can hold, and one with far more words than
// the widget's block has rows.
const UNSHATTERED = "harbourlightkeeper".repeat(5);   // 90 letters, no space to wrap at
const MANY = Array.from({ length: 40 }, (_, index) => `lantern${index}`);

const wordsOf = (parts) => parts.map((text, index) => ({ text, start: 1 + index * 0.4, end: 1.35 + index * 0.4 }));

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

test("a line longer than the block is clamped, and its last row says so with an ellipsis", () => {
  const fit = fitLine(wordsOf(MANY), KIND.widget, measure);
  inBlock(fit.body);
  assert.ok(fit.body.words.length < MANY.length + 1, "the tail is not drawn");
  assert.equal(fit.body.rows.at(-1).text.endsWith("…"), true, "the cut is shown");
  assert.equal(itemText({ words: fit.body.words }).endsWith("…"), true, "in the words a screen reader reads too");
  const shown = fit.body.words.slice(0, -1).map((word) => word.text);
  assert.deepEqual(shown, MANY.slice(0, shown.length), "and only the tail is lost");
  // Four rows of these eight-letter words: a dozen or so, not the whole line.
  assert.ok(shown.length >= 10, `the block still says something: ${shown.length} of ${MANY.length}`);
});

test("a long word and a long line together still stay inside the column and the block", () => {
  for (const parts of [
    [`${UNSHATTERED}${UNSHATTERED}${UNSHATTERED}`, ...MANY.slice(0, 6)],
    MANY.slice(0, 20),
    [`a`.repeat(120)],
    [`supercalifragilisticexpialidocious`.repeat(4), "and", "then", "some"],
  ]) {
    const fit = fitLine(wordsOf(parts), KIND.widget, measure);
    inBlock(fit.body);
    assert.ok(fit.body.rows.length >= 1);
    for (const row of fit.body.rows) assert.ok(row.text.length > 0, "no empty rows");
  }
});

test("the plan's own item carries the clamped words, and reads back the same", async () => {
  const { buildPlan } = await import("../web/views/notifications/plan.js");
  const line = wordsOf(MANY);
  const plan = buildPlan([line], { measure });
  assert.equal(plan.items[0].kind, KIND.widget, "a song's first long line is a widget");
  const item = plan.items[0];
  assert.deepEqual(item.words, item.head.words.concat(item.body.words));
  assert.equal(itemText(item).endsWith("…"), true);
  assert.equal(itemText(item), item.words.map((word, index) => (index > 0 && !word.joined ? " " : "") + word.text).join(""));
});

test("every row is drawn with the text the plan gave it, ellipsis and all", () => {
  // The painter draws a settled layout's rows as plain strings (paint.js drawWords), so what the
  // plan puts in a row is what the widget shows.
  const fit = fitLine(wordsOf(MANY), KIND.widget, measure);
  const drawn = fit.body.rows.map((row) => row.text);
  assert.equal(drawn.length, fit.body.size.height / fit.body.type.lineHeight);
  assert.ok(drawn.every((text) => text.length > 0));
  assert.equal(drawn.at(-1).endsWith("…"), true);
});
