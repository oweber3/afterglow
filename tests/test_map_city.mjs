// Run: node --test tests/test_map_city.mjs
// The Map view paints its whole city from scratch on every frame of a song - map.js render() ->
// stage.js paintStage -> city.js paintCity - at up to sixty frames a second, so what the painter
// fills, and what it throws away before filling it, is a rule with a cost. This file pins the three
// parts of it a mistake would show on screen:
//
//   * a block the picture cannot show is left out of the frame (offscreen), which is where most of
//     the painting went, while every block the picture does show is still painted - including one
//     whose ground has left the frame but whose roof still leans in over the edge;
//   * a block is worked out once per grid cell (blockAt) and kept, because none of its corners, its
//     park or its lots depend on the camera; warming that cache must never change a picture;
//   * the camera works out its own sines and cosines once (createCamera), and a frame's few thousand
//     projections must come out exactly as they did when each point computed them for itself.
//
// The city is drawn on a stand-in canvas that records the polygons it fills, so the whole painter
// runs in Node without a browser.

import assert from "node:assert/strict";
import test from "node:test";

import { createCamera, createLayout, projectAt } from "../web/views/map/camera.js";
import { paintCity } from "../web/views/map/city.js";
import { FOOTPRINT } from "../web/views/map/stage.js";

const DEG = Math.PI / 180;
// The view's window on the owner's laptop: 1707x1067 at dpr 1, the frame the perf report uses.
const WIDTH = 1707;
const HEIGHT = 1067;

function viewLayout() {
  return createLayout({ width: WIDTH, height: HEIGHT, band: HEIGHT * 0.56, fillsDisplay: false, tilted: true, scale: FOOTPRINT });
}

// Where one still of the window goes, in map points (the whole of it: paintCity clips to this).
function windowRect(layout) {
  return { x0: 0, y0: 0, x1: layout.size.width, y1: layout.size.height };
}

// Three stills of a walk: its start, 300 m and 900 m in, on two headings.
const POSES = [
  { heading: 137, point: { x: 0, y: 0 } },
  { heading: 137, point: { x: 480, y: 620 } },
  { heading: 48, point: { x: -300, y: 200 } },
];

// --- a stand-in canvas that records the polygons the city fills ------------------

// Every fill lands in `shapes` with the points it was built from; a fill stroked straight after it
// is a roof, and anything built with an arc is a tree in a park.
function shapeCanvas() {
  const shapes = [];
  let path = [];
  let arc = false;
  const ctx = {
    shapes,
    beginPath() { path = []; arc = false; },
    moveTo(x, y) { path = [{ x, y }]; },
    lineTo(x, y) { path.push({ x, y }); },
    arc(x, y, radius) { arc = true; path.push({ x: x - radius, y: y - radius }, { x: x + radius, y: y + radius }); },
    fill() {
      if (path.length >= 3) shapes.push({ points: path, arc, roof: false });
      path = [];
    },
    stroke() {
      const last = shapes[shapes.length - 1];
      if (last) last.roof = true;
    },
    measureText: (text) => ({ width: String(text).length * 7 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    rect() {}, clip() {}, fillRect() {}, closePath() {},
    save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    fillText() {}, strokeText() {},
  };
  return ctx;
}

function paintedWith(paint, camera, rect, layout) {
  const ctx = shapeCanvas();
  paint(ctx, camera, rect, layout.unit);
  return ctx.shapes;
}

// The same polygon of the same still has the same points, so its points name it.
const nameOf = (shape) => shape.points.map((p) => `${p.x},${p.y}`).join(";");

function boxOf(points) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

const meets = (box, rect) => !(box.x1 < rect.x0 || box.x0 > rect.x1 || box.y1 < rect.y0 || box.y0 > rect.y1);

// --- the blocks the frame leaves out --------------------------------------------

test("a wider frame shows every polygon the window's does", () => {
  // offscreen() leaves a block out when nothing of it can reach the frame, allowing for the height a
  // roof stands above its corner. A block it wrongly left out would still be painted by a pass with
  // a wider frame, so the window's painting must hold every polygon that wider pass puts over the
  // window - which is also what keeps a roof that leans in over the edge on the map.
  const layout = viewLayout();
  const rect = windowRect(layout);
  const wide = { x0: rect.x0 - 400, y0: rect.y0 - 400, x1: rect.x1 + 400, y1: rect.y1 + 400 };
  for (const pose of POSES) {
    const camera = createCamera(layout, pose.point, pose.heading);
    const shown = paintedWith(paintCity, camera, rect, layout);
    const drawn = new Set(shown.map(nameOf));
    const over = paintedWith(paintCity, camera, wide, layout).filter((shape) => meets(boxOf(shape.points), rect));
    const missing = over.filter((shape) => !drawn.has(nameOf(shape)));
    assert.equal(missing.length, 0,
      `${pose.heading}°, ${JSON.stringify(pose.point)}: ${missing.length} polygons the picture shows are missing`);
    assert.ok(shown.length > 150, `only ${shown.length} polygons painted at ${pose.heading}°`);
  }
});

test("the city fills almost nothing the picture cannot show", () => {
  // The saving itself. Every block the painter keeps is filled twice over, walls then roof, so the
  // blocks kept only because their centre fell inside a generous margin round the frame were nearly
  // half of every frame's fills - all of them thrown away by the canvas. A block whose own box
  // misses the frame may still be filled when a roof of it leans in, hence a quarter, not nothing.
  const layout = viewLayout();
  const rect = windowRect(layout);
  for (const pose of POSES) {
    const camera = createCamera(layout, pose.point, pose.heading);
    const shapes = paintedWith(paintCity, camera, rect, layout);
    const off = shapes.filter((shape) => !meets(boxOf(shape.points), rect));
    assert.ok(shapes.length > 150, `only ${shapes.length} polygons painted at ${pose.heading}°`);
    assert.ok(off.length * 4 <= shapes.length,
      `${pose.heading}°: ${off.length} of ${shapes.length} polygons land off the picture`);
  }
});

// --- the blocks that are made once ----------------------------------------------

test("a block made once is the same block on the next frame", () => {
  // blockAt() keeps each cell's corners, park, lots, heights and roof colours, because none of them
  // depend on the camera. Warming that cache from another still of the walk must not change the
  // picture of this one, and a module that has never painted anything must paint the same picture
  // as one that has painted a thousand frames.
  const layout = viewLayout();
  const rect = windowRect(layout);
  const [pose, elsewhere] = POSES;
  const cold = paintedWith(paintCity, createCamera(layout, pose.point, pose.heading), rect, layout);
  paintedWith(paintCity, createCamera(layout, elsewhere.point, elsewhere.heading), rect, layout);
  const warm = paintedWith(paintCity, createCamera(layout, pose.point, pose.heading), rect, layout);
  assert.deepEqual(warm, cold, "the same still painted twice, with another in between, is not the same picture");

  return import("../web/views/map/city.js?never-painted").then((fresh) => {
    const first = paintedWith(fresh.paintCity, createCamera(layout, pose.point, pose.heading), rect, layout);
    assert.deepEqual(first, cold, "a block made for the first time is not the block the cache keeps");
  });
});

// --- the camera's own angles ----------------------------------------------------

// createCamera() works the heading and the tilt out once, because one frame projects a few thousand
// points through them (city.js). This is the same projection written out the way each point used to
// do it, from the angles themselves: the frames must come out the same.
function projectByHand(camera, point, height) {
  const radians = camera.heading * DEG;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const dx = point.x - camera.point.x;
  const dy = point.y - camera.point.y;
  const right = dx * cos - dy * sin;
  const along = dx * sin + dy * cos + camera.back;
  const tiltCos = Math.cos(camera.tilt);
  const tiltSin = Math.sin(camera.tilt);
  const depth = along * tiltCos + (camera.height - height) * tiltSin;
  if (!(depth > 1e-6)) return null;
  const up = along * tiltSin - (camera.height - height) * tiltCos;
  return {
    x: camera.focus.x + (camera.focal * right) / depth,
    y: camera.focus.y - (camera.focal * up) / depth,
    depth,
  };
}

test("the camera's angles are its heading's and its tilt's, and project what they used to", () => {
  const layout = viewLayout();
  const points = [{ x: 120, y: -80 }, { x: -640, y: 310 }, { x: 0, y: 0 }, { x: 2400, y: 1800 }];
  for (const heading of [0, 48, 137, 228]) {
    const camera = createCamera(layout, { x: 12, y: -34 }, heading);
    assert.ok(Math.abs(camera.sinHeading - Math.sin(heading * DEG)) < 1e-12);
    assert.ok(Math.abs(camera.cosHeading - Math.cos(heading * DEG)) < 1e-12);
    assert.ok(Math.abs(camera.sinTilt - Math.sin(camera.tilt)) < 1e-12);
    assert.ok(Math.abs(camera.cosTilt - Math.cos(camera.tilt)) < 1e-12);
    for (const point of points) {
      for (const height of [0, 23, 46]) {
        const got = projectAt(camera, point, height);
        const want = projectByHand(camera, point, height);
        if (!want) {
          assert.equal(got, null, `${heading}°: a point behind the camera is still behind it`);
          continue;
        }
        assert.ok(got, `${heading}°: ${JSON.stringify(point)} at ${height} m left the picture`);
        assert.ok(Math.abs(got.x - want.x) < 1e-9, `${heading}°: x ${got.x} against ${want.x}`);
        assert.ok(Math.abs(got.y - want.y) < 1e-9, `${heading}°: y ${got.y} against ${want.y}`);
        assert.ok(Math.abs(got.depth - want.depth) < 1e-9, `${heading}°: depth ${got.depth} against ${want.depth}`);
      }
    }
  }
});
