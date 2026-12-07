import assert from "node:assert/strict";
import { test } from "node:test";
import { paletteFade, songPalette } from "../web/views/eclipse/palette.js";

const tokens = { amber: "#ff9f1d", gold: "#ffb23a", ink: "#f6f0e7" };

test("space uses the cover palette, with the shared amber fallbacks before any art arrives", () => {
  const warm = songPalette({ color: "#22d3ee" }, {}, tokens);
  assert.deepEqual(warm, songPalette(null, {}, tokens));
  assert.equal(warm.main, tokens.amber);
  const track = { color: "#22d3ee", palette: ["#013b99", "#d9fbff"], art_url: "/art/original.jpg" };
  const album = songPalette(track, {}, tokens);
  assert.equal(album.accent, track.color);
  assert.notDeepEqual(album.values, warm.values);
  const fixed = songPalette(track, { accent_color: "#ff5a5f" }, tokens);
  assert.equal(fixed.accent, "#ff5a5f");
  assert.deepEqual(fixed.values, album.values);
});

test("a 1.5 second palette fade reuses its buffer and blends from the visible colour on a rapid skip", () => {
  const fade = paletteFade([0, 0, 0]);
  const buffer = fade.step(0);
  fade.set([1, 1, 1], 100);
  assert.deepEqual([...fade.step(100)], [0, 0, 0]);
  assert.equal(fade.step(850), buffer);
  assert.deepEqual([...buffer], [.5, .5, .5]);
  fade.set([0, 1, 0], 850);
  assert.deepEqual([...fade.step(850)], [.5, .5, .5]);
  fade.set([0, 1, 0], 1500);
  assert.equal(fade.active(2349), true);
  assert.equal(fade.active(2350), false);
  assert.deepEqual([...fade.step(2350)], [0, 1, 0]);
});
