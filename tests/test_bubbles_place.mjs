import { test } from "node:test";
import assert from "node:assert/strict";
import * as P from "../web/views/bubbles/placecard.js";

test("map generation is stable for a name and differs between places", () => {
  const a = JSON.stringify(P.mapSpec("Lisbon", "city", 2.5));
  assert.equal(JSON.stringify(P.mapSpec("Lisbon", "city", 2.5)), a);
  assert.equal(JSON.stringify(P.mapSpec("lisbon", "city", 2.5)), a, "case does not change the map");
  assert.notEqual(JSON.stringify(P.mapSpec("Tokyo", "city", 2.5)), a);
  assert.equal(P.hashSeed("Lisbon"), P.hashSeed("Lisbon"));
  const r1 = P.rng(42), r2 = P.rng(42);
  for (let i = 0; i < 5; i++) assert.equal(r1(), r2());
});

test("map style follows the kind of place", () => {
  assert.equal(P.mapSpec("Chicago", "city").style, "grid");
  const bridge = P.mapSpec("Golden Gate Bridge", "bridge");
  assert.equal(bridge.style, "water");
  assert.ok(bridge.water && bridge.roads.some((r) => r.bridge), "water with a crossing");
  assert.equal(P.mapSpec("Soho", "neighborhood").style, "dense");
  const coast = P.mapSpec("Portugal", "country");
  assert.equal(coast.style, "coast");
  assert.ok(coast.land && !coast.blocks.length);
  for (const k of ["city", "bridge", "street", "state", "arena"]) {
    const [x, y] = P.mapSpec("Somewhere", k).pin;
    assert.ok(x > 0.3 && x < 0.7 && y > 0.3 && y < 0.8, `pin near the middle for ${k}`);
  }
  assert.ok(P.mapSpec("Soho", "neighborhood").blocks.length > P.mapSpec("Soho", "city").blocks.length);
});

const W = (...ws) => ws.map(([text, start_ms]) => ({ text, start_ms, end_ms: start_ms + 300 }));

test("pin drops when the matched word is sung", () => {
  const wt = W(["We", 27000], ["left", 27400], ["Lisbon", 27800], ["on", 28400], ["the", 28600]);
  assert.equal(P.pinDropMs(wt, "Lisbon", 27000, 31000), 27800);
  assert.equal(P.pinDropMs(wt, "lisbon", 27000, 31000), 27800, "case-insensitive");
  const multi = W(["Over", 0], ["the", 300], ["Golden", 600], ["Gate", 900], ["Bridge,", 1200]);
  assert.equal(P.pinDropMs(multi, "Golden Gate Bridge", 0, 2000), 600, "first word of the place");
  const syl = W(["From", 0], ["Chi", 400], ["ca", 600], ["go", 800]);
  assert.equal(P.pinDropMs(syl, "Chicago", 0, 2000), 400, "syllable that starts the place");
  const acc = W(["to", 0], ["Bogotá", 500]);
  assert.equal(P.pinDropMs(acc, "Bogota", 0, 2000), 500, "accents ignored");
  assert.equal(P.pinDropMs(wt, "Nowhere", 27000, 31000), 29000, "not found: middle of the line");
  assert.equal(P.pinDropMs([], "Lisbon", 1000, 3000), 2000);
});

test("pin falls, squashes on landing, bounces and settles; ripple and name follow", () => {
  const before = P.pinAt(-10);
  assert.equal(before.op, 0); assert.equal(before.y, 1);
  const mid = P.pinAt(P.FALL_MS / 2);
  assert.ok(mid.y > 0.5 && mid.y < 1 && mid.sy > 1, "falling, stretched");
  const land = P.pinAt(P.FALL_MS + 1);
  assert.ok(land.sy < 0.9 && land.sx > 1.05, "squash on landing");
  assert.ok(land.sy > 0.8 && land.sx < 1.15, "small enough that the head stays round");
  let over = 0;
  for (let e = P.FALL_MS + 60; e < P.FALL_MS + 400; e += 5) {
    const s = P.pinAt(e);
    over = Math.max(over, Math.min(s.sx, s.sy));
  }
  assert.ok(over > 1.01, "the head overshoots a little on the bounce");
  assert.ok(land.name < 0.5);
  let hop = 0;
  for (let e = P.FALL_MS; e < P.FALL_MS + 400; e += 5) hop = Math.max(hop, P.pinAt(e).y);
  assert.ok(hop > 0.05 && hop < 0.2, "one small bounce");
  const done = P.pinAt(P.FALL_MS + 1500);
  assert.equal(done.y, 0);
  assert.ok(Math.abs(done.sy - 1) < 0.01 && done.name === 1 && done.ripple.op === 0);
  const rip = [100, 300, 500].map((t) => P.pinAt(P.FALL_MS + t).ripple);
  assert.ok(rip[0].k < rip[1].k && rip[1].k < rip[2].k && rip[0].op > rip[2].op, "ripple grows and fades");
  const r = P.pinAt(60, true);
  assert.equal(r.y, 0); assert.equal(r.sy, 1); assert.equal(r.ripple.op, 0);
  assert.ok(r.op > 0 && r.op < 1, "reduced motion: plain fade");
});

test("map fades in and settles from 1.08 to 1", () => {
  assert.equal(P.mapIn(0).sc, 1.08);
  assert.ok(Math.abs(P.mapIn(2000).sc - 1) < 1e-9 && P.mapIn(2000).op === 1);
  assert.equal(P.mapIn(30, true).sc, 1);
  assert.equal(P.KIND_LABEL.neighborhood, "Neighbourhood");
});

test("the pin: a red balloon marker with a white centre and a glyph per kind", () => {
  const svg = P.pinSvg("city", 7);
  assert.match(svg, /viewBox="0 0 40 50"/, "height about 1.25-1.3 x the head width");
  assert.match(svg, /id="pg7"/, "unique gradient id");
  assert.match(svg, /stroke="#a9160d"/, "darker red rim");
  assert.match(svg, /<circle cx="20" cy="20" r="7.2" fill="#fff"\/>/, "white centre, 38 % of the head");
  for (const c of [P.PIN_TOP, P.PIN_BOTTOM]) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    assert.ok(r > 200 && g < 100 && b < 90, `${c} is red`);
  }
  assert.notEqual(P.pinSvg("city", 1), P.pinSvg("city", 2));
  const kinds = { city: "city", arena: "landmark", landmark: "landmark", bridge: "bridge", neighborhood: "house",
    street: "house", country: "flag", state: "flag", region: "flag", mystery: "dot", undefined: "dot" };
  for (const [k, g] of Object.entries(kinds)) {
    assert.equal(P.glyphFor(k === "undefined" ? undefined : k), g);
    assert.ok(P.pinSvg(k, 1).includes(P.GLYPHS[g]));
  }
  for (const g of Object.values(P.GLYPHS)) assert.ok(g.includes(P.PIN_RED), "glyph in the pin's red");
});
