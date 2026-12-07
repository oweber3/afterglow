// Run: node --test tests/test_stanza_map.mjs
// The Map view's walk, its roads and its frame, ported from Stanza's Sources/MapStyle.swift and
// MapTour.swift (MIT, revision a98885b). These are the rules, timings and geometry the drawing
// depends on; the drawing itself is exercised against a stand-in canvas, so the whole module graph
// runs in Node without a browser.
//
// The first block repeats Stanza's own `mapStyleSelfCheck` numbers, which is the closest thing the
// source gives to an expected value for the walk.
import assert from "node:assert/strict";
import test from "node:test";

import { CITY, createLegPlan, createRoad, createSeed, smoothstep } from "../web/views/map/mapmath.js";
import { createPlan } from "../web/views/map/plan.js";
import { createTour, TOUR_RULES } from "../web/views/map/tour.js";
import { routeBetween } from "../web/views/map/city.js";
import { createCamera, createLayout, project, unproject } from "../web/views/map/camera.js";
import { BANNER, ETA, buildScene, formatDistance, placeWords, symbolFor } from "../web/views/map/scene.js";
import { FOOTPRINT, paintStage, stageLayout, stageRect } from "../web/views/map/stage.js";
import { distanceIsMetric, localeIsMetric, readOptions } from "../web/views/map/options.js";
import { GRID, paintCity } from "../web/views/map/city.js";
import {
  THEME_FALLBACK, THEME_TOKENS, NEUTRAL_LOOK, blendLooks, coverColours, createLookTracker, font, makeLook, parseColor,
  readTheme, setTypeface, uiFont,
} from "../web/views/map/look.js";
import { drawChrome, drawWalk } from "../web/views/map/draw.js";
import { hexToRgb, rgbToHsv } from "../web/shared/backdrop.js";
import { readFileSync } from "node:fs";

// A stand-in for canvas text: widths scale with the font size, not the glyphs.
const measure = (text, size) => String(text).length * size * 0.5;

// Lines of words in the shape plan.js takes, in milliseconds.
function words(line, startMs, texts, stepMs = 400, sungMs = 350) {
  return texts.map((text, index) => ({
    text,
    start_ms: startMs + index * stepMs,
    end_ms: startMs + index * stepMs + sungMs,
    line,
  }));
}

function planFromScript() {
  return createPlan([
    words(0, 1000, ["la", "la", "la"]),
    words(1, 5000, Array.from({ length: 20 }, () => "na"), 200, 150),
  ]);
}

// --- the source's self-check ----------------------------------------------------

test("leg length follows word count, within the source's limits", () => {
  const plan = planFromScript();
  assert.ok(plan);
  assert.deepEqual(plan.spans, [130, 480]);
});

test("the next leg is announced 0.3 s after a line ends", () => {
  const plan = planFromScript();
  assert.ok(Math.abs(plan.announced[1] - 2.45) < 1e-9);
  assert.equal(plan.legAt(2.4), 0);
  assert.equal(plan.legAt(2.5), 1);
});

test("the puck starts and finishes with the line", () => {
  const plan = planFromScript();
  assert.equal(plan.walked(0, 0.5), 0);
  assert.equal(plan.walked(0, 3), 1);
  assert.ok(Math.abs(plan.walked(0, 1.175) - 1 / 6) < 1e-9); // one word of three, half sung
});

test("seeded draws repeat and stay in 0..1", () => {
  const seed = createSeed("map|42|1.0|9.0|la");
  const again = createSeed("map|42|1.0|9.0|la");
  assert.equal(seed.value, again.value);
  for (let salt = 0; salt < 50; salt++) {
    const unit = seed.unit(salt);
    assert.ok(unit >= 0 && unit < 1, `salt ${salt} draw ${unit}`);
    assert.equal(unit, again.unit(salt));
  }
});

test("a walk that leaves the city turns back toward it", () => {
  const plan = planFromScript();
  const lost = createRoad([{ x: -9000, y: 0 }, { x: -9100, y: 0 }], []);
  assert.ok(lost);
  const wayBack = createLegPlan({ leg: 1, seed: plan.seed, span: 200, previous: lost, nudge: 0 });
  assert.equal(wayBack.outside, true);
  assert.ok(wayBack.destination(0).x > -9100);
});

test("a corner becomes one named right turn", () => {
  const corner = createRoad(
    [{ x: 0, y: 0 }, { x: 0, y: 60 }, { x: 0, y: 60 }, { x: 0, y: 100 }, { x: 80, y: 100 }],
    [{ at: { x: 0, y: 0 }, street: "Oak St" }, { at: { x: 0, y: 100 }, street: "Fell St" }],
  );
  assert.ok(corner);
  assert.equal(corner.bends.length, 1);
  assert.ok(Math.abs(corner.bends[0].at - 100) < 1e-9);
  assert.ok(Math.abs(corner.bends[0].angle - 90) < 1e-9);
  assert.equal(corner.bends[0].street, "Fell St");
  assert.equal(corner.street, "Oak St");
  assert.ok(Math.abs(corner.metres - 180) < 1e-9);
  assert.ok(Math.abs(corner.pointAt(0.5).y - 90) < 1e-9);
  assert.equal(corner.stretch(0.5, 1).length, 3);
});

test("the puck walks through breaths and holds its place during a long rest", () => {
  const plan = createPlan([[
    { text: "one", start_ms: 1000, end_ms: 1200 },
    { text: "two", start_ms: 1400, end_ms: 1600 },
    { text: "three", start_ms: 2700, end_ms: 3000 },
  ]]);
  assert.ok(plan.walked(0, 1.35) > plan.walked(0, 1.25));
  assert.equal(plan.walked(0, 1.8), plan.walked(0, 2.5));
  assert.ok(plan.walked(0, 2.8) > plan.walked(0, 2.5));
});

test("very short lyrics finish the walk continuously at the end of the line", () => {
  const plan = createPlan([words(0, 1000, ["one", "two", "three"], 35, 30)]);
  const end = plan.lines[0].end;
  assert.ok(plan.walked(0, end - 0.001) > 0.98);
  assert.equal(plan.walked(0, end), 1);
});

test("smoothstep is the source's clamped ease", () => {
  assert.equal(smoothstep(-2), 0);
  assert.equal(smoothstep(2), 1);
  assert.equal(smoothstep(0.5), 0.5);
});

// --- the camera -----------------------------------------------------------------

test("the camera places the point it looks at on Metrics.focus", () => {
  const layout = createLayout({ width: 1600, height: 900, band: 900 * 0.56, fillsDisplay: false, tilted: true, scale: 0.69 });
  const camera = createCamera(layout, { x: 0, y: 0 }, 0);
  const spot = project(camera, { x: 0, y: 0 });
  assert.ok(spot);
  assert.ok(Math.abs(spot.x - camera.focus.x) < 1e-6);
  assert.ok(Math.abs(spot.y - camera.focus.y) < 1e-6);
  const ground = unproject(camera, camera.focus.x, camera.focus.y);
  assert.ok(Math.abs(ground.x) < 1e-6);
  assert.ok(Math.abs(ground.y) < 1e-6);
});

test("ground at or behind the camera has no place in the picture", () => {
  const layout = createLayout({ width: 1600, height: 900, band: 900 * 0.56, fillsDisplay: false, tilted: true, scale: 0.69 });
  const camera = createCamera(layout, { x: 0, y: 0 }, 0); // facing north, camera south of the point
  assert.ok(project(camera, { x: 0, y: 400 }));
  assert.equal(project(camera, { x: 0, y: -2000 }), null);
});

test("window and whole-display layouts are the source's two boxes", () => {
  const band = 900 * 0.56;
  const window = createLayout({ width: 1600, height: 900, band, fillsDisplay: false, tilted: true, scale: 0.69 });
  const display = createLayout({ width: 1600, height: 900, band, fillsDisplay: true, tilted: true, scale: 0.69 });
  assert.ok(Math.abs(window.size.width - 874 * window.unit) < 1e-9);
  assert.ok(Math.abs(window.size.height - 468 * window.unit) < 1e-9);
  assert.ok(Math.abs(window.margin - 14 * window.unit) < 1e-9);
  assert.deepEqual(display.size, { width: 1600, height: 900 });
  assert.ok(Math.abs(display.margin - 34 * display.unit) < 1e-9);
  assert.ok(window.unit < display.unit); // the footprint shrinks the window, as the source does
});

test("the window sits in the lyric band; the whole display fills the view", () => {
  const viewport = { width: 1600, height: 900, dpr: 2 };
  const window = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  const rect = stageRect(window, viewport);
  assert.ok(Math.abs((rect.y0 + rect.y1) / 2 - 900 * 0.56) < 1e-9);
  assert.ok(Math.abs((rect.x0 + rect.x1) / 2 - 800) < 1e-9);
  const display = stageLayout({ width: 1600, height: 900, fillsDisplay: true, tilted: true, scale: 1 });
  assert.deepEqual(stageRect(display, viewport), { x0: 0, y0: 0, x1: 1600, y1: 900 });
});

// --- the tour -------------------------------------------------------------------

test("a song's tour is the same walk every time, and its legs join up", () => {
  const plan = createPlan([
    words(0, 1000, ["we", "walk", "the", "line"], 500),
    words(1, 4000, ["we", "walk", "it", "again"], 500),
    words(2, 7000, ["oh", "oh", "oh"], 500),
    words(3, 10000, ["further", "on", "we", "go", "now"], 500),
  ]);
  assert.ok(plan);
  const one = createTour(plan);
  const other = createTour(plan);
  one.ensure(0);
  other.ensure(0);
  assert.ok(one.roads[0], "the first leg has a road");
  const built = one.roads.filter(Boolean).length;
  assert.ok(built >= 4, `built ${built} roads`);
  for (let leg = 0; leg < 4; leg++) {
    const road = one.roads[leg];
    const same = other.roads[leg];
    assert.ok(road && same);
    assert.ok(Math.abs(road.metres - same.metres) < 1e-9, `leg ${leg} is deterministic`);
    const last = road.points[road.points.length - 1];
    const nextFirst = one.roads[leg + 1]?.points[0];
    if (nextFirst) {
      assert.ok(Math.hypot(nextFirst.x - last.x, nextFirst.y - last.y) < 1e-6, `leg ${leg + 1} starts where ${leg} ends`);
    }
  }
  // One heading for the whole song, as MapTour takes it.
  assert.equal(one.heading, other.heading);
  assert.ok(one.heading >= 0 && one.heading < 360);
});

test("roads follow the drawn streets, and never hop through a block", () => {
  const plan = planFromScript();
  const tour = createTour(plan);
  tour.ensure(0);
  const road = tour.roads[0];
  assert.ok(road);
  assert.ok(road.metres > 0);
  // Grid streets and Market are the only valid directions, including both ends.
  const streets = [48, -42, 138, -132, 46, -134];
  const follows = (bearing) => streets.some((grid) => Math.abs(((bearing - grid + 540) % 360) - 180) < 0.5);
  for (let index = 1; index < road.points.length; index++) {
    const a = road.points[index - 1];
    const b = road.points[index];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1) continue;
    const bearing = (Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI;
    assert.ok(follows(bearing), "segment " + index + " follows a street");
  }
  assert.deepEqual(road.points.at(-1), tour.roads[1].points[0], "the next leg starts at the same crossing");
});

test("off-street waypoints use the nearest crossings without drawing diagonal connectors", () => {
  const from = { x: 5, y: 7 };
  const to = { x: 210, y: 85 };
  const route = routeBetween(from, to);
  assert.ok(route);
  assert.notDeepEqual(route.points[0], from);
  assert.notDeepEqual(route.points.at(-1), to);
  assert.deepEqual(route.signposts[0].at, route.points[0]);
});

test("a seek far into the song begins a fresh walk where it lands", () => {
  const plan = createPlan(Array.from({ length: 30 }, (_, index) => words(index, 1000 + index * 2000, ["a", "b", "c"])));
  assert.ok(plan);
  const tour = createTour(plan);
  tour.ensure(0, 1);
  assert.equal(tour.built(), 1, "only the first leg was asked for");
  tour.ensure(24, 1);
  assert.equal(tour.anchorLeg(24), 24, "no road is near, so this leg starts a walk");
  assert.ok(tour.roads[24], "the leg being sung has a road");
  assert.equal(tour.anchorLeg(25), 24, "the next leg continues from it");
});

test("the tour keeps the source's road budget and look-ahead", () => {
  assert.equal(TOUR_RULES.legsAhead, 5);
  assert.equal(TOUR_RULES.legsBack, 3);
  assert.equal(TOUR_RULES.attempts, 3);
  const plan = createPlan(Array.from({ length: 12 }, (_, index) => words(index, 1000 + index * 2000, ["a", "b"])));
  const tour = createTour(plan);
  tour.ensure(0);
  assert.equal(tour.built(), TOUR_RULES.legsAhead + 1);
});

// --- the scene ------------------------------------------------------------------

function sceneAt(position, extra = {}) {
  const plan = createPlan([
    words(0, 1000, ["Wake", "me", "when", "the", "trains", "begin"], 900),
    words(1, 9000, ["to", "sing"], 900),
  ]);
  assert.ok(plan);
  const tour = createTour(plan);
  tour.ensure(plan.legAt(position));
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  return buildScene({
    plan,
    roads: tour.roads,
    position,
    nowMs: Date.UTC(2026, 0, 1, 19, 0, 0),
    metric: true,
    layout,
    heading: tour.heading,
    textScale: 1,
    reduceMotion: false,
    measure,
    ...extra,
  });
}

test("the banner shows each word as it is sung, at its place in the line", () => {
  const before = sceneAt(0.5);
  assert.equal(before.banner.words.length, 0, "nothing is sung before the line starts");
  assert.ok(before.banner.card.w > 0 && before.banner.card.h > 0);
  const early = sceneAt(1.2);
  assert.equal(early.banner.words.length, 1);
  const later = sceneAt(4.4);
  assert.equal(later.banner.words.length, 4);
  // A word keeps its place as the rest of the line arrives.
  assert.equal(early.banner.words[0].x, later.banner.words[0].x);
  assert.equal(early.banner.words[0].y, later.banner.words[0].y);
  assert.equal(early.banner.words[0].alpha, 1);
});

test("a leg named after its lyric reads that street in the banner and on the map", () => {
  const plan = createPlan([
    words(0, 1000, ["Walking", "by", "the", "old", "canal"], 900),
    words(1, 9000, ["Dancing", "in", "the", "kitchen", "light"], 900),
    words(2, 17000, ["Counting", "the", "dark", "hours"], 900),
  ]);
  assert.equal(plan.streets.length, 3);
  const name = plan.streets[0];
  assert.match(name, /^Old Canal|^Canal/);
  assert.equal(plan.streets[1], null, "never two in a row");
  const tour = createTour(plan);
  tour.ensure(0);
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  const scene = buildScene({
    plan, roads: tour.roads, position: 3, nowMs: 0, metric: true, layout, heading: tour.heading,
    textScale: 1, reduceMotion: false, measure,
  });
  assert.equal(scene.banner.detail.street, name);
  assert.ok(Array.isArray(scene.streetLabels));
});

test("a tilted map draws the route on both sides of the puck", () => {
  const scene = sceneAt(4.4);
  assert.ok(scene.puck, "the puck is visible");
  assert.ok(scene.route.trail.length, "draw the route already walked");
  assert.ok(scene.route.ahead.length, "draw the upcoming route");
  const nearPuck = ({ x, y }) => Math.hypot(x - scene.puck.x, y - scene.puck.y) < 1e-6;
  assert.ok(scene.route.trail.some((run) => nearPuck(run.at(-1))));
  assert.ok(scene.route.ahead.some((run) => nearPuck(run[0])));
});

test("the puck is on the leg being sung and the camera eases after it", () => {
  const scene = sceneAt(3.0);
  assert.ok(scene.dot, "a dot to draw");
  assert.ok(scene.puck, "a puck on the map");
  assert.ok(scene.camera, "a camera to draw the ground with");
  assert.equal(scene.leg, 0);
  assert.ok(scene.walked > 0 && scene.walked < 1);
  assert.ok(scene.nodes.length >= 1 && scene.nodes.length <= 3);
  const next = sceneAt(6.0);
  assert.ok(next.dot);
  assert.ok(Math.hypot(next.dot.x - scene.dot.x, next.dot.y - scene.dot.y) > 1, "the walk moves");
});

test("the map says what is next: arrow, street and the rest of the walk", () => {
  const scene = sceneAt(3.0);
  const kinds = ["up", "up-left", "up-right", "turn-left", "turn-right", "uturn-left", "uturn-right"];
  assert.ok(kinds.includes(scene.banner.arrow.kind));
  assert.ok(scene.banner.detail.distance >= 0);
  assert.ok(typeof scene.banner.detail.street === "string" && scene.banner.detail.street.length > 0);
  assert.equal(scene.arrival.columns.length, 3);
  assert.match(scene.arrival.columns[0].value, /^\d{1,2}:\d{2}$/);
  assert.equal(scene.arrival.columns[1].caption, "min");
  assert.equal(scene.arrival.columns[2].caption, "km");
});

test("the map fades out five seconds after the last word", () => {
  // The last word of the script ends at 10.25 s, so the fade runs 15.25 -> 17.75 s.
  assert.ok(sceneAt(10.5).presence > 0.99);
  const fading = sceneAt(16);
  assert.ok(fading.presence > 0 && fading.presence < 0.99);
  assert.equal(sceneAt(18.5).presence, 0);
});

test("words, turn arrows and distances follow the source's rules", () => {
  assert.equal(symbolFor(0), "up");
  assert.equal(symbolFor(-45), "up-left");
  assert.equal(symbolFor(90), "turn-right");
  assert.equal(symbolFor(-160), "uturn-left");
  assert.deepEqual(placeWords([10, 10, 10], 2, 25), [{ row: 0, x: 0 }, { row: 0, x: 12 }, { row: 1, x: 0 }]);
  assert.equal(formatDistance(30, true), "30 m");
  assert.equal(formatDistance(1240, true), "1.2 km");
  assert.equal(formatDistance(30, false), "100 ft");
  assert.equal(formatDistance(1609.344, false), "1.0 mi");
  assert.ok(BANNER.width === 322 && ETA.width === 250 && ETA.height === 56);
});

// --- the frame ------------------------------------------------------------------

// A canvas stand-in with the calls the painting makes, so a whole frame runs headless.
function fakeCanvas() {
  const log = [];
  const gradient = { addColorStop: (at, colour) => log.push(["stop", at, colour]) };
  const methods = [
    "setTransform", "clearRect", "save", "restore", "beginPath", "closePath", "rect", "clip", "fill",
    "fillRect", "stroke", "moveTo", "lineTo", "arc", "arcTo", "ellipse", "translate", "scale", "rotate",
    "fillText", "strokeText", "quadraticCurveTo",
  ];
  const ctx = {
    log,
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (text) => ({ width: String(text).length * 12 }),
  };
  for (const name of methods) ctx[name] = (...args) => { log.push([name, ...args]); };
  return ctx;
}

test("a whole-display frame paints the map, masks it and leaves the chrome readable", () => {
  const ctx = fakeCanvas();
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: true, tilted: true, scale: 1 });
  const painted = paintStage(ctx, { scene: sceneAt(4.4), layout, viewport: { width: 1600, height: 900, dpr: 2 } });
  assert.equal(painted, true);
  assert.ok(ctx.log.some(([name]) => name === "clearRect"));
  // Metrics.keepsClear's six stops, through the destination-in mask (the pin's gloss gradient is
  // white, so the mask's black stops can be told apart).
  const mask = ctx.log.filter(([name, , colour]) => name === "stop" && String(colour).startsWith("rgba(0,0,0,"));
  assert.equal(mask.length, 6);
  assert.equal(mask[0][2], "rgba(0,0,0,0.14)");
});

test("a windowed frame draws a rounded card with a hairline", () => {
  const ctx = fakeCanvas();
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  const painted = paintStage(ctx, { scene: sceneAt(4.4), layout, viewport: { width: 1600, height: 900, dpr: 2 } });
  assert.equal(painted, true);
  assert.ok(ctx.log.some(([name]) => name === "stroke"));
  assert.ok(ctx.log.filter(([name]) => name === "clip").length >= 2, "the map and the chrome are clipped to the window");
});

test("a frame with no presence draws nothing and says so", () => {
  const ctx = fakeCanvas();
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  const painted = paintStage(ctx, { scene: sceneAt(30), layout, viewport: { width: 1600, height: 900, dpr: 1 } });
  assert.equal(painted, false);
  assert.equal(ctx.log.filter(([name]) => name === "fill").length, 0);
});

// --- the street names -----------------------------------------------------------

// A canvas stand-in that follows the transform, so a name it paints can be turned back into the
// ground position it was printed for.
function labelCanvas() {
  const labels = [];
  const stack = [];
  const identity = () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  let transform = identity();
  const ctx = {
    labels,
    save() { stack.push({ ...transform }); },
    restore() { transform = stack.pop() ?? identity(); },
    translate(x, y) {
      transform.e += transform.a * x + transform.c * y;
      transform.f += transform.b * x + transform.d * y;
    },
    rotate(angle) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const { a, b, c, d } = transform;
      transform.a = a * cos + c * sin;
      transform.c = c * cos - a * sin;
      transform.b = b * cos + d * sin;
      transform.d = d * cos - b * sin;
    },
    fillText(text) { labels.push({ text: String(text), x: transform.e, y: transform.f }); },
    strokeText() {},
  };
  for (const name of ["beginPath", "closePath", "rect", "clip", "fill", "fillRect", "stroke", "moveTo", "lineTo", "arc"]) {
    ctx[name] = () => {};
  }
  return ctx;
}

// The names one frame prints, with the ground point the ray through each one meets.
function labelsByText(layout, point, heading, rect) {
  const camera = createCamera(layout, point, heading);
  const ctx = labelCanvas();
  paintCity(ctx, camera, rect, layout.unit);
  const byText = new Map();
  for (const label of ctx.labels) {
    const ground = unproject(camera, label.x, label.y);
    const places = byText.get(label.text) ?? [];
    places.push(ground);
    byText.set(label.text, places);
  }
  return byText;
}

test("street names hold their ground as the camera walks on", () => {
  // A name belongs to a point on its street, not to a place in the frame: walking the camera on
  // must move the street under the frame and leave every shared name where it was.
  const layout = createLayout({ width: 1600, height: 900, band: 900 * 0.56, fillsDisplay: false, tilted: true, scale: 0.69 });
  const rect = { x0: 0, y0: 0, x1: layout.size.width, y1: layout.size.height };
  const here = labelsByText(layout, { x: 0, y: 0 }, 0, rect);
  const walked = labelsByText(layout, { x: 220, y: -90 }, 8, rect);
  let shared = 0;
  for (const [text, places] of here) {
    const again = walked.get(text) ?? [];
    for (const place of places) {
      const same = again.find((p) => Math.hypot(p.x - place.x, p.y - place.y) <= 1);
      if (!same) continue;
      shared++;
      const slide = Math.hypot(same.x - place.x, same.y - place.y);
      assert.ok(slide < 1e-3, `${text} slid ${slide.toFixed(3)} m along its street`);
    }
  }
  assert.ok(shared >= 8, `only ${shared} names stood still between the two frames`);
});

// --- the city's paint order -----------------------------------------------------

// A canvas stand-in that records the polygons paintCity fills, in the order it fills them. A roof
// ends in a stroke and a park is followed by its trees, which are arcs: enough to put the shapes
// back into buildings.
function shapeCanvas() {
  const shapes = [];
  let path = null;
  const ctx = {
    shapes,
    beginPath() { path = []; },
    moveTo(x, y) { path = [{ x, y }]; },
    lineTo(x, y) { if (path) path.push({ x, y }); },
    closePath() {},
    rect() {},
    arc() {
      const last = shapes[shapes.length - 1];
      if (last) last.park = true;
    },
    fill() {
      if (path && path.length >= 3) shapes.push({ points: path, stroked: false, park: false });
      path = null;
    },
    stroke() {
      const last = shapes[shapes.length - 1];
      if (last) last.stroked = true;
    },
    fillRect() {}, save() {}, restore() {}, translate() {}, rotate() {}, clip() {},
    fillText() {}, strokeText() {},
  };
  return ctx;
}

// The grid the city is laid out on, from the bearings city.js exports.
const GRID_U = { x: Math.sin((GRID.rowBearing * Math.PI) / 180), y: Math.cos((GRID.rowBearing * Math.PI) / 180) };
const GRID_V = { x: -Math.cos((GRID.rowBearing * Math.PI) / 180), y: Math.sin((GRID.rowBearing * Math.PI) / 180) };
const groundAt = (gv, gu) => ({ x: gv * GRID_V.x + gu * GRID_U.x, y: gv * GRID_V.y + gu * GRID_U.y });
const cellOf = (point) => ({
  r: Math.floor((point.x * GRID_V.x + point.y * GRID_V.y) / GRID.rowSpacing),
  c: Math.floor((point.x * GRID_U.x + point.y * GRID_U.y) / GRID.colSpacing),
});
const cellCentre = (cell) => groundAt((cell.r + 0.5) * GRID.rowSpacing, (cell.c + 0.5) * GRID.colSpacing);

// A building's walls are filled from its four footprint corners; the middle of the two furthest
// apart (a diagonal) is the lot's own centre, whichever pair of walls the camera can see.
function footprintCentre(points) {
  const spots = points.filter((point, index) => points.findIndex((other) => other.x === point.x && other.y === point.y) === index);
  let middle = null;
  let furthest = 0;
  for (let i = 0; i < spots.length; i++) {
    for (let j = i + 1; j < spots.length; j++) {
      const apart = Math.hypot(spots[i].x - spots[j].x, spots[i].y - spots[j].y);
      if (apart > furthest) {
        furthest = apart;
        middle = { x: (spots[i].x + spots[j].x) / 2, y: (spots[i].y + spots[j].y) / 2 };
      }
    }
  }
  return middle;
}

// One painted frame, as its buildings in paint order: the walls it filled and the roof that ended it.
function paintedBuildings(layout, point, heading) {
  const camera = createCamera(layout, point, heading);
  const rect = { x0: 0, y0: 0, x1: layout.size.width, y1: layout.size.height };
  const ctx = shapeCanvas();
  paintCity(ctx, camera, rect, layout.unit);
  const buildings = [];
  let walls = [];
  for (const shape of ctx.shapes) {
    if (shape.park) { walls = []; continue; }
    if (!shape.stroked) { walls.push(shape); continue; }
    const bases = [];
    for (const wall of walls) for (const spot of wall.points.slice(0, 2)) bases.push(unproject(camera, spot.x, spot.y));
    buildings.push({ walls, bases });
    walls = [];
  }
  return { camera, buildings };
}

test("the city is painted far to near in the camera's depth", () => {
  // The painter's order is the camera's own depth, not the ground distance from the point the camera
  // looks at: that distance is the same either side of the point, so a block in front of it would be
  // painted before one behind it and lose its roof to the other's walls.
  const layout = createLayout({ width: 1600, height: 900, band: 900 * 0.56, fillsDisplay: false, tilted: true, scale: 0.69 });
  for (const heading of [48, 108, 138, 228]) {
    const { camera, buildings } = paintedBuildings(layout, { x: 0, y: 0 }, heading);
    assert.ok(buildings.length > 30, `heading ${heading}: only ${buildings.length} buildings painted`);
    let last = null;
    for (const building of buildings) {
      const cell = cellOf(building.bases[0]);
      if (last && last.r === cell.r && last.c === cell.c) continue;
      const depth = project(camera, cellCentre(cell)).depth;
      assert.ok(
        !last || depth <= last.depth + 1e-6,
        `heading ${heading}: block ${cell.r}:${cell.c} was painted after a farther one`,
      );
      last = { ...cell, depth };
    }
  }
});

test("a block's lots are painted from its far end back", () => {
  // The lots of one block share its row, so their depth runs one way along it: painted near end
  // first, a lot's roof lands under the wall or roof of the lot behind it.
  const layout = createLayout({ width: 1600, height: 900, band: 900 * 0.56, fillsDisplay: false, tilted: true, scale: 0.69 });
  for (const heading of [48, 108, 228]) {
    const { camera, buildings } = paintedBuildings(layout, { x: 0, y: 0 }, heading);
    const blocks = new Map();
    for (const building of buildings) {
      if (building.bases.length !== 4) continue; // a pair of visible walls gives all four corners
      const centre = footprintCentre(building.bases);
      if (!centre) continue;
      const cell = cellOf(centre);
      const key = `${cell.r}:${cell.c}`;
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push(project(camera, centre).depth);
    }
    let checked = 0;
    for (const [key, depths] of blocks) {
      if (depths.length < 2) continue;
      checked++;
      for (let index = 1; index < depths.length; index++) {
        assert.ok(
          depths[index] <= depths[index - 1] + 1e-6,
          `heading ${heading}: block ${key} painted a farther lot after a nearer one`,
        );
      }
    }
    assert.ok(checked >= 8, `heading ${heading}: only ${checked} blocks had more than one lot`);
  }
});

// --- the options ----------------------------------------------------------------

test("the view's switches are Stanza's defaults, and a URL may override each", () => {
  assert.deepEqual(readOptions(undefined, ""), { fillsDisplay: false, tilted: true, units: null });
  assert.equal(readOptions({ map_fills_display: true, map_tilted: false }, "").fillsDisplay, true);
  assert.equal(readOptions({ map_fills_display: true }, "?fills=0").fillsDisplay, false);
  assert.equal(readOptions(undefined, "?fills=1").fillsDisplay, true);
  assert.equal(readOptions(undefined, "?3d=0").tilted, false);
  assert.equal(readOptions(undefined, "?units=imperial").units, "imperial");
  assert.equal(readOptions(undefined, "?units=metres").units, null, "an unknown unit system is ignored");
  assert.equal(readOptions(undefined, "?fills=maybe").fillsDisplay, false);
});

test("the arrival card counts in the app's own distance system", () => {
  assert.equal(localeIsMetric("en-US"), false);
  assert.equal(localeIsMetric("en-LR"), false);
  assert.equal(localeIsMetric("en-GB"), true);
  assert.equal(localeIsMetric("de-DE"), true);
  assert.equal(distanceIsMetric({ units: "imperial" }, "de-DE"), false);
  assert.equal(distanceIsMetric({ units: "metric" }, "en-US"), true);
  assert.equal(distanceIsMetric({ units: null }, "de-DE"), true);
});

test("the city is Stanza's, with the box its walk turns back toward", () => {
  assert.equal(CITY.name, "San Francisco");
  assert.deepEqual(CITY.centre, { latitude: 37.7749, longitude: -122.4194 });
  assert.equal(CITY.starts.length, 10);
  assert.ok(CITY.box.minX < 0 && CITY.box.maxX > 0);
});

// --- the cover's colours --------------------------------------------------------------------
// Made-up covers: a pink and blue and gold one, and a grey one.

const COVER = { color: "#e0457b", palette: ["#e0457b", "#3b6fd9", "#f5b942"] };
const GREY_COVER = { color: "#9a9a9a", palette: ["#9a9a9a", "#8a8a8a", "#aaaaaa"] };

const rgbOfCss = (text) => parseColor(text).rgb;
const hsvOfCss = (text) => rgbToHsv(rgbOfCss(text));
const hueGap = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

// The tokens the map reads, from the real tokens.css (custom properties, one level of var()).
function tokensFromCss() {
  const css = readFileSync(new URL("../web/shared/tokens.css", import.meta.url), "utf8");
  const found = new Map();
  for (const [, name, value] of css.matchAll(/(--ag-[\w-]+)\s*:\s*([^;]+);/g)) found.set(name, value.trim());
  return (name) => {
    const value = found.get(name) ?? "";
    const ref = /^var\((--[\w-]+)\)$/.exec(value);
    return ref ? found.get(ref[1]) ?? "" : value;
  };
}

test("the tokens the map reads exist, and its fallback repeats them", () => {
  const get = tokensFromCss();
  for (const [piece, name] of Object.entries(THEME_TOKENS)) assert.ok(get(name), `${piece}: ${name} is not in tokens.css`);
  assert.deepEqual(readTheme(get), readTheme(), "a canvas that cannot read the tokens gets the same values");
  for (const piece of Object.keys(THEME_TOKENS)) assert.ok(piece in THEME_FALLBACK);
  assert.equal(readTheme(get).radii.banner, 22);
  assert.equal(readTheme(get).radii.arrival, 18);
  assert.deepEqual(parseColor("rgba(255, 255, 255, 0.12)"), { rgb: [255, 255, 255], a: 0.12 });
  assert.deepEqual(parseColor("#16100c"), { rgb: [22, 16, 12], a: 1 });
  assert.equal(parseColor("var(--nothing)"), null);
});

test("a cover's palette gives a dark, quiet city and an accent-coloured route", () => {
  const look = makeLook(COVER, {});
  const ground = hsvOfCss(look.css.ground);
  assert.ok(ground[2] <= 0.2, `ground is dark (V ${ground[2].toFixed(2)})`);
  assert.ok(ground[1] <= 0.31, `ground is not saturated (S ${ground[1].toFixed(2)})`);
  assert.ok(hueGap(ground[0], rgbToHsv(hexToRgb("#3b6fd9"))[0]) < 6, "the ground has the cover's hue");
  for (const roof of [...look.c.roofs, ...look.c.tints, ...look.c.warm, look.c.park, look.c.tree]) {
    const [, s, v] = rgbToHsv(roof);
    assert.ok(v <= 0.42 && s <= 0.4, `a roof stays dark and quiet (S ${s.toFixed(2)} V ${v.toFixed(2)})`);
  }
  // the route is the album accent, lifted to be seen on the dark ground
  const route = hsvOfCss(look.css.accent);
  assert.ok(hueGap(route[0], rgbToHsv(hexToRgb("#e0457b"))[0]) < 2);
  assert.ok(route[2] >= 0.62 && route[1] > 0.5, "the route is bright and colourful");
  assert.ok(route[2] > ground[2] * 3, "the route stands out of the ground");
  // none of MapKit's or Apple's colours are left
  const all = JSON.stringify(look);
  for (const apple of ["10,133,255", "255,69,58", "33,43,61", "0,69,184"]) assert.ok(!all.includes(apple));
});

test("a different cover gives a different city", () => {
  const pink = makeLook(COVER, {});
  const green = makeLook({ color: "#3dcf7a", palette: ["#3dcf7a", "#1f8f9b", "#d6e34a"] }, {});
  assert.notEqual(pink.css.ground, green.css.ground);
  assert.notEqual(pink.css.accent, green.css.accent);
  assert.notEqual(pink.key, green.key);
});

test("a fixed accent_color changes the route and not the city", () => {
  const album = makeLook(COVER, { accent_color: "album" });
  const fixed = makeLook(COVER, { accent_color: "#3dcf7a" });
  assert.equal(album.css.ground, fixed.css.ground);
  assert.deepEqual(album.c.roofs, fixed.c.roofs);
  assert.notEqual(album.css.accent, fixed.css.accent);
  assert.ok(hueGap(hsvOfCss(fixed.css.accent)[0], rgbToHsv(hexToRgb("#3dcf7a"))[0]) < 2);
  assert.equal(album.css.accent, makeLook(COVER, undefined).css.accent);
});

test("a cover with one colour still makes a whole look", () => {
  assert.equal(coverColours({ color: "#e0457b" }).length, 3);
  assert.equal(coverColours({ palette: ["#e0457b", "#3b6fd9"] }).length, 3);
  assert.equal(coverColours({ palette: ["nope"], color: "red" }), null);
  const look = makeLook({ color: "#e0457b" }, {});
  assert.ok(hsvOfCss(look.css.ground)[2] <= 0.2);
});

test("with no art the map is neutral, dark and finite, with Afterglow's own gold route", () => {
  for (const track of [null, undefined, {}, { palette: [], color: "" }]) {
    const look = makeLook(track, {});
    const ground = hsvOfCss(look.css.ground);
    assert.ok(ground[2] <= 0.2 && ground[1] < 0.1, "a dark, nearly grey ground");
    assert.equal(look.key, NEUTRAL_LOOK.key);
    for (const value of look.c.roofs.flat()) assert.ok(Number.isFinite(value));
    const gold = hsvOfCss(look.css.accent);
    assert.ok(hueGap(gold[0], rgbToHsv(hexToRgb("#ffb23a"))[0]) < 2, "the route is the shared gold");
  }
  // a fixed accent still applies when nothing is playing
  assert.notEqual(makeLook(null, { accent_color: "#3dcf7a" }).css.accent, NEUTRAL_LOOK.css.accent);
});

test("a grey cover stays grey instead of being coloured in", () => {
  const ground = hsvOfCss(makeLook(GREY_COVER, {}).css.ground);
  assert.ok(ground[1] < 0.05);
});

test("a new song fades from the old look to the new one, once", () => {
  const a = makeLook(COVER, {});
  const b = makeLook({ color: "#3dcf7a", palette: ["#3dcf7a", "#1f8f9b", "#d6e34a"] }, {});
  assert.equal(blendLooks(a, b, 0), a);
  assert.equal(blendLooks(a, b, 1), b);
  const half = blendLooks(a, b, 0.5);
  for (let i = 0; i < 3; i++) {
    const lo = Math.min(a.c.ground[i], b.c.ground[i]);
    const hi = Math.max(a.c.ground[i], b.c.ground[i]);
    assert.ok(half.c.ground[i] >= lo - 1e-9 && half.c.ground[i] <= hi + 1e-9);
  }
  const tracker = createLookTracker(a, { fadeMs: 1000 });
  assert.equal(tracker.at(0), a);
  tracker.set(b, 100);
  const early = tracker.at(200);
  assert.notEqual(early, a);
  assert.notEqual(early, b);
  assert.equal(tracker.at(1100), b);
  assert.equal(tracker.at(1200), b, "a settled look is the same object every frame");
  tracker.set(b, 1300);
  assert.equal(tracker.at(1400), b, "the same look again does not start another fade");
  tracker.set(a, 2000, true);
  assert.equal(tracker.at(2001), a, "reduced motion changes at once");
});

// A canvas that remembers every colour it was given, for what a whole frame painted.
function colourCanvas() {
  const ctx = fakeCanvas();
  ctx.colours = [];
  ctx.strokes = [];
  ctx.fonts = [];
  for (const name of ["fillStyle", "strokeStyle", "shadowColor"]) {
    let value = "";
    Object.defineProperty(ctx, name, {
      get: () => value,
      set: (v) => { value = v; ctx.colours.push(String(v)); if (name === "strokeStyle") ctx.strokes.push(String(v)); },
    });
  }
  let face = "";
  Object.defineProperty(ctx, "font", { get: () => face, set: (v) => { face = v; ctx.fonts.push(v); } });
  return ctx;
}

test("a frame is painted in the cover's colours, with none of Apple's", () => {
  const look = makeLook(COVER, {});
  const layout = stageLayout({ width: 1600, height: 900, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
  const ctx = colourCanvas();
  const scene = { ...sceneAt(4.4), look };
  assert.ok(paintStage(ctx, { scene, layout, viewport: { width: 1600, height: 900, dpr: 1 } }));
  assert.ok(ctx.colours.includes(look.css.ground), "the ground is the cover's");
  assert.ok(ctx.strokes.includes(look.css.accent), "the route is the accent");
  assert.ok(ctx.strokes.includes(look.css.casing));
  assert.ok(ctx.colours.includes(look.css.card), "the cards are the look's glass");
  const used = ctx.colours.join(" ");
  for (const apple of ["#0a85ff", "#0045b8", "#ff453a", "#212b3d", "rgba(10,133,255", "rgba(28,28,30", "rgb(10,133,255)"]) {
    assert.ok(!used.includes(apple), `${apple} is Apple's`);
  }
  // the lyric is the shared text colour and the caption the shared muted one
  assert.ok(ctx.colours.includes(look.theme.text.css));
  assert.ok(ctx.colours.includes(look.theme.caption.css));
});

test("the route, puck and pins follow the accent and nothing else", () => {
  const scene = sceneAt(4.4);
  for (const accent of ["#e0457b", "#3dcf7a"]) {
    const look = makeLook(COVER, { accent_color: accent });
    const ctx = colourCanvas();
    drawWalk(ctx, { ...scene, look });
    assert.ok(ctx.strokes.includes(look.css.accent));
    assert.ok(ctx.colours.includes(look.css.accent), "the puck and the pin are filled with it");
  }
});

test("the cards use the shared radii, and the lyric font follows lyrics_font", () => {
  const radii = readTheme(tokensFromCss()).radii;
  const flat = sceneAt(4.4, { radii });
  assert.equal(flat.banner.corner, radii.banner * flat.layout.unit);
  assert.equal(flat.arrival.corner, radii.arrival * flat.layout.unit);
  const before = sceneAt(4.4);
  assert.equal(before.banner.corner, BANNER.corner * before.layout.unit, "the default is the source's 22");

  setTypeface("view", '"Test Family", sans-serif');
  assert.equal(font(700, 27), '700 27px "Test Family", sans-serif');
  setTypeface("serif", '"Test Family", sans-serif');
  assert.match(font(700, 27), /Afterglow Serif/);
  assert.match(uiFont(600, 10), /^600 10px "Test Family"/, "street names keep the player family");
  setTypeface("thin", '"Test Family", sans-serif');
  assert.match(font(700, 27), /^300 27px/);

  const ctx = colourCanvas();
  drawChrome(ctx, { ...sceneAt(4.4), look: NEUTRAL_LOOK });
  assert.ok(ctx.fonts.some((f) => f.startsWith("300 ") && f.includes("Afterglow Clean")));
  setTypeface("view", undefined);
});
