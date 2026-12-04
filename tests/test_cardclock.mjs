// Run: node --test tests/test_cardclock.mjs
// When the "At start" song cards (Kinetic, Neon, Ribbon) count from: a new song, or the same
// song starting again (repeat one, previous at the start of a song).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCardClock } from "../web/shared/cardclock.js";

test("a new song starts the clock; playing on keeps it", () => {
  const c = createCardClock();
  assert.equal(c.at("a", 0, 1000), 1000);
  assert.equal(c.at("a", 5000, 6000), 1000);
  assert.equal(c.at("b", 0, 9000), 9000, "next song");
});

test("the same song starting again restarts the clock (repeat one)", () => {
  const c = createCardClock();
  c.at("a", 0, 1000);
  c.at("a", 200000, 201000);
  assert.equal(c.at("a", 300, 202000), 202000);
  assert.equal(c.at("a", 1500, 203000), 202000, "then counts on");
});

test("seeking back inside the song, or a small jitter, does not show the card again", () => {
  const c = createCardClock();
  c.at("a", 0, 0);
  c.at("a", 90000, 90000);
  assert.equal(c.at("a", 40000, 91000), 0, "seek back to the middle");
  const d = createCardClock();
  d.at("a", 0, 0);
  d.at("a", 2500, 2500);
  assert.equal(d.at("a", 2200, 2600), 0, "a few hundred ms back near the start");
});

test("Kinetic, Neon and Ribbon time their card with it", () => {
  for (const v of ["kinetic", "neon", "ribbon"]) {
    const js = readFileSync(new URL(`../web/views/${v}/${v}.js`, import.meta.url), "utf8");
    assert.ok(js.includes("createCardClock("), v);
    assert.ok(!/cardTrackId/.test(js), `${v}: no longer keyed on the track id alone`);
  }
});
