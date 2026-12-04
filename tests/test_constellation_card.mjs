import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cardReserve, cardContent, cardKey, CARD_TOP_VMIN, CARD_H_VMIN } from "../web/views/constellation/card.js";

const track = { id: "t1", title: "Glass Harbour", artist: "Made Up Band", album: "Paper Tides", art_url: "/art/t1.jpg" };

test("the star walk leaves the card's strip free, and nothing when the card is off", () => {
  assert.equal(cardReserve("off", 720), 0);
  assert.equal(cardReserve("plate", 0), 0);
  const r = cardReserve("plate", 720);
  assert.ok(r > (CARD_TOP_VMIN + CARD_H_VMIN) * 7.2, "below the card's bottom edge");
  assert.equal(cardReserve("minimal", 720), r);
  assert.ok(cardReserve("plate", 1080) > r, "scales with the screen");
});

test("the CSS uses the same card geometry as the layout", () => {
  const css = readFileSync(new URL("../web/views/constellation/constellation.css", import.meta.url), "utf8");
  assert.ok(css.includes(`top: calc(var(--u) * ${CARD_TOP_VMIN})`));
  assert.ok(css.includes(`height: calc(var(--u) * ${CARD_H_VMIN})`));
  assert.ok(/text-overflow: ellipsis/.test(css), "long titles end in an ellipsis");
  assert.ok(!/backdrop-filter/.test(css), "no blur over the moving canvas");
});

test("card content: title, artist and album, nothing without a track", () => {
  assert.equal(cardContent(null), null);
  assert.equal(cardContent({ id: "x", title: "", artist: "" }), null);
  assert.deepEqual(cardContent(track), { title: "Glass Harbour", sub: "Made Up Band \u00b7 Paper Tides", art: "/art/t1.jpg" });
  assert.equal(cardContent({ ...track, album: "" }).sub, "Made Up Band");
  assert.equal(cardContent({ ...track, art_url: null }).art, "", "no art: the placeholder");
  assert.equal(cardContent({ id: "y", title: "", artist: "Solo Name" }).title, "Solo Name");
});

test("card key: a new song or cover cross-fades, the same song does not", () => {
  assert.equal(cardKey(null), "");
  assert.equal(cardKey(track), cardKey({ ...track }));
  assert.notEqual(cardKey(track), cardKey({ ...track, id: "t2" }));
  assert.notEqual(cardKey(track), cardKey({ ...track, art_url: "/art/other.jpg" }));
  assert.notEqual(cardKey(track), cardKey({ ...track, title: "Other" }));
});

test("the view reserves the card's space in pixels per vmin, not the whole vmin", async () => {
  const { readFileSync } = await import("node:fs");
  const { cardReserve } = await import("../web/views/constellation/card.js");
  const js = readFileSync(new URL("../web/views/constellation/constellation.js", import.meta.url), "utf8");
  // VMIN there is min(W, H) in px: one vmin is VMIN / 100
  assert.match(js, /cardReserve\(opt\.card, VMIN \/ 100\)/);
  const px = cardReserve("plate", 1080 / 100);   // a 1080x1920 screen
  assert.ok(px > 100 && px < 0.2 * 1920, `about 15 vmin, got ${px}`);
});
