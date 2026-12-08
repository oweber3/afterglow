// One frame of the Map style, worked out from the song's position: everything Stanza's MapScene
// holds, as plain values, so the drawing is a pure function of them.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - MapScene (presence), MapTrack (dot, camera), MapGuidance, Metrics,
//                            Pin, Banner (place, symbol, word pop), Eta, Paint
//   Sources/MapTour.swift  - MapCity.name
//   docs/STYLES.md         - the Map entry (turn banner, walking dot, pinned legs, arrival card)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Nothing here reads a clock or a random source: the wall clock arrives as `nowMs` for the
// arrival card, and every other value comes from the song, the roads and the settings. Pure: no
// DOM, so tests/test_stanza_map.mjs runs it in Node with a stand-in text measurer.

import { smoothstep, spring } from "./mapmath.js";
import { project, distanceFrom, createCamera } from "./camera.js";

const DEG = Math.PI / 180;

// Metrics: timing.
export const TIMING = Object.freeze({
  fadeDelay: 5,        // seconds after the last word the map starts to go
  fadeLength: 2.5,
  hiddenBelow: 0.002,
  cameraStep: 0.4,     // the camera averages the puck over +-1.6 s, in 0.4 s steps
  cameraReach: 4,
  lookAhead: [3, 6],   // the camera's next stops: where a still is wanted
});

// Metrics: route.
export const ROUTE = Object.freeze({
  legsShown: 8,        // the trail keeps this many legs behind the walker
  reach: 900,          // metres from the camera; beyond this nothing is drawn
  casingWidth: 10,
  routeWidth: 6.6,
  aheadWidth: 7,
  aheadOpacity: 0.55,
  aheadFade: 0.35,
});

// Metrics: puck.
export const PUCK = Object.freeze({
  radius: 10.5,
  dotRadius: 7.6,
  haloRadius: 21,
  haloOpacity: 0.24,
  haloSwell: 0.07,
  haloSpeed: 2.4,
  shadowOpacity: 0.35,
  shadowRadius: 3,
  shadowY: 1,
});

// Pin: a balloon on a point, dropped, bumped, and ringed when its line ends.
export const PIN = Object.freeze({
  size: 30,
  glossTop: -39,
  glossBottom: -9,
  glossOpacity: 0.28,
  glyphSize: 13.8,
  glyphY: -24,
  groundShadow: { x: -8, y: -2.2, w: 16, h: 4.4 },
  groundShadowOpacity: 0.35,
  shadowOpacity: 0.4,
  shadowRadius: 3,
  shadowY: 2,
  dropDelay: 0.05,
  dropDecay: 7.997,
  dropRate: 11.83,
  plainFade: 0.2,          // entrance when motion is reduced
  bounceLength: 3,
  bounceHeight: 6,
  bounceDamping: 0.17,
  bounceRate: 12,
  ringLength: 0.7,
  ringStart: 8,
  ringGrowth: 40,
  ringFlattening: 0.5,
  ringWidth: 2,
  previousFade: 0.4,
});

// Banner: the navigation card that carries the lyric.
export const BANNER = Object.freeze({
  width: 322,
  widthShare: 0.56,
  corner: 22,
  padding: 14,
  smallestText: 0.8,
  largestText: 1.5,
  largestArrow: 1.25,
  arrowSize: 30,
  arrowColumn: 48,
  arrowGap: 10,
  lyricSize: 27,
  rowHeight: 1.16,
  wordSpace: 0.26,
  detailSize: 16,
  detailHeight: 20,
  detailGap: 5,
  detailSpace: 7,
  fadeIn: 0.12,
  ahead: 0.28,      // Afterglow's read-ahead: unsung words wait faintly, so the card is never empty
  popLength: 1.2,
  popDecay: 9,
  popRate: 14,
  popFrom: 0.6,
  popRise: 0.3,
  wobbleDegrees: 5,
  wobbleRate: 14,
  cardGap: 10,      // kept clear between the bottom of the card and the arrival card
  rowShrink: 0.88,  // a line that wraps too tall: its text shrinks this much per step
  rowFloor: 0.5,    // ...but never below this share of its size
  rowTries: 6,
});

// Eta: the arrival card at the bottom.
export const ETA = Object.freeze({
  width: 250,
  height: 56,
  corner: 18,
  valueSize: 20,
  valueY: 20,
  captionSize: 12,
  captionY: 41,
  metresPerKilometre: 1000,
  metresPerMile: 1609.344,
});

// Paint: the style's own colours, unchanged from the source.
export const PAINT = Object.freeze({
  ground: "#212b3d",
  casing: "#0045b8",
  route: "#0a85ff",
  ahead: "#8cc2ff",
  pin: "#ff453a",
  card: "rgba(28,28,30,0.94)",
  hairline: "rgba(255,255,255,0.10)",
  hairlineWidth: 0.6,
  caption: "rgba(255,255,255,0.62)",
  white: "#ffffff",
});

export const CITY_NAME = "San Francisco";   // MapCity.name

// Banner.symbol: the arrow that matches a turn, named so the view can draw it.
export function symbolFor(angle) {
  const side = angle < 0 ? "left" : "right";
  const size = Math.abs(angle);
  if (size < 30) return "up";
  if (size < 60) return `up-${side}`;
  if (size < 140) return `turn-${side}`;
  return `uturn-${side}`;
}

// Banner.place: greedy line breaking; the row and leading edge of each word.
export function placeWords(widths, space, limit) {
  const spots = [];
  for (let i = 0; i < widths.length; i++) {
    if (!spots.length) { spots.push({ row: 0, x: 0 }); continue; }
    const last = spots[spots.length - 1];
    const x = last.x + widths[i - 1] + space;
    spots.push(x + widths[i] > limit ? { row: last.row + 1, x: 0 } : { row: last.row, x });
  }
  return spots;
}

const rowsOf = (spots) => (spots.length ? spots[spots.length - 1].row : 0) + 1;

// Banner.window: the row a card with room for `rows` of them starts at, given the row being sung.
// A line that fits shows every row; one that wraps taller pages a row at a time with the singing,
// so the word being sung is always one of the rows drawn, with the row before it for context and
// the rest of the line waiting below. Never scrolled past the last row the card can hold.
export function firstRow(total, rows, sung) {
  if (total <= rows) return 0;
  const latest = Math.max(0, sung - rows + 1);    // the last window that still holds the sung row
  const earliest = Math.min(sung, total - rows);  // the first, never past the card's last rows
  return Math.min(Math.max(sung - 1, latest), earliest);
}

// The word being sung: the last one that has started, or the first of the line before it begins.
// The whole line is drawn from this one word's row (Banner.window).
export function sungWordIndex(words, position) {
  let at = 0;
  for (let index = 0; index < words.length; index++) if (words[index].start <= position) at = index;
  return at;
}

// Banner.rows in the room there is: a lyric row per `rowHeight`, the padding and the detail line
// taken out of `room` by the caller. A line that wraps into more rows than fit has its text shrunk
// in small steps (never below `floor` of its size), and a line still too long at that size keeps a
// window of `rows` rows, paged with the singing (firstRow). Either way the card stays above the
// arrival card, never over it, and every word is inside the window at some point in the line.
export function fitBannerRows({
  widths, fontSize, space, limit, room, shrink = BANNER.rowShrink, floor = BANNER.rowFloor, tries = BANNER.rowTries,
}) {
  const rowHeightOf = (size) => Math.round(size * BANNER.rowHeight);
  const fitsRoom = (spots, size) => rowsOf(spots) * rowHeightOf(size) <= room;
  const floorSize = fontSize * floor;
  let size = fontSize;
  let scale = 1;
  let spots = placeWords(widths, size * space, limit);
  for (let left = tries; left > 0 && !fitsRoom(spots, size) && size > floorSize; left--) {
    size = Math.max(floorSize, size * shrink);
    scale = size / fontSize;
    spots = placeWords(widths.map((w) => w * scale), size * space, limit);
  }
  const rowHeight = rowHeightOf(size);
  const roomRows = Math.max(1, Math.floor(room / rowHeight));
  return { fontSize: size, scale, spots, rows: Math.min(rowsOf(spots), roomRows), rowHeight };
}

// The next turn on a leg, or the rest of the leg once the last turn is behind (MapGuidance).
export function guidanceFor(plan, roads, leg, walked) {
  const road = roads[leg];
  if (!road) return { angle: 0, metres: plan.spans[leg] * (1 - walked), street: CITY_NAME };
  const done = walked * road.metres;
  const next = road.bends.find((bend) => bend.at > done);
  // A leg named after its lyric (road.lyric, tour.js) reads that street all the way along, not only
  // up to its first turn.
  const named = road.lyric ? road.lyric.name : null;
  if (next) return { angle: next.angle, metres: next.at - done, street: named || next.street || CITY_NAME };
  const last = road.bends.length ? road.bends[road.bends.length - 1].street : null;
  return { angle: 0, metres: road.metres - done, street: named || last || road.street || CITY_NAME };
}

const rounded = (n, near) => Math.max(0, Math.round(n / near) * near);

// MKDistanceFormatter, abbreviated, in the units the platform would use.
export function formatDistance(metres, metric) {
  const value = Math.max(0, Number.isFinite(metres) ? metres : 0);
  if (metric) {
    if (value < 1000) return `${rounded(value, value >= 100 ? 10 : value >= 20 ? 5 : 1)} m`;
    return `${(value / ETA.metresPerKilometre).toFixed(1)} km`;
  }
  const feet = value * 3.280839895;
  if (feet < 1000) return `${rounded(feet, feet >= 100 ? 10 : feet >= 20 ? 5 : 1)} ft`;
  return `${(value / ETA.metresPerMile).toFixed(1)} mi`;
}

// An hour and its minutes, as the source's Date.FormatStyle prints them ("7:00").
export function clockLabel(ms) {
  const date = new Date(ms);
  return `${date.getHours()}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// Eta: when the song ends, how long that is, and how far there is still to walk.
export function arrivalColumns({ plan, leg, walked, position, nowMs, metric }) {
  const secondsLeft = Math.max(0, plan.end - position);
  let metresLeft = 0;
  for (let index = leg; index < plan.spans.length; index++) metresLeft += plan.spans[index];
  metresLeft -= plan.spans[leg] * walked;
  const distance = Math.max(0, metresLeft) / (metric ? ETA.metresPerKilometre : ETA.metresPerMile);
  return [
    { value: clockLabel(nowMs + secondsLeft * 1000), caption: "arrival" },
    { value: `${Math.ceil(secondsLeft / 60)}`, caption: "min" },
    { value: distance.toFixed(1), caption: metric ? "km" : "mi" },
  ];
}

// Where the puck is at a moment: on the leg playing then, at the share of it walked (MapTrack.dot).
export function dotAt(plan, roads, time) {
  const leg = plan.legAt(time);
  const road = roads[leg];
  return road ? road.pointAt(plan.walked(leg, time)) : null;
}

// A moving average of the puck, so the map pans smoothly while the puck moves word by word.
export function cameraAt(plan, roads, time) {
  let x = 0;
  let y = 0;
  let count = 0;
  for (let step = -TIMING.cameraReach; step <= TIMING.cameraReach; step++) {
    const dot = dotAt(plan, roads, time + step * TIMING.cameraStep);
    if (!dot) continue;
    x += dot.x;
    y += dot.y;
    count++;
  }
  return count ? { x: x / count, y: y / count } : null;
}

const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

// A ground polyline as screen runs, broken wherever a point is out of reach or behind the camera
// (MapScene.path(along:)).
function screenRuns(points, camera) {
  const runs = [];
  let run = [];
  for (const point of points) {
    if (distanceFrom(camera, point) > ROUTE.reach) {
      if (run.length > 1) runs.push(run);
      run = [];
      continue;
    }
    const spot = project(camera, point);
    if (!spot) {
      if (run.length > 1) runs.push(run);
      run = [];
      continue;
    }
    run.push({ x: spot.x, y: spot.y });
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

// The lyric streets of the legs on the map, placed on the screen: where each name is painted along
// its stretch of route, turned to follow the street (the same turn the grid's own names make, so a
// name never reads upside down). Only legs with a lyric street cost anything.
function lyricLabels(roads, leg, camera, fresh) {
  const labels = [];
  for (let index = Math.max(0, leg - ROUTE.legsShown); index <= leg; index++) {
    const lyric = roads[index] && roads[index].lyric;
    const run = lyric && lyric.run;
    if (!run) continue;
    const spot = project(camera, run);
    const ahead = project(camera, { x: run.x + run.dx * 30, y: run.y + run.dy * 30 });
    if (!spot || !ahead) continue;
    let angle = Math.atan2(ahead.y - spot.y, ahead.x - spot.x);
    while (angle > Math.PI / 2) angle -= Math.PI;
    while (angle < -Math.PI / 2) angle += Math.PI;
    labels.push({ name: lyric.name, x: spot.x, y: spot.y, angle, run, alpha: index === leg ? fresh : 1 });
  }
  return labels;
}

// One frame. `roads` is keyed by leg; `measure(text, fontPx)` measures in map points.
export function buildScene({
  plan, roads, position, nowMs, metric, layout, heading, textScale = 1, reduceMotion = false, measure,
}) {
  const leg = plan.legAt(position);
  const walked = plan.walked(leg, position);
  const sinceAnnounced = position - plan.announced[leg];
  const unit = layout.unit;
  const guidance = guidanceFor(plan, roads, leg, walked);
  const scene = {
    position,
    nowMs,
    metric,
    layout,
    plan,
    leg,
    walked,
    guidance,
    reduceMotion,
    sinceAnnounced,
    presence: 1 - smoothstep((position - plan.end - TIMING.fadeDelay) / TIMING.fadeLength),
    camera: null,
    nodes: [],
    dot: null,
    route: { ahead: [], trail: [], alpha: 1 },
    streetLabels: [],
    pins: [],
    ring: null,
    puck: null,
    banner: null,
    arrival: null,
  };

  const cameraPoint = cameraAt(plan, roads, position);
  if (!cameraPoint) return scene;

  const soon = TIMING.lookAhead.map((ahead) => cameraAt(plan, roads, position + ahead)).filter(Boolean);
  const nodes = [];
  for (const point of [cameraPoint, ...soon]) {
    if (!nodes.some((other) => Math.hypot(other.x - point.x, other.y - point.y) < 1)) nodes.push(point);
  }
  scene.nodes = nodes;

  const camera = createCamera(layout, cameraPoint, heading);
  scene.camera = camera;

  // ---- the puck, the trail and the route ahead ----
  scene.dot = dotAt(plan, roads, position);
  const road = roads[leg];
  if (road) {
    scene.route.ahead = screenRuns(road.stretch(walked, 1), camera);
    scene.route.alpha = smoothstep(sinceAnnounced / ROUTE.aheadFade);
  }
  for (let index = Math.max(0, leg - ROUTE.legsShown); index <= leg; index++) {
    const legRoad = roads[index];
    if (!legRoad) continue;
    const run = index === leg ? legRoad.stretch(0, walked) : legRoad.points;
    scene.route.trail.push(...screenRuns(run, camera));
  }

  scene.streetLabels = lyricLabels(roads, leg, camera, scene.route.alpha);

  // ---- the pins ----
  if (leg > 0 && sinceAnnounced < PIN.previousFade && roads[leg - 1]) {
    const points = roads[leg - 1].points;
    const spot = project(camera, points[points.length - 1]);
    if (spot) {
      scene.pins.push({
        x: spot.x,
        y: spot.y,
        scale: 1,
        lift: 0,
        opacity: 1 - sinceAnnounced / PIN.previousFade,
        previous: true,
      });
    }
  }
  if (road) {
    const points = road.points;
    const spot = project(camera, points[points.length - 1]);
    if (spot) {
      const arrived = position - plan.lines[leg].end;
      if (arrived >= 0 && arrived < PIN.ringLength) {
        const progress = arrived / PIN.ringLength;
        scene.ring = {
          x: spot.x,
          y: spot.y,
          radius: (PIN.ringStart + PIN.ringGrowth * (1 - Math.pow(1 - progress, 3))) * unit,
          flatten: PIN.ringFlattening,
          alpha: 1 - progress,
          width: PIN.ringWidth * unit,
        };
      }
      const landing = sinceAnnounced - PIN.dropDelay;
      if (reduceMotion) {
        scene.pins.push({ x: spot.x, y: spot.y, scale: 1, lift: 0, opacity: clamp01(landing / PIN.plainFade) });
      } else {
        const bouncing = arrived >= 0 && arrived < PIN.bounceLength;
        const hop = bouncing
          ? Math.abs(Math.exp(-PIN.bounceDamping * PIN.bounceRate * arrived) * Math.sin(PIN.bounceRate * arrived))
          : 0;
        scene.pins.push({
          x: spot.x,
          y: spot.y,
          scale: spring(landing, PIN.dropDecay, PIN.dropRate),
          lift: PIN.bounceHeight * hop * unit,
          opacity: 1,
        });
      }
    }
  }

  // ---- the walking puck ----
  if (scene.dot) {
    const spot = project(camera, scene.dot);
    if (spot) {
      const swell = reduceMotion ? 1 : 1 + PUCK.haloSwell * Math.sin(PUCK.haloSpeed * position);
      scene.puck = {
        x: spot.x,
        y: spot.y,
        halo: PUCK.haloRadius * swell * unit,
        disc: PUCK.radius * unit,
        core: PUCK.dotRadius * unit,
      };
    }
  }

  // ---- the banner and the arrival card ----
  scene.banner = buildBanner({
    plan, leg, position, layout, unit, textScale, reduceMotion, measure, guidance,
  });
  scene.arrival = {
    card: {
      x: layout.margin,
      y: layout.size.height - layout.margin - ETA.height * unit,
      w: ETA.width * unit,
      h: ETA.height * unit,
    },
    corner: ETA.corner * unit,
    valueSize: ETA.valueSize * unit,
    captionSize: ETA.captionSize * unit,
    valueY: ETA.valueY * unit,
    captionY: ETA.captionY * unit,
    columns: arrivalColumns({ plan, leg, walked, position, nowMs, metric }),
  };
  return scene;
}

// The banner: the card, the arrow, the words sung so far, and the next turn (Banner).
function buildBanner({ plan, leg, position, layout, unit, textScale, reduceMotion, measure, guidance }) {
  // The windowed map is already scaled as a whole; the full-display map scales only its text.
  const textUnit = layout.fillsDisplay
    ? Math.min(BANNER.largestText, Math.max(BANNER.smallestText, textScale))
    : 1;
  const fontSize = BANNER.lyricSize * textUnit * unit;
  const arrowScale = Math.min(textUnit, BANNER.largestArrow) * unit;
  const pad = BANNER.padding * unit;
  const gutter = BANNER.arrowColumn * arrowScale;
  const width = Math.min(BANNER.widthShare * layout.size.width, BANNER.width * textUnit * unit);
  const words = plan.lines[leg].words;
  // The whole line is laid out up front, so words keep their place as the rest of the line arrives.
  const widths = words.map((word) => measure(word.text, fontSize));
  const limit = Math.max(1, width - 2 * pad - gutter);
  // The rows have the room between the top of the card and the arrival card: a line longer than
  // that (a whole phrase on one line) shrinks, then shows a window of the rows that fit, so the
  // card never grows over the arrival card.
  const room = layout.size.height - 2 * layout.margin - ETA.height * unit - BANNER.cardGap * unit
    - 2 * pad - (BANNER.detailGap + BANNER.detailHeight) * unit;
  const fit = fitBannerRows({ widths, fontSize, space: BANNER.wordSpace, limit, room });
  const spots = fit.spots;
  const rows = fit.rows;
  const rowHeight = fit.rowHeight;
  const size = fit.fontSize;
  const drawnWidths = fit.scale === 1 ? widths : widths.map((w) => w * fit.scale);
  // The window of rows the card shows: a line that wraps taller than the card scrolls a row at a
  // time with the word being sung, so the end of a long line is not lost off the card.
  const total = rowsOf(spots);
  const first = firstRow(total, rows, spots[sungWordIndex(words, position)].row);
  const card = {
    x: layout.margin,
    y: layout.margin,
    w: width,
    h: 2 * pad + rows * rowHeight + (BANNER.detailGap + BANNER.detailHeight) * unit,
  };
  const left = card.x + pad + gutter;
  const top = card.y + pad;
  const rise = rowHeight * BANNER.popRise;
  const drawn = [];
  for (let index = 0; index < words.length; index++) {
    const row = spots[index].row;
    if (row < first || row >= first + rows) continue;   // rows outside the card's window
    const age = position - words[index].start;
    if (age < 0) {
      // not sung yet: shown faintly in its place, with no pop (it pops when it is sung)
      drawn.push({
        text: words[index].text,
        x: left + spots[index].x + drawnWidths[index] / 2,
        y: top + (row - first + 0.5) * rowHeight,
        size,
        alpha: BANNER.ahead,
        scale: 1,
        lift: 0,
        rotate: 0,
      });
      continue;
    }
    let scale = 1;
    let lift = 0;
    let rotate = 0;
    if (!reduceMotion && age < BANNER.popLength) {
      const settled = spring(age, BANNER.popDecay, BANNER.popRate);
      scale = BANNER.popFrom + (1 - BANNER.popFrom) * settled;
      lift = (1 - settled) * rise;
      rotate = BANNER.wobbleDegrees * DEG * Math.sin(BANNER.wobbleRate * age)
        * Math.pow(1 - age / BANNER.popLength, 2);
    }
    drawn.push({
      text: words[index].text,
      x: left + spots[index].x + drawnWidths[index] / 2,
      y: top + (row - first + 0.5) * rowHeight,
      size,
      alpha: BANNER.ahead + (1 - BANNER.ahead) * Math.min(1, age / BANNER.fadeIn),
      scale,
      lift,
      rotate,
    });
  }
  return {
    card,
    corner: BANNER.corner * unit,
    fontSize: size,
    rows,
    first,
    arrow: {
      kind: symbolFor(guidance.angle),
      size: BANNER.arrowSize * arrowScale,
      x: card.x + pad + (gutter - BANNER.arrowGap * unit) / 2,
      y: card.y + card.h / 2,
    },
    words: drawn,
    detail: {
      distance: guidance.metres,
      street: guidance.street,
      x: left,
      y: top + rows * rowHeight + BANNER.detailGap * unit,
      width: Math.max(0, width - 2 * pad - gutter),
      height: BANNER.detailHeight * unit,
      size: BANNER.detailSize * unit,
      space: BANNER.detailSpace * unit,
    },
  };
}
