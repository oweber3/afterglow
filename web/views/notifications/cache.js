// Notifications, the caches: what a frame is compared by before it is drawn again, the shapes it
// reuses, the pictures it keeps of cards that have stopped changing, and the pile's own shadow,
// which the canvas draws for itself instead of asking the compositor to filter the whole canvas
// after every frame.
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
// second one need not be drawn.
//
// The key holds what moves with the playback and nothing that does not. The song, its colours, the
// font and the canvas a frame is drawn with are the same on every frame of it and can be tens of
// thousands of characters long (a long song's lyrics), so `revision` stands for them instead: a
// small number the view bumps when any of them changes. `labels` carries the words and numbers the
// painter prints, which change at their own boundaries rather than at a step of the position (see
// frameLabels in paint.js).
export function frameKey(feed, { position = 0, revision = 0, labels = "", still = stillFrame(feed, position) } = {}) {
  if (!feed) return `${revision}|empty`;
  const parts = [revision, labels];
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

// MARK: The picture on the canvas

// The canvas holds one picture at a time, and the loop draws the next frame only when its key is not
// the one already there. Two things take that picture away while its key stays the same: assigning
// canvas.width or canvas.height, which wipes the backing store, and a symbol or word picture that
// arrives after the frame was drawn. A key that was forgotten must be drawn again even if it comes
// back unchanged.
export function createPaintedKey() {
  let key = "";
  let held = false;
  return {
    // Whether the frame with this key is the one on the canvas already.
    holds(candidate) { return held && candidate === key; },
    hold(candidate) { key = String(candidate); held = true; },
    // The canvas no longer shows that picture: draw the next frame, whichever key it has.
    forget() { held = false; },
  };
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

// MARK: Pictures

// A card's own painting does not change while the feed slides it about. A settled card's glass, its
// two hairlines, its glyph and its words are the same picture frame after frame, and drawing them
// again is where most of a painted frame goes: two gradients over the whole card, two rims round it,
// a glyph and a row of text, sixty times a second, for a picture that has not moved a pixel.
//
// So a card that has stopped changing is drawn once into a canvas of its own and blitted at its
// place from then on — one card-sized image instead of all of that. The store keeps a lid on how
// many pictures it holds and on how many pixels they take, oldest first. It never throws out a
// picture the frame in hand has asked for: a window too small for its own feed then draws those
// cards directly, rather than rebuilding one picture per card per frame (which would be worse than
// never caching them at all).
export function createSpriteStore({ doc = null, limit = 8, pixels = 4_000_000 } = {}) {
  const entries = new Map();
  const lid = Math.max(1, Math.trunc(limit) || 1);
  const budget = Math.max(1, Math.trunc(pixels) || 1);
  let used = 0;
  let frame = 0;
  let drawn = null;
  // The document pictures are made in: the one this store was given, or the page's. Nothing needs
  // one until a picture is asked for, and without one (a test, a page that is closing) no picture is
  // kept and every card is drawn as it always was.
  const documentFor = () => (typeof doc === "function" ? doc() : doc) || globalThis.document || null;

  function drop(key) {
    const entry = entries.get(key);
    if (!entry) return;
    used -= entry.pixels;
    entries.delete(key);
  }

  return {
    get size() { return entries.size; },
    get pixels() { return used; },
    get frame() { return frame; },
    get revision() { return drawn; },
    get limit() { return lid; },
    get budget() { return budget; },

    // A new frame: from here on, a picture asked for is one the frame shows. `revision` stands for
    // everything outside the feed a picture is drawn with — the canvas and its density, the font,
    // the song — so a frame carrying a new one throws every picture away before it asks for any:
    // a window that changed size, a screen of another density, another Quality level, another song.
    nextFrame(revision = null) {
      frame += 1;
      if (revision !== null && revision !== drawn) {
        drawn = revision;
        this.clear();
      }
    },

    // The picture under `key`, drawn by render(context) at `width` x `height` pixels the first time
    // it is asked for. Null when there is no room to keep it, or when it would be too big to keep at
    // all: the caller draws that card directly.
    sprite(key, width, height, render) {
      const found = entries.get(key);
      if (found) {
        found.frame = frame;
        // Newest last, so the first key in the map is always the oldest picture.
        entries.delete(key);
        entries.set(key, found);
        return found;
      }
      const w = Math.max(1, Math.ceil(Number(width) || 0));
      const h = Math.max(1, Math.ceil(Number(height) || 0));
      const taken = w * h;
      if (taken > budget) return null;
      // Room first: a picture that cannot be kept is not drawn at all — the card is drawn straight
      // onto the frame instead. Pictures this frame has not asked for go first.
      while (entries.size && (entries.size >= lid || used + taken > budget)) {
        let victim = null;
        for (const [held, entry] of entries) {
          if (entry.frame < frame) {
            victim = held;
            break;
          }
        }
        if (victim === null) return null;
        drop(victim);
      }
      const target = documentFor();
      if (!target) return null;
      const canvas = target.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const context = canvas.getContext("2d");
      if (!context) return null;
      render(context);
      entries.set(key, { canvas, pixels: taken, frame });
      used += taken;
      return entries.get(key);
    },

    clear() {
      entries.clear();
      used = 0;
    },
  };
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
//
// The two blurs are the same Gaussian, in the units each API measures it in. A CSS filter
// drop-shadow's blur value is the shadow's standard deviation; a canvas shadow's blur is twice its
// sigma and in device pixels, because a canvas shadow ignores the transform (measured in Chromium:
// an 18 px drop-shadow is sigma 18 and this shows it to within 1/255 at 1x, 1.5x and 2x, where the
// older blur * dpr was a stop narrower).
export const PILE_SHADOW = Object.freeze({
  opacity: 0.28, offsetY: 6, blur: 18, glass: 0.54,
});

// The canvas shadow that draws the CSS one: the CSS blur is the sigma, in device pixels, and a canvas
// shadow's blur is twice its sigma.
export function shadowPixels(shadow = PILE_SHADOW, dpr = 1) {
  const density = dpr > 0 ? dpr : 1;
  const sigma = shadow.blur * density;
  return { sigma, blur: 2 * sigma, offsetY: shadow.offsetY * density };
}

// What one card or pill adds to the pile's own alpha: how much of it is drawn at all (a card that is
// still arriving is part way there), and the glass the CSS filter's shadow was cast from.
export function shapeAlpha(shape, shadow = PILE_SHADOW) {
  const alpha = Number(shape && shape.alpha);
  const drawn = Number.isFinite(alpha) ? alpha : 1;
  return Math.min(Math.max(drawn, 0), 1) * shadow.glass;
}

// The pile's shadow, drawn inside the canvas. A CSS drop-shadow on the canvas made the compositor run
// a filter over the whole element after every frame it drew, and the element was as large as the
// window. Skia blurs a mask itself, so this is no copy of the window either: one shadowed fill of the
// pile's own outlines, in the same raster as the cards.
//
// The shadow is cast from the pile's own alpha, one fill per alpha, so a card (or the lift's pill)
// that is still arriving casts the shadow of what it shows, and cards at one alpha are one fill whose
// shadow counts their overlap once — an even-odd clip around the pile used to let two stacked cards'
// overlap through twice. What the blur drops on the cards is taken back off them, because the CSS
// shadow fell behind the glass and not on it.
//
// Blur and drop are in device pixels, as a canvas shadow measures them (see shadowPixels).
export function drawPileShadow(ctx, { shapes: pile, transform, device, shadow = PILE_SHADOW }) {
  if (!pile || !pile.length || !device) return;
  const dpr = device.dpr > 0 ? device.dpr : 1;
  const scale = transform && transform.scale > 0 ? transform.scale : 1;
  // One fill per alpha, the pile's own: a shape still arriving brings its own.
  const groups = new Map();
  for (const shape of pile) {
    const alpha = shapeAlpha(shape, shadow);
    if (!(alpha > 0)) continue;
    const key = quantise(alpha, STEPS.alpha);
    const group = groups.get(key);
    if (group) group.push(shape);
    else groups.set(key, [shape]);
  }
  if (!groups.size) return;
  const pixels = shadowPixels(shadow, dpr);
  ctx.save();
  ctx.translate(transform ? transform.x : 0, transform ? transform.y : 0);
  ctx.scale(scale, scale);
  // The shadow, thrown from each fill of the pile: the same halo CSS drew behind the element.
  for (const [key, group] of groups) {
    ctx.save();
    ctx.shadowColor = `rgba(0, 0, 0, ${shadow.opacity})`;
    ctx.shadowBlur = pixels.blur;
    ctx.shadowOffsetY = pixels.offsetY;
    ctx.fillStyle = `rgba(0, 0, 0, ${(key * STEPS.alpha).toFixed(3)})`;
    ctx.fill(pilePath(group, "cast"));
    ctx.restore();
  }
  const pileOutline = pilePath(pile, "outline");
  // The shadow fell behind the glass, not on it: take back what landed on the cards…
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000000";
  ctx.fill(pileOutline);
  ctx.globalCompositeOperation = "source-over";
  // …and lay the shade it made under the glass.
  ctx.fillStyle = `rgba(0, 0, 0, ${(shadow.opacity * shadow.glass).toFixed(3)})`;
  ctx.fill(pileOutline);
  ctx.restore();
}

// The pile's outline, by geometry: a settled stack asks for the same path every frame, and the
// panel's rim turns for seconds over an unchanged pile.
const outlines = new BoundedCache(12);

function pilePath(shapes, kind) {
  const key = kind + ":" + shapes.map((shape) => [
    quantise(shape.rect.x, STEPS.geometry), quantise(shape.rect.y, STEPS.geometry),
    quantise(shape.rect.width, STEPS.geometry), quantise(shape.rect.height, STEPS.geometry),
    quantise(shape.radius, STEPS.geometry), quantise(shapeAlpha(shape), STEPS.alpha),
  ].join(",")).join(";");
  return outlines.get(key, () => {
    const path = new Path2D();
    for (const shape of shapes) addRoundedRect(path, shape.rect, shape.radius);
    return path;
  });
}
