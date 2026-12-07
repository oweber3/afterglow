// The Map style's city: a downtown street grid drawn here, because the browser has no MapKit.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapTour.swift  - MapCity (centre, metres per degree, box, the ten start places),
//                            MapRoad.Signpost, MapRoad's bend rules, MapLegPlan
//   Sources/MapStyle.swift - Metrics (legsShown, routeReach)
//   docs/STYLES.md         - the Map entry: "San Francisco", "real street names", "the trail you
//                            have walked stays on the map"
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Stanza asks MapKit for walking directions and for a dark snapshot of the streets around each
// 300 m crossing. Afterglow may not (no native MapKit, no Apple assets or keys, no paid map
// service, and the style never reads your location). So the ground is fixed and drawn by us:
//
//   * one downtown grid, its row streets parallel to Market Street at 48 degrees, columns at
//     138, and Market itself two degrees off the rows so it cuts across them, as the real one
//     does;
//   * the street names Stanza's own reference frame shows - Fell, Oak, Hayes, Ivy, Linden,
//     Hickory, Fulton, Gough, Laguna, Buchanan, Webster, Fillmore, Van Ness - in their real
//     order along the grid, repeating further out;
//   * blocks 92 m by 108 m holding one to three buildings 9-46 m tall, some cells parks, some
//     tinted, hazing towards the horizon. MapKit's navy, slate, mauve and brick are not used: the
//     ground, roofs, tints and parks come from the song's cover (look.js).
//
// The bearings, spacings and name order are designed to read like the reference frame; this is a
// stand-in city, not a survey, and nothing here is random: every building, park, tree and street
// comes from a hash of its grid cell, so a song always walks the same streets.
//
// Routing replaces MKDirections: the same grid becomes a graph, and a shortest walk over it gives
// the polylines (with their corners and street names) that MapRoad's bend rules then read. No
// network, no keys, no throttling, and the same answer every time. Pure apart from the canvas a
// picture is painted into, so tests/test_stanza_map.mjs runs it in Node.

import { project, projectAt, unproject, cameraGround } from "./camera.js";
import { NEUTRAL_LOOK, uiFont } from "./look.js";

const DEG = Math.PI / 180;

// ---- the grid ---------------------------------------------------------------------------------

const ROW_BEARING = 48 * DEG;    // row streets run this way (parallel to Market Street)
const MARKET_BEARING = 46 * DEG; // Market Street itself: two degrees off, so it cuts the grid
const ROW_SPACING = 92;          // metres between parallel row streets
const COL_SPACING = 108;         // metres between parallel column streets
const ROW_HALF = 6.5;            // half a row street's width
const COL_HALF = 8;              // half a column street's width
const WIDE_HALF = 12;            // Van Ness Avenue, Franklin Street, Grove Street
const MARKET_OFFSET = 230;       // metres from the centre south-east to Market's centre line
const MARKET_HALF = 14;          // half Market Street's width
const EXTENT = 5200;             // metres from the centre the city is painted
const GRAPH_EXTENT = 4600;       // metres from the centre a walk may be routed

const ux = Math.sin(ROW_BEARING);
const uy = Math.cos(ROW_BEARING);
const vx = -Math.cos(ROW_BEARING);
const vy = Math.sin(ROW_BEARING);
const nx = -Math.cos(MARKET_BEARING);
const ny = Math.sin(MARKET_BEARING);
const mx = Math.sin(MARKET_BEARING);
const my = Math.cos(MARKET_BEARING);
const vn = vx * nx + vy * ny;    // about 0.999: Market and the rows are nearly parallel

export const GRID = Object.freeze({
  rowBearing: 48,
  marketBearing: 46,
  rowSpacing: ROW_SPACING,
  colSpacing: COL_SPACING,
  extent: EXTENT,
  // The point a ground position is measured from, as in MapCity.centre (37.7749, -122.4194).
  centre: Object.freeze({ x: 0, y: 0 }),
});

export const MARKET = Object.freeze({ name: "Market St", offset: MARKET_OFFSET, half: MARKET_HALF });

// The street names of Stanza's reference frame, in their real order: rows run south-east to
// north-west, columns south-west to north-east. Beyond the list it starts again, so every street
// has a name; the banner falls back to the city's name where one is missing, as the source does.
const ROW_NAMES = Object.freeze([
  "Fell St", "Oak St", "Hayes St", "Ivy St", "Linden St", "Hickory St", "Fulton St", "Grove St",
  "McAllister St", "Turk St", "Golden Gate Ave", "Ellis St", "Eddy St", "Jones St",
  "Leavenworth St", "Hyde St", "Larkin St", "Polk St", "Sutter St", "Bush St", "Pine St",
  "California St", "Sacramento St", "Clay St", "Washington St", "Jackson St",
]);
const COL_NAMES = Object.freeze([
  "Divisadero St", "Broderick St", "Baker St", "Lyon St", "Central Ave", "Pierce St", "Scott St",
  "Steiner St", "Fillmore St", "Webster St", "Buchanan St", "Laguna St", "Gough St", "Franklin St",
  "Van Ness Ave", "Polk St", "Larkin St", "Hyde St", "Leavenworth St", "Jones St", "Taylor St",
  "Mason St", "Powell St", "Stockton St", "Grant Ave", "Kearny St", "Montgomery St",
  "Sansome St", "Battery St", "Front St", "Davis St", "Beale St", "Fremont St", "Howard St",
  "Folsom St",
]);
const ROW_FIRST = -2;    // the first row street north-west of Market (Fell St)
const COL_FIRST = -24;   // the column street called Divisadero St

export function rowName(r) {
  const n = ROW_NAMES.length;
  return ROW_NAMES[((r - ROW_FIRST) % n + n) % n];
}
export function colName(c) {
  const n = COL_NAMES.length;
  return COL_NAMES[((c - COL_FIRST) % n + n) % n];
}
const wide = (name) => name === "Van Ness Ave" || name === "Franklin St" || name === "Grove St";
export const rowHalf = (r) => (wide(rowName(r)) ? WIDE_HALF : ROW_HALF);
export const colHalf = (c) => (wide(colName(c)) ? WIDE_HALF : COL_HALF);

// A grid position: metres along the rows (gu) and across them (gv).
function at(gv, gu) {
  return { x: gv * vx + gu * ux, y: gv * vy + gu * uy };
}
// The signed distance of a ground point from Market Street's centre line; positive north-west.
function marketDistance(point) {
  return point.x * nx + point.y * ny + MARKET_OFFSET * vn;
}
// The part of a line that is north-west of Market's kerb and inside the extent, as [t0, t1].
function lineRange(base, dir, extent) {
  let lo = -Infinity;
  let hi = Infinity;
  const keep = (coefficient, offset, limit) => {
    if (Math.abs(coefficient) < 1e-9) {
      if (Math.abs(offset) > limit) hi = -Infinity;
      return;
    }
    const a = (-limit - offset) / coefficient;
    const b = (limit - offset) / coefficient;
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  };
  keep(dir.x, base.x, extent);
  keep(dir.y, base.y, extent);
  const offset = base.x * nx + base.y * ny + MARKET_OFFSET * vn;
  const slope = dir.x * nx + dir.y * ny;
  if (Math.abs(slope) < 1e-9) {
    if (offset < MARKET_HALF) hi = -Infinity;
  } else {
    const edge = (MARKET_HALF - offset) / slope;
    if (slope > 0) lo = Math.max(lo, edge);
    else hi = Math.min(hi, edge);
  }
  return hi > lo ? [lo, hi] : null;
}

// ---- the walk graph ---------------------------------------------------------------------------

const key = (r, c) => `${r}:${c}`;

function makeNode(x, y) {
  return { i: -1, x, y, edges: [] };
}

function connect(from, to, street) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (!(length > 0.5)) return;
  from.edges.push({ to, street, length });
  to.edges.push({ to: from, street, length });
}

// Every street as its list of nodes in order: a row runs along u, a column along v, Market along m.
function buildGraph() {
  const rows = new Map();
  const cols = new Map();
  const market = [];
  const nodes = [];
  const grid = new Map();

  const rMin = ROW_FIRST;
  const rMax = Math.ceil(GRAPH_EXTENT / ROW_SPACING) + 2;
  const cMin = -(Math.ceil(GRAPH_EXTENT / COL_SPACING) + 2);
  const cMax = -cMin;

  const rowRanges = new Map();
  for (let r = rMin; r <= rMax; r++) rowRanges.set(r, lineRange(at(r * ROW_SPACING, 0), { x: ux, y: uy }, GRAPH_EXTENT));
  const colRanges = new Map();
  for (let c = cMin; c <= cMax; c++) colRanges.set(c, lineRange(at(0, c * COL_SPACING), { x: vx, y: vy }, GRAPH_EXTENT));

  // Grid crossings, made once so a row and a column share their node.
  for (let r = rMin; r <= rMax; r++) {
    const rowLine = rowRanges.get(r);
    if (!rowLine) continue;
    const list = [];
    for (let c = cMin; c <= cMax; c++) {
      const colLine = colRanges.get(c);
      if (!colLine) continue;
      const gu = c * COL_SPACING;
      const gv = r * ROW_SPACING;
      if (gu < rowLine[0] || gu > rowLine[1] || gv < colLine[0] || gv > colLine[1]) continue;
      const point = at(gv, gu);
      const made = makeNode(point.x, point.y);
      grid.set(key(r, c), made);
      nodes.push(made);
      list.push(made);
    }
    if (list.length > 1) rows.set(r, list);
  }

  for (let c = cMin; c <= cMax; c++) {
    const colLine = colRanges.get(c);
    if (!colLine) continue;
    const list = [];
    // Market's own crossing, on its centre line, so a column can set off from the boulevard.
    const base = at(0, c * COL_SPACING);
    const onMarket = -(base.x * nx + base.y * ny + MARKET_OFFSET * vn) / vn;
    if (onMarket > colLine[0] - 1 && onMarket < colLine[1] + 1) {
      const point = at(onMarket, c * COL_SPACING);
      const made = makeNode(point.x, point.y);
      nodes.push(made);
      list.push(made);
      market.push(made);
    }
    for (let r = rMin; r <= rMax; r++) {
      const made = grid.get(key(r, c));
      if (made) list.push(made);
    }
    if (list.length > 1) cols.set(c, list);
  }

  // One street at a time, so every edge carries the name a turn instruction would use.
  for (const [r, list] of rows) for (let i = 1; i < list.length; i++) connect(list[i - 1], list[i], rowName(r));
  for (const [c, list] of cols) for (let i = 1; i < list.length; i++) connect(list[i - 1], list[i], colName(c));
  market.sort((a, b) => (a.x * mx + a.y * my) - (b.x * mx + b.y * my));
  for (let i = 1; i < market.length; i++) connect(market[i - 1], market[i], MARKET.name);

  nodes.forEach((n, i) => { n.i = i; });
  return { nodes };
}

let graph = null;
function city() {
  if (!graph) graph = buildGraph();
  return graph;
}

function nearest(list, point) {
  let best = null;
  let bestDistance = Infinity;
  for (const n of list) {
    const d = (n.x - point.x) * (n.x - point.x) + (n.y - point.y) * (n.y - point.y);
    if (d < bestDistance) { bestDistance = d; best = n; }
  }
  return best;
}

// A* over the street graph: the shortest walk from one node to another, in metres.
function shortest(start, goal) {
  const { nodes } = city();
  const cost = new Float64Array(nodes.length).fill(Infinity);
  const came = new Int32Array(nodes.length).fill(-1);
  const done = new Uint8Array(nodes.length);
  const heap = [];
  const push = (f, n) => {
    heap.push([f, n]);
    let i = heap.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent][0] <= heap[i][0]) break;
      [heap[parent], heap[i]] = [heap[i], heap[parent]];
      i = parent;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let small = i;
        if (left < heap.length && heap[left][0] < heap[small][0]) small = left;
        if (right < heap.length && heap[right][0] < heap[small][0]) small = right;
        if (small === i) break;
        [heap[small], heap[i]] = [heap[i], heap[small]];
        i = small;
      }
    }
    return top;
  };
  const guess = (n) => Math.hypot(n.x - goal.x, n.y - goal.y);
  cost[start.i] = 0;
  push(guess(start), start.i);
  while (heap.length) {
    const [, index] = pop();
    if (done[index]) continue;
    done[index] = 1;
    if (index === goal.i) break;
    for (const edge of nodes[index].edges) {
      const next = edge.to.i;
      const through = cost[index] + edge.length;
      if (through < cost[next]) {
        cost[next] = through;
        came[next] = index;
        push(through + guess(edge.to), next);
      }
    }
  }
  if (goal.i !== start.i && came[goal.i] < 0) return null;
  const path = [];
  for (let i = goal.i; i >= 0; i = came[i]) {
    path.push(nodes[i]);
    if (i === start.i) break;
  }
  return path.reverse();
}

// Snap both ends to the street graph before routing, so the trail and puck stay on
// streets. If both ends snap to the same crossing, take its exit nearest the goal.
export function routeBetween(from, to) {
  const { nodes } = city();
  const start = nearest(nodes, from);
  if (!start) return null;
  let goal = nearest(nodes, to);
  if (goal === start) goal = nearest(start.edges.map(({ to: node }) => node), to);
  if (!goal) return null;
  const path = shortest(start, goal);
  if (!path || path.length < 2) return null;
  const points = path.map(({ x, y }) => ({ x, y }));
  const signposts = [];
  for (let i = 0; i < path.length - 1; i++) {
    const edge = path[i].edges.find((e) => e.to === path[i + 1]);
    if (edge) signposts.push({ at: points[i], street: edge.street });
  }
  return { points, signposts };
}

// ---- the picture ------------------------------------------------------------------------------

// The colours are the song's, not a constant: look.js turns the cover into the ground, the roofs,
// the tinted blocks, the parks and the street names, once per song, and every function below takes
// that look. Without one (the tests, a page with no feed yet) the neutral look paints.

// A stable hash of a grid cell and a salt, 0..1. No Math.random anywhere in the style.
function chance(r, c, salt) {
  let h = Math.imul(r ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((c + salt * 7919) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

// A wall: the roof's colour at a share of its brightness.
function shade(rgb, factor) {
  return `rgb(${Math.min(255, Math.round(rgb[0] * factor))},${Math.min(255, Math.round(rgb[1] * factor))},${Math.min(255, Math.round(rgb[2] * factor))})`;
}

// A colour part of the way to the ground, the haze towards the horizon.
function haze(rgb, amount, ground) {
  const mix = (a, b) => Math.round(a + (b - a) * amount);
  return `rgb(${mix(rgb[0], ground[0])},${mix(rgb[1], ground[1])},${mix(rgb[2], ground[2])})`;
}

const inside = (rect, x, y, margin) => x >= rect.x0 - margin && x <= rect.x1 + margin
  && y >= rect.y0 - margin && y <= rect.y1 + margin;

// The ground the picture's rectangle covers: four corners, for culling and for label ranges.
export function groundQuad(camera, rect, reach = 4200) {
  return [
    unproject(camera, rect.x0, rect.y0, reach),
    unproject(camera, rect.x1, rect.y0, reach),
    unproject(camera, rect.x0, rect.y1, reach),
    unproject(camera, rect.x1, rect.y1, reach),
  ];
}

// One face of a block, painted only when the camera is on its side.
function face(ctx, camera, a, b, height, colour) {
  const baseA = project(camera, a);
  const baseB = project(camera, b);
  const roofA = projectAt(camera, a, height);
  const roofB = projectAt(camera, b, height);
  if (!baseA || !baseB || !roofA || !roofB) return;
  ctx.beginPath();
  ctx.moveTo(baseA.x, baseA.y);
  ctx.lineTo(baseB.x, baseB.y);
  ctx.lineTo(roofB.x, roofB.y);
  ctx.lineTo(roofA.x, roofA.y);
  ctx.closePath();
  ctx.fillStyle = colour;
  ctx.fill();
}

// A building: the two (sometimes three) sides the camera can see, farthest first, then its roof.
function building(ctx, camera, corners, height, roofColour, distance, ground) {
  const eye = cameraGround(camera);
  const sides = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    // the corners run counter-clockwise seen from above, so the outward normal of a->b is (dy, -dx)
    const normX = dy / length;
    const normY = -dx / length;
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    if (normX * (eye.x - midX) + normY * (eye.y - midY) <= 0) continue;
    sides.push({ a, b, depth: Math.hypot(midX - eye.x, midY - eye.y) });
  }
  sides.sort((p, q) => q.depth - p.depth);
  const tone = 1 - Math.min(0.3, Math.max(0, (distance - 900) / 9000));
  for (const side of sides) face(ctx, camera, side.a, side.b, height, shade(roofColour, 0.66 * tone));

  const roof = corners.map((p) => projectAt(camera, p, height));
  if (roof.some((p) => !p)) return;
  ctx.beginPath();
  ctx.moveTo(roof[0].x, roof[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(roof[i].x, roof[i].y);
  ctx.closePath();
  ctx.fillStyle = haze(roofColour, Math.min(0.5, Math.max(0, (distance - 1600) / 8000)), ground);
  ctx.fill();
  ctx.stroke();
}

// One grid cell: a park, or one to three buildings, all seeded from the cell. `forwardU` is how much
// of the camera's forward direction runs along a row, so a block's lots can be painted far end first.
function cell(ctx, camera, r, c, unit, distance, forwardU, look) {
  const colour = look.c;
  const gv0 = r * ROW_SPACING + rowHalf(r);
  const gv1 = (r + 1) * ROW_SPACING - rowHalf(r + 1);
  const gu0 = c * COL_SPACING + colHalf(c);
  const gu1 = (c + 1) * COL_SPACING - colHalf(c + 1);
  if (gv1 - gv0 < 8 || gu1 - gu0 < 8) return;

  const far = Math.min(0.45, Math.max(0, (distance - 1600) / 8000));
  if (chance(r, c, 3) < 0.035) {
    // a park: grass, and a few trees at seeded spots
    const quad = [at(gv0, gu0), at(gv0, gu1), at(gv1, gu1), at(gv1, gu0)].map((p) => project(camera, p));
    if (quad.some((p) => !p)) return;
    ctx.beginPath();
    ctx.moveTo(quad[0].x, quad[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(quad[i].x, quad[i].y);
    ctx.closePath();
    ctx.fillStyle = haze(colour.park, far, colour.ground);
    ctx.fill();
    ctx.fillStyle = haze(colour.tree, far, colour.ground);
    for (let k = 0; k < 7; k++) {
      const gv = gv0 + (gv1 - gv0) * (0.15 + 0.7 * chance(r, c, 11 + k));
      const gu = gu0 + (gu1 - gu0) * (0.15 + 0.7 * chance(r, c, 23 + k));
      const p = project(camera, at(gv, gu));
      if (!p) continue;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.7, 2.1 * unit), 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  const tint = chance(r, c, 5);
  const palette = tint < 0.12 ? colour.tints : tint < 0.2 ? colour.warm : colour.roofs;
  const lots = 1 + Math.floor(chance(r, c, 7) * 3);
  const gap = 4;
  const span = (gu1 - gu0 - gap * (lots - 1)) / lots;
  for (let n = 0; n < lots; n++) {
    // The lots of a block sit side by side along its row, so one end of the block is further from
    // the camera: paint from that end back, or a roof can land under the wall of the lot behind it.
    const lot = forwardU > 0 ? lots - 1 - n : n;
    const start = gu0 + lot * (span + gap);
    const height = 9 + chance(r, c, 31 + lot) * 37;
    const roof = palette[Math.floor(chance(r, c, 41 + lot) * palette.length) % palette.length];
    building(ctx, camera, [
      at(gv0, start), at(gv0, start + span), at(gv1, start + span), at(gv1, start),
    ], height, roof, distance, colour.ground);
  }
}

// Paint the city into a canvas 2D context, in map points: ground, buildings, street names.
// `rect` is the area to fill, in map points; `unit` is the layout's design unit.
// `named` is the lyric streets drawn.js paints on the route (scene.streetLabels): the grid's own
// names stay off those stretches.
export function paintCity(ctx, camera, rect, unit, look = NEUTRAL_LOOK, named = []) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
  ctx.clip();
  ctx.fillStyle = look.css.ground;
  ctx.fillRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);

  const quad = groundQuad(camera, rect);
  const grid = quad.map((p) => ({ r: (p.x * vx + p.y * vy) / ROW_SPACING, c: (p.x * ux + p.y * uy) / COL_SPACING }));
  const rLo = Math.floor(Math.min(...grid.map((g) => g.r))) - 1;
  const rHi = Math.ceil(Math.max(...grid.map((g) => g.r))) + 1;
  const cLo = Math.floor(Math.min(...grid.map((g) => g.c))) - 1;
  const cHi = Math.ceil(Math.max(...grid.map((g) => g.c))) + 1;

  const visible = [];
  for (let r = Math.max(ROW_FIRST, rLo); r <= rHi; r++) {
    for (let c = cLo; c <= cHi; c++) {
      const centre = at((r + 0.5) * ROW_SPACING, (c + 0.5) * COL_SPACING);
      if (Math.abs(centre.x) > EXTENT || Math.abs(centre.y) > EXTENT) continue;
      if (marketDistance(centre) < MARKET_HALF + 4) continue;
      const p = project(camera, centre);
      if (!p || !inside(rect, p.x, p.y, 260)) continue;
      visible.push({ r, c, depth: p.depth, distance: Math.hypot(centre.x - camera.point.x, centre.y - camera.point.y) });
    }
  }
  // Far to near by the depth the camera sees a block at, which is the order the picture needs - not
  // by the block's distance from the point the camera looks at, which is the same either side of
  // that point: a block in front of it ranks with one behind it, is painted first, and loses its
  // roof to the other. The ground distance still sets the haze, and settles the ties, where blocks
  // are equally deep: across a row, and under a flat camera, which sees them all at one depth.
  visible.sort((a, b) => (b.depth - a.depth) || (b.distance - a.distance));
  ctx.strokeStyle = look.css.edge;
  ctx.lineWidth = 0.8;
  // Which way along a row the camera looks, for the order a block's own lots are painted in.
  const forwardU = ux * Math.sin(camera.heading * DEG) + uy * Math.cos(camera.heading * DEG);
  for (const item of visible) cell(ctx, camera, item.r, item.c, unit, item.distance, forwardU, look);

  paintStreets(ctx, camera, rect, unit, quad, look, named);
  ctx.restore();
}

// Street names along the grid, as the dark map prints them: small, pale, letter-spaced, turned to
// follow the street they belong to.
function paintStreets(ctx, camera, rect, unit, quad, look, named) {
  const size = Math.max(7, 10.5 * unit);
  ctx.font = uiFont(600, size.toFixed(2));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if ("letterSpacing" in ctx) ctx.letterSpacing = `${(size * 0.1).toFixed(2)}px`;
  ctx.fillStyle = look.css.labelFill;
  ctx.strokeStyle = look.css.labelHalo;
  ctx.lineWidth = Math.max(2, size * 0.24);
  ctx.lineJoin = "round";

  const spot = (point, along) => {
    const p = project(camera, point);
    const q = project(camera, { x: point.x + along.x * 30, y: point.y + along.y * 30 });
    if (!p || !q) return null;
    if (!inside(rect, p.x, p.y, -size * 1.5)) return null;
    let angle = Math.atan2(q.y - p.y, q.x - p.x);
    while (angle > Math.PI / 2) angle -= Math.PI;
    while (angle < -Math.PI / 2) angle += Math.PI;
    return { x: p.x, y: p.y, angle };
  };
  // A grid name is left out where a lyric street covers its spot: within a street's width of the
  // painted stretch, and not past its ends.
  const covered = (point) => named.some(({ run }) => {
    const ex = run.bx - run.ax;
    const ey = run.by - run.ay;
    const t = ((point.x - run.ax) * ex + (point.y - run.ay) * ey) / (ex * ex + ey * ey);
    if (t < -0.05 || t > 1.05) return false;
    return Math.hypot(point.x - (run.ax + ex * t), point.y - (run.ay + ey * t)) < 14;
  });
  const draw = (text, place) => {
    ctx.save();
    ctx.translate(place.x, place.y);
    ctx.rotate(place.angle);
    ctx.strokeText(text, 0, 0);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };
  const along = (dir) => {
    const values = quad.map((p) => p.x * dir.x + p.y * dir.y);
    return [Math.min(...values), Math.max(...values)];
  };

  // A name is printed at a fixed survey point on its street, so the street moves under the frame
  // and the name never slides along it. The first of a run is the lowest whole multiple of the
  // step inside the visible range, which is the same ground position whichever frame asks for it.
  const step = 320;
  const firstOn = (lo) => Math.ceil(lo / step) * step;
  const [uLo, uHi] = along({ x: ux, y: uy });
  const [vLo, vHi] = along({ x: vx, y: vy });
  for (let r = Math.max(ROW_FIRST, Math.floor(vLo / ROW_SPACING) - 1); r <= Math.ceil(vHi / ROW_SPACING) + 1; r++) {
    const name = rowName(r);
    for (let t = firstOn(Math.max(uLo - 300, -EXTENT)); t <= Math.min(uHi + 300, EXTENT); t += step) {
      const point = at(r * ROW_SPACING, t);
      if (Math.abs(point.x) > EXTENT || Math.abs(point.y) > EXTENT) continue;
      if (marketDistance(point) < MARKET_HALF + 4) continue;
      const place = !covered(point) && spot(point, { x: ux, y: uy });
      if (place) draw(name, place);
    }
  }
  for (let c = Math.floor(uLo / COL_SPACING) - 1; c <= Math.ceil(uHi / COL_SPACING) + 1; c++) {
    const name = colName(c);
    for (let t = firstOn(Math.max(vLo - 300, -EXTENT)); t <= Math.min(vHi + 300, EXTENT); t += step) {
      const point = at(t, c * COL_SPACING);
      if (Math.abs(point.x) > EXTENT || Math.abs(point.y) > EXTENT) continue;
      if (marketDistance(point) < MARKET_HALF + 4) continue;
      const place = !covered(point) && spot(point, { x: vx, y: vy });
      if (place) draw(name, place);
    }
  }
  const [mLo, mHi] = along({ x: mx, y: my });
  const base = { x: -MARKET_OFFSET * vx, y: -MARKET_OFFSET * vy };
  for (let t = firstOn(mLo - 300); t <= mHi + 300; t += step) {
    const point = { x: base.x + mx * t, y: base.y + my * t };
    if (Math.abs(point.x) > EXTENT || Math.abs(point.y) > EXTENT) continue;
    const place = !covered(point) && spot(point, { x: mx, y: my });
    if (place) draw(MARKET.name, place);
  }
}
