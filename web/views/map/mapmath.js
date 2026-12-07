// The Map style's maths: ground points, the song's seeded walk, and route measurement.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/MapTour.swift  - MapPoint, MapCity, MapMath, MapSeed, MapRoad, MapLegPlan
//   Sources/MapStyle.swift - MapPlan's leg rules (how far a line walks, when the next leg starts)
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Ground positions are local metres, x east and y north of MapCity.centre, exactly as in the
// source. Pure: no DOM, no network, so tests/test_stanza_map.mjs runs it in Node.

// ---- the city----------------------------------------------------------------------------------
// The one city the style walks: San Francisco, from the source's MapCity. Only facts are taken:
// the centre, the metre conversion and the ten starting places with their compass headings.
export const CITY = Object.freeze({
  name: "San Francisco",
  centre: Object.freeze({ latitude: 37.7749, longitude: -122.4194 }),
  metresPerLatitude: 110574,
  metresPerLongitude: 87989.937,
  // Outside this box a leg turns back toward the centre instead of wandering on (CGRect in the source).
  box: Object.freeze({ minX: -5600, maxX: 1300, minY: -3600, maxY: 2400 }),
  starts: Object.freeze([
    Object.freeze({ latitude: 37.7936, longitude: -122.3965, heading: 225 }),
    Object.freeze({ latitude: 37.7880, longitude: -122.4075, heading: 270 }),
    Object.freeze({ latitude: 37.7650, longitude: -122.4197, heading: 180 }),
    Object.freeze({ latitude: 37.7699, longitude: -122.4469, heading: 270 }),
    Object.freeze({ latitude: 37.7626, longitude: -122.4352, heading: 90 }),
    Object.freeze({ latitude: 37.7763, longitude: -122.4328, heading: 0 }),
    Object.freeze({ latitude: 37.8009, longitude: -122.4244, heading: 180 }),
    Object.freeze({ latitude: 37.7807, longitude: -122.4721, heading: 90 }),
    Object.freeze({ latitude: 37.7989, longitude: -122.4099, heading: 200 }),
    Object.freeze({ latitude: 37.7786, longitude: -122.3893, heading: 250 }),
  ]),
});

// A coordinate as ground metres.
export function metres(coordinate) {
  return {
    x: (coordinate.longitude - CITY.centre.longitude) * CITY.metresPerLongitude,
    y: (coordinate.latitude - CITY.centre.latitude) * CITY.metresPerLatitude,
  };
}

// Ground metres back to a coordinate (kept for parity with the source; the tour never needs it).
export function coordinate(point) {
  return {
    latitude: CITY.centre.latitude + point.y / CITY.metresPerLatitude,
    longitude: CITY.centre.longitude + point.x / CITY.metresPerLongitude,
  };
}

// ---- maths ------------------------------------------------------------------------------------

export const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

// The source's MapMath.smoothstep: clamped, ease in and out.
export function smoothstep(value) {
  const unit = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  return unit * unit * (3 - 2 * unit);
}

// Compass bearing in degrees, 0 north and 90 east.
export function bearing(from, to) {
  return (Math.atan2(to.x - from.x, to.y - from.y) * 180) / Math.PI;
}

// The signed change from one bearing to another, within -180...180; positive is a right turn.
export function turn(from, to) {
  let change = (to - from) % 360;
  if (!Number.isFinite(change)) return 0;
  if (change > 180) change -= 360;
  else if (change < -180) change += 360;
  return change;
}

export function step(from, heading, length) {
  const radians = (heading * Math.PI) / 180;
  return { x: from.x + length * Math.sin(radians), y: from.y + length * Math.cos(radians) };
}

// An underdamped spring settling from 0 to 1 (the source's MapMath.spring).
export function spring(time, decay, rate) {
  if (!(time > 0)) return 0;
  return 1 - Math.exp(-decay * time) * (Math.cos(rate * time) + (decay / rate) * Math.sin(rate * time));
}

// ---- a song's random source -------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;

// MapSeed: FNV-1a of the key, then one SplitMix-style draw per salt. 64-bit integers are kept in
// BigInt so a draw is exactly the one the Swift code makes, and the same on every machine.
export function createSeed(key) {
  const text = String(key ?? "");
  let value = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    // UTF-8 bytes of the key, as Swift's key.utf8.
    let code = text.codePointAt(i);
    if (code > 0xffff) i++;
    if (code < 0x80) {
      value = hashByte(value, code);
    } else if (code < 0x800) {
      value = hashByte(value, 0xc0 | (code >> 6));
      value = hashByte(value, 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      value = hashByte(value, 0xe0 | (code >> 12));
      value = hashByte(value, 0x80 | ((code >> 6) & 0x3f));
      value = hashByte(value, 0x80 | (code & 0x3f));
    } else {
      value = hashByte(value, 0xf0 | (code >> 18));
      value = hashByte(value, 0x80 | ((code >> 12) & 0x3f));
      value = hashByte(value, 0x80 | ((code >> 6) & 0x3f));
      value = hashByte(value, 0x80 | (code & 0x3f));
    }
  }
  const unit = (salt) => {
    const mixed = (value + ((BigInt(salt) * 0x9e3779b97f4a7c15n) & MASK64)) & MASK64;
    const folded = ((mixed ^ (mixed >> 31n)) * 0x94d049bb133111ebn) & MASK64;
    return Number((folded ^ (folded >> 29n)) % 100000n) / 100000;
  };
  return { value, unit };
}

function hashByte(hash, byte) {
  return ((hash ^ BigInt(byte)) * 0x100000001b3n) & MASK64;
}

// ---- roads ------------------------------------------------------------------------------------

// A leg's walking route, measured the way the source measures one: the points in order, the share
// of the road's length reached at each, the bends worth announcing, and the street it starts on.
// Returns null for a road that is not a road (< 2 points or no length).
export function createRoad(rawPoints, signposts = []) {
  const points = [];
  for (const point of rawPoints || []) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    const last = points[points.length - 1];
    if (!last || last.x !== point.x || last.y !== point.y) points.push({ x: point.x, y: point.y });
  }
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + distance(points[i - 1], points[i]));
  const metres = along[along.length - 1] || 0;
  if (points.length < 2 || !(metres > 0)) return null;
  const shares = along.map((mark) => mark / metres);
  const marks = signposts.filter((post) => post && post.at && typeof post.street === "string" && post.street);
  const road = {
    points,
    shares,
    metres,
    street: marks.length ? marks[0].street : null,
    bends: roadBends(points, along, marks),
    heading: bearing(points[0], points[points.length - 1]),
  };
  road.pointAt = (share) => locate(points, shares, share);
  road.stretch = (from, to) => [
    road.pointAt(from),
    ...points.filter((_, index) => shares[index] > from && shares[index] < to),
    road.pointAt(to),
  ];
  return road;
}

// The point where the running total `marks` reaches `mark`.
function locate(points, marks, mark) {
  const next = marks.findIndex((value) => value >= mark);
  if (next < 0) return points[points.length - 1];
  if (next === 0) return points[0];
  const span = marks[next] - marks[next - 1];
  const progress = span > 0 ? (mark - marks[next - 1]) / span : 0;
  return {
    x: points[next - 1].x + (points[next].x - points[next - 1].x) * progress,
    y: points[next - 1].y + (points[next].y - points[next - 1].y) * progress,
  };
}

// A bend is a corner of the road worth a turn instruction: not at either end, at least 25 m after
// the bend before it, and at least 40 degrees. Bearings run over a stretch of road either side, so
// a corner drawn with several close points still counts once. It takes the street of the nearest
// signpost within 50 m, if there is one.
function roadBends(points, along, signposts) {
  const fromStart = 20;
  const fromEnd = 15;
  const spacing = 25;
  const degrees = 40;
  const window = 16;
  const reach = 50;
  const total = along[along.length - 1];
  const bends = [];
  for (let index = 1; index < points.length - 1; index++) {
    const at = along[index];
    const corner = points[index];
    if (at < fromStart || !(total - at > fromEnd)) continue;
    if (bends.length && at - bends[bends.length - 1].at < spacing) continue;
    const before = locate(points, along, at - window);
    const after = locate(points, along, at + window);
    const angle = turn(bearing(before, corner), bearing(corner, after));
    if (Math.abs(angle) < degrees) continue;
    let nearest = null;
    for (const post of signposts) {
      if (!nearest || distance(post.at, corner) < distance(nearest.at, corner)) nearest = post;
    }
    bends.push({
      at,
      angle,
      street: nearest && distance(nearest.at, corner) <= reach ? nearest.street : null,
    });
  }
  return bends;
}

// ---- the walk from one leg to the next ---------------------------------------------------------

const LEG_RULES = Object.freeze({
  smallestTurn: 30,
  turnRange: 70,
  steepestWayHome: 120,
  retryGentler: 0.3,
  retryWiderOutside: 25,
  nudge: 45,
});

const START_SALT = 5n;
const turnSizeSalt = (leg) => BigInt(8 * leg + 2);
const turnSideSalt = (leg) => BigInt(8 * leg + 3);

// Where a leg sets off from and which way it turns. Pure, so a song always takes the same walk.
// `previous` is the road this leg continues from; without one the leg starts at a seeded place.
// `nudge` counts the times this leg has come up empty, each swinging its turn further round.
export function createLegPlan({ leg = 0, seed, span = 130, previous = null, nudge = 0 }) {
  let start;
  let heading;
  if (previous && previous.points && previous.points.length) {
    const last = previous.points[previous.points.length - 1];
    start = { x: last.x, y: last.y };
    heading = previous.heading;
  } else {
    const count = CITY.starts.length;
    const spot = CITY.starts[(Math.trunc(seed.unit(START_SALT) * count) + leg) % count];
    start = metres(spot);
    heading = spot.heading;
  }
  const size = seed.unit(turnSizeSalt(leg)) * LEG_RULES.turnRange + LEG_RULES.smallestTurn;
  const wander = seed.unit(turnSideSalt(leg)) >= 0.5 ? size : -size;
  const home = turn(heading, bearing(start, { x: 0, y: 0 }));
  const outside = !(
    start.x >= CITY.box.minX && start.x < CITY.box.maxX
    && start.y >= CITY.box.minY && start.y < CITY.box.maxY
  );
  const angle = (outside ? Math.min(Math.max(home, -LEG_RULES.steepestWayHome), LEG_RULES.steepestWayHome) : wander)
    + nudge * LEG_RULES.nudge;
  const plan = { start, heading, turn: angle, outside, span };
  // Where to ask for a route to; later attempts try the other side, then a gentler turn.
  plan.destination = (attempt = 0) => {
    let variant;
    if (outside) variant = angle + attempt * LEG_RULES.retryWiderOutside;
    else if (attempt === 1) variant = -angle;
    else if (attempt === 2) variant = angle * LEG_RULES.retryGentler;
    else variant = angle;
    return step(start, heading + variant, span);
  };
  return plan;
}
