// Run: node --test tests/test_map_frame.mjs
// AG35: Map painted its city at the full frame rate with the song paused. A frame is now painted
// only when its key changes (web/views/map/frame.js), so a paused song - whose only moving part is
// the arrival card's clock, once a minute - stops repainting the ground. Pure, no DOM.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { frameKey } from "../web/views/map/frame.js";

const layout = { size: { width: 874, height: 468 }, fillsDisplay: false, tilted: true };
const base = {
  song: "ab12|cd34", position: 42.5, atMs: 1_760_000_000_000, metric: true, reduced: false,
  scale: 1, layout, width: 1920, height: 1080, roads: 6,
};
const key = (patch = {}) => frameKey({ ...base, ...patch });
const mapView = () => readFileSync(new URL("../web/views/map/map.js", import.meta.url), "utf8");

test("the same frame has the same key: a paused song is not painted again", () => {
  assert.equal(key(), key());
  // A frame is compared on its own values, never on object identity.
  assert.equal(key({ layout: { ...layout } }), key());
  // The zoom of a held position (a slightly different live position) is a different frame.
  assert.notEqual(key({ position: 42.6 }), key());
});

test("everything the painter reads from outside the scene is in the key", () => {
  const changed = {
    song: "ef56",
    position: 43,
    atMs: base.atMs + 60_000,          // the arrival card's minute
    metric: false,
    reduced: true,
    scale: 1.2,
    width: 1280,                        // window resize
    height: 720,
    roads: 7,
    layout: { ...layout, size: { width: 900, height: 468 } },  // a text scale change
  };
  for (const [name, value] of Object.entries(changed)) {
    assert.notEqual(key({ [name]: value }), key(), name);
  }
  assert.notEqual(key({ layout: { ...layout, fillsDisplay: true } }), key(), "whole display");
  assert.notEqual(key({ layout: { ...layout, tilted: false } }), key(), "flat");
  assert.notEqual(key({ layout: { ...layout, size: { width: 874, height: 400 } } }), key(), "layout height");
});

test("a second of the same minute is the same key, a new minute is a new one", () => {
  const minuteStart = Math.floor(base.atMs / 60000) * 60000;
  assert.equal(key({ atMs: minuteStart + 999 }), key({ atMs: minuteStart }), "the clock prints minutes");
  assert.notEqual(key({ atMs: minuteStart - 1 }), key({ atMs: minuteStart }), "the minute before");
  assert.notEqual(key({ atMs: minuteStart + 60000 }), key({ atMs: minuteStart }), "the minute after");
});

test("the view paints only on a new key, and a resize, a song or a fresh page paints anyway", () => {
  const js = mapView();
  assert.match(js, /const key = frameKey\(\{/, "the key comes from frame.js");
  assert.match(js, /if \(!repaint && key === paintedKey\) return;/, "no paint for an unchanged frame");
  assert.match(js, /repaint = true;\s*\n\s*syncSong\(\);/, "a new song paints");
  assert.match(js, /repaint = true;\s*\n\s*render\(\);/, "a resize paints");
  assert.match(js, /let repaint = true;/, "the first frame paints");
  // The empty page is cleared once, not on every frame.
  assert.match(js, /const empty = `none\|/);
  // And the wording of the states it does show comes from the shared table.
  assert.ok(!/STATUS_TEXT/.test(js), "no wording of its own");
  assert.match(js, /import \{[^}]*statusOf[^}]*\} from "\.\.\/\.\.\/shared\/lyricstatus\.js"/);
});
