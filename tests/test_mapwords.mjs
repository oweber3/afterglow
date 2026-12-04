import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyLine, planMoments, momentLabels, MOMENT_GAP } from "../web/views/bubbles/mapwords.js";

// Made-up lines only (never real lyrics).
const JOURNEY = [
  "We could drive away before the kettle cools",
  "She moved away the summer that the river froze",
  "I'm leaving.",
  "Tell them all I'm leaving, tell them not to wait",
  "We're leaving this little town behind the hill",
  "Left town with a borrowed coat and a radio",
  "You are a thousand miles from the porch I painted",
  "Three hundred miles of static on the dial",
  "Every one of these 400 miles is yours",
  "It's a long way home when the streetlights blink",
  "Somewhere far from here the kettle sings",
  "So far, far away from the paper moon",
  "Caught the last train with my heart in a paper bag",
  "We packed the car before the rooster woke",
  "Get me out of this town before the bells",
  "Your face is fading in the rear-view glass",
  "Run away with me, the porch light's off",
  "Riding away on a bicycle made of rain",
  "Across the border the radios hum different",
];
const MOOD = [
  ["We were kings of a small town in a paper crown", "town"],
  ["The city hums like a fridge at night", "city"],
  ["Downtown the neon spells your name wrong", "city"],
  ["Out on the highway counting yellow lines", "road"],
  ["Let's drive until the gas light's on", "road"],
  ["A long drive, the windows down", "road"],
  ["Driving through the orchard after dark", "road"],
  ["Take the back roads, take the slow way", "road"],
  ["Sand in my shoes from the beach we found", "ocean"],
  ["The ocean keeps every letter I throw", "ocean"],
  ["We walked the coast with nothing to say", "ocean"],
  ["Waiting for the porch light in a home of paper walls", "home"],
  ["Home is a song the kettle knows", "home"],
  ["Back in my hometown the clocks run slow", "home"],
  ["Drive me home, I'm tired of the stars", "road"],
];
const NONE = [
  "You drive me crazy with your crossword pens",
  "It drives me up the wall when you hum",
  "That song drives you wild every time",
  "He hit a home run on a borrowed bat",
  "The home team never learned the words",
  "I'm leaving it on the table for you",
  "Leaving my umbrella by the door",
  "Meet me down on Abbey Road at nine",
  "We lived on Willow Road for seven years",
  "She's on the road to recovery now",
  "Stuck in the middle of the road again",
  "A sea of faces and not one of them is you",
  "Let's shore up the walls before the winter",
  "Bring it home, bring the chorus home",
  "My hard drive is full of your voice notes",
  "Get away from me with your paper roses",
  "He got away with murder on the dance floor",
  "Her laugh is a train of thought I lose",
  "We moved on, we moved on, we moved on",
  "I love you more than words can say",
  "",
  "Fading away like a polaroid in the sun",
  "Don't walk away from me tonight",
  "I can't run away from you",
];

test("journey lines: leaving and distance", () => {
  for (const line of JOURNEY) {
    const m = classifyLine(line);
    assert.ok(m, `no match: ${line}`);
    assert.equal(m.type, "journey", `${line} -> ${JSON.stringify(m)}`);
    assert.equal(line.slice(m.at, m.at + m.matched.length), m.matched, "matched text comes from the line");
  }
});

test("mood places by kind", () => {
  for (const [line, kind] of MOOD) {
    const m = classifyLine(line);
    assert.ok(m, `no match: ${line}`);
    assert.equal(m.type, "mood", `${line} -> ${JSON.stringify(m)}`);
    assert.equal(m.kind, kind, line);
  }
});

test("no false positives", () => {
  for (const line of NONE) assert.equal(classifyLine(line), null, line);
});

test("whole words, any case, curly quotes", () => {
  assert.equal(classifyLine("TOWNSHIP MEETING ON TUESDAY"), null);
  assert.equal(classifyLine("the seashells in your pocket"), null);
  assert.equal(classifyLine("THE HIGHWAY KNOWS MY NAME").kind, "road");
  assert.equal(classifyLine("I’m leaving.").type, "journey");
  assert.equal(classifyLine("Down The Old Mill Road We Go").kind, "road", "title case is no name signal");
});

test("journey wins over a mood word; the earliest mood word wins", () => {
  assert.equal(classifyLine("Drive away from this town tonight").type, "journey");
  assert.equal(classifyLine("The city by the sea").kind, "city");
  assert.equal(classifyLine("The sea beside the city").kind, "ocean");
});

test("fast enough to run on every line", () => {
  const lines = [...JOURNEY, ...MOOD.map((m) => m[0]), ...NONE];
  const t = performance.now();
  for (let k = 0; k < 20; k++) for (const l of lines) classifyLine(l);
  const per = (performance.now() - t) / (20 * lines.length);
  assert.ok(per < 1, `${per.toFixed(3)} ms per line`);
});

test("labels: words from the line, kind below", () => {
  assert.deepEqual(momentLabels(classifyLine("Tell them all I'm leaving, tell them")), { name: "Leaving", sub: "Trip · on the way" });
  assert.deepEqual(momentLabels(classifyLine("Out on the highway")), { name: "Highway", sub: "Road trip" });
  assert.deepEqual(momentLabels(classifyLine("Home is a song")), { name: "Home", sub: "Shared location" });
});

test("frequency: a gap between cards, never two in a row", () => {
  const texts = Array.from({ length: 12 }, (_, i) => `Out on the highway number ${i}`);
  const plan = planMoments(texts, []);
  assert.deepEqual([...plan.keys()], [0, 4, 8]);
  assert.equal(MOMENT_GAP, 4);
  for (const k of plan.keys()) assert.ok(!plan.has(k + 1));
});

test("frequency: real places are exempt but never next to a moment card", () => {
  const texts = ["the city glows", "x", "x", "x", "the ocean calls", "Lisbon", "the city glows again", "x", "x", "x", "the road", "x"];
  const real = texts.map((t) => t === "Lisbon");
  const plan = planMoments(texts, real);
  assert.ok(plan.has(0));
  assert.ok(!plan.has(4), "not right before a real place");
  assert.ok(!plan.has(6), "not right after a real place");
  assert.ok(plan.has(10) || plan.has(9));
  const plan2 = planMoments(["Lisbon", "Lisbon", "the road", "x", "x", "the road again"], [true, true, false, false, false, false]);
  assert.deepEqual([...plan2.keys()], [5]);
});

test("frequency: a repeated chorus line waits", () => {
  const chorus = "Drive away, drive away";
  const texts = [];
  for (let i = 0; i < 24; i++) texts.push(i % 6 === 0 ? chorus : "la la la");
  assert.deepEqual([...planMoments(texts, []).keys()], [0, 18]);
});

test("no matches, no cards", () => {
  assert.equal(planMoments(["la", "la la", "la"], []).size, 0);
  assert.equal(planMoments([], []).size, 0);
});
