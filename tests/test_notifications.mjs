// Run: node --test tests/test_notifications.mjs
// The Notifications view's plan and feed, ported from Stanza's Sources/NotificationsPlan.swift and
// NotificationsFeed.swift (MIT, revision a98885b). The painting is canvas-only, so only the tone it
// gives a lyric word is checked here; these are the rules, timings and geometry the drawing
// depends on, written with a stand-in text measurer so they run without a browser.
import assert from "node:assert/strict";
import test from "node:test";

import {
  KIND, METRICS, RULES, SALTS, SPRINGS, TYPE_BODY, TYPE_HEAD, buildPlan, createPlanCache, fitLine,
  headCount, layoutLine, measuredLine, matchesQuestion, seededUnit, springValue, kick, itemText,
} from "../web/views/notifications/plan.js";
import { MOTION, buildFeed, kicksOf, presenceOf } from "../web/views/notifications/feed.js";

// A deterministic stand-in for canvas text: widths scale with the font size, not the glyphs.
const measure = (text, type) => String(text).length * type.size * 0.55;

const close = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

// A script as Stanza's own self-check writes one: a start time and the line's words.
function scriptLyrics(script) {
  return script.map(([start, words]) => words.map((text, index) => ({
    text,
    start: start + 0.4 * index,
    end: start + 0.4 * index + 0.35,
  })));
}

// The source's self-check script, unchanged.
const VERSE = ["Paint", "the", "quiet", "harbour,", "every", "lamp", "still", "burning"];
const SONG = scriptLyrics([
  [1, VERSE],
  [5, ["oh"]],
  [9, ["Where", "did", "you", "go?"]],
  [30, ["Hum", "it", "low"]],
]);

const positionPlan = (plan, position) => plan.currentIndex(position);

// --- the seeded variety --------------------------------------------------------

// The same SplitMix64 mix, written out here, so the test proves the view's seeding is deterministic
// rather than depending on Math.random.
function seededByHand(seed, salt) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, seed, true);
  let value = view.getBigUint64(0, true);
  value = BigInt.asUintN(64, value * 0x9E3779B97F4A7C15n + salt);
  value = BigInt.asUintN(64, (value ^ (value >> 31n)) * 0x94D049BB133111EBn);
  return Number((value ^ (value >> 29n)) % 10000n) / 10000;
}

test("seededUnit is the source's SplitMix64 mix: stable, in [0, 1), different per salt", () => {
  for (const seed of [0, 1, 2.5, 3.8, 10.55, 1234.567]) {
    for (const salt of [SALTS.kind, SALTS.stack, SALTS.tintStep, SALTS.wobbleSign, SALTS.rainbowPhase]) {
      const value = seededUnit(seed, salt);
      assert.equal(value, seededByHand(seed, salt), `${seed} / ${salt}`);
      assert.ok(value >= 0 && value < 1, String(value));
    }
  }
  assert.notEqual(seededUnit(4, SALTS.kind), seededUnit(4, SALTS.stack), "salts separate the rolls");
  assert.equal(seededUnit(4.2, SALTS.slotTilt), seededUnit(4.2, SALTS.slotTilt), "the same word keeps its look");
});

// --- motion curves ---------------------------------------------------------------

test("a spring starts at 0, overshoots and settles on exactly 1", () => {
  assert.equal(springValue(SPRINGS.push, 0), 0);
  assert.equal(springValue(SPRINGS.push, -1), 0);
  assert.equal(springValue(SPRINGS.push, 5), 1);
  assert.ok(springValue(SPRINGS.panel, 0.3) > 1, "the panel spring overshoots");
  assert.ok(springValue(SPRINGS.word, 0.05) > 0 && springValue(SPRINGS.word, 0.05) < 1);
});

test("a kick peaks at about 1", () => {
  const peak = kick(Math.atan(0.17 * 12) / 12, 0.17, 12);
  assert.ok(peak > 0.95 && peak <= 1, String(peak));
  assert.equal(kick(0, 0.17, 12), 0);
  assert.equal(kick(-1, 0.17, 12), 0);
});

// --- question lines ----------------------------------------------------------------

test("question lines are recognised, as in the source's own check", () => {
  assert.equal(matchesQuestion(["Do", "you", "feel", "it"]), true);
  assert.equal(matchesQuestion(["What's", "up"]), true);
  assert.equal(matchesQuestion(["so", "why?"]), true);
  assert.equal(matchesQuestion(["we", "could", "drive"]), false);
});

// --- the banner's title ------------------------------------------------------------

test("banner title: up to the first break, or all of a short line", () => {
  assert.equal(headCount(SONG[0], measure), 4, "the comma ends the title");
  assert.equal(headCount(SONG[0].slice(4), measure), 2, "a four-word line splits two and two");
  assert.equal(headCount(SONG[3], measure), 3, "a short line is all title");
});

test("a banner's head and body are laid out at Stanza's metrics", () => {
  const fit = fitLine(SONG[0], KIND.banner, measure);
  assert.equal(fit.size.width, METRICS.bannerWidth);
  assert.ok(fit.size.height >= METRICS.bannerMinHeight);
  assert.equal(fit.head.words.length, 4);
  assert.ok(fit.body.words.length === 4);
  assert.equal(fit.head.words[0].x, 0, "the title starts at the text column, not the card edge");
  assert.ok(fit.body.size.width <= METRICS.bannerBodyWrap);
});

test("a one-word line is a short banner with its title centred", () => {
  const fit = fitLine(SONG[1], KIND.banner, measure);
  assert.equal(fit.size.height, METRICS.bannerMinHeight);
  assert.equal(fit.body.words.length, 0);
  assert.equal(fit.head.rows.length, 1);
});

test("a banner's rows keep one rhythm between even paddings", () => {
  // One title row, one clear step under it, one body row, then the two paddings: still the
  // source's 62.33-unit card, with the same room above the title as below the body.
  const oneRow = METRICS.bannerBodyY + TYPE_BODY.lineHeight + METRICS.bannerBottomPad;
  assert.ok(close(oneRow, METRICS.bannerMinHeight), String(oneRow));
  assert.ok(METRICS.bannerBodyY >= METRICS.bannerHeadY + TYPE_HEAD.lineHeight + 1, "a step under the title");
  assert.ok(Math.abs(METRICS.bannerBottomPad - METRICS.bannerHeadY) <= 2, "even top and bottom padding");
  const fit = fitLine(SONG[0], KIND.banner, measure);
  assert.ok(fit.size.height >= METRICS.bannerMinHeight);
});

test("every card keeps the same inset on both sides", () => {
  // A banner's right margin matches its tile's left one; a panel is padded evenly; a widget's text
  // column is centred in it.
  assert.ok(close(METRICS.bannerWidth - METRICS.bannerTextX - METRICS.bannerBodyWrap, 14),
    "a banner's right margin is its tile's left inset");
  assert.ok(close(METRICS.panelWidth - METRICS.panelWrap, 2 * METRICS.panelPadding), "a panel is padded evenly");
  assert.ok(close(METRICS.widgetWidth - METRICS.widgetTextWidth, 2 * METRICS.widgetTextX), "a widget's column is centred");
});

// --- the plan ------------------------------------------------------------------------

test("kinds: widget first, a single word a banner, a question a panel, a long silence a glance, then a widget", () => {
  const plan = buildPlan(SONG, { measure });
  assert.deepEqual(plan.items.map((item) => item.kind), ["widget", "banner", "assistant", "glance", "widget"]);
});

test("the pill's lead is capped; the glance spans the silence", () => {
  const plan = buildPlan(SONG, { measure });
  const panel = plan.items.find((item) => item.kind === KIND.assistant);
  const glance = plan.items.find((item) => item.kind === KIND.glance);
  assert.ok(Math.abs(panel.lead - 2.4) < 0.0001, String(panel.lead));
  assert.ok(Math.abs(glance.start - 11.55) < 0.0001, String(glance.start));
  assert.equal(glance.end, 30);
});

test("every item sits in exactly one slot, in order", () => {
  const plan = buildPlan(SONG, { measure });
  assert.deepEqual(plan.slots.flatMap((range) => Array.from({ length: range[1] - range[0] }, (_, i) => range[0] + i)),
    Array.from(plan.items, (_, index) => index));
  assert.deepEqual(plan.slotOf, [0, 1, 2, 3, 4]);
});

test("quick banners stack, three at most", () => {
  const quick = scriptLyrics(Array.from({ length: 12 }, (_, index) => [2 + 0.5 * index, ["la"]]));
  const plan = buildPlan(quick, { measure });
  assert.ok(plan.items.every((item) => item.kind === KIND.banner));
  assert.ok(plan.slots.every((range) => range[1] - range[0] <= 3), "never more than three");
  assert.ok(plan.slots.some((range) => range[1] - range[0] > 1), "quick arrivals do collapse");
});

test("current item lookup: nothing before the first line, then the newest start", () => {
  const plan = buildPlan(SONG, { measure });
  assert.equal(positionPlan(plan, 0.5), null);
  assert.equal(positionPlan(plan, 9), 2);
  assert.equal(positionPlan(plan, 9.5), 2);
  assert.equal(positionPlan(plan, 30), 4);
  assert.ok(Math.abs(plan.length - 31.15) < 1e-9, "the last word's end");
});

test("corrected lyrics of the same shape get their own plan; the cache keeps two", () => {
  const cache = createPlanCache();
  const first = cache.plan(SONG, "a", { measure });
  const again = cache.plan(SONG, "a", { measure });
  assert.equal(again, first, "the same lyrics reuse the plan");
  const corrected = scriptLyrics([[1, [...VERSE.slice(0, -1), "glow"]], [5, ["oh"]], [9, ["Where", "did", "you", "go?"]], [30, ["Hum", "it", "low"]]]);
  const second = cache.plan(corrected, "b", { measure });
  assert.notEqual(second, first);
  assert.equal(first.items[0].words.at(-1).text, "burning");
  assert.equal(second.items[0].words.at(-1).text, "glow");
  cache.plan(scriptLyrics([[1, ["one"]]]), "c", { measure });
  assert.equal(cache.entries.length, 2, "only the last two songs are kept");
  assert.equal(cache.entries.at(-1).signature, "c");
});

test("a line that starts before the one listed ahead of it is still found", () => {
  const duet = buildPlan(scriptLyrics([[1, ["one", "more"]], [5, ["two"]], [4, ["three"]]]), { measure });
  assert.deepEqual(duet.items.map((item) => item.start), [1, 5, 4]);
  assert.deepEqual(duet.items[positionPlan(duet, 4.5)].words.map((word) => word.text), ["three"]);
  assert.equal(positionPlan(duet, 0.5), null);
});

test("a line spans its earliest start to its latest end", () => {
  const plan = buildPlan([[{ text: "late", start: 3.5, end: 3.8 }, { text: "early", start: 3, end: 4.5 }]], { measure });
  assert.equal(plan.items[0].start, 3);
  assert.equal(plan.items[0].end, 4.5);
});

test("an empty word leaves no doubled space", () => {
  const plan = buildPlan([[
    { text: "a", start: 1, end: 1.2 },
    { text: "", start: 1.2, end: 1.4 },
    { text: "b", start: 1.4, end: 1.6 },
  ]], { measure });
  assert.deepEqual(plan.items[0].words.map((word) => word.text), ["a", "b"]);
  assert.deepEqual(plan.items[0].body.rows.map((row) => row.text), ["a b"],
    "a song's first line is a widget, so its words are the body");
  assert.equal(itemText(plan.items[0]), "a b");
});

test("a held word is marked long against the line, not the song", () => {
  const line = [
    { text: "short", start: 1, end: 1.2 },
    { text: "held", start: 1.2, end: 2.6 },
  ];
  const fit = fitLine(line, KIND.banner, measure);
  const words = fit.head.words.concat(fit.body.words);
  assert.deepEqual(words.map((word) => word.isLong), [false, true]);
  for (const word of words) assert.ok(word.sign === 1 || word.sign === -1);
});

// --- wrapping -----------------------------------------------------------------------

test("words wrap at the limit without truncation, and CJK runs together", () => {
  const line = [
    { text: "alpha", start: 0, end: 0.2 },
    { text: "beta", start: 0.2, end: 0.4 },
    { text: "gamma", start: 0.4, end: 0.6 },
  ];
  const measured = measuredLine(line, { size: 10, weight: 400, lineHeight: 12, key: "test" }, measure);
  const wrapped = layoutLine(measured, 40, Infinity);
  assert.equal(wrapped.rows.length, 3, "each word gets a row at this width");
  assert.equal(wrapped.words.length, 3, "nothing is dropped");
  assert.equal(wrapped.words[1].x, 0);
  assert.ok(wrapped.size.width <= 40);

  // Two characters of the CJK block the source names (0x2E80...0x9FFF): no space between them.
  const cjk = measuredLine([
    { text: "灯", start: 0, end: 0.2 },
    { text: "台", start: 0.2, end: 0.4 },
  ], { size: 10, weight: 400, lineHeight: 12, key: "test" }, measure);
  assert.equal(cjk.gaps[1], 0, "no space between two CJK characters");
});

test("a layout stops changing once its last word has been held", () => {
  const fit = fitLine([{ text: "held", start: 2, end: 3.5 }], KIND.banner, measure);
  const layout = fit.head;
  assert.equal(layout.until, 3.9, "end + holdAfterEnd");
  const later = fitLine([{ text: "a", start: 2, end: 2.5 }, { text: "b", start: 2.5, end: 2.7 }], KIND.banner, measure);
  const combined = later.head.words.concat(later.body.words);
  assert.equal(combined.length, 2);
});

// --- the widget ---------------------------------------------------------------------

test("a long line shrinks the widget's text and stays inside its text column", () => {
  const fit = fitLine(SONG[0], KIND.widget, measure);
  assert.ok(fit.body.type.size < 30, "the largest size does not fit");
  assert.ok(fit.body.size.height <= RULES.widgetMaxTextHeight);
  assert.ok(fit.body.size.width <= METRICS.widgetTextWidth);
  assert.equal(fit.body.words.length, 8, "every word is kept");
  assert.equal(fit.size.width, METRICS.widgetWidth);
  assert.equal(fit.size.height, METRICS.widgetHeight);
  // A line too tall for even the smallest size keeps the smallest size, and every word with it.
  const long_ = fitLine(scriptLyrics([[1, VERSE.concat(VERSE, VERSE)]])[0], KIND.widget, measure);
  assert.equal(long_.body.type.size, RULES.widgetSizes[RULES.widgetSizes.length - 1]);
  assert.ok(long_.body.rows.length > Math.floor(RULES.widgetMaxTextHeight / long_.body.type.lineHeight),
    "more rows than the block holds, all kept");
  assert.deepEqual(long_.body.words.map((word) => word.text), VERSE.concat(VERSE, VERSE), "the whole line");
  assert.equal(long_.body.rows.some((row) => row.text.endsWith("…")), false, "and no ellipsis in it");
});

test("a lyric word too wide for the widget's column is drawn smaller, never off the card", () => {
  // A hyphenated run is one word to the wrapper, so it takes a row of its own at every size in the
  // table and is wider than the text column: the card used to cut it at its edge.
  const stutter = { text: "Wanna-wanna-wanna-wanna-wanna-wanna-wanna", start: 1, end: 2 };
  const fit = fitLine([stutter], KIND.widget, measure);
  const smallest = RULES.widgetSizes[RULES.widgetSizes.length - 1];
  assert.ok(fit.body.type.size < smallest, `shrunk to ${fit.body.type.size}`);
  assert.ok(fit.body.type.size >= RULES.widgetMinSize, String(fit.body.type.size));
  assert.ok(fit.body.size.width <= METRICS.widgetTextWidth, `${fit.body.size.width} units wide`);
  assert.equal(fit.body.words.length, 1, "the word stays whole");
  assert.equal(fit.body.words[0].text, stutter.text);
});

test("a short widget line uses the largest size", () => {
  const fit = fitLine(scriptLyrics([[1, ["hold", "on"]]])[0], KIND.widget, measure);
  assert.equal(fit.body.type.size, 30);
  assert.equal(fit.body.type.lineHeight, 34);
});

// --- the assistant panel ---------------------------------------------------------------

test("the assistant panel is a fixed-width column with room for its padding", () => {
  const fit = fitLine(SONG[2], KIND.assistant, measure);
  assert.equal(fit.size.width, METRICS.panelWidth);
  assert.equal(fit.size.height, fit.body.size.height + 2 * METRICS.panelPadding);
  assert.equal(fit.body.type.size, 20);
  assert.ok(fit.body.size.width <= METRICS.panelWrap);
});

// --- one frame ---------------------------------------------------------------------------

test("a settled feed rests on its baseline with 8 units between its slots", () => {
  const plan = buildPlan(SONG, { measure });
  const feed = buildFeed({
    plan, position: 8, canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08, reduceMotion: true,
  });
  assert.ok(feed);
  assert.equal(feed.slots.length, 2);
  // A rect is a plain {x, y, width, height}: its edges are the y and the height added up.
  const bottom = (slot) => slot.rect.y + slot.rect.height;
  assert.ok(Math.abs(bottom(feed.slots.at(-1)) - feed.base) < 0.01, "the newest slot's bottom is the base");
  assert.ok(Math.abs(bottom(feed.slots[0]) + 8 - feed.slots.at(-1).rect.y) < 0.01, "one slot gap");
  assert.equal(feed.motion, 0, "Reduce Motion is passed through");
});

test("the feed is empty before the first line and gone once the last has faded", () => {
  const plan = buildPlan(SONG, { measure });
  const options = { canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08, reduceMotion: false };
  assert.equal(buildFeed({ ...options, plan, position: 0.5 }), null);
  assert.ok(buildFeed({ ...options, plan, position: 30.5 }), "the last line is still there");
  assert.equal(buildFeed({ ...options, plan, position: 31.15 + 10 }), null, "faded 4 + 2.5 s after the end");
});

test("the newest card sits in the column and a widget shrinks to the room it has", () => {
  const plan = buildPlan(scriptLyrics([[1, ["Streetlights", "hum", "along", "the", "harbour", "wall"]]]), { measure });
  const feed = buildFeed({
    plan, position: 2, canvas: { width: 1000, height: 700 }, band: 392, scale: 1.08, reduceMotion: false,
  });
  assert.ok(feed);
  const newest = feed.slots.at(-1);
  assert.equal(newest.rect.width, METRICS.widgetWidth * Math.min(1, Math.max(0.5, feed.plan.items[0].size.width / METRICS.widgetWidth)));
  assert.ok(Math.abs(newest.rect.x + newest.rect.width / 2 - METRICS.columnWidth / 2) < 0.01, "centred in the 402-unit column");
  assert.ok(feed.origin.x + METRICS.columnWidth / 2 * feed.scale > 0);
  assert.ok(feed.slots.every((slot) => slot.cards.length >= 1));
});

test("kicks: a sung word shoves the feed, a held word harder, and its age is reported", () => {
  const words = [
    { text: "quick", start: 1, end: 1.1, isLong: false },
    { text: "held", start: 2, end: 3.4, isLong: true },
  ];
  const quiet = kicksOf(words, 0.5);
  assert.equal(quiet.offset.dx, 0);
  assert.equal(quiet.squash, 0);
  assert.equal(quiet.longAge, null);
  const quick = kicksOf(words, 1.02);
  const long = kicksOf(words, 2.02);
  assert.ok(Math.hypot(quick.offset.dx, quick.offset.dy) > 0);
  assert.ok(Math.abs(long.offset.dx) + Math.abs(long.offset.dy) > 0);
  assert.ok(long.longAge !== null && long.longAge > 0);
});

test("a long silence dims the feed, and the last line fades out", () => {
  const plan = buildPlan(SONG, { measure });
  assert.equal(presenceOf(plan, 0, 2), 1, "full while the line is sung");
  // The dimming rule itself, on a plan whose silence is long enough to reach it: a real song fills
  // a gap that long with a glance row, which is why the rule rarely shows on screen.
  const held = { items: [{ start: 0, end: 10 }, { start: 20, end: 21 }] };
  assert.ok(Math.abs(presenceOf(held, 0, 11) - 1) < 1e-9, "just after the line");
  assert.ok(Math.abs(presenceOf(held, 0, 17) - 0.55) < 1e-9, "5 s of quiet, 3 s before the next line: 55%");
  assert.equal(presenceOf(held, 0, 15), 1, "awake again 2 s before the next line");
  // The last item fades out 4 s after its end, over 2.5 s.
  assert.equal(presenceOf(plan, 4, plan.length + 4), 1);
  assert.ok(Math.abs(presenceOf(plan, 4, plan.length + 5.25) - 0.5) < 1e-9, "halfway through the last fade");
  assert.equal(presenceOf(plan, 4, plan.length + 7), 0);
});

test("a stack grows by a peek and hides what is too far behind", () => {
  // Three-word lines 0.9 s apart. The song opens on a widget (the first line always does), then
  // three banners arrive well inside the stack gap and collapse into one pile; the rolls are
  // seeded, so this script stacks the same three every run rather than sometimes.
  const quick = scriptLyrics([2, 2.9, 3.8, 4.7].map((start) => [start, ["one", "two", "three"]]));
  const plan = buildPlan(quick, { measure });
  assert.deepEqual(plan.items.map((item) => item.kind), ["widget", "banner", "banner", "banner"]);
  assert.deepEqual(plan.slots, [[0, 1], [1, 4]], "the three banners share one slot");
  const feed = buildFeed({
    plan, position: 6, canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08, reduceMotion: true,
  });
  assert.ok(feed);
  const stack = feed.slots.find((slot) => slot.cards.length > 1);
  assert.ok(stack, "the pile is on screen");
  assert.equal(stack.cards.length, 3);
  assert.equal(stack.cards.at(-1).item, plan.items[3], "the newest banner is in front");
  assert.ok(stack.rect.height > stack.cards.at(-1).rect.height, "the pile is taller than one card");
  for (let index = 1; index < stack.cards.length; index++) {
    assert.ok(stack.cards[index].rect.y < stack.cards[index - 1].rect.y, "each older card peeks out lower");
  }
  assert.equal(stack.cards[0].cutouts.length, stack.cards.length - 1, "the furthest card keeps every outline in front of it");
});

test("a stack stays tight: a quarter of a banner at most peeks out under it", () => {
  assert.ok(MOTION.stackPeek > 0, "the cards behind do peek");
  assert.ok(MOTION.stackPeek * MOTION.stackMaxPeeks < METRICS.bannerMinHeight / 4,
    String(MOTION.stackPeek * MOTION.stackMaxPeeks));
});

// --- the drawing module is loadable --------------------------------------------------------

test("the word being sung is brighter than the words resting beside it", async () => {
  const paint = await import("../web/views/notifications/paint.js");
  const rest = paint.wordTone(0);
  assert.ok(rest >= 0.8 && rest < 1, `resting words keep their contrast (${rest})`);
  assert.equal(paint.wordTone(1), 1, "the sung word is full white");
  assert.ok(paint.wordTone(0.5) > rest && paint.wordTone(0.5) < 1, "halfway in between");
  assert.equal(paint.wordTone(-2), rest, "clamped below");
  assert.equal(paint.wordTone(2), 1, "clamped above");
});

test("the painter module parses and keeps Stanza's corner helper", async () => {
  const paint = await import("../web/views/notifications/paint.js");
  assert.equal(typeof paint.addRoundedRect, "function");
  assert.equal(typeof paint.paintFeed, "function");
  // No Path2D is built when the module is parsed, so this imports outside a browser too.
  const glyphs = await import("../web/views/notifications/glyphs.js");
  assert.equal(glyphs.symbolPaths("not-a-symbol"), null);
  assert.equal(typeof glyphs.drawSymbol, "function");
});

// --- a glyph sits on the line beside it ----------------------------------------------------

test("a symbol's box is centred on the centre it is given, not hung from its top-left", async () => {
  const glyphs = await import("../web/views/notifications/glyphs.js");
  const paint = await import("../web/views/notifications/paint.js");
  const box = glyphs.symbolBox({ x: 26, y: 26 }, 14);
  assert.deepEqual(box, { x: 19, y: 19, width: 14, height: 14 });
  assert.equal(box.x + box.width / 2, 26, "half a box each side of the centre");
  assert.equal(box.y + box.height / 2, 26);
  // The widget's header: the glyph's box clears the title beside it, on the same middle line.
  const header = glyphs.symbolBox(paint.WIDGET.glyphCentre, paint.WIDGET.glyphSize);
  assert.ok(header.x + header.width < paint.WIDGET.titleOrigin.x, "the glyph stops short of the title");
  assert.equal(paint.WIDGET.glyphCentre.y, paint.WIDGET.titleOrigin.y + paint.WIDGET.headerSize / 2,
    "and its middle is the title's");
});

test("the glance's note, hairline and caption make one header row over one text column", async () => {
  const glyphs = await import("../web/views/notifications/glyphs.js");
  const paint = await import("../web/views/notifications/paint.js");
  const { GLANCE } = paint;
  const note = glyphs.symbolBox(GLANCE.noteCentre, GLANCE.captionSize);
  assert.ok(note.x <= GLANCE.rowsOrigin.x, "the note starts on the column's edge");
  assert.ok(note.x + note.width <= GLANCE.divider.x, "and ends before the hairline");
  assert.equal(GLANCE.noteCentre.y, GLANCE.captionOrigin.y + GLANCE.captionSize / 2,
    "its middle is the caption's");
  assert.ok(GLANCE.captionOrigin.x >= GLANCE.divider.x + GLANCE.divider.width, "the caption follows it");
  // The rows get the room from that same edge, up to one clear gap before the countdown's disc.
  const room = paint.glanceRowWidth();
  assert.equal(GLANCE.rowsOrigin.x + room + GLANCE.columnGap,
    GLANCE.countdownCentre.x - GLANCE.discSide / 2, "one gap short of the disc");
  assert.ok(room > 140, `${room} units for a title`);
  // The song gauge's percentage and note stay in the ring's clear middle, off its stroke.
  const inner = GLANCE.arcRadius - GLANCE.arcWidth / 2;
  const offCentre = (y) => Math.abs(y - GLANCE.songCentre.y);
  const small = glyphs.symbolBox(
    { x: GLANCE.songCentre.x, y: GLANCE.songCentre.y + GLANCE.smallNoteDrop },
    GLANCE.smallNote,
  );
  assert.ok(offCentre(small.y + small.height) <= inner, "the note is inside the stroke");
  assert.ok(small.y >= GLANCE.songCentre.y - GLANCE.percentRise + GLANCE.percentSize / 2,
    "and under the percentage");
  assert.ok(offCentre(GLANCE.songCentre.y - GLANCE.percentRise - GLANCE.percentSize / 2) <= inner,
    "the percentage too");
});

// --- a long label is cut with an ellipsis ---------------------------------------------------

test("a label too wide for its room is cut with an ellipsis, never in the middle of a letter", async () => {
  const { ellipsize } = await import("../web/views/notifications/paint.js");
  const width = (text) => String(text).length * 8;
  assert.equal(ellipsize("VOGUE", 100, width), "VOGUE", "a label that fits is left alone");
  const cut = ellipsize("VOGUE (feat. Tame Impala)", 140, width);
  assert.equal(cut, "VOGUE (feat.\u2026", "cut at a word boundary, inside the room");
  for (const limit of [24, 40, 64, 90, 120, 200]) {
    const fitted = ellipsize("VOGUE (feat. Tame Impala)", limit, width);
    assert.ok(width(fitted) <= limit, `${limit}: ${fitted}`);
    assert.ok(fitted.endsWith("\u2026") || width("VOGUE (feat. Tame Impala)") <= limit, fitted);
  }
  // A word with no space in it is cut inside itself rather than left to run on.
  assert.equal(ellipsize("Wanna-wanna-wanna", 64, width), "Wanna-w\u2026");
  assert.equal(ellipsize("anything", 0, width), "", "no room, nothing drawn");
  assert.equal(ellipsize("", 100, width), "");
});

// --- the frame the loop may skip -------------------------------------------------------------

// cache.js decides whether a frame would draw exactly what the last one drew. A frame is built here
// by hand, so the rule is tested on its own rather than through a song: one settled banner.
function settledBanner(over = {}) {
  const item = {
    kind: KIND.banner, start: 0, end: 1,
    head: { until: 2 }, body: { until: 2 },
    ...over.item,
  };
  const card = {
    item,
    rect: { x: 0, y: 0, width: 370, height: 62 },
    radius: 20,
    alpha: 1,
    blur: 0,
    content: 1,
    handoff: 0,
    ...over.card,
  };
  const slot = {
    rect: { x: 0, y: 0, width: 370, height: 62 },
    ringRect: { x: 0, y: 0, width: 370, height: 62 },
    ringRadius: 20,
    tiltDegrees: 0,
    squash: 0,
    echoes: [],
    cards: [card],
    ...over.slot,
  };
  return {
    presence: 1,
    scale: 2,
    origin: { x: 100, y: 50 },
    blur: 0,
    motion: 1,
    plan: { length: 10 },
    slots: [slot],
    pill: null,
    ...over.feed,
  };
}

test("quantise compares drawn values as integers at a step, and -0 is 0", async () => {
  const { quantise, STEPS } = await import("../web/views/notifications/cache.js");
  const step = STEPS.geometry;
  assert.equal(quantise(0.3, step), quantise(0.1 + 0.2, step), "rounding noise lands on one key");
  assert.equal(quantise(-0.4 * step, step), 0, "a hair below zero is zero, not -0");
  assert.equal(Object.is(quantise(-0, step), 0), true, "never -0");
  assert.equal(quantise(step, step), 1);
  assert.equal(quantise(0.49 * step, step), 0, "less than half a step is no change");
  assert.equal(quantise(0.51 * step, step), 1);
});

test("two frames of one still picture have one key", async () => {
  const { frameKey, stillFrame } = await import("../web/views/notifications/cache.js");
  const feed = settledBanner();
  assert.equal(stillFrame(feed, 5), true, "a settled banner stands still");
  assert.equal(frameKey(feed, { position: 5.1 }), frameKey(feed, { position: 5.9 }),
    "a still frame carries only the second its clock shows");
  assert.notEqual(frameKey(feed, { position: 5.9 }), frameKey(feed, { position: 6.1 }),
    "the next second is a new frame");
  // Nothing in the feed at all: one key for the empty canvas.
  assert.equal(frameKey(null, { revision: 2 }), frameKey(null, { revision: 2 }));
});

test("a frame that moves carries its position, to a fifth of a frame", async () => {
  const { frameKey, stillFrame, STEPS } = await import("../web/views/notifications/cache.js");
  const panel = settledBanner({ item: { kind: KIND.assistant, head: { until: 2 }, body: { until: 2 } } });
  assert.equal(stillFrame(panel, 5), false, "a panel's rim turns with the song");
  assert.notEqual(frameKey(panel, { position: 5 }), frameKey(panel, { position: 5 + 1 / 100 }));
  assert.equal(frameKey(panel, { position: 5 }), frameKey(panel, { position: 5 + STEPS.position / 10 }),
    "less than a step is the same frame");
});

test("a card that moves, fades or blinks is a new frame; a hair of movement is not", async () => {
  const { frameKey, STEPS } = await import("../web/views/notifications/cache.js");
  const base = settledBanner();
  const moved = (amount) => {
    const copy = settledBanner();
    copy.slots[0].cards[0].rect = { ...copy.slots[0].cards[0].rect, y: amount };
    return frameKey(copy, { position: 5 });
  };
  assert.equal(moved(0), frameKey(base, { position: 5 }));
  assert.equal(moved(STEPS.geometry / 3), frameKey(base, { position: 5 }), "under a step: the same picture");
  assert.notEqual(moved(STEPS.geometry * 2), frameKey(base, { position: 5 }), "two steps: a new picture");

  const faded = settledBanner({ card: { alpha: 1 - 2 * STEPS.alpha } });
  assert.notEqual(frameKey(faded, { position: 5 }), frameKey(base, { position: 5 }), "a fade is a new picture");
  const barely = settledBanner({ card: { alpha: 1 - STEPS.alpha / 3 } });
  assert.equal(frameKey(barely, { position: 5 }), frameKey(base, { position: 5 }), "a shade nobody can see is not");

  const blurred = settledBanner({ card: { blur: 0.4 } });
  assert.notEqual(frameKey(blurred, { position: 5 }), frameKey(base, { position: 5 }), "an individual card blur counts");
  const pill = settledBanner({ feed: { pill: { top: 20, age: 0.2, seed: 1 } } });
  assert.notEqual(frameKey(pill, { position: 5 }), frameKey(base, { position: 5 }), "the pill counts");
});

test("a frame is still only when nothing on it is still arriving", async () => {
  const { stillFrame, settledAt } = await import("../web/views/notifications/cache.js");
  const feed = settledBanner();
  const item = feed.slots[0].cards[0].item;
  assert.equal(settledAt(item), 2, "a banner settles with its words");
  const widget = { ...item, kind: KIND.widget, end: 3 };
  assert.ok(settledAt(widget) > widget.end, "a widget's progress bar outlasts its line");
  assert.equal(stillFrame(feed, settledAt(item) - 0.1), false, "words still arriving move");
  assert.equal(stillFrame(feed, settledAt(item) + 0.1), true);

  const echo = settledBanner({ slot: { echoes: [{ strength: 0.4, phase: 0.2 }] } });
  assert.equal(stillFrame(echo, 5), false, "an echo ring is on its way out");
  const glance = settledBanner({ item: { kind: KIND.glance } });
  assert.equal(stillFrame(glance, 5), false, "a glance's rings sweep");
  const fading = settledBanner({ card: { handoff: 0.5 } });
  assert.equal(stillFrame(fading, 5), false, "a panel handing over draws bars that move");
  assert.equal(stillFrame(null, 5), true, "an empty canvas never moves");
});

test("the cache keeps its lid on and forgets the oldest first", async () => {
  const { BoundedCache } = await import("../web/views/notifications/cache.js");
  const cache = new BoundedCache(2);
  let made = 0;
  const build = (key) => { made++; return { key }; };
  const first = cache.get("a", build);
  assert.equal(cache.get("a", build), first, "the same key is the same sprite");
  assert.equal(made, 1, "and it is built once");
  cache.get("b", build);
  assert.equal(cache.size, 2);
  cache.get("c", build);
  assert.equal(cache.size, 2, "the lid holds");
  assert.ok(!cache.entries.has("a"), "the oldest went first");
  assert.ok(cache.entries.has("b") && cache.entries.has("c"));
  cache.clear();
  assert.equal(cache.size, 0);
  assert.ok(new BoundedCache(0).limit >= 1, "a cache with no room still holds one");
});

// --- a wipe of the canvas is not a frame already drawn ------------------------------------

test("setting the canvas's size wipes the picture, so the same key draws again", async () => {
  const { createPaintedKey } = await import("../web/views/notifications/cache.js");
  const painted = createPaintedKey();
  const paused = "1|0:12|same-picture";   // the key of a paused frame
  assert.equal(painted.holds(paused), false, "nothing on the canvas yet");
  painted.hold(paused);
  assert.equal(painted.holds(paused), true, "the frame on the canvas is not drawn twice");

  // Full -> Balanced -> Full between two ticks: each resize sets canvas.width and canvas.height, and
  // setting either wipes the backing store. The key itself comes back unchanged, so the picture was
  // lost unless the view forgets that it was drawn.
  const canvas = { width: 2560, height: 1600 };
  const resize = (dpr) => {
    canvas.width = Math.round(2560 * dpr / 2);
    painted.forget();
  };
  resize(1.5);
  resize(2);
  assert.equal(canvas.width, 2560, "the round trip ends where it began");
  assert.equal(painted.holds(paused), false, "the paint is gone: the frame draws again");
  painted.hold(paused);
  assert.equal(painted.holds(paused), true);
  // A symbol that arrives after the frame was drawn asks for one more frame the same way.
  painted.forget();
  assert.equal(painted.holds(paused), false);
});

// --- the clock, and the other labels, tick on their own ----------------------------------

test("the clock's second is a new frame even where the position step cannot see it", async () => {
  const { frameKey, quantise, STEPS } = await import("../web/views/notifications/cache.js");
  const paint = await import("../web/views/notifications/paint.js");
  // A widget whose words have all arrived: a frame that is not still (its bar fills, its blobs
  // bloom), so it draws on every tick, and the only thing that changes between 1.999 s and 2.000 s
  // is the clock in its header.
  const feed = settledBanner({
    item: { kind: KIND.widget, start: 0, end: 5, head: { until: 2 }, body: { until: 2 } },
    card: { rect: { x: 0, y: 0, width: 350, height: 164 }, radius: 28 },
  });
  assert.equal(quantise(1.999, STEPS.position), quantise(2, STEPS.position),
    "a fifth of a second of playback is one step: the position cannot tell the two apart");
  assert.equal(paint.clockText(1.999), "0:01");
  assert.equal(paint.clockText(2), "0:02");
  assert.notEqual(
    frameKey(feed, { position: 1.999, labels: paint.frameLabels(feed, 1.999) }),
    frameKey(feed, { position: 2, labels: paint.frameLabels(feed, 2) }),
    "the clock crossed a second: a new frame",
  );
});

test("a countdown and an age stamp change inside one position step too", async () => {
  const paint = await import("../web/views/notifications/paint.js");
  const { quantise, STEPS } = await import("../web/views/notifications/cache.js");
  const glance = { kind: KIND.glance, start: 0, end: 5 };
  assert.equal(quantise(3.999, STEPS.position), quantise(4, STEPS.position), "one step");
  assert.equal(paint.countdownText(glance, 3.999), "2");
  assert.equal(paint.countdownText(glance, 4), "1", "the last second of the silence");
  assert.equal(quantise(49.999, STEPS.position), quantise(50, STEPS.position), "one step");
  assert.equal(paint.ageText(49.999), "now");
  assert.equal(paint.ageText(50), "1m ago", "the age stamp steps up");
  assert.equal(paint.ageText(110), "2m ago");
  assert.equal(paint.percentText(0.46), "46%");
  // A glance's rows show the same clock the widget's header does.
  const feed = settledBanner({ item: { kind: KIND.glance, start: 0, end: 200 } });
  assert.ok(paint.frameLabels(feed, 61.5).includes("1:01"));
});

test("the key of a long song is not the song", async () => {
  const { frameKey } = await import("../web/views/notifications/cache.js");
  const paint = await import("../web/views/notifications/paint.js");
  const { lyricsSignature } = await import("../web/views/notifications/plan.js");
  // Two thousand words: tens of thousands of characters of lyrics, which the key used to carry on
  // every tick (43k for a song this size).
  const lines = scriptLyrics(Array.from({ length: 40 }, (_, line) => [
    1 + 10 * line,
    Array.from({ length: 50 }, (_, word) => `w${line}x${word}`),
  ]));
  assert.ok(lyricsSignature(lines).length > 20000, String(lyricsSignature(lines).length));
  const plan = buildPlan(lines, { measure });
  const feed = buildFeed({
    plan, position: 100, canvas: { width: 1440, height: 900 }, band: 504, scale: 1.08, reduceMotion: false,
  });
  assert.ok(feed, "the long song draws");
  const key = frameKey(feed, { position: 100, revision: 7, labels: paint.frameLabels(feed, 100) });
  assert.ok(key.length < 400, `the frame key is ${key.length} characters`);
  // The song stands in the key as a number, and a new song is a new frame.
  assert.ok(key.startsWith("7|"));
  assert.notEqual(frameKey(feed, { position: 100, revision: 8 }), frameKey(feed, { position: 100, revision: 7 }));
});

// --- the pile's shadow is the CSS drop-shadow's -------------------------------------------

test("the pile's shadow keeps the CSS drop-shadow's colour, drop and blur, in device pixels", async () => {
  const { PILE_SHADOW, shadowPixels } = await import("../web/views/notifications/cache.js");
  // filterFor() used to put drop-shadow(0 6px 18px rgba(0, 0, 0, 0.28)) on the canvas.
  assert.equal(PILE_SHADOW.opacity, 0.28);
  assert.equal(PILE_SHADOW.offsetY, 6);
  assert.equal(PILE_SHADOW.blur, 18);
  assert.ok(PILE_SHADOW.glass > 0 && PILE_SHADOW.glass < 1, "cast from the cards' own glass");
  // A CSS filter drop-shadow's blur value is the shadow's sigma; a canvas shadow's blur is twice its
  // sigma, in device pixels, because a canvas shadow ignores the transform. 36 * dpr reproduces the
  // CSS shadow in Chromium to within 1/255 at 1x, 1.5x and 2x; the old 18 * dpr was a stop narrow.
  for (const dpr of [1, 1.5, 2]) {
    const pixels = shadowPixels(PILE_SHADOW, dpr);
    assert.equal(pixels.sigma, 18 * dpr, `sigma at ${dpr}x`);
    assert.equal(pixels.blur, 36 * dpr, `2 * sigma at ${dpr}x`);
    assert.equal(pixels.offsetY, 6 * dpr, `the drop is device pixels at ${dpr}x`);
  }
  assert.equal(shadowPixels(PILE_SHADOW, 0).blur, 36, "no density falls back to 1");
});

test("a card, and the pill, cast the shadow of what they show", async () => {
  const { PILE_SHADOW, shapeAlpha } = await import("../web/views/notifications/cache.js");
  const paint = await import("../web/views/notifications/paint.js");
  assert.equal(shapeAlpha({ alpha: 0 }), 0, "an invisible card casts nothing");
  assert.equal(shapeAlpha({ alpha: 1 }), PILE_SHADOW.glass, "a settled one casts the glass");
  assert.ok(shapeAlpha({ alpha: 0.5 }) < PILE_SHADOW.glass, "a card still arriving casts part of it");
  assert.equal(shapeAlpha({ alpha: 0.5 }), PILE_SHADOW.glass / 2);
  assert.equal(shapeAlpha({ alpha: 3 }), PILE_SHADOW.glass, "clamped above");
  assert.equal(shapeAlpha({}), PILE_SHADOW.glass, "a shape with no alpha of its own is drawn whole");

  const rest = { top: 100, age: 10, seed: 1 };
  const started = paint.pillShape({ ...rest, age: 0 });
  assert.equal(started.alpha, 0, "a pill that has just appeared is not on screen");
  assert.equal(started.rect.width, 0, "and has no size yet");
  const settled = paint.pillShape(rest);
  assert.equal(settled.alpha, 1);
  assert.deepEqual(settled.rect, paint.pillRect(rest), "at rest it is where the pill is painted");
  assert.equal(settled.radius, METRICS.pillHeight / 2);
  const arriving = paint.pillShape({ ...rest, age: 0.04 });
  assert.ok(arriving.alpha > 0 && arriving.alpha < 1, String(arriving.alpha));
  assert.ok(arriving.rect.width > 0 && arriving.rect.width < METRICS.pillWidth, "smaller than at rest");
  assert.ok(Math.abs(arriving.rect.x + arriving.rect.width / 2
    - (paint.pillRect(rest).x + METRICS.pillWidth / 2)) < 1e-9, "shrinking about its middle");
});

// --- the assistant panel's halo -----------------------------------------------------------

test("an arriving panel's clip holds its halo, not just the blur it still has", async () => {
  const paint = await import("../web/views/notifications/paint.js");
  const panel = (blur) => ({ blur, item: { kind: KIND.assistant } });
  // 135 ms into a panel's arrival its own blur is nearly gone (a fraction of a design unit of room),
  // while its rainbow halo still reaches 41: the clip has to hold the widest thing drawn in it, or
  // the halo is cut off until the blur passes its threshold.
  assert.equal(+paint.cardClipReach(panel(0.14), 1, 1).toFixed(2), 41);
  assert.equal(paint.cardClipReach(panel(0), 1, 1), 41, "even with no blur left at all");
  assert.ok(paint.cardClipReach(panel(0.14), 1, 1) > 40 * 3 * 0.14, "far more than its own blur needs");
  // On a 2x screen a design unit is two device pixels, so the halo's ring clip is half the units.
  assert.equal(+paint.cardClipReach(panel(0), 1, 2).toFixed(2), 23);
  // A card's own arrival blur wins when it is the widest thing in the card.
  assert.equal(paint.cardClipReach({ blur: 4, item: { kind: KIND.banner } }, 4, 8), 48);
  // And each kind keeps room for its own effects, or none when it draws nothing outside itself.
  assert.ok(paint.cardClipReach({ blur: 0, item: { kind: KIND.glance } }, 2, 2) > 0);
  assert.equal(paint.cardClipReach({ blur: 0, item: { kind: KIND.banner } }, 2, 2), 0);
  assert.equal(paint.cardClipReach({ blur: 0.01, item: { kind: KIND.widget } }, 2, 2), 0,
    "under the blur floor a card draws no filter at all");
});

test("a banner skips frames when its words have settled, without waiting for a widget bloom", async t => {
  const { frameKey } = await import("../web/views/notifications/cache.js");
  const sample = feed => new Set(Array.from({ length: 30 }, (_, i) => frameKey(feed, { position: 2 + i / 60 }))).size;
  const banner = sample(settledBanner());
  const panel = sample(settledBanner({ item: { kind: KIND.assistant }, feed: { motion: 0 } }));
  t.diagnostic(JSON.stringify({ banner, panel }));
  assert.deepEqual([banner, panel], [1, 1]);
});
