// Run: node --test tests/test_map_frame.mjs
// AG35: Map painted its city at the full frame rate with the song paused. A frame is now painted
// only when its key changes (web/views/map/frame.js), so a paused song - whose only moving part is
// the arrival card's clock - stops repainting the ground.
//
// The key is a pure function of what the painter reads, and one of those values is the label the
// arrival card prints ("7:04"), never the wall clock: a wall-clock minute the card does not print is
// not a new frame. The view's own loop, and the fact that it paints only on a new key, are checked
// where they run (tests/test_lyric_states_views.mjs).
import assert from "node:assert/strict";
import test from "node:test";

import { frameKey } from "../web/views/map/frame.js";
import { clockLabel } from "../web/views/map/scene.js";

const layout = { size: { width: 874, height: 468 }, fillsDisplay: false, tilted: true };
const base = {
  song: "ab12|cd34", position: 42.5, arrival: "7:04", metric: true, reduced: false,
  scale: 1, layout, width: 1920, height: 1080, roads: 6,
};
const key = (patch = {}) => frameKey({ ...base, ...patch });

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
    arrival: "7:05",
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

test("the key carries the arrival label the card prints, not the wall clock", () => {
  // The card prints the hour and minute the song ends at, so a paused song prints the same label for
  // as long as it is paused - however many wall-clock minutes go by.
  const end = Date.parse("2026-12-07T19:04:00Z");
  const label = () => clockLabel(end);
  assert.equal(key({ arrival: label() }), key({ arrival: label() }));

  // Two wall-clock minutes can print one label (a clock that has not stepped over yet), and one
  // wall-clock minute can print two: only the label decides a new frame.
  const beforeStep = clockLabel(end - 1);
  const afterStep = clockLabel(end);
  assert.notEqual(beforeStep, afterStep, "the label steps here");
  assert.equal(key({ arrival: beforeStep }), key({ arrival: beforeStep }));
  assert.notEqual(key({ arrival: afterStep }), key({ arrival: beforeStep }), "a new label is a new frame");

  // A second of the same printed minute is the same frame.
  assert.equal(key({ arrival: clockLabel(end - 60_000 + 59_000) }), key({ arrival: clockLabel(end - 60_000) }),
    "the clock prints minutes, not seconds");
});
