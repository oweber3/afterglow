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

const inPoly = ([x, y], poly) => {   // even-odd rule
  let ins = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
};
const streetCount = (s) => s.regions.reduce((n, r) => n + r.streets.length, 0);
const blockCount = (s) => s.regions.reduce((n, r) => n + r.blocks.length, 0);

test("map differs by kind and follows it", () => {
  const sig = (k) => JSON.stringify(P.mapSpec("Springfield", k, 2.8));
  const kinds = ["city", "bridge", "landmark", "neighborhood", "country"];
  assert.equal(new Set(kinds.map(sig)).size, kinds.length);
  assert.deepEqual(kinds.map((k) => P.styleOf(k)), ["city", "bridge", "park", "dense", "coast"]);
  assert.equal(P.styleOf("arena"), "park"); assert.equal(P.styleOf("street"), "dense"); assert.equal(P.styleOf("state"), "coast");

  const city = P.mapSpec("Chicago", "city", 2.8);
  assert.ok(city.regions.length >= 2, "two or three neighbourhood grids");
  assert.ok(city.roads.some((r) => r.cls === "highway") && city.roads.filter((r) => r.cls === "major").length >= 3, "road hierarchy");
  assert.ok(blockCount(city) > 20 && city.parks.length >= 1);

  const dense = P.mapSpec("Chicago", "neighborhood", 2.8);
  assert.ok(streetCount(dense) > streetCount(city) && blockCount(dense) > blockCount(city), "denser streets");

  const coast = P.mapSpec("Portugal", "country", 2.8);
  assert.ok(coast.coast && coast.borders.length >= 1 && !coast.regions.length && !coast.roads.length, "coastline, borders, no streets");
  assert.ok(inPoly([coast.pin[0] * 2.8, coast.pin[1]], coast.coast), "pin on land");

  const lm = P.mapSpec("Eiffel Tower", "landmark", 2.8);
  assert.ok(inPoly([lm.pin[0] * 2.8, lm.pin[1]], lm.parks[0]), "a park around the landmark");

  for (const k of ["city", "bridge", "landmark", "street", "state", "arena", "neighborhood"]) {
    for (const name of ["A", "Bb", "Ccc", "Lisbon", "Golden Gate Bridge"]) {
      const [x, y] = P.mapSpec(name, k, 2.8).pin;
      assert.ok(x > 0.3 && x < 0.7 && y >= 0.64 && y <= 0.8, `pin low and central for ${k}/${name}: ${x},${y}`);
    }
  }
});

test("the bridge pin sits on the bridge, over the water", () => {
  for (const name of ["Golden Gate Bridge", "Brooklyn Bridge", "Tower Bridge", "x", "y"]) {
    const s = P.mapSpec(name, "bridge", 2.8);
    const p = [s.pin[0] * 2.8, s.pin[1]];
    const br = s.roads.find((r) => r.cls === "bridge");
    const [[ax, ay], [bx, by]] = br.pts;
    const t = ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2);
    const d = Math.hypot(ax + t * (bx - ax) - p[0], ay + t * (by - ay) - p[1]);
    assert.ok(t > 0 && t < 1 && d < 1e-9, `${name}: on the deck`);
    assert.ok(inPoly(p, s.water[0]), `${name}: over the channel`);
  }
});

test("card text: short label and kind with region from display, nothing invented", () => {
  assert.deepEqual(P.labelsOf({ name: "Lisbon", display: "Lisbon, Portugal", kind: "city" }), { short: "Lisbon", sub: "City · Portugal" });
  assert.deepEqual(P.labelsOf({ name: "Eiffel Tower", display: "Eiffel Tower, Paris", kind: "landmark" }), { short: "Eiffel Tower", sub: "Landmark · Paris" });
  assert.deepEqual(P.labelsOf({ name: "Portugal", display: "Portugal", kind: "country" }), { short: "Portugal", sub: "Country" });
  assert.deepEqual(P.labelsOf({ name: "Nowhere" }), { short: "Nowhere", sub: "Place" });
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

test("mood and journey maps: seeded by the line, one style per kind, pin low enough", () => {
  const kinds = ["journey", "town", "city", "road", "ocean", "home"];
  for (const k of kinds) {
    const a = JSON.stringify(P.moodSpec(k, "Out on the highway tonight", 2.9));
    assert.equal(JSON.stringify(P.moodSpec(k, "Out on the highway tonight", 2.9)), a, `${k} is stable`);
    assert.notEqual(JSON.stringify(P.moodSpec(k, "Another line entirely", 2.9)), a, `${k} differs by line`);
    for (const line of ["one", "two", "three", "four", "five"]) {
      const s = P.moodSpec(k, line, 2.9);
      assert.equal(s.mood, k);
      assert.ok(s.glyph in P.GLYPHS, `${k} glyph`);
      assert.ok(s.pin[0] > 0.3 && s.pin[0] < 0.92 && s.pin[1] >= 0.6 && s.pin[1] <= 0.78, `${k} pin ${s.pin}`);
    }
  }
  const j = P.moodSpec("journey", "We drove away", 2.9);
  assert.ok(j.route && j.route.dotted && j.start, "journey: dotted route from a start");
  const end = j.route.pts[j.route.pts.length - 1];
  assert.ok(Math.abs(end[0] - j.pin[0] * 2.9) < 1e-6 && Math.abs(end[1] - j.pin[1]) < 1e-6, "the route ends at the pin");
  const rd = P.moodSpec("road", "Out on the highway", 2.9);
  assert.ok(rd.route && !rd.route.dotted && rd.roads.some((r) => r.cls === "highway"), "road: the dot drives on a highway");
  const oc = P.moodSpec("ocean", "the sea", 2.9);
  assert.ok(oc.water.length && oc.sand.length, "ocean: sea and beach");
  assert.ok(P.moodSpec("home", "home", 2.9).lots.length > 20, "home: house lots");
  assert.ok(P.moodSpec("town", "town", 2.9).fields.length > 5, "town: fields around it");
});

test("travelling dot: pure function of lyric time, static with reduced motion", () => {
  const pts = [[0, 0], [1, 0], [1, 1]];
  assert.deepEqual(P.pointAlong(pts, 0), [0, 0]);
  assert.deepEqual(P.pointAlong(pts, 0.5), [1, 0]);
  assert.deepEqual(P.pointAlong(pts, 1), [1, 1]);
  assert.deepEqual(P.pointAlong(pts, 0.75), [1, 0.5]);
  const t0 = 1000, t1 = 3000;
  assert.equal(P.travelAt(500, t0, t1).k, 0);
  assert.ok(Math.abs(P.travelAt(2000, t0, t1).k - 0.5) < 1e-9);
  assert.equal(P.travelAt(3000, t0, t1).k, 1);
  assert.ok(P.travelAt(1200, t0, t1).k < P.travelAt(1800, t0, t1).k, "moves forward");
  assert.equal(P.travelAt(1500, t0, t1).dot, 1);
  assert.equal(P.travelAt(4000, t0, t1).dot, 0, "melts into the pin after arriving");
  assert.deepEqual(P.travelAt(2000, t0, t1, true), { k: 1, dot: 0 });
  assert.deepEqual(P.travelWindow([{ start_ms: 1100 }], 1000, 3400), { t0: 1100, t1: 3280 });
  assert.deepEqual(P.travelWindow([], 1000, 1200), { t0: 1000, t1: 1700 }, "at least 0.7 s of travel");
  assert.equal(P.routeD([[0, 0], [1, 0.5]]), "M0.0000 0.0000L1.0000 0.5000");
});

test("maps stay exactly as they were drawn (a fingerprint of the generated data)", async () => {
  // The same places and moods must keep the same maps across refactors (the block grid was made
  // faster without changing a number). Update the fingerprint only for a deliberate change of look.
  // Numbers are rounded to 4 decimals: Math.sin and friends may differ in the last bits between
  // platforms (the Mac runner), which no one could see.
  const { createHash } = await import("node:crypto");
  const out = [];
  for (const k of ["city", "neighborhood", "town", "country", "landmark", "bridge"]) out.push(P.mapSpec("Lisbon", k, 2.8, "Lisbon"));
  for (const k of ["journey", "town", "city", "road", "ocean", "home"]) out.push(P.moodSpec(k, "Paper boats at noon", 2.8));
  assert.equal(createHash("sha256").update(JSON.stringify(out, (_, v) => (typeof v === "number" ? Number(v.toFixed(4)) : v))).digest("hex"), "f65a5abca3b6fecb644068c3992cf331f22170e1de8229355753c3d8e5d44571");
});

test("a dense map is quick to make (it was a long frame when a place card appeared)", () => {
  // The work a map does is what must not grow, and that is counted, not timed: every street
  // and block of a dense map, which was 3 ms warm and 25 ms cold before the grid was made
  // faster. Counting is what makes this test say the same thing on a loaded machine or a
  // CI runner; the time below is only a backstop with a wide margin.
  const streetCount = (s) => s.regions.reduce((n, r) => n + r.streets.length, 0);
  const blockCount = (s) => s.regions.reduce((n, r) => n + r.blocks.length, 0);
  const dense = P.mapSpec("Springfield", "neighborhood", 2.8);
  // 1099 streets and 1441 blocks today: a halved grid step would quadruple them.
  assert.ok(streetCount(dense) < 1500, `${streetCount(dense)} streets`);
  assert.ok(blockCount(dense) < 4000, `${blockCount(dense)} blocks`);

  // Time: the best of a few batches. A busy machine stretches single samples and sometimes a
  // whole batch, but hardly every map of every batch. About 1 ms here; 8 ms is 8x that, and
  // still under the 25 ms the old cold path took.
  P.mapSpec("warm-up", "neighborhood", 2.8);
  let best = Infinity;
  for (let batch = 0; batch < 5; batch++) {
    const t0 = performance.now();
    for (let i = 0; i < 20; i++) P.mapSpec("Street " + i, "neighborhood", 2.8);
    best = Math.min(best, (performance.now() - t0) / 20);
  }
  assert.ok(best < 8, `${best.toFixed(2)} ms per map (best of 5 batches)`);
});
