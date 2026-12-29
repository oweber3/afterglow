// Run: node --test tests/test_notifications_sprites.mjs
//
// A card's own picture: when a settled card's painting can be kept (cardStill / cardSettledAt /
// designBox), what the key of that picture is made of (pictureKey, itemId), when it has to be
// thrown away (a new look, a new size, a new label, a glyph that arrived late), and the store that
// keeps them (createSpriteStore): its lid on how many, its lid on how many pixels, and its refusal
// to throw out a picture the frame in hand has already asked for.
//
// The store is given a stand-in document, so no browser is needed: nothing here draws.
import assert from "node:assert/strict";
import test from "node:test";

import { EMPTY_LAYOUT, KIND, METRICS } from "../web/views/notifications/plan.js";
import {
  cardLabels, cardSettledAt, cardStill, designBox, frameLabels, itemId, pictureKey,
} from "../web/views/notifications/paint.js";
import { createSpriteStore, STEPS } from "../web/views/notifications/cache.js";

// --- a card, by hand ------------------------------------------------------------------

function layout(until) {
  return { ...EMPTY_LAYOUT, until };
}

function banner(over = {}) {
  return {
    kind: KIND.banner,
    start: 0,
    end: 1,
    lead: 0,
    head: layout(2),
    body: layout(2),
    words: [],
    size: { width: METRICS.bannerWidth, height: METRICS.bannerMinHeight },
    tint: "#0a84ff",
    icon: "music",
    seed: 0,
    ...over,
  };
}

function panel(over = {}) {
  return banner({ kind: KIND.assistant, size: { width: METRICS.panelWidth, height: 92 }, ...over });
}

function widget(over = {}) {
  return banner({
    kind: KIND.widget,
    size: { width: METRICS.widgetWidth, height: METRICS.widgetHeight },
    ...over,
  });
}

function glance(over = {}) {
  return banner({
    kind: KIND.glance,
    size: { width: METRICS.glanceWidth, height: METRICS.glanceHeight },
    head: layout(-Infinity),
    body: layout(-Infinity),
    ...over,
  });
}

// A card at rest: its own design size, whole, at full strength.
function card(item, over = {}) {
  const rect = { x: 10, y: 20, width: item.size.width, height: item.size.height };
  return {
    item,
    rect,
    rest: rect,
    radius: item.kind === KIND.assistant ? METRICS.panelRadius : METRICS.bannerRadius,
    age: 4,
    alpha: 1,
    blur: 0,
    content: 1,
    handoff: 0,
    ...over,
  };
}

const LOOK = "1|0|1|#ffffff|Neon Weather|The Quiet Harbour|#2b6cff+#8f4bff";

// --- when a card's picture stops changing -----------------------------------------------

test("a card is still once its own words have arrived, and never a glance", () => {
  const item = banner();
  const settled = card(item);
  assert.equal(cardSettledAt(item), 2, "a banner settles with its last word");
  assert.equal(cardStill(settled, { position: 2.5 }), true);
  assert.equal(cardStill(settled, { position: 1.9 }), false, "words are still arriving");

  assert.equal(cardSettledAt(glance()), Infinity, "its rings sweep while the song plays");
  assert.equal(cardStill(card(glance()), { position: 500 }), false);
  assert.equal(designBox(card(glance())), null, "and it is never drawn to a design box");
});

test("a widget settles when its blobs have bloomed and its bar has filled", () => {
  const item = widget({ start: 10, end: 12, head: layout(11), body: layout(12) });
  const settled = cardSettledAt(item);
  assert.ok(settled > 12.15, `settles after the line and its bloom: ${settled}`);
  assert.equal(cardStill(card(item), { position: 12.2 }), false, "the bar is still filling");
  assert.equal(cardStill(card(item), { position: settled + 0.01 }), true);
});

test("an assistant panel settles a moment after its glow has faded", () => {
  const item = panel({ start: 10, end: 12 });
  const settled = cardSettledAt(item);
  assert.ok(settled > 13, `its rim keeps turning over the glow: ${settled}`);
  assert.equal(cardStill(card(item), { position: 12.5 }), false);
  assert.equal(cardStill(card(item), { position: settled + 0.01 }), true);
});

test("a card part way in, out or buried is drawn as it is", () => {
  const item = banner();
  assert.equal(cardStill(card(item, { alpha: 0.99 }), { position: 3 }), false, "still arriving");
  assert.equal(cardStill(card(item, { blur: 0.06 }), { position: 3 }), false, "still smearing");
  assert.equal(cardStill(card(item, { handoff: 0.1 }), { position: 3 }), false, "still handing over");
  assert.equal(cardStill(card(item, { alpha: 1.0001 }), { position: 3 }), true, "as whole as it gets");
});

test("a design box is the size the card rests at, and null at any other size", () => {
  const item = banner();
  const box = designBox(card(item));
  assert.deepEqual(box, { width: METRICS.bannerWidth, height: item.size.height });
  // A arriving card is the design size scaled down, and a buried one is a sliver of it.
  const smaller = card(item, { rect: { x: 10, y: 20, width: 0.88 * METRICS.bannerWidth, height: 0.88 * item.size.height } });
  assert.equal(designBox(smaller), null);
  const sliver = card(item, { rect: { x: 26, y: 40, width: METRICS.bannerWidth - 32, height: 40 } });
  assert.equal(designBox(sliver), null);
  // A widget drawn narrower than its design width (room for a taller pile) is drawn as it is.
  const narrow = widget();
  const scaled = card(narrow, { rect: { x: 0, y: 0, width: 0.8 * METRICS.widgetWidth, height: 0.8 * METRICS.widgetHeight } });
  assert.equal(designBox(scaled), null);
  assert.deepEqual(designBox(card(widget())), { width: METRICS.widgetWidth, height: METRICS.widgetHeight });
  // A shade under a step of the drawing grid is the same size.
  const hair = card(item, {
    rect: { x: 10, y: 20, width: METRICS.bannerWidth + STEPS.geometry / 3, height: item.size.height },
  });
  assert.ok(designBox(hair), "a hair over the design width still counts");
});

test("a glyph that came with a word keeps the picture waiting until it has stopped wobbling", () => {
  const item = banner();
  assert.equal(cardStill(card(item), { position: 3, glyphAt: 2.5 }), false);
  assert.equal(cardStill(card(item), { position: 3.6, glyphAt: 2.5 }), true);
  assert.equal(cardStill(card(item), { position: 3 }), true, "no glyph of its own: nothing wobbles");
  assert.equal(cardStill(card(item), { position: 3, glyphAt: -Infinity }), true);
});

// --- what one picture is ---------------------------------------------------------------

test("the same card is the same key, and every way its picture can change is a new one", () => {
  const item = banner();
  const box = designBox(card(item));
  const key = (over = {}, parts = {}) => pictureKey(
    { ...card(item), ...over },
    { look: LOOK, box, labels: "now", glyph: "music@-Infinity", ...parts },
  );
  assert.equal(key(), key(), "nothing changed: the picture is the one that was drawn");
  assert.notEqual(key(), key({}, { look: `${LOOK}|2` }), "a new revision: resize, dpr, quality or song");
  assert.notEqual(key(), key({}, { labels: "1m ago" }), "the age stamp ticked");
  assert.notEqual(key(), key({}, { glyph: "star@3" }), "a word brought a picture");
  assert.notEqual(key(), key({ radius: 24 }), "a card that is rounder");
  assert.notEqual(key(), key({ content: 0.5 }), "a card faded behind another");
  assert.notEqual(key(), key({}, { box: { width: METRICS.panelWidth, height: box.height } }));
  // Two cards of the same kind, size and look are two pictures: the item tells them apart.
  assert.notEqual(key(), pictureKey(card(banner({ start: 9 })), { look: LOOK, box, labels: "now" }));
  assert.equal(itemId(item), itemId(item), "the same item keeps its number");
  assert.notEqual(itemId(item), itemId(banner()));
});

// --- the numbers a card prints ----------------------------------------------------------

test("a card's labels: the clock, the countdown and the gauge, as the frame key reads them", () => {
  const item = banner({ end: 1 });
  assert.equal(cardLabels(card(item), null, 3), "now");
  assert.equal(cardLabels(card(item), null, 60), "1m ago", "the age stamp steps up");
  assert.equal(cardLabels(card(widget()), null, 61.5), "1:01");
  const row = card(glance({ start: 0, end: 5 }));
  assert.equal(cardLabels(row, { plan: { length: 100 } }, 2.5), "0:02,3,2%");
  // The frame key reads the same labels, one after another, as one string.
  const feed = { plan: { length: 100 }, slots: [{ cards: [card(item)] }, { cards: [row] }] };
  assert.equal(frameLabels(feed, 2.5), "now,0:02,3,2%");
  assert.equal(frameLabels(null, 2.5), "");
});

// --- the store ------------------------------------------------------------------

function fakeDocument() {
  const made = [];
  return {
    made,
    createElement(name) {
      assert.equal(name, "canvas", "a picture is a canvas");
      const canvas = {
        width: 0,
        height: 0,
        drawn: 0,
        getContext: () => ({
          canvas,
          fill: () => { canvas.drawn += 1; },
        }),
      };
      made.push(canvas);
      return canvas;
    },
  };
}

test("a picture is made once and asked for again", () => {
  const doc = fakeDocument();
  const store = createSpriteStore({ doc });
  store.nextFrame();
  let drawn = 0;
  const first = store.sprite("a", 10, 10, (context) => { drawn += 1; context.fill(); });
  assert.ok(first);
  assert.equal(drawn, 1, "drawn once");
  assert.equal(first.canvas.drawn, 1);
  assert.equal(first.canvas.width, 10);
  assert.equal(first.pixels, 100);
  store.nextFrame();
  const again = store.sprite("a", 10, 10, (context) => { drawn += 1; context.fill(); });
  assert.equal(again, first, "the second frame blits the picture it has");
  assert.equal(drawn, 1);
  assert.equal(store.size, 1);
  assert.equal(store.pixels, 100);
  // A size is rounded up: a picture is whole pixels.
  const odd = store.sprite("b", 10.2, 10.2, () => {});
  assert.equal(odd.canvas.width, 11);
  assert.equal(odd.pixels, 121);
});

test("the store keeps its count of pictures, oldest first", () => {
  const doc = fakeDocument();
  const store = createSpriteStore({ doc, limit: 2 });
  for (const key of ["a", "b"]) {
    store.nextFrame();
    assert.ok(store.sprite(key, 10, 10, () => {}));
  }
  assert.equal(store.size, 2);
  store.nextFrame();
  assert.ok(store.sprite("c", 10, 10, () => {}));
  assert.equal(store.size, 2, "the lid holds");
  assert.equal(store.sprite("b", 10, 10, () => {}).canvas, doc.made[1], "b was kept: a went first");
  // a's card is back in the same frame: there is no room yet, so it is drawn directly — and no
  // picture is drawn for nothing.
  assert.equal(store.sprite("a", 10, 10, () => {}), null);
  assert.equal(doc.made.length, 3);
  assert.equal(store.size, 2);
  // On the next frame b is the oldest, and a's picture is drawn and kept again.
  store.nextFrame();
  assert.equal(store.sprite("a", 10, 10, () => {}).canvas, doc.made[3]);
  assert.equal(doc.made.length, 4, "a, b, c, and a again");
  // c is the oldest one now, so b's return keeps it and makes c wait.
  assert.ok(store.sprite("b", 10, 10, () => {}));
  assert.equal(store.sprite("c", 10, 10, () => {}), null, "c made way for b, this frame");
  assert.equal(store.size, 2);
  assert.equal(store.pixels, 200);
});

test("the store keeps its pixels, and never throws out what this frame asks for", () => {
  const doc = fakeDocument();
  const store = createSpriteStore({ doc, limit: 8, pixels: 250 });
  store.nextFrame();
  assert.ok(store.sprite("a", 10, 10, () => {}), "100 pixels of a 250 budget");
  assert.ok(store.sprite("b", 10, 10, () => {}), "200");
  // A third would need room the frame in hand is still using: drawn directly instead.
  assert.equal(store.sprite("c", 10, 10, () => {}), null);
  assert.equal(store.size, 2, "nothing was thrown out");
  // Next frame, a and b are the frame before's: one of them makes room.
  store.nextFrame();
  assert.ok(store.sprite("c", 10, 10, () => {}));
  assert.equal(store.size, 2);
  // A picture bigger than the whole budget is never kept at all.
  assert.equal(store.sprite("huge", 100, 100, () => {}), null);
  assert.equal(store.size, 2);
});

test("a new revision throws every picture away before the frame asks for one", () => {
  const doc = fakeDocument();
  const store = createSpriteStore({ doc });
  store.nextFrame(1);
  assert.ok(store.sprite("a", 10, 10, () => {}));
  assert.ok(store.sprite("b", 10, 10, () => {}));
  store.nextFrame(1);
  assert.equal(store.size, 2, "the same revision keeps the pictures");
  assert.equal(store.revision, 1);
  // A resize, another screen density, another Quality level, another song: all of it is revision 2.
  store.nextFrame(2);
  assert.equal(store.size, 0, "the pictures were drawn for a canvas that is not this one");
  assert.equal(store.pixels, 0);
  assert.equal(store.revision, 2);
  // Without a revision there is nothing to compare, and nothing is thrown away.
  store.nextFrame(2);
  assert.ok(store.sprite("a", 10, 10, () => {}));
  store.nextFrame(null);
  assert.equal(store.size, 1);
  assert.equal(store.revision, 2);
});

test("a store with no 2d context, and clear(), both leave the frame drawing as it is", () => {
  const bare = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
  const store = createSpriteStore({ doc: bare });
  store.nextFrame();
  assert.equal(store.sprite("a", 10, 10, () => {}), null, "no context: nothing is kept");

  const doc = fakeDocument();
  const kept = createSpriteStore({ doc });
  kept.nextFrame();
  assert.ok(kept.sprite("a", 4, 4, () => {}));
  kept.clear();
  assert.equal(kept.size, 0);
  assert.equal(kept.pixels, 0);
});

test("a glowing assistant panel is never made a picture: its ring reaches past the card", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../web/views/notifications/paint.js", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("  cardPicture(card) {"), src.indexOf("  cardPicture(card) {") + 1200);
  assert.match(body, /KIND\.assistant && this\.glowLevel\(card\.item\) > LOOK\.drawFloor\) return null/);
});
