// Notifications, the painting: a browser port of Stanza's Sources/NotificationsStyle.swift.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b; the full, unmodified MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
// Everything here is drawn from the playback position alone, into one canvas, exactly as the
// source paints into one SwiftUI Canvas: there is no view state to lose between frames.
//
// The glass is faked the same way: a dark fill, a faint grey sheen and two hairline rims. The
// widget blooms with the album's colours. Words rise, pop, sharpen and lean as they are sung.
// SF Symbols are replaced by the shared platform-neutral symbol set (glyphs.js).

import { ATTACK, KIND, METRICS, RULES, SALTS, SPRINGS, TABLES, seededUnit, smooth, springValue, windowRows } from "./plan.js";
import { AHEAD_OPACITY } from "../../shared/prefs.js";
import { drawSymbol, glyphsRevision } from "./glyphs.js";
import {
  addRoundedRect, BoundedCache, createSpriteStore, drawPileShadow, inset, quantise, roundedPath, settledAt, STEPS, WIDGET_TIMING,
} from "./cache.js";

// MARK: Constants (NotificationsStyle.swift: NotifyLook, NotifyReveal, NotifyBanner, ...)

const LOOK = Object.freeze({
  // The top of the band dissolves, as notifications.css' mask-image did: nothing at the very top,
  // 55% of the way to clear at 5% of the band, clear again by 12%.
  topFade: 0.12, topFadeMid: 0.05, topFadeSoftness: 0.55,
  grey: "#f8f8f8",               // Color(.sRGB, 0.9725, 0.9725, 0.9725)
  secondary: 0.58, timeOpacity: 0.5,
  drawFloor: 0.002, blurFloor: 0.05,
  // Faked glass: a shade that deepens downwards, one top-lit sheen (the same gradient the app's own
  // glass uses, shared/tokens.css --ag-glass-sheen) and two hairline rims.
  bannerShade: 0.54, panelShade: 0.62, widgetShade: 0.6,
  glassLift: 0.05, sheenTop: 0.09, sheenFall: 0.38,
  rimInset: 0.5, rimWidth: 1,
  rimDown: Object.freeze([0.28, 0.05, 0.12]),
  rimAcross: Object.freeze([[0, 0.22], [0.18, 0], [0.84, 0], [1, 0.14]]),
  squashVertical: 0.7,
  echoReach: 16, echoOpacity: 0.42, echoFadePower: 1.5, echoWidth: 0.6, echoWidthGain: 1.6,
  // Words rest a little below full white, and the one being sung lifts to it (wordTone).
  wordRest: 0.86,
});

const REVEAL = Object.freeze({
  riseShare: 0.7, lift: 1.2, liftAttack: 0.08, liftRelease: 4.0,
  pop: 0.07, longGain: 1.7, wobbleDecay: 0.12, wobbleOmega: 17.0, wobbleDip: 0.5, minScale: 0.05,
  leanDegrees: 8.0, leanFullWidth: 44, longLean: 1.3,
  fadeWindow: 0.1, fadeIn: 0.06, blur: 2.5,
});

const BANNER = Object.freeze({
  tileSide: 38.33, tileX: 14, tileRadius: 8.6,
  tileLighten: 0.2, tileDarken: 0.26,
  tileRimInset: 0.3, tileRimRadius: 8.3, tileRimWidth: 0.6,
  tileRimTop: 0.36, tileRimBottom: 0.03,
  glyphSize: 19,
  // The age label is set a size under the title and held well back, so it reads as a stamp.
  timeX: 356, timeSize: 14,
  recent: 50.0, minuteRounding: 10.0, secondsPerMinute: 60.0,
});

const PANEL = Object.freeze({
  spin: 0.9,                     // radians per second of song
  outerGlow: Object.freeze({ opacity: 0.62, blur: 12, width: 5 }),
  innerGlow: Object.freeze({ opacity: 0.34, blur: 13, width: 11 }),
  pillGlow: Object.freeze({ opacity: 0.5, blur: 8, width: 4.5 }),
  rimInset: 0.8, rimWidth: 1.6, rimGain: 1.1,
  glowFadeDelay: 0.5, glowFadeLength: 1.9, glowFloor: 0.5,
  glowWindow: 2.0, glowLongGain: 1.5, glowDecay: 0.32,
  pillShade: 0.6, pillSheen: 0.12, pillFade: 0.08,
  barCount: 7, barWidth: 3.5, barPitch: 6.5, barMin: 5, barGain: 11,
  barFalloff: 6.0, barPhase: 0.9, barSpeed: 5.2,
});

export const WIDGET = Object.freeze({
  blobSpots: Object.freeze([
    Object.freeze([0.88, 0.16, 0.5]),
    Object.freeze([0.1, 1, 0.48]),
    Object.freeze([0.6, 0.82, 0.36]),
    Object.freeze([0.02, 0.1, 0.32]),
    Object.freeze([1, 0.95, 0.3]),
  ]),
  fallbackSteps: Object.freeze([0, 3, 6, 9]), fallbackLighten: 0.2,
  ...WIDGET_TIMING,
  blobSmall: 0.6, blobCore: 0.6, blobMid: 0.32, blobMidStop: 0.45,
  glossTop: 0.13, glossBottom: 0.03,
  glyphCentre: Object.freeze({ x: 26, y: 26 }), glyphSize: 14, glyphOpacity: 0.9,
  headerSize: 13,
  // Both header labels sit on the glyph's centre line, so the row reads as one.
  titleOrigin: Object.freeze({ x: 40, y: 19.5 }), titleOpacity: 0.86, titleFallback: "Now Playing",
  titleClip: Object.freeze({ x: 40, y: 17.5, width: 281.67, height: 20 }),
  timeCorner: Object.freeze({ x: 331.67, y: 19.5 }), timeOpacity: 0.5,
  track: Object.freeze({ x: 18, y: 142.33, width: 313.67, height: 4 }),
  trackOpacity: 0.16, fillOpacity: 0.95,
  textBottom: 130.33,
  // A line taller than the text block scrolls through it: the row at a cut edge is drawn this faint,
  // so the eye reads a line that goes on rather than one that ends there.
  edgeFade: 0.38,
  progressMinWord: 0.12,
});

export const GLANCE = Object.freeze({
  shadowOpacity: 0.5, shadowRadius: 3, shadowY: 1,
  // One text column: the note, its divider and the caption on top, then the three rows of the song,
  // all starting on rowsOrigin.x, and all stopping a clear columnGap short of the countdown's disc.
  columnGap: 10,
  // Both the note and the caption are placed by their middles (glyphs.js centres a symbol's box on
  // the centre it is given), so the little row reads as one line: note, hairline, words.
  noteCentre: Object.freeze({ x: 14, y: 10.5 }),
  divider: Object.freeze({ x: 23, y: 4, width: 1, height: 13 }),
  caption: "NOW PLAYING", captionOrigin: Object.freeze({ x: 27, y: 4 }), captionSize: 13,
  rowsOrigin: Object.freeze({ x: 8, y: 18 }), rowPitch: 16, rowSize: 12,
  rowsClip: Object.freeze({ y: 18, height: 50 }),
  primary: 0.95, untitled: "Unknown song",
  discSide: 58, discShade: "rgba(38, 38, 38, 0.72)",
  countdownCentre: Object.freeze({ x: 207, y: 36 }), songCentre: Object.freeze({ x: 297, y: 36 }),
  arcRadius: 23.5, arcWidth: 5, trackOpacity: 0.2, arcOpacity: 0.95,
  countdownSize: 20, noteSize: 18, minSpan: 0.01,
  top: -90, turn: 360, sweepStart: 135, sweep: 270,
  // The song gauge's two labels stack in the ring's clear middle: the percentage above the centre
  // line, the note under it, the pair centred in the ring and both well inside the stroke.
  percentSize: 14, percentRise: 6, smallNote: 9, smallNoteDrop: 7.5,
});

// The room a glance row has for its words: from the column's left edge to a clear gap short of the
// countdown's disc, so a long title is cut with an ellipsis in open space, never under the ring.
export function glanceRowWidth() {
  return GLANCE.countdownCentre.x - GLANCE.discSide / 2 - GLANCE.columnGap - GLANCE.rowsOrigin.x;
}

// MARK: Geometry

// The rounded rect, its path cache and the inset live in cache.js, next to the sprites that are
// built out of them; `addRoundedRect` stays exported here, where the painting is.
export { addRoundedRect } from "./cache.js";

// MARK: The pill

// Where the "listening" pill rests: the middle of the column, under the pile.
export function pillRect(pill) {
  return {
    x: (METRICS.columnWidth - METRICS.pillWidth) / 2,
    y: pill.top,
    width: METRICS.pillWidth,
    height: METRICS.pillHeight,
  };
}

// The "listening" capsule's arrival: the spring it lands on, and the fade that comes with it. With no
// motion (Reduce Motion) it is in place at full strength from its first frame: the owner's rule for
// this look is that it switches, it does not travel.
export function pillPose(pill, motion = 1) {
  if (!(motion > 0)) return { scale: 1, alpha: 1 };
  return {
    scale: springValue(SPRINGS.pill, pill.age),
    alpha: Math.min(Math.max(pill.age / PANEL.pillFade, 0), 1),
  };
}

// The pill as the pile's shadow sees it: the spring it arrives on shrinks it about its middle and it
// fades in over the first fraction of that, so a pill that has just appeared casts no shadow yet.
export function pillShape(pill, motion = 1) {
  const rest = pillRect(pill);
  const pose = pillPose(pill, motion);
  const width = rest.width * pose.scale;
  const height = rest.height * pose.scale;
  return {
    rect: {
      x: rest.x + (rest.width - width) / 2,
      y: rest.y + (rest.height - height) / 2,
      width,
      height,
    },
    radius: height / 2,
    alpha: pose.alpha,
  };
}

// MARK: Room for a filtered draw

// How far a blurred draw spreads past the box it is drawn in, in design units: a canvas filter's
// blur is measured in CSS pixels, and a design unit is `detail` device pixels of the screen's.
export function blurReach(blur, pxScale, detail) {
  return (blur * pxScale) / Math.max(detail, 0.01);
}

// The room a card's filtered draws need inside its clip: the widest of the card's own arrival blur, a
// glance's drop shadow and an assistant panel's rainbow halo. The halo (drawRing) reaches much
// further than the blur of a panel that is nearly arrived gets, and a clip narrower than it cuts the
// halo off until the blur is gone.
export function cardClipReach(card, pxScale, detail) {
  let reach = 0;
  if (card.blur > LOOK.blurFloor) reach = 3 * card.blur * pxScale;
  if (card.item.kind === KIND.glance) {
    reach = Math.max(reach, 3 * GLANCE.shadowRadius * pxScale + GLANCE.shadowY * pxScale);
  }
  if (card.item.kind === KIND.assistant) {
    const halo = PANEL.outerGlow;
    reach = Math.max(reach, halo.width + 3 * blurReach(halo.blur, pxScale, detail));
  }
  return reach;
}

// MARK: The numbers on the cards

// What the cards print changes at its own boundaries — a clock at each whole second, a countdown
// when its fraction of a second runs out, the age stamp every ten minutes — and not at the steps of
// the playback position a frame key carries. The key asks for these too (frameLabels), so a paused
// seek that only moves a clock still draws.

export function clockText(seconds) {
  const whole = Math.max(0, Math.trunc(seconds));
  return `${Math.trunc(whole / BANNER.secondsPerMinute)}:${String(whole % BANNER.secondsPerMinute).padStart(2, "0")}`;
}

// "now" while the line is recent, then a stamp that steps up every ten minutes.
export function ageText(since) {
  if (since < BANNER.recent) return "now";
  return `${Math.max(1, Math.trunc((since + BANNER.minuteRounding) / BANNER.secondsPerMinute))}m ago`;
}

// The seconds a glance counts down until the next line.
export function countdownText(item, position) {
  return String(Math.ceil(item.end - position));
}

// The song gauge's percentage.
export function percentText(progress) {
  return `${Math.trunc(progress * 100)}%`;
}

// Every label one card prints, as a short string: the clock the widget and the glance show, the
// seconds a glance counts down, the gauge's percentage and a banner's age stamp. One definition,
// asked by the frame key (frameLabels) and by the key of the card's own picture (pictureKey).
export function cardLabels(card, feed, position) {
  const item = card.item;
  if (item.kind === KIND.widget) return clockText(position);
  if (item.kind === KIND.glance) {
    const length = feed && feed.plan ? feed.plan.length : 0;
    const progress = length > 0 ? Math.min(Math.max(position / length, 0), 1) : 0;
    return `${clockText(position)},${countdownText(item, position)},${percentText(progress)}`;
  }
  return ageText(position - item.end);
}

// Every label the frame prints, as one short string for the frame key.
export function frameLabels(feed, position) {
  if (!feed) return "";
  const labels = [];
  for (const slot of feed.slots) {
    for (const card of slot.cards) labels.push(cardLabels(card, feed, position));
  }
  return labels.join(",");
}

// MARK: A card that has stopped changing

// A card's picture stops changing long before the card leaves. Its glass, rims, glyph and words are
// drawn from the item and the plan alone; what moves afterwards is only where the feed puts it, and
// a blit moves with it. So a card that has settled is painted once into a canvas of its own (see
// createSpriteStore in cache.js) and drawn from there on every frame after that, which is one
// card-sized image instead of two gradients, two hairlines, a glyph and a row of words.

// A glyph that arrived with a word still wobbles with it: after this many seconds the wobble is
// under a twentieth of a degree, and the picture can be kept.
const GLYPH_SETTLE = 1;

// A card's own transform counts as square, with no lean, below this: a frame that leans a kept card
// draws it through the transform instead of straight onto the screen's pixels.
const AXIS = 1e-6;

// The pictures of cards that have stopped changing. Eight of them, four megapixels between them:
// about the visible pile at the screen's own density and a little over (a banner is 0.37 MPx at 1x
// and 0.83 at 1.5x, a widget 0.92 and 2.07), and never more than sixteen megabytes of canvas.
const pictures = createSpriteStore({ limit: 8, pixels: 4_000_000 });

// A card is identified by the item it draws, so the key of its picture does not have to carry the
// item's layouts: a long song's lyrics are tens of thousands of characters, drawn sixty times a
// second.
const ITEM_IDS = new WeakMap();
let nextItemId = 1;

export function itemId(item) {
  let id = ITEM_IDS.get(item);
  if (id === undefined) {
    id = nextItemId;
    nextItemId += 1;
    ITEM_IDS.set(item, id);
  }
  return id;
}

// When nothing in a card moves with the song any more: every word has arrived and stopped wobbling,
// a widget's blobs have bloomed and its bar has filled, an assistant panel's glow has pulsed for the
// last time and its rim has stopped turning with the song. A glance is never settled: its rings
// sweep and its gauge fills for as long as the song plays.
export function cardSettledAt(item) {
  const words = settledAt(item);
  switch (item.kind) {
    case KIND.assistant:
      return Math.max(words, item.end + PANEL.glowFadeDelay + PANEL.glowFadeLength);
    case KIND.glance:
      return Infinity;
    default:
      return words;
  }
}

// The size a card is drawn at while it rests in its slot, in design units, or null when this frame
// draws it at another size (an arrival, a card buried in a stack) or never keeps still (a glance).
export function designBox(card) {
  const item = card.item;
  let width;
  let height;
  switch (item.kind) {
    case KIND.banner: width = METRICS.bannerWidth; height = item.size.height; break;
    case KIND.assistant: width = METRICS.panelWidth; height = item.size.height; break;
    case KIND.widget: width = METRICS.widgetWidth; height = METRICS.widgetHeight; break;
    default: return null;
  }
  const same = (a, b) => quantise(a, STEPS.geometry) === quantise(b, STEPS.geometry);
  if (!same(card.rect.width, width) || !same(card.rect.height, height)) return null;
  return { width, height };
}

// Whether the frame draws this card exactly the picture it drew last time: it is whole (not part way
// in, part way out, or buried behind another card), its words have all arrived, and no glyph inside
// it is still wobbling.
export function cardStill(card, { position, glyphAt = -Infinity }) {
  if (!designBox(card)) return false;
  if (!(card.alpha >= 1)) return false;
  if (card.blur > LOOK.blurFloor) return false;
  if (card.handoff > 0) return false;
  if (!(position >= cardSettledAt(card.item))) return false;
  return !Number.isFinite(glyphAt) || position >= glyphAt + GLYPH_SETTLE;
}

// What one picture is: the look it is drawn in (`look` holds the view's own settings and the
// revision that stands for the canvas, the font and the song), the item, the size and roundness it
// is drawn at, the words and numbers it prints, and the glyph on it. Two frames that agree on all
// of that draw the same card.
export function pictureKey(card, { look, box, labels = "", glyph = "" }) {
  return [
    look,
    itemId(card.item),
    box.width,
    box.height,
    quantise(card.radius, STEPS.geometry),
    quantise(card.content, STEPS.alpha),
    labels,
    glyph,
  ].join("|");
}

// MARK: Colour helpers

const HEX = /^#?([0-9a-f]{6})$/i;

function channels(hex) {
  const match = HEX.exec(String(hex || ""));
  if (!match) return [255, 255, 255];
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function rgba(rgb, alpha) {
  const a = Math.min(Math.max(alpha, 0), 1);
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

function mixHex(from, to, amount) {
  const a = channels(from);
  const b = channels(to);
  const mixed = a.map((value, index) => Math.round(value + (b[index] - value) * amount));
  return "#" + mixed.map((value) => value.toString(16).padStart(2, "0")).join("");
}

// The tone of a lyric word: resting words sit a little below full white, and the word being sung
// lifts to it. A tone, not a movement, so it is kept under Reduce Motion.
export function wordTone(holding = 0) {
  const lift = Math.min(Math.max(holding, 0), 1);
  return LOOK.wordRest + (1 - LOOK.wordRest) * lift;
}

// MARK: A label that has to fit

// A label too wide for the room it is given: cut with an ellipsis, on a word boundary where it can,
// so a long title ends on a word rather than in the middle of a letter. The measurer is the
// caller's, so this stays pure and is tested without a canvas.
export function ellipsize(text, limit, measure, ellipsis = "\u2026") {
  const full = String(text);
  if (!(limit > 0) || !full) return "";
  if (measure(full) <= limit) return full;
  if (measure(ellipsis) > limit) return "";
  // The longest run of characters that fits beside the ellipsis, by halving: a title measured on
  // every frame should not be measured a character at a time.
  const room = limit - measure(ellipsis);
  let low = 0;
  let high = full.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(full.slice(0, middle)) <= room) low = middle;
    else high = middle - 1;
  }
  let cut = full.slice(0, low).trimEnd();
  const space = cut.lastIndexOf(" ");
  if (space > 0) cut = cut.slice(0, space).trimEnd();
  return cut ? cut + ellipsis : ellipsis;
}

// MARK: Painter

class NotifyPainter {
  constructor(ctx, feed, {
    position, motion, title, artist, palette, font, fontFor, white, pxScale, device, revision,
  }) {
    this.ctx = ctx;
    this.feed = feed;
    this.position = position;
    this.motion = motion;
    this.title = title || "";
    this.artist = artist || "";
    this.palette = Array.isArray(palette) ? palette.filter((value) => HEX.test(String(value))) : [];
    this.font = font;
    this.fontFor = fontFor;
    this.whiteHex = white || "#ffffff";
    this.pxScale = pxScale || 1;
    // The canvas being drawn into, in CSS pixels and device pixels, for the two passes that work in
    // device space (the pile's shadow and the band's top fade).
    this.device = device || null;
    // Device pixels per design unit: how far a canvas blur spreads once the painter's own scale and
    // the screen's density are in it.
    this.detail = (device && device.dpr ? device.dpr : 1) * this.pxScale;
    // Everything this painter takes from outside the feed, and the revision that stands for the
    // canvas, the font and the song, as one short string: a card's own picture is good for as long
    // as these are (see pictureKey).
    this.look = [
      Number(revision) || 0,
      glyphsRevision(),
      this.motion,
      this.whiteHex,
      this.title,
      this.artist,
      this.palette.join("+"),
    ].join("|");
  }

  draw() {
    const { ctx } = this;
    // The pile's shadow goes under the cards, and the band's top edge dissolves last, over all of it.
    if (this.device) this.drawShadow();
    ctx.save();
    ctx.translate(this.feed.origin.x, this.feed.origin.y);
    ctx.scale(this.feed.scale, this.feed.scale);
    for (const slot of this.feed.slots) this.drawSlot(slot);
    if (this.feed.pill) this.drawPill(this.feed.pill);
    ctx.restore();
    this.fadeTop();
  }

  // The soft shadow the pile sits on, drawn inside the canvas: a CSS drop-shadow on the whole canvas
  // made the compositor filter the window's width of pixels again after every frame.
  drawShadow() {
    const pile = [];
    for (const slot of this.feed.slots) {
      for (const card of slot.cards) {
        if (!(card.alpha > LOOK.drawFloor)) continue;
        pile.push({ rect: card.rect, radius: card.radius, alpha: card.alpha });
      }
    }
    if (this.feed.pill) {
      const pill = pillShape(this.feed.pill, this.motion);
      if (pill.alpha > 0) pile.push(pill);
    }
    if (!pile.length) return;
    drawPileShadow(this.ctx, {
      shapes: pile,
      transform: { x: this.feed.origin.x, y: this.feed.origin.y, scale: this.feed.scale },
      device: this.device,
    });
  }

  // The band's top edge dissolves, as the CSS mask-image it replaces did. A mask was a second
  // full-size pass over a canvas that changes every frame; a destination-out fill of the band's top
  // twelfth costs a fraction of one, in the same raster as the cards.
  fadeTop() {
    const device = this.device;
    if (!device) return;
    const band = device.height * LOOK.topFade;
    if (!(band > 0)) return;
    const { ctx } = this;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "destination-out";
    const fade = ctx.createLinearGradient(0, 0, 0, band * device.dpr);
    fade.addColorStop(0, "rgba(0, 0, 0, 1)");
    fade.addColorStop(LOOK.topFadeMid / LOOK.topFade, `rgba(0, 0, 0, ${1 - LOOK.topFadeSoftness})`);
    fade.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, device.width * device.dpr, band * device.dpr);
    ctx.restore();
  }

  white(amount) {
    return rgba([255, 255, 255], amount);
  }

  grey(amount) {
    return rgba(channels(LOOK.grey), amount);
  }

  black(amount) {
    return rgba([0, 0, 0], amount);
  }

  colour(hex, amount) {
    return rgba(channels(hex), amount);
  }

  // MARK: A slot

  // A slot leans and squashes about the middle of its bottom edge when it lands and with every word.
  drawSlot(slot) {
    const { ctx } = this;
    const midX = slot.rect.x + slot.rect.width / 2;
    const maxY = slot.rect.y + slot.rect.height;
    ctx.save();
    ctx.translate(midX, maxY);
    ctx.rotate((slot.tiltDegrees * Math.PI) / 180);
    ctx.scale(1 + slot.squash, 1 - LOOK.squashVertical * slot.squash);
    ctx.translate(-midX, -maxY);
    for (const echo of slot.echoes) {
      const fade = 1 - echo.phase;
      const reach = LOOK.echoReach * (1 - fade * fade * fade);
      const ring = {
        x: slot.ringRect.x - reach,
        y: slot.ringRect.y - reach,
        width: slot.ringRect.width + 2 * reach,
        height: slot.ringRect.height + 2 * reach,
      };
      ctx.save();
      ctx.globalAlpha *= Math.min(1, echo.strength * LOOK.echoOpacity * Math.pow(fade, LOOK.echoFadePower));
      ctx.strokeStyle = this.white(1);
      ctx.lineWidth = LOOK.echoWidth + LOOK.echoWidthGain * fade;
      ctx.stroke(roundedPath(ring, slot.ringRadius + reach));
      ctx.restore();
    }
    for (const card of slot.cards) this.drawCard(card);
    ctx.restore();
  }

  drawCard(card) {
    if (!(card.alpha > LOOK.drawFloor)) return;
    const { ctx } = this;
    ctx.save();
    if (card.cutouts && card.cutouts.length) {
      // Only drawn outside the cards in front (Path.clip(options: .inverse) in the source).
      ctx.clip(cutoutClip(card.cutouts), "evenodd");
    }
    // A card that has stopped changing, put onto the canvas where the frame puts it: one blit of the
    // picture this view drew of it, in the screen's own pixels.
    const picture = this.cardPicture(card);
    if (picture) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(picture.canvas, picture.x, picture.y);
      ctx.restore();
      return;
    }
    ctx.globalAlpha *= Math.min(Math.max(card.alpha, 0), 1);
    const filters = [];
    if (card.blur > LOOK.blurFloor) filters.push(`blur(${card.blur * this.pxScale}px)`);
    if (card.item.kind === KIND.glance) {
      filters.push(
        `drop-shadow(0 ${GLANCE.shadowY * this.pxScale}px ${GLANCE.shadowRadius * this.pxScale}px rgba(0, 0, 0, ${GLANCE.shadowOpacity}))`,
      );
    }
    if (filters.length) {
      // A filtered draw is a saveLayer, and an unclipped one is as big as the canvas: keep it on
      // the card, with room for every effect drawn inside it to fade out.
      const reach = cardClipReach(card, this.pxScale, this.detail);
      ctx.beginPath();
      ctx.rect(card.rect.x - reach, card.rect.y - reach, card.rect.width + 2 * reach, card.rect.height + 2 * reach);
      ctx.clip();
      ctx.filter = filters.join(" ");
    }
    this.paint(card);
    ctx.restore();
  }

  // Where this frame puts a card's top left corner, in device pixels, and how big it draws the card
  // there — or null when the frame leans the card (a slot's tilt) or when the canvas cannot say
  // (no getTransform), in which case the card is drawn as it always was.
  deviceBox(card) {
    const { ctx } = this;
    const matrix = typeof ctx.getTransform === "function" ? ctx.getTransform() : null;
    if (!matrix || !(matrix.a > 0) || !(matrix.d > 0)) return null;
    if (Math.abs(matrix.b) > AXIS || Math.abs(matrix.c) > AXIS) return null;
    return {
      x: matrix.a * card.rect.x + matrix.e,
      y: matrix.d * card.rect.y + matrix.f,
      width: matrix.a * card.rect.width,
      height: matrix.d * card.rect.height,
    };
  }

  // The picture of a card that has stopped changing: the canvas it was drawn into and where it goes,
  // or null when the card has to be drawn as it is. A picture is the card at the screen's own
  // density, so it is only worth anything while the frame wants the card at the size it was drawn
  // at: the feed swells and slides as a line arrives, and a picture stretched to follow it costs
  // what drawing the card costs, and shows the same thing a shade softer.
  cardPicture(card) {
    const box = designBox(card);
    if (!box) return null;
    const glyph = this.glyphOf(card.item);
    if (!cardStill(card, { position: this.position, glyphAt: glyph.at })) return null;
    // A glowing panel's blurred ring reaches past the card, and a picture is only the card's own
    // size: it would be cut off. With Reduce Motion the glow never fades, so such a panel is
    // always drawn as it is.
    if (card.item.kind === KIND.assistant && this.glowLevel(card.item) > LOOK.drawFloor) return null;
    const device = this.deviceBox(card);
    if (!device) return null;
    const key = pictureKey(card, {
      look: this.look,
      box,
      labels: cardLabels(card, this.feed, this.position),
      glyph: `${glyph.name}@${glyph.at}`,
    });
    const density = this.detail;
    const picture = pictures.sprite(
      key,
      Math.round(box.width * density),
      Math.round(box.height * density),
      (context) => this.bake(context, card, density),
    );
    if (!picture) return null;
    if (Math.abs(device.width - picture.canvas.width) > 1) return null;
    if (Math.abs(device.height - picture.canvas.height) > 1) return null;
    return { canvas: picture.canvas, x: Math.round(device.x), y: Math.round(device.y) };
  }

  // A card painted into its own canvas: the card's box at the canvas's origin, at `density` device
  // pixels per design unit. The card is drawn by the same code the frame draws it with, so the
  // picture is the painter's own — only once.
  bake(context, card, density) {
    const outer = this.ctx;
    const outerDetail = this.detail;
    this.ctx = context;
    this.detail = density;
    context.setTransform(density, 0, 0, density, 0, 0);
    context.save();
    this.paint({
      ...card,
      // The card as if it rested at the canvas's origin: the picture is the card's box and nothing
      // else, so the frame that blits it puts it where the feed says.
      rect: { x: 0, y: 0, width: card.rect.width, height: card.rect.height },
      rest: card.rest ? { x: 0, y: 0, width: card.rest.width, height: card.rest.height } : card.rest,
    });
    context.restore();
    this.ctx = outer;
    this.detail = outerDetail;
  }

  paint(card) {
    switch (card.item.kind) {
      case KIND.banner: this.drawBanner(card); break;
      case KIND.assistant: this.drawPanel(card); break;
      case KIND.widget: this.drawWidget(card); break;
      default: this.drawGlance(card); break;
    }
  }

  // MARK: Shared pieces

  drawGlass(rect, radius, shade) {
    const { ctx } = this;
    const shape = roundedPath(rect, radius);
    // The card's own depth: one shade, deepening gently downwards, so the top edge catches the
    // light and the bottom settles back into the backdrop.
    const body = ctx.createLinearGradient(rect.x + rect.width / 2, rect.y, rect.x + rect.width / 2, rect.y + rect.height);
    body.addColorStop(0, this.black(shade - LOOK.glassLift));
    body.addColorStop(1, this.black(shade + LOOK.glassLift));
    ctx.fillStyle = body;
    ctx.fill(shape);
    // One sheen, lit at the top edge and clear by 38%: the same gradient as the app's own glass.
    const sheen = ctx.createLinearGradient(rect.x + rect.width / 2, rect.y, rect.x + rect.width / 2, rect.y + rect.height);
    sheen.addColorStop(0, this.grey(LOOK.sheenTop));
    sheen.addColorStop(LOOK.sheenFall, this.grey(0));
    ctx.fillStyle = sheen;
    ctx.fill(shape);
    this.drawRim(rect, radius);
  }

  drawRim(rect, radius) {
    const { ctx } = this;
    const edge = inset(rect, LOOK.rimInset);
    const path = roundedPath(edge, radius - LOOK.rimInset);
    const down = ctx.createLinearGradient(rect.x + rect.width / 2, rect.y, rect.x + rect.width / 2, rect.y + rect.height);
    down.addColorStop(0, this.white(LOOK.rimDown[0]));
    down.addColorStop(0.5, this.white(LOOK.rimDown[1]));
    down.addColorStop(1, this.white(LOOK.rimDown[2]));
    ctx.strokeStyle = down;
    ctx.lineWidth = LOOK.rimWidth;
    ctx.stroke(path);
    const across = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    for (const [stop, amount] of LOOK.rimAcross) across.addColorStop(stop, this.white(amount));
    ctx.strokeStyle = across;
    ctx.stroke(path);
  }

  label(text, size, weight, opacity, x, y, align = "left", baseline = "middle") {
    const { ctx } = this;
    ctx.save();
    ctx.font = this.font(size, weight);
    ctx.fillStyle = this.white(opacity);
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.fillText(String(text), x, y);
    ctx.restore();
  }

  labelWidth(text, size, weight) {
    const { ctx } = this;
    ctx.save();
    ctx.font = this.font(size, weight);
    const width = ctx.measureText(String(text)).width;
    ctx.restore();
    return width;
  }

  // The label `text` in the font `size`/`weight`, cut to the room it has: measured with the same
  // font it is drawn in, so what fits really fits.
  fitted(text, size, weight, room) {
    return ellipsize(text, room, (value) => this.labelWidth(value, size, weight));
  }

  // What the widget's header and the glance's third row print, from the one definition the frame
  // key reads too.
  clock(seconds) {
    return clockText(seconds);
  }

  drawSymbol(name, size, opacity, age, centre) {
    return drawSymbol(this.ctx, name, size, opacity, age, centre, this.motion, this.whiteHex);
  }

  // The item's glyph: its app symbol until a sung word brings a picture of its own.
  glyphOf(item) {
    let picture = null;
    for (const word of item.words) {
      if (word.start > this.position) continue;
      const name = this.pictureFor(word.text);
      if (name) picture = { name, at: word.start };
    }
    return picture || { name: item.icon, at: -Infinity };
  }

  // Stanza resolves word pictures when it builds the plan; here the shared word -> icon table is
  // asked at draw time, so a picture that arrives late appears without rebuilding the song. The
  // table caches the answer itself (glyphs.js), which is what a cache here would have done: the
  // painter is made afresh on every frame, so its own map only ever held one frame's words.
  pictureFor(text) {
    return this.pictureLookup(text);
  }

  drawGlyph(card, size, opacity, centre) {
    const icon = this.glyphOf(card.item);
    const age = Number.isFinite(icon.at) ? this.position - icon.at : card.age;
    drawSymbol(this.ctx, icon.name, size, opacity, age, centre, this.motion, this.whiteHex);
  }

  // MARK: Words

  // Sung words only: each rises into place, pops, leans and sharpens; words not yet sung are not
  // drawn. Once nothing in a layout moves any more, whole rows are drawn as plain text. `view` is
  // the window of rows a block shows (plan.js windowRows): a line taller than the block keeps every
  // row and scrolls through it, and a row the window cuts away fades into the card rather than
  // ending the line at a hard edge.
  drawWords(layout, origin, view = null) {
    const { ctx } = this;
    const middle = layout.type.lineHeight / 2;
    const lineHeight = layout.type.lineHeight;
    const window = view || { first: 0, count: layout.rows.length, above: false, below: false };
    const last = window.first + window.count - 1;
    // The window's first row is drawn where the block's first row goes: the rows above it are gone.
    const top = origin.y - window.first * lineHeight;
    // While the line is being sung only the rows above the window can hide words: those below it
    // have not been sung yet, so the row being sung is never the one that fades.
    const fadeOf = (row, settled) => {
      if (window.count < 2) return 1;
      if (window.above && row === window.first) return WIDGET.edgeFade;
      if (settled && window.below && row === last) return WIDGET.edgeFade;
      return 1;
    };
    if (!(this.position < layout.until)) {
      ctx.save();
      ctx.font = this.fontFor(layout.type);
      ctx.fillStyle = this.white(wordTone(0));
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      const alpha = ctx.globalAlpha;
      for (let row = window.first; row <= last && row < layout.rows.length; row += 1) {
        ctx.globalAlpha = alpha * fadeOf(row, true);
        ctx.fillText(layout.rows[row].text, origin.x, top + layout.rows[row].y + middle);
      }
      ctx.restore();
      return;
    }
    const rise = REVEAL.riseShare * lineHeight;
    const shown = { x: origin.x, y: top };   // the window's first row where the block's first row goes
    for (const word of layout.words) {
      if (word.start > this.position && !this.ahead) continue;
      const row = Math.round(word.y / lineHeight);
      if (row < window.first || row > last) continue;
      if (word.start > this.position) this.drawWaiting(word, layout.type, shown, fadeOf(row, true));
      else this.drawWord(word, layout.type, shown, rise, fadeOf(row, false));
    }
  }

  // lyrics_full_line: a word still to come, gray and still in the place it will be sung in.
  drawWaiting(word, type, origin, edge) {
    const { ctx } = this;
    ctx.save();
    ctx.globalAlpha *= AHEAD_OPACITY * edge;
    ctx.font = this.fontFor(type);
    ctx.fillStyle = this.white(1);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(word.text, origin.x + word.x + word.width / 2, origin.y + word.y + type.lineHeight / 2);
    ctx.restore();
  }

  drawWord(word, type, origin, rise, edge = 1) {
    const { ctx } = this;
    const age = this.position - word.start;
    const gain = word.isLong ? REVEAL.longGain : 1;
    // Reduce Motion switches this look, it does not travel: with no motion a word is drawn where it
    // lands, at full strength, with no drop, no pop, no lean, no fade and no blur. Only its tone
    // (which word is being sung) is kept, as a colour is not a movement.
    const moving = this.motion > 0;
    const wobble = moving ? this.motion * Math.exp(-age / REVEAL.wobbleDecay) * Math.cos(REVEAL.wobbleOmega * age) : 0;
    // The word being sung sits a touch larger and higher, and is the brightest word in its line;
    // there is no highlight colour. The tone is kept when the motion is not (switching instantly).
    const holding = moving
      ? Math.min(age / REVEAL.liftAttack, 1) * (1 - smooth((this.position - word.end) * REVEAL.liftRelease))
      : (this.position <= word.end ? 1 : 0);
    const active = moving ? holding * this.motion : 0;
    const drop = moving ? (this.ahead ? 0 : rise) * (1 - springValue(SPRINGS.word, age)) - REVEAL.lift * active : 0;
    const scale = moving
      ? (1 + REVEAL.pop * gain * active) * Math.max(REVEAL.minScale, 1 - REVEAL.wobbleDip * gain * wobble)
      : 1;
    const lean = moving
      ? word.sign * REVEAL.leanDegrees * wobble
        * Math.min(REVEAL.leanFullWidth / Math.max(word.width, 1), 1)
        * (word.isLong ? REVEAL.longLean : 1)
      : 0;
    ctx.save();
    // A row at a cut edge fades into the card, so the line reads as continuing past it.
    if (edge < 1) ctx.globalAlpha *= edge;
    // A word that waited in gray brightens where it is; it does not drop in out of a blur.
    if (this.ahead && moving) ctx.globalAlpha *= Math.min(1, AHEAD_OPACITY + (1 - AHEAD_OPACITY) * age / REVEAL.fadeIn);
    const fading = moving && !this.ahead && age < REVEAL.fadeWindow;
    if (fading) {
      ctx.globalAlpha *= Math.min(age / REVEAL.fadeIn, 1);
      ctx.filter = `blur(${REVEAL.blur * (1 - age / REVEAL.fadeWindow) * this.pxScale}px)`;
    }
    // Scaled from its left edge so the words after it never shift; leans about its own middle.
    ctx.translate(origin.x + word.x, origin.y + word.y + type.lineHeight / 2 + drop);
    ctx.scale(scale, scale);
    ctx.translate(word.width / 2, 0);
    ctx.rotate((lean * Math.PI) / 180);
    if (fading) {
      // A blurred draw is a saveLayer; unclipped that is the whole canvas for one word's first
      // tenth of a second. The clip is the word's own box, with room for the blur to spread.
      const reach = 4 * REVEAL.blur;
      ctx.beginPath();
      ctx.rect(
        -word.width / 2 - reach, -type.lineHeight / 2 - reach,
        word.width + 2 * reach, type.lineHeight + 2 * reach,
      );
      ctx.clip();
    }
    ctx.font = this.fontFor(type);
    ctx.fillStyle = this.white(wordTone(holding));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(word.text, 0, 0);
    ctx.restore();
  }

  // MARK: Banner

  drawBanner(card) {
    const item = card.item;
    this.drawGlass(card.rect, card.radius, LOOK.bannerShade);
    if (!(card.content > LOOK.drawFloor)) return;
    const { ctx } = this;
    ctx.save();
    ctx.clip(roundedPath(card.rect, card.radius));
    ctx.globalAlpha *= card.content;
    ctx.translate(card.rect.x, card.rect.y);
    const fit = card.rect.width / METRICS.bannerWidth;
    ctx.scale(fit, fit);
    this.drawIconTile(card);
    const headY = item.body.words.length === 0
      ? (item.size.height - item.head.type.lineHeight) / 2
      : METRICS.bannerHeadY;
    this.drawWords(item.head, { x: METRICS.bannerTextX, y: headY });
    this.drawWords(item.body, { x: METRICS.bannerTextX, y: METRICS.bannerBodyY });
    if (item.head.size.width <= METRICS.bannerHeadFit) {
      this.label(ageText(this.position - item.end), BANNER.timeSize, 400, LOOK.timeOpacity, BANNER.timeX, headY + item.head.type.lineHeight / 2, "right", "middle");
    }
    ctx.restore();
  }

  drawIconTile(card) {
    const { ctx } = this;
    const item = card.item;
    const side = BANNER.tileSide;
    const tile = {
      x: BANNER.tileX,
      y: (item.size.height - side) / 2,
      width: side,
      height: side,
    };
    const top = tile.y;
    const bottom = tile.y + side;
    const gradient = ctx.createLinearGradient(tile.x + side / 2, top, tile.x + side / 2, bottom);
    gradient.addColorStop(0, mixHex(item.tint, "#ffffff", BANNER.tileLighten));
    gradient.addColorStop(1, mixHex(item.tint, "#000000", BANNER.tileDarken));
    ctx.fillStyle = gradient;
    ctx.fill(roundedPath(tile, BANNER.tileRadius));
    const rim = roundedPath(inset(tile, BANNER.tileRimInset), BANNER.tileRimRadius);
    const rimGradient = ctx.createLinearGradient(tile.x + side / 2, top, tile.x + side / 2, bottom);
    rimGradient.addColorStop(0, this.white(BANNER.tileRimTop));
    rimGradient.addColorStop(1, this.white(BANNER.tileRimBottom));
    ctx.strokeStyle = rimGradient;
    ctx.lineWidth = BANNER.tileRimWidth;
    ctx.stroke(rim);
    this.drawGlyph(card, BANNER.glyphSize, 1, { x: tile.x + side / 2, y: tile.y + side / 2 });
  }

  // MARK: Assistant panel and pill

  rainbow(rect, seed) {
    const { ctx } = this;
    const angle = this.rainbowAngle(seed);
    if (typeof ctx.createConicGradient !== "function") {
      const fallback = ctx.createLinearGradient(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
      TABLES.rainbow.forEach((colour, index) => fallback.addColorStop(index / TABLES.rainbow.length, colour));
      fallback.addColorStop(1, TABLES.rainbow[0]);
      return fallback;
    }
    const gradient = ctx.createConicGradient(angle, rect.x + rect.width / 2, rect.y + rect.height / 2);
    TABLES.rainbow.forEach((colour, index) => gradient.addColorStop(index / TABLES.rainbow.length, colour));
    gradient.addColorStop(1, TABLES.rainbow[0]);
    return gradient;
  }

  // Where the rainbow stands: a slow turn with the song, and a start of its own per item. With
  // Reduce Motion it does not turn: the rim keeps the item's own phase and stands still.
  rainbowAngle(seed) {
    const phase = 2 * Math.PI * seededUnit(seed, SALTS.rainbowPhase);
    return (this.motion > 0 ? PANEL.spin * this.position : 0) + phase;
  }

  // A blurred rainbow ring around a shape: the panel's glow, the pill's. A blurred stroke is a
  // saveLayer, and an unclipped one is as large as the canvas — the two glows alone covered the
  // whole window three times a frame — so the draw is clipped to the ring's own box.
  drawRing(rect, radius, seed, { alpha, blur, width: lineWidth, clip = false }) {
    if (!(alpha > LOOK.drawFloor)) return;
    const { ctx } = this;
    const shape = roundedPath(rect, radius);
    // How far the blur reaches past the stroke, in the design units this draws in.
    const reach = lineWidth + 3 * this.reachOf(blur);
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x - reach, rect.y - reach, rect.width + 2 * reach, rect.height + 2 * reach);
    ctx.clip();
    if (clip) ctx.clip(shape);
    ctx.globalAlpha *= Math.min(1, alpha);
    ctx.filter = `blur(${blur * this.pxScale}px)`;
    ctx.strokeStyle = this.rainbow(rect, seed);
    ctx.lineWidth = lineWidth;
    ctx.stroke(shape);
    ctx.restore();
  }

  // How far a blurred draw spreads in design units, from its blur in CSS pixels.
  reachOf(blur) {
    return blurReach(blur, this.pxScale, this.detail);
  }

  // How brightly the rainbow shines: it pulses with every word and fades out after the line. With
  // Reduce Motion it does not: the rim stands at full strength for as long as the panel is there, so
  // the panel is one picture from its first frame to its last (Reduce Motion is instant).
  glowLevel(item) {
    if (!this.motion) return 1;
    let pulse = 0;
    for (const word of item.words) {
      const age = this.position - word.start;
      if (!(age >= 0 && age <= PANEL.glowWindow)) continue;
      pulse += (word.isLong ? PANEL.glowLongGain : 1) * Math.exp(-age / PANEL.glowDecay) * (1 - Math.exp(-age / ATTACK));
    }
    const fade = 1 - smooth((this.position - item.end - PANEL.glowFadeDelay) / PANEL.glowFadeLength);
    return fade * (PANEL.glowFloor + (1 - PANEL.glowFloor) * Math.min(1, pulse));
  }

  drawPanel(card) {
    const { ctx } = this;
    const item = card.item;
    const shape = roundedPath(card.rect, card.radius);
    const colours = this.rainbow(card.rect, item.seed);
    const glow = this.glowLevel(item);
    const outer = PANEL.outerGlow;
    const inner = PANEL.innerGlow;
    const glows = glow > LOOK.drawFloor;
    // The glow is gone a few seconds after the line, long before the panel leaves; its blurred
    // strokes go with it.
    if (glows) {
      this.drawRing(card.rect, card.radius, item.seed, {
        alpha: Math.min(1, glow * outer.opacity), blur: outer.blur, width: outer.width,
      });
    }
    this.drawGlass(card.rect, card.radius, LOOK.panelShade);
    if (glows) {
      this.drawRing(card.rect, card.radius, item.seed, {
        alpha: Math.min(1, glow * inner.opacity), blur: inner.blur, width: inner.width, clip: true,
      });
      const rim = roundedPath(inset(card.rect, PANEL.rimInset), card.radius - PANEL.rimInset);
      ctx.save();
      ctx.globalAlpha *= Math.min(1, PANEL.rimGain * glow);
      ctx.strokeStyle = colours;
      ctx.lineWidth = PANEL.rimWidth;
      ctx.stroke(rim);
      ctx.restore();
    }
    const padding = METRICS.panelPadding;
    // Anchored where the panel will rest, so the text is uncovered rather than dragged along
    // while the panel grows.
    if (1 - card.handoff > 0) {
      ctx.save();
      ctx.clip(shape);
      ctx.globalAlpha *= Math.min(Math.max(1 - card.handoff, 0), 1);
      this.drawWords(item.body, { x: card.rest.x + padding, y: card.rest.y + padding });
      ctx.restore();
    }
    if (card.handoff > 0) {
      ctx.save();
      ctx.globalAlpha *= Math.min(card.handoff, 1);
      this.drawBars({ x: card.rect.x + card.rect.width / 2, y: card.rect.y + METRICS.pillHeight / 2 });
      ctx.restore();
    }
  }

  drawBars(centre) {
    const { ctx } = this;
    for (let index = 0; index < PANEL.barCount; index++) {
      // NotifyPanel.barCount / 2 is integer division in the source: 7 / 2 = 3.
      const offset = index - 3;
      const swing = Math.abs(Math.sin(PANEL.barPhase * index + (this.motion > 0 ? PANEL.barSpeed * this.position : 0)));
      const height = PANEL.barMin + PANEL.barGain * (1 - Math.abs(offset) / PANEL.barFalloff) * swing;
      const bar = {
        x: centre.x + offset * PANEL.barPitch - PANEL.barWidth / 2,
        y: centre.y - height / 2,
        width: PANEL.barWidth,
        height,
      };
      ctx.fillStyle = TABLES.rainbow[index % PANEL.barCount];
      ctx.fill(roundedPath(bar, PANEL.barWidth / 2));
    }
  }

  drawPill(pill) {
    const { ctx } = this;
    const rect = pillRect(pill);
    // Reduce Motion: the capsule is in place at full strength from its first frame (no arrival
    // spring, no fade), as the rest of this look is.
    const pose = pillPose(pill, this.motion);
    ctx.save();
    if (pose.alpha < 1) ctx.globalAlpha *= pose.alpha;
    ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
    ctx.scale(pose.scale, pose.scale);
    ctx.translate(-(rect.x + rect.width / 2), -(rect.y + rect.height / 2));
    const capsule = roundedPath(rect, rect.height / 2);
    const colours = this.rainbow(rect, pill.seed);
    const glow = PANEL.pillGlow;
    this.drawRing(rect, rect.height / 2, pill.seed, {
      alpha: glow.opacity, blur: glow.blur, width: glow.width,
    });
    ctx.fillStyle = this.black(PANEL.pillShade);
    ctx.fill(capsule);
    ctx.fillStyle = this.grey(PANEL.pillSheen);
    ctx.fill(capsule);
    const rim = roundedPath(inset(rect, PANEL.rimInset), rect.height / 2);
    ctx.strokeStyle = colours;
    ctx.lineWidth = PANEL.rimWidth;
    ctx.stroke(rim);
    this.drawBars({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    ctx.restore();
  }

  // MARK: Widget

  drawWidget(card) {
    const { ctx } = this;
    const item = card.item;
    const design = { width: METRICS.widgetWidth, height: METRICS.widgetHeight };
    ctx.save();
    ctx.fillStyle = this.black(LOOK.widgetShade);
    ctx.fill(roundedPath(card.rect, card.radius));
    ctx.clip(roundedPath(card.rect, card.radius));
    ctx.translate(card.rect.x, card.rect.y);
    const fit = card.rect.width / design.width;
    ctx.scale(fit, fit);
    this.drawBlobs(item);
    const gloss = ctx.createLinearGradient(0, 0, 0, design.height);
    gloss.addColorStop(0, this.grey(WIDGET.glossTop));
    gloss.addColorStop(1, this.grey(WIDGET.glossBottom));
    ctx.fillStyle = gloss;
    ctx.fillRect(0, 0, design.width, design.height);
    this.drawWidgetHeader(card);
    const track = WIDGET.track;
    ctx.fillStyle = this.white(WIDGET.trackOpacity);
    ctx.fill(roundedPath(track, track.height / 2));
    const filled = { ...track, width: track.width * this.lineProgress(item) };
    ctx.fillStyle = this.white(WIDGET.fillOpacity);
    ctx.fill(roundedPath(filled, filled.height / 2));
    // The rows of the line this moment shows: the block only holds so many, so a longer line scrolls
    // through it as it is sung instead of ending in an ellipsis.
    const view = windowRows(item.body, RULES.widgetMaxTextHeight, this.position);
    const top = WIDGET.textBottom - view.count * item.body.type.lineHeight;
    this.drawWords(item.body, { x: METRICS.widgetTextX, y: top }, view);
    ctx.restore();
    this.drawRim(card.rect, card.radius);
  }

  // Soft colour blobs that bloom one after another over the line: the album's colours, or a few
  // tints from the style's own table.
  drawBlobs(item) {
    const { ctx } = this;
    const palette = this.widgetPalette(item.seed);
    const shift = Math.trunc(seededUnit(item.seed, SALTS.blobOrder) * palette.length);
    const duration = Math.max(WIDGET.blobMinDuration, item.end - item.start);
    palette.forEach((colour, index) => {
      const spot = WIDGET.blobSpots[index % WIDGET.blobSpots.length];
      const delay = WIDGET.blobDelay
        + (WIDGET.blobSpread * duration * index) / (Math.max(palette.length, 2) - 1);
      const bloom = this.motion > 0
        ? smooth((this.position - item.start - delay) / WIDGET.blobBloom)
        : 1;
      if (!(bloom > 0)) return;
      const radius = spot[2] * METRICS.widgetHeight * (WIDGET.blobSmall + (1 - WIDGET.blobSmall) * bloom);
      const centre = { x: spot[0] * METRICS.widgetWidth, y: spot[1] * METRICS.widgetHeight };
      const gradient = ctx.createRadialGradient(centre.x, centre.y, 0, centre.x, centre.y, radius);
      gradient.addColorStop(0, this.colour(colour, WIDGET.blobCore * bloom));
      gradient.addColorStop(WIDGET.blobMidStop, this.colour(colour, WIDGET.blobMid * bloom));
      gradient.addColorStop(1, this.colour(colour, 0));
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(centre.x, centre.y, radius, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  widgetPalette(seed) {
    if (this.palette.length) return this.palette;
    const tints = TABLES.tints;
    const first = Math.trunc(seededUnit(seed, SALTS.paletteStart) * tints.length);
    return WIDGET.fallbackSteps.map((step) => mixHex(tints[(first + step) % tints.length], "#ffffff", WIDGET.fallbackLighten));
  }

  drawWidgetHeader(card) {
    const { ctx } = this;
    this.drawGlyph(card, WIDGET.glyphSize, WIDGET.glyphOpacity, WIDGET.glyphCentre);
    const time = this.clock(this.position);
    const timeWidth = this.labelWidth(time, WIDGET.headerSize, 500);
    this.label(time, WIDGET.headerSize, 500, WIDGET.timeOpacity, WIDGET.timeCorner.x, WIDGET.timeCorner.y, "right", "top");
    // The title gives way to the time: it is cut to the room left of it, with an ellipsis, so a
    // long title never ends in the middle of a letter.
    const room = WIDGET.titleClip;
    const width = Math.max(0, room.width - timeWidth);
    const clip = { x: room.x, y: room.y, width, height: room.height };
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.width, clip.height);
    ctx.clip();
    this.label(
      this.fitted(this.title || WIDGET.titleFallback, WIDGET.headerSize, 600, width),
      WIDGET.headerSize,
      600,
      WIDGET.titleOpacity,
      WIDGET.titleOrigin.x,
      WIDGET.titleOrigin.y,
      "left",
      "top",
    );
    ctx.restore();
  }

  // How far through this line the song is (not through the track): the mean progress of its words.
  lineProgress(item) {
    if (!(this.position < item.end + WIDGET.progressTail) || !item.words.length) return 1;
    let total = 0;
    for (const word of item.words) {
      if (this.motion > 0) {
        total += smooth((this.position - word.start) / Math.max(word.end - word.start, WIDGET.progressMinWord));
      } else {
        total += this.position >= word.start ? 1 : 0;
      }
    }
    return total / item.words.length;
  }

  // MARK: Glance

  drawGlance(card) {
    const { ctx } = this;
    const item = card.item;
    ctx.save();
    ctx.translate(card.rect.x, card.rect.y);
    const fit = card.rect.width / METRICS.glanceWidth;
    ctx.scale(fit, fit);
    this.drawSymbol(TABLES.glanceSymbol, GLANCE.captionSize, LOOK.secondary, null, GLANCE.noteCentre);
    ctx.fillStyle = this.white(LOOK.secondary);
    ctx.fillRect(GLANCE.divider.x, GLANCE.divider.y, GLANCE.divider.width, GLANCE.divider.height);
    this.label(GLANCE.caption, GLANCE.captionSize, 800, LOOK.secondary, GLANCE.captionOrigin.x, GLANCE.captionOrigin.y, "left", "top");
    const rows = [
      [this.title || GLANCE.untitled, GLANCE.primary],
      [this.artist, LOOK.secondary],
      [this.clock(this.position), LOOK.secondary],
    ].filter(([text]) => text);
    // One column for all three rows, cut to the room beside the rings: a row that does not fit ends
    // in an ellipsis, in open space, rather than running on under the countdown's disc.
    const room = glanceRowWidth();
    ctx.save();
    ctx.beginPath();
    ctx.rect(GLANCE.rowsOrigin.x, GLANCE.rowsClip.y, room, GLANCE.rowsClip.height);
    ctx.clip();
    rows.forEach(([text, opacity], index) => {
      this.label(
        this.fitted(text, GLANCE.rowSize, 500, room),
        GLANCE.rowSize,
        500,
        opacity,
        GLANCE.rowsOrigin.x,
        GLANCE.rowsOrigin.y + GLANCE.rowPitch * index,
        "left",
        "top",
      );
    });
    ctx.restore();
    this.drawCountdown(item);
    this.drawSongGauge();
    ctx.restore();
  }

  drawDisc(centre) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(centre.x, centre.y, GLANCE.discSide / 2, 0, Math.PI * 2);
    ctx.fillStyle = GLANCE.discShade;
    ctx.fill();
  }

  drawArc(centre, from, sweep, opacity, radius = GLANCE.arcRadius, width = GLANCE.arcWidth) {
    if (!(sweep > 0)) return;
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.arc(centre.x, centre.y, radius, (from * Math.PI) / 180, ((from + sweep) * Math.PI) / 180, false);
    ctx.strokeStyle = this.white(opacity);
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.stroke();
    ctx.restore();
  }

  // A ring that fills as the silence runs out, with the seconds left until the next line.
  // With Reduce Motion it jumps per displayed second rather than sweeping continuously.
  drawCountdown(item) {
    const centre = GLANCE.countdownCentre;
    const span = Math.max(item.end - item.start, GLANCE.minSpan);
    const pos = this.motion > 0
      ? this.position
      : (this.position < item.end ? item.end - Math.ceil(item.end - this.position) : item.end);
    const elapsed = Math.min(Math.max((pos - item.start) / span, 0), 1);
    this.drawDisc(centre);
    this.drawArc(centre, GLANCE.top, GLANCE.turn, GLANCE.trackOpacity);
    this.drawArc(centre, GLANCE.top, GLANCE.turn * elapsed, GLANCE.arcOpacity);
    if (!(this.position < item.end)) {
      this.drawSymbol(TABLES.glanceSymbol, GLANCE.noteSize, 1, this.position - item.end, centre);
      return;
    }
    this.label(countdownText(item, this.position), GLANCE.countdownSize, 600, 1, centre.x, centre.y, "center", "middle");
  }

  // How far through the song's lyrics the playback is.
  // With Reduce Motion it steps per displayed second so nothing sweeps mid-second.
  drawSongGauge() {
    const centre = GLANCE.songCentre;
    const length = this.feed.plan.length;
    const pos = this.motion > 0 ? this.position : Math.floor(this.position);
    const progress = length > 0 ? Math.min(Math.max(pos / length, 0), 1) : 0;
    this.drawDisc(centre);
    this.drawArc(centre, GLANCE.sweepStart, GLANCE.sweep, GLANCE.trackOpacity);
    this.drawArc(centre, GLANCE.sweepStart, GLANCE.sweep * progress, GLANCE.arcOpacity);
    this.label(percentText(progress), GLANCE.percentSize, 600, 1, centre.x, centre.y - GLANCE.percentRise, "center", "middle");
    this.drawSymbol(TABLES.glanceSymbol, GLANCE.smallNote, 1, null, { x: centre.x, y: centre.y + GLANCE.smallNoteDrop });
  }
}

// The outline a card buried in a stack is drawn through: everything in front of it, cut out. A
// settled stack asks for the same one every frame, and it is a few dozen line segments per rounded
// rect.
const clips = new BoundedCache(8);

function cutoutClip(shapes) {
  const key = shapes.map((shape) => [
    quantise(shape.rect.x, STEPS.geometry), quantise(shape.rect.y, STEPS.geometry),
    quantise(shape.rect.width, STEPS.geometry), quantise(shape.rect.height, STEPS.geometry),
    quantise(shape.radius, STEPS.geometry),
  ].join(",")).join(";");
  return clips.get(key, () => {
    const clip = new Path2D();
    clip.rect(-4096, -4096, 8192, 8192);
    for (const shape of shapes) addRoundedRect(clip, shape.rect, shape.radius);
    return clip;
  });
}

// MARK: Entry

export function paintFeed(ctx, feed, options) {
  // A new frame, and the revision that stands for the canvas, the font and the song: pictures kept
  // for another one of those are thrown away here.
  pictures.nextFrame(Number(options.revision) || 0);
  const painter = new NotifyPainter(ctx, feed, options);
  painter.ahead = options.ahead === true;
  painter.pictureLookup = options.pictureFor || (() => null);
  painter.draw();
}
