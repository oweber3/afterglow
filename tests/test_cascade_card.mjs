import { test } from "node:test";
import assert from "node:assert/strict";
import { cardChange, cardText, createCoverGate, songProgress } from "../web/views/cascade/card.js";

const song = (over = {}) => ({
  id: "s1", title: "Glass Harbour", artist: "Pale Signal", album: "Night Ferries",
  art_url: "/art/s1.jpg", duration_ms: 200000, ...over,
});

test("cardText trims and fills a missing title", () => {
  assert.equal(cardText(null), null);
  assert.deepEqual(cardText(song({ title: "  Glass Harbour ", album: null })),
    { title: "Glass Harbour", artist: "Pale Signal", album: "" });
  assert.equal(cardText(song({ title: "" })).title, "Unknown song");
});

test("cardChange: show, swap on a new song, update in place for the same song, hide", () => {
  assert.equal(cardChange(null, null), "none");
  assert.equal(cardChange(null, song()), "show");
  assert.equal(cardChange(song(), null), "hide");
  assert.equal(cardChange(song(), song({ id: "s2" })), "swap");
  assert.equal(cardChange(song(), song({ title: "Glass Harbour (Live)" })), "text");
  assert.equal(cardChange(song({ art_url: null }), song()), "art");
  assert.equal(cardChange(song(), song()), "none");
});

test("songProgress is 0..1 and 0 without a duration", () => {
  assert.equal(songProgress(50000, 200000), 0.25);
  assert.equal(songProgress(250000, 200000), 1);
  assert.equal(songProgress(-5, 200000), 0);
  assert.equal(songProgress(1000, 0), 0);
  assert.equal(songProgress(1000, undefined), 0);
});

test("the cover gate drops a late cover for an earlier song", () => {
  const pending = [];
  const gate = createCoverGate((url, done) => pending.push({ url, done }));
  const shown = [];
  gate.request("/art/a.jpg", (u) => shown.push(u));
  gate.request("/art/b.jpg", (u) => shown.push(u));
  pending[0].done(true);           // a arrives late: ignored
  pending[1].done(true);
  assert.deepEqual(shown, ["/art/b.jpg"]);

  gate.request("/art/c.jpg", (u) => shown.push(u));
  gate.clear();                     // nothing playing any more
  pending[2].done(true);
  assert.deepEqual(shown, ["/art/b.jpg"]);

  gate.request("/art/d.jpg", (u) => shown.push(u));
  pending[3].done(false);           // failed load: the placeholder stays
  gate.request("", (u) => shown.push(u));   // no art: nothing is loaded
  assert.equal(pending.length, 4);
  assert.deepEqual(shown, ["/art/b.jpg"]);
});
