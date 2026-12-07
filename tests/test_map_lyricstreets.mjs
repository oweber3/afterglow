// The Map's lyric streets: a turn can be onto a street named after words in the line. All lyrics
// here are made up for the test.
import assert from "node:assert/strict";
import test from "node:test";

import { MAX_NAME, lineKey, planLyricStreets, streetFromLine } from "../web/views/map/lyricstreets.js";
import { createPlan } from "../web/views/map/plan.js";
import { createTour } from "../web/views/map/tour.js";
import { buildScene, guidanceFor } from "../web/views/map/scene.js";
import { FOOTPRINT, stageLayout } from "../web/views/map/stage.js";
import { drawWalk } from "../web/views/map/draw.js";

const SUFFIXES = ["St", "Ave", "Ln", "Rd", "Way", "Blvd"];
const measure = (text, size) => String(text).length * size * 0.5;

test("the examples turn onto streets named after their lyric", () => {
  assert.equal(streetFromLine("Streetlights hum along the harbour wall"), "Harbour Wall");
  // a longer noun phrase keeps its noun, not its first two words
  assert.equal(streetFromLine("Waiting down by the old train station"), "Train Station");
  assert.equal(streetFromLine("Meet me by the river"), "River Rd");
  const kitchen = streetFromLine("Dancing in the kitchen light");
  assert.match(kitchen, /^Kitchen Light (St|Ave|Ln|Rd|Way|Blvd)$/);
  assert.match(streetFromLine("Take the coast road down to Lisbon"), /^Lisbon /);
  assert.match(streetFromLine("Windows open, salt on the radio"), /^Radio /);
});

test("a phrase that already ends like a street keeps its own ending", () => {
  assert.equal(streetFromLine("Wandering down the old bridge"), "Old Bridge");
  assert.equal(streetFromLine("Meet you on the high street"), "High Street");
  assert.equal(streetFromLine("Waiting at the station"), "Station");
});

test("lines with nothing to name get nothing", () => {
  for (const text of [
    "Sing it low", "I love you so much", "Oh baby I want something", "She said she'd never come back",
    "la la la", "na na na na", "We'll find our way back home again", "", "   ", "Yeah",
  ]) {
    assert.equal(streetFromLine(text), null, text);
  }
});

test("pronouns, verbs and filler are never the street", () => {
  for (const text of [
    "Tell me the time", "Give me something", "Show me the way", "Is there anyone", "Take the things you need",
  ]) {
    assert.equal(streetFromLine(text), null, text);
  }
});

test("a name is at most two words and short, with plain apostrophes", () => {
  for (const text of [
    "Dancing in the extraordinarily enormous kitchen light",
    "Hiding behind the incomprehensibly oversized lighthouse keepers",
    "Waiting in the o’clock rain",
    "Down by the old rusted railway crossing gates",
    "Walking past the unbelievably magnificent observatory",
  ]) {
    const name = streetFromLine(text);
    if (name === null) continue;
    assert.ok(name.length <= MAX_NAME, name);
    assert.ok(!/[‘’]/.test(name), name);
    assert.ok(name.split(" ").length <= 3, name); // two words and a suffix at most
  }
  assert.match(streetFromLine("Waiting in the o’clock rain"), /^O'clock /);
});

test("the same phrase always gets the same suffix, and every suffix is a real one", () => {
  const seen = new Set();
  for (const noun of ["lantern", "orchard", "ferry", "tower", "garden gate", "violin", "carousel", "meadow", "cinema", "attic"]) {
    const name = streetFromLine(`Walking past the ${noun}`);
    assert.equal(name, streetFromLine(`We are walking past the ${noun}!`));
    const suffix = name.split(" ").at(-1);
    seen.add(suffix);
  }
  assert.ok([...seen].every((suffix) => SUFFIXES.includes(suffix) || /^[A-Z][a-z]+$/.test(suffix)));
  assert.ok(seen.size > 1, "the suffixes vary with the phrase");
});

// A song of lines that each have a street in them.
const VERSE = [
  "Dancing in the kitchen light",
  "Walking by the old canal",
  "Sleeping under the paper moon",
  "Singing at the garden gate",
  "Waiting on the station platform",
  "Drifting down the narrow lane",
  "Resting by the cedar tree",
  "Laughing in the morning rain",
  "Hiding behind the orchard wall",
  "Dreaming of the ferry boat",
  "Standing near the lantern shop",
  "Turning toward the harbour lights",
];

test("about one leg in three, never two in a row, the same every time", () => {
  const plan = planLyricStreets(VERSE);
  assert.deepEqual(planLyricStreets(VERSE), plan, "deterministic");
  assert.equal(plan.length, VERSE.length);
  const named = plan.filter(Boolean).length;
  assert.ok(named >= VERSE.length / 3 - 1 && named <= VERSE.length / 3 + 1, `named ${named} of ${VERSE.length}`);
  for (let i = 1; i < plan.length; i++) assert.ok(!(plan[i] && plan[i - 1]), `two in a row at ${i}`);
  // each named leg's street comes from its own line
  plan.forEach((name, i) => { if (name) assert.equal(name, streetFromLine(VERSE[i])); });
});

test("a chorus gets the same street every time it comes back", () => {
  const chorus = ["Hold me by the river", "Hold me by the river", "Hold me by the river"];
  const lines = [
    "Counting stars above the roof", "Walking by the old canal", "Dancing in the kitchen light",
    "Hold me by the river!",
    "Sleeping under the paper moon", "Waiting on the station platform",
    "hold me by the river",
    "Resting by the cedar tree", "Laughing in the morning rain",
    "Hold me by the river", ...chorus.slice(0, 0),
  ];
  const plan = planLyricStreets(lines);
  const sung = plan.filter((_, i) => lineKey(lines[i]) === lineKey("hold me by the river"));
  assert.equal(sung.length, 3);
  assert.ok(sung.every((name) => name === sung[0]), "every time the same");
  // either all of a repeated line have the street or none do
  assert.ok(sung[0] === null || sung.every(Boolean));
  for (let i = 1; i < plan.length; i++) assert.ok(!(plan[i] && plan[i - 1]), `two in a row at ${i}`);
});

test("a repeated line breaks the spacing rather than the consistency", () => {
  // The chorus is chosen early; coming back two legs later it still has its street.
  const lines = [
    "Hold me by the river", "Counting stars above", "Humming to myself",
    "Dancing in the kitchen light", "Humming to myself",
    "Hold me by the river", "Humming to myself",
  ];
  const plan = planLyricStreets(lines);
  assert.equal(plan[0], "River Rd");
  assert.equal(plan[5], "River Rd");
  assert.equal(plan[1], null);
  assert.equal(plan[2], null);
});

test("lines that sit next to each other get one street at most", () => {
  const plan = planLyricStreets(["Waiting by the canal", "Waiting by the canal", "Counting the lanterns", "oh oh oh oh"]);
  for (let i = 1; i < plan.length; i++) assert.ok(!(plan[i] && plan[i - 1]));
});

test("instrumental and empty lines get nothing", () => {
  const plan = planLyricStreets(["", "   ", "Walking by the old canal", "", "...", "Dancing in the kitchen light"]);
  assert.equal(plan[0], null);
  assert.equal(plan[1], null);
  assert.equal(plan[3], null);
  assert.equal(plan[4], null);
  assert.deepEqual(planLyricStreets([]), []);
  assert.deepEqual(planLyricStreets(null), []);
});

test("a song that is not in English keeps the city's own streets", () => {
  const plan = planLyricStreets([
    "Caminando por la calle vieja", "Bailando en la cocina", "Mirando el mar azul", "Cantando bajo la luna",
  ]);
  assert.ok(plan.every((name) => name === null));
});

// ---- on the map --------------------------------------------------------------------------------

function timed(index, text) {
  const start = 1000 + index * 6000;
  return text.split(" ").map((word, i) => ({
    text: word, start_ms: start + i * 450, end_ms: start + i * 450 + 400, line: index,
  }));
}

function songPlan(texts) {
  return createPlan(texts.map((text, index) => timed(index, text)));
}

test("the plan names legs from the words of their lines", () => {
  const plan = songPlan(VERSE);
  assert.equal(plan.streets.length, plan.lines.length);
  assert.deepEqual(plan.streets, planLyricStreets(VERSE));
  assert.ok(plan.streets.some(Boolean));
  // the same song, planned again, has the same names
  assert.deepEqual(songPlan(VERSE).streets, plan.streets);
});

test("plain lines with nothing to name leave the plan as it was", () => {
  const plan = songPlan(["la la la", "na na na"]);
  assert.deepEqual(plan.streets, [null, null]);
});

test("a lyric leg turns onto its street and keeps its route", () => {
  const plan = songPlan(VERSE);
  const tour = createTour(songPlan(VERSE));
  const plain = createTour({ ...plan, streets: plan.streets.map(() => null) });
  let checked = 0;
  for (let leg = 0; leg < plan.lines.length; leg++) {
    tour.ensure(leg);
    plain.ensure(leg);
    const road = tour.roadAt(leg);
    const before = plain.roadAt(leg);
    if (!road || !before) continue;
    assert.deepEqual(road.points, before.points, "the route does not move");
    const name = plan.streets[leg];
    if (!name) {
      assert.equal(road.lyric, undefined);
      assert.deepEqual(road.bends.map((b) => b.street), before.bends.map((b) => b.street));
      continue;
    }
    checked++;
    assert.equal(road.lyric.name, name);
    const guide = guidanceFor(plan, tour.roads, leg, 0);
    assert.equal(guide.street, name, `leg ${leg} banner`);
    assert.equal(guidanceFor(plan, tour.roads, leg, 0.95).street, name, `leg ${leg} banner near its end`);
    if (road.bends.length) assert.equal(road.bends[0].street, name);
    else assert.equal(road.street, name);
    if (road.lyric.run) {
      assert.ok(road.lyric.run.length >= 30);
      assert.ok(Math.abs(Math.hypot(road.lyric.run.dx, road.lyric.run.dy) - 1) < 1e-9);
    }
  }
  assert.ok(checked >= 3, `${checked} lyric legs checked`);
});

test("the scene carries the lyric streets of the legs on the map, and draw.js paints them", () => {
  const plan = songPlan(VERSE);
  const tour = createTour(plan);
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  let found = null;
  for (let leg = 0; leg < plan.lines.length && !found; leg++) {
    if (!plan.streets[leg]) continue;
    const position = plan.lines[leg].end + 0.1;
    tour.ensure(leg);
    const scene = buildScene({
      plan, roads: tour.roads, position, nowMs: 0, metric: true, layout, heading: tour.heading,
      textScale: 1, reduceMotion: false, measure,
    });
    if (scene.streetLabels.some((label) => label.name === plan.streets[leg])) found = scene;
  }
  assert.ok(found, "a lyric street appears on the map");
  const painted = [];
  const noop = () => {};
  const ctx = new Proxy({ fillText: (text) => painted.push(String(text)) }, {
    get: (target, key) => (key in target ? target[key] : String(key).startsWith("create") ? () => ({ addColorStop: noop }) : noop),
    set: () => true,
  });
  drawWalk(ctx, found);
  for (const label of found.streetLabels) assert.ok(painted.includes(label.name), label.name);
});
