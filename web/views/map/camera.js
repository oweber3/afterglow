// The Map style's camera: the pinhole projection Stanza gets from a tilted MapKit picture,
// solved here by hand so the browser can draw the same ground without MapKit.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapStyle.swift - Metrics.focus, MapLayout, MapProjection, Metrics.keepsClear
//   Sources/MapTour.swift  - MapLook (still size, stillUnit, pointsPerMetre, halfFieldOfView,
//                            tiltDegrees, distance, pitch), MapPoint
//   docs/STYLES.md         - the Map entry: "a blue dot walks forward ... the camera follows"
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// In Stanza the ground is a stack of MapKit snapshots. Each still is taken by a camera at
// `look.distance` from the grid crossing it covers, pitched `look.pitch` degrees from straight
// down, and MapProjection places that flat picture by scaling it so one ground metre is
// `pointsPerMetre` still points at the picture's centre. The arithmetic below is that camera
// written out: the same focal length, distance and tilt, applied to ground positions directly.
// Because the geometry is local (no tiles are fetched), the picture is drawn rather than
// blitted, and every point keeps its exact parallax.
//
// Ground positions are local metres, x east and y north of MapCity.centre, as in MapTour.swift.
// Pure: no DOM, no canvas, so tests/test_stanza_map.mjs runs it in Node.

const DEG = Math.PI / 180;

// MapLayout: the design box every style fills, and how wide a window's map may be.
export const DESIGN = Object.freeze({ width: 874, height: 468, band: 402 });
export const FIT = Object.freeze({ width: 0.92, band: 0.96, windowMargin: 14, displayMargin: 34 });

// MapLook: the two looks Stanza makes pictures for. Window pictures are 1643x977 still points
// with 1.1 screen units per point; whole-display pictures are 1989x1228 with 1.0.
export const LOOK = Object.freeze({
  window: Object.freeze({ still: Object.freeze({ width: 1643, height: 977 }), unit: 1.1 }),
  display: Object.freeze({ still: Object.freeze({ width: 1989, height: 1228 }), unit: 1.0 }),
  pointsPerMetre: 1.2,
  halfFieldOfView: 15 * DEG,
  tiltDegrees: 50,
});

// Where the camera's ground point sits in the map, as shares of its width and height.
export const FOCUS = Object.freeze({ x: 0.55, y: 0.60 });

// The look for a mode: the display's look when the map fills the screen, else a window's.
export function lookFor(fillsDisplay) {
  return fillsDisplay ? LOOK.display : LOOK.window;
}

// MapLayout. `scale` is Size times the footprint; the whole-display map ignores it, as in the
// source, and scales only its text (see the banner in scene.js).
export function createLayout({ width, height, band, fillsDisplay = false, tilted = true, scale = 1 }) {
  const look = lookFor(fillsDisplay);
  const fit = Math.min((FIT.width * width) / DESIGN.width, (FIT.band * band) / DESIGN.band);
  const unit = fillsDisplay ? fit : fit * scale;
  return {
    unit,
    look,
    tilted,
    fillsDisplay,
    size: fillsDisplay
      ? { width, height }
      : { width: DESIGN.width * unit, height: DESIGN.height * unit },
    margin: (fillsDisplay ? FIT.displayMargin : FIT.windowMargin) * unit,
  };
}

// A layout of the same scale but a different drawing rectangle: what a still is painted into.
export function withSize(layout, size) {
  return { ...layout, size };
}

// The camera looking at `point` (its ground point lands on FOCUS), facing `heading`.
// `height` is the camera's height above the ground, `back` how far behind the look-at point it
// sits: both from MapLook.distance and MapLook.pitch (0 from vertical is straight down).
//
// The heading and the tilt stay put for the whole of a frame - the heading is one compass bearing
// for the song (tour.js) and the tilt comes from the look - while one frame projects a few thousand
// points through them (city.js). Their sines and cosines are therefore worked out once, here, and
// the projection reads them; the values are the ones it would have computed itself.
export function createCamera(layout, point, heading) {
  const look = layout.look;
  const focalStill = look.still.height / 2 / Math.tan(LOOK.halfFieldOfView);
  const distance = focalStill / (look.unit * LOOK.pointsPerMetre);
  const pitch = layout.tilted ? LOOK.tiltDegrees : 0;
  const tilt = (90 - pitch) * DEG;
  const radians = heading * DEG;
  return {
    point: { x: point.x, y: point.y },
    heading,
    pitch,
    // Map points per ground metre at the look-at distance, and the view distance in metres.
    focal: focalStill * (layout.unit / look.unit),
    distance,
    height: distance * Math.cos(pitch * DEG),
    back: distance * Math.sin(pitch * DEG),
    tilt,
    focus: { x: FOCUS.x * layout.size.width, y: FOCUS.y * layout.size.height },
    size: { width: layout.size.width, height: layout.size.height },
    sinHeading: Math.sin(radians),
    cosHeading: Math.cos(radians),
    sinTilt: Math.sin(tilt),
    cosTilt: Math.cos(tilt),
  };
}

// The camera's own ground position: the look-at point pulled `back` metres along the heading.
export function cameraGround(camera) {
  return {
    x: camera.point.x - camera.back * camera.sinHeading,
    y: camera.point.y - camera.back * camera.cosHeading,
  };
}

// Radial distance from the point the camera looks at, in ground metres.
// This point is MapProjection.camera in Stanza's route clipping.
export function distanceFrom(camera, point) {
  return Math.hypot(point.x - camera.point.x, point.y - camera.point.y);
}

// Ground metres -> map points. Null at or behind the camera, which has no place in the picture.
export function project(camera, point) {
  return projectAt(camera, point, 0);
}

// Ground metres plus a height above the ground (a roof, say): the ground position, lifted.
// Height moves a point up the camera's own up axis and towards the camera by sin(tilt).
export function projectAt(camera, point, height) {
  const dx = point.x - camera.point.x;
  const dy = point.y - camera.point.y;
  const right = dx * camera.cosHeading - dy * camera.sinHeading;
  const along = dx * camera.sinHeading + dy * camera.cosHeading + camera.back;
  const depth = along * camera.cosTilt + (camera.height - height) * camera.sinTilt;
  if (!(depth > 1e-6)) return null;
  const up = along * camera.sinTilt - (camera.height - height) * camera.cosTilt;
  return {
    x: camera.focus.x + (camera.focal * right) / depth,
    y: camera.focus.y - (camera.focal * up) / depth,
    depth,
  };
}

// Map points -> ground metres: the ray through a point of the picture, met with the ground.
// Points at or above the horizon are put at `reach`, the far limit the style draws to.
export function unproject(camera, x, y, reach = 6000) {
  const across = (x - camera.focus.x) / camera.focal;
  const up = (camera.focus.y - y) / camera.focal;
  const cos = camera.cosTilt;
  const sin = camera.sinTilt;
  const denominator = sin - up * cos;
  const along = Math.abs(denominator) < 1e-6
    ? reach
    : (camera.height * (cos + up * sin)) / denominator;
  const depth = along * cos + camera.height * sin;
  const right = across * depth;
  const ground = cameraGround(camera);
  return {
    x: ground.x + along * camera.sinHeading + right * camera.cosHeading,
    y: ground.y + along * camera.cosHeading - right * camera.sinHeading,
  };
}
