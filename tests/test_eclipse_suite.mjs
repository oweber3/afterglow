import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSuite, flowOn, eclipsePlacement } from "../web/views/eclipse/suite.js";

function screen(id, role, x, y, w = 2560, h = 1440, tv = false) {
  return { id, role, x, y, w, h, tv };
}

// The mock-up's four arrangements in desktop DIPs. Side-by-side desktop
// edges meet even where the mock-up shows the physical bezels and gaps.
const desk = [
  screen("left", "space", -2560, 0),
  screen("centre", "lyrics", 0, 0),
  screen("vertical", "cover", 2560, -240, 1080, 1920),
];
const two = [screen("main", "lyrics", 0, 0), screen("second", "cover", 2560, 0)];
const tv = [
  screen("monitor", "cover", 0, 1500),
  screen("tv", "lyrics", 3400, 0, 3840, 2160, true),
];
const one = [screen("screen", "lyrics", 0, 0)];
const raw = (screens, me = screens[0]?.id, v = 1) => JSON.stringify({ v, me, screens });
const read = (value) => parseSuite(value, 1080, 1920);

test("each window receives its own rectangle and role, including negative coordinates", () => {
  for (const screens of [desk, two, tv, one]) {
    for (const sc of screens) {
      const suite = read(raw(screens, sc.id));
      assert.deepEqual(suite.screens, screens);
      assert.equal(suite.screen, suite.screens[screens.indexOf(sc)]);
      assert.deepEqual(suite.screen, sc);
    }
  }
});

test("missing or invalid suite data becomes a local lyrics window", () => {
  for (const value of [
    null, "", "%7Bbad%7D", "{", "null", "[]", "{}", raw(desk, "left", 2), raw(desk, "missing"),
    raw([], "empty"), raw([desk[0]]), raw([desk[0], desk[0], desk[1], desk[2]]),
    raw([desk[1], desk[2], { ...desk[0], role: "unknown" }]),
    raw([desk[1], desk[2], { ...desk[0], x: "-2560" }]),
    raw([desk[1], desk[2], { ...desk[0], w: 0 }]),
    raw([desk[1], desk[2], { ...desk[0], tv: "false" }]),
  ]) {
    const suite = read(value);
    assert.equal(suite.screens.length, 1);
    assert.deepEqual(suite.screen, screen(suite.screen.id, "lyrics", 0, 0, 1080, 1920));
  }
});

test("flow follows the option, shared edges, TVs, and the number of screens", () => {
  for (const [screens, auto] of [[desk, true], [two, true], [tv, false], [one, false]]) {
    assert.equal(flowOn(screens, "auto"), auto);
    assert.equal(flowOn(screens), auto);
    assert.equal(flowOn(screens, "off"), false);
    assert.equal(flowOn(screens, "on"), screens.length > 1);
  }
  assert.equal(flowOn([two[0], { ...two[1], tv: true }]), false);
  assert.equal(flowOn([two[0], { ...two[1], x: 2561 }]), false);
  assert.equal(flowOn([two[0], { ...two[1], y: 1440 }]), false, "a corner is not an edge");
  assert.equal(flowOn([two[0], { ...two[1], x: 0, y: 1440 }]), true, "a stacked screen shares an edge");
  assert.equal(flowOn([...desk, screen("island", "space", 7000, 0)]), false);
});

test("flow on puts the disc in the neighboring space screen or inside the lyrics beside the cover", () => {
  assert.deepEqual(eclipsePlacement(desk, "auto"), { x: -307.2, y: 604.8, radius: 316.8 });
  assert.deepEqual(eclipsePlacement(two, "auto"), { x: 2150.4, y: 604.8, radius: 316.8 });
  const rightSpace = [two[0], { ...desk[2], x: -1080 }, { ...desk[0], x: 2560 }];
  assert.deepEqual(eclipsePlacement(rightSpace, "on"), { x: 2867.2, y: 604.8, radius: 316.8 });
  assert.deepEqual(eclipsePlacement([two[0], { ...two[1], x: -2560 }], "on"),
    { x: 409.6, y: 604.8, radius: 316.8 });
});

test("a forced gapped layout uses the nearest facing edge and a stacked layout uses its shared span", () => {
  assert.deepEqual(eclipsePlacement(tv, "on"), { x: 4014.4, y: 907.1999999999999, radius: 475.2 });
  const stacked = [two[0], { ...two[1], x: 400, y: -1440 }];
  assert.deepEqual(eclipsePlacement(stacked, "auto"), { x: 1480, y: 409.6, radius: 316.8 });
});

test("flow off centres the space role, otherwise it places one disc high on the lyrics screen", () => {
  assert.deepEqual(eclipsePlacement(desk, "off"), { x: -1280, y: 720, radius: 316.8 });
  for (const [screens, x, h] of [[two, 1280, 1440], [tv, 5320, 2160], [one, 1280, 1440]]) {
    const expected = { x, y: h * 0.36, radius: h * 0.16 };
    assert.deepEqual(eclipsePlacement(screens, "off"), expected);
    for (const sc of screens) {
      assert.deepEqual(eclipsePlacement(read(raw(screens, sc.id)).screens, "off"), expected);
    }
  }
  assert.deepEqual(eclipsePlacement(one, "on"), eclipsePlacement(one, "off"));
  assert.deepEqual(eclipsePlacement(read(null).screens, "auto"), { x: 540, y: 691.1999999999999, radius: 307.2 });
});
