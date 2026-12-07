// Notifications, the caches: what a frame is compared by before it is drawn again, the shapes it
// reuses, and the pile's own shadow, which the canvas draws for itself instead of asking the
// compositor to filter the whole canvas after every frame.
//
// The view is a pure function of the playback position (see notifications.js), so most frames draw
// the same shapes over and over: a settled stack asks for the same rounded rects sixty times a
// second, and a frame whose every drawn value is where the last one left it need not be drawn at
// all.
//
// Nothing here touches the DOM until a factory is called, so the keys, the still-frame test and
// the eviction can be run in Node.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b; the full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.

import { KIND, TABLES } from "./plan.js";

// MARK: Steps

// A drawn value is compared at one of these steps before it counts as a change, and every one is
// finer than a screen pixel (or a shade nobody can tell apart) at the sizes this view draws at: a
// frame skipped because nothing crossed a step is a frame nobody could have seen.
export const STEPS = Object.freeze({
  geometry: 1 / 64,   // design units: about a sixteenth of a pixel on a 1280-wide window
  alpha: 1 / 256,
  angle: 0.01,        // degrees of slot tilt
  unit: 1 / 512,      // squash and scale
  position: 1 / 200,  // seconds: less than one frame at 60 fps
});

// A number as the integer it rounds to at a step, so two frames compare exactly: -0 and 0 are the
// same frame, and 0.1 + 0.2 and 0.3 land on the same key.
export function quantise(value, step) {
  const steps = Math.round((Number(value) || 0) / step);
  return steps === 0 ? 0 : steps;
}

// MARK: A frame

// The moment nothing about an item moves with the song any more: every word has arrived (and the
// glyph that word brought has stopped wobbling with it), and a widget's colour blobs have finished
// blooming. A widget's bar is settled by then too (it fills until a moment after the line).
export function settledAt(item) {
  const words = Math.max(
    item.head ? item.head.until : -Infinity,
    item.body ? item.body.until : -Infinity,
  );
  const bloom = item.end + 0.75 + 0.7 * Math.max(item.end - item.start, 0.4);
  return Math.max(words, bloom);
}

// Whether a frame can be skipped for up to a second: every card on it is a banner or a box whose
// words have all arrived. An assistant panel's rim turns with the song, a pill spins, a glance's
// rings sweep and a widget's bar fills, so a frame with one of those on it always draws. The widget
// header's clock still ticks: the key carries the whole second, so a still feed draws once a second
// rather than sixty times.
export function stillFrame(feed, position) {
  if (!feed) return true;
  if (feed.blur > 0 || feed.pill) return false;
  for (const slot of feed.slots) {
    if (slot.echoes.length) return false;
    for (const card of slot.cards) {
      if (card.item.kind !== KIND.banner && card.item.kind !== KIND.widget) return false;
      if (card.handoff > 0) return false;
      if (position < settledAt(card.item)) return false;
    }
  }
  return true;
}

function rectKey(rect) {
  return [
    quantise(rect.x, STEPS.geometry),
    quantise(rect.y, STEPS.geometry),
    quantise(rect.width, STEPS.geometry),
    quantise(rect.height, STEPS.geometry),
  ];
}

// The state of one frame as a string: two frames with the same key draw the same picture, so the
// second one need not be drawn. `state` carries whatever the painter takes from outside the feed
// (the song, its colours, the font), `size` the canvas it draws into.
export function frameKey(feed, { position = 0, state = "", size = "", still = stillFrame(feed, position) } = {}) {
  if (!feed) return `${state}|${size}|empty`;
  const parts = [state, size];
  parts.push(quantise(feed.presence, STEPS.alpha), quantise(feed.scale, STEPS.unit));
  parts.push(quantise(feed.origin.x, STEPS.geometry), quantise(feed.origin.y, STEPS.geometry));
  parts.push(quantise(feed.blur, STEPS.alpha), quantise(feed.motion, STEPS.unit));
  // A frame that moves with the song carries its position to a fifth of a frame; a still one only
  // has to carry the second its clock shows.
  parts.push(still ? `s${Math.floor(position)}` : `p${quantise(position, STEPS.position)}`);
  for (const slot of feed.slots) {
    parts.push(...rectKey(slot.rect), ...rectKey(slot.ringRect));
    parts.push(quantise(slot.ringRadius, STEPS.geometry));
    parts.push(quantise(slot.tiltDegrees, STEPS.angle), quantise(slot.squash, STEPS.unit));
    parts.push(slot.echoes.length);
    for (const echo of slot.echoes) {
      parts.push(quantise(echo.strength, STEPS.alpha), quantise(echo.phase, STEPS.alpha));
    }
    for (const card of slot.cards) {
      parts.push(...rectKey(card.rect));
      parts.push(
        quantise(card.radius, STEPS.geometry),
        quantise(card.alpha, STEPS.alpha),
        quantise(card.blur, STEPS.alpha),
        quantise(card.content, STEPS.alpha),
        quantise(card.handoff, STEPS.alpha),
        card.cutouts ? card.cutouts.length : 0,
      );
    }
  }
  parts.push(feed.pill
    ? `${quantise(feed.pill.top, STEPS.geometry)},${quantise(feed.pill.age, STEPS.alpha)}`
    : "nopill");
  return parts.join("|");
}

// MARK: Caches

// A cache with a lid on it: the view keeps a handful of paths, and the oldest goes first, so a long
// song cannot grow it without end.
export class BoundedCache {
  constructor(limit = 8) {
    this.limit = Math.max(1, Math.trunc(limit) || 1);
    this.entries = new Map();
  }

  get size() {
    return this.entries.size;
  }

  get(key, make) {
    const found = this.entries.get(key);
    if (found !== undefined) return found;
    const made = make(key);
    if (this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value);
    this.entries.set(key, made);
    return made;
  }

  clear() {
    this.entries.clear();
  }
}

// MARK: Geometry

const CORNER_STEPS = 16;
// A superellipse quadrant, not a circular arc: Apple's continuous corners bulge closer to the
// corner than a plain radius. The browser has no such corner, so the path approximates one.
const CORNER_POWER = 0.45;
// The same 34 points for every rounded rect: only where they sit changes, never the shape of the
// corner, so the powers are taken once here rather than per path per frame.
const CORNER_COS = [];
const CORNER_SIN = [];
for (let step = 0; step <= CORNER_STEPS; step++) {
  const t = (Math.PI / 2) * (step / CORNER_STEPS);
  CORNER_COS.push(Math.pow(Math.cos(t), CORNER_POWER));
  CORNER_SIN.push(Math.pow(Math.sin(t), CORNER_POWER));
}

export function addRoundedRect(target, rect, radius) {
  const { x, y, width, height } = rect;
  if (!(width > 0) || !(height > 0)) return;
  const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
  if (r <= 0.01) {
    target.rect(x, y, width, height);
    return;
  }
  const cos = CORNER_COS;
  const sin = CORNER_SIN;
  target.moveTo(x + r, y);
  target.lineTo(x + width - r, y);
  for (let step = 0; step <= CORNER_STEPS; step++) target.lineTo(x + width - r + r * sin[step], y + r - r * cos[step]);
  target.lineTo(x + width, y + height - r);
  for (let step = 0; step <= CORNER_STEPS; step++) target.lineTo(x + width - r + r * cos[step], y + height - r + r * sin[step]);
  target.lineTo(x + r, y + height);
  for (let step = 0; step <= CORNER_STEPS; step++) target.lineTo(x + r - r * sin[step], y + height - r + r * cos[step]);
  target.lineTo(x, y + r);
  for (let step = 0; step <= CORNER_STEPS; step++) target.lineTo(x + r - r * cos[step], y + r - r * sin[step]);
  target.closePath();
}

// The view's shapes, by their geometry: a card that has settled asks for the same path sixty times
// a second, and a rounded rect is 68 lines to build.
const shapes = new BoundedCache(240);

export function roundedPath(rect, radius) {
  const key = [
    quantise(rect.x, STEPS.geometry), quantise(rect.y, STEPS.geometry),
    quantise(rect.width, STEPS.geometry), quantise(rect.height, STEPS.geometry),
    quantise(radius, STEPS.geometry),
  ].join(",");
  return shapes.get(key, () => {
    const path = new Path2D();
    addRoundedRect(path, rect, radius);
    return path;
  });
}

export function inset(rect, amount) {
  return { x: rect.x + amount, y: rect.y + amount, width: rect.width - 2 * amount, height: rect.height - 2 * amount };
}

// MARK: The pile's shadow

// The soft shadow the pile sits on, as the CSS drop-shadow it replaces put it there: 6 px down, an
// 18 px blur, 28% black, cast from the cards' own glass.
export const PILE_SHADOW = Object.freeze({
  opacity: 0.28, offsetY: 6, blur: 18, glass: 0.54,
});

// The pile's shadow, drawn inside the canvas. A CSS drop-shadow on the canvas made the compositor run
// a filter over the whole element after every frame it drew, and the element was as large as the
// window. One shadowed fill of the cards' own outlines is the same halo, in the same raster as the
// cards, and Skia blurs the mask itself: nothing is copied, stretched or layered.
//
// The fill is clipped to the outside of the pile, so the fill's own paint never lands on a card; its
// alpha is the glass's, because a canvas shadow is cast from the fill's alpha and the CSS shadow was
// cast from the cards' own. Blur and offset are in device pixels: a canvas shadow ignores the
// transform, exactly as a canvas filter does.
export function drawPileShadow(ctx, { shapes: pile, blur, offsetY, opacity }) {
  if (!pile.length || !(blur > 0)) return;
  const key = pile.map((shape) => [
    quantise(shape.rect.x, STEPS.geometry), quantise(shape.rect.y, STEPS.geometry),
    quantise(shape.rect.width, STEPS.geometry), quantise(shape.rect.height, STEPS.geometry),
    quantise(shape.radius, STEPS.geometry),
  ].join(",")).join(";");
  const paths = outlines.get(key, () => {
    const inside = new Path2D();
    const outside = new Path2D();
    outside.rect(-8192, -8192, 16384, 16384);
    for (const shape of pile) {
      addRoundedRect(inside, shape.rect, shape.radius);
      addRoundedRect(outside, shape.rect, shape.radius);
    }
    return { inside, outside };
  });
  ctx.save();
  // Inside the pile, the CSS shadow showed through the glass as its own alpha on the cards' alpha;
  // that much is dark enough to be seen, so it is laid under the glass rather than left out.
  ctx.clip(paths.inside);
  ctx.fillStyle = `rgba(0, 0, 0, ${(opacity * PILE_SHADOW.glass).toFixed(3)})`;
  ctx.fill(paths.inside);
  ctx.restore();
  ctx.save();
  ctx.clip(paths.outside, "evenodd");
  ctx.shadowColor = `rgba(0, 0, 0, ${opacity})`;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = offsetY;
  ctx.fillStyle = `rgba(0, 0, 0, ${PILE_SHADOW.glass})`;
  ctx.fill(paths.inside);
  ctx.restore();
}

// The pile's outline, by geometry: a settled stack asks for the same two paths every frame.
const outlines = new BoundedCache(8);
