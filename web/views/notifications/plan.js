import { timedIndex } from "../../shared/lineprogress.js";

// Notifications, the model half: a browser port of Stanza's Sources/NotificationsPlan.swift.
//
// Stanza is a macOS lyric overlay by Harvey Rayhanson (Rayhanson-Git), MIT licensed, revision
// a98885b. Its Notifications style delivers every lyric line as one lock-screen item: a banner
// (quick ones collapse into a stack), an assistant panel, a "Now Playing" widget or, in a long
// silence, a small glance row. This file keeps the source's rules, tables, salts and spring
// curves, and builds the same plan once per song, so a song always plays out the same way. The
// full, unmodified MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
// Sizes are Stanza's design units: a feed column 402 units wide that the painter scales to the
// band. The module is pure (no DOM, no globals): text widths come from a `measure(text, type)`
// function supplied by the caller, because AppKit's NSString sizing is not available here.

// MARK: Shared tables (NotificationsPlan.swift: NotifyKind, NotifyMetrics, NotifyTables)

export const KIND = Object.freeze({
  banner: "banner",
  assistant: "assistant",
  widget: "widget",
  glance: "glance",
});

export const METRICS = Object.freeze({
  columnWidth: 402,
  bannerWidth: 370, bannerMinHeight: 62.33, bannerRadius: 20,
  // The title's row, one clear step down to the body, then the two paddings: every one-row banner
  // still adds up to the source's 62.33 units, with an even margin above and below the text.
  bannerTextX: 62.33, bannerHeadY: 12, bannerBodyY: 30.5,
  bannerBottomPad: 13.83, bannerBodyWrap: 293.67, bannerHeadFit: 227.67,
  panelWidth: 386, panelPadding: 24, panelWrap: 338, panelRadius: 35,
  widgetWidth: 349.67, widgetHeight: 164.33,
  widgetRadius: 28, widgetTextX: 18, widgetTextWidth: 313.67,
  glanceWidth: 342, glanceHeight: 72,
  pillWidth: 126, pillHeight: 40,
});

// Stanza's sRGB colour lists. The apps are SF Symbols there; here they are the names of the
// platform-neutral symbols in glyphs.js (the shared Lucide set Afterglow already draws with),
// because Apple's symbols may not be copied.
export const TABLES = Object.freeze({
  tints: Object.freeze([
    "#0a84ff", "#30d158", "#ff9f0a", "#ff375f",
    "#bf5af2", "#40c8e0", "#5e5ce6", "#ff453a",
  ]),
  rainbow: Object.freeze([
    "#ff6678", "#ffba70", "#f5baeb", "#bd82f2",
    "#8c9eff", "#6bd6fa", "#bd82f2", "#ff6678",
  ]),
  apps: Object.freeze([
    "music", "audio-lines", "headphones", "mic", "sparkles", "heart",
    "star", "zap", "flame", "moon-star", "bell", "message-square",
  ]),
  glanceSymbol: "music",
});

// The same salts, so a word keeps the same tilt, lean and colour on every frame and replay.
export const SALTS = Object.freeze({
  firstTint: 0x4E01n,
  kind: 0x4E02n,
  stack: 0x4E03n,
  tintStep: 0x4E04n,
  app: 0x4E05n,
  wobbleSign: 0x4E06n,
  kickAngle: 0x4E07n,
  kickTilt: 0x4E08n,
  slotTilt: 0x4E09n,
  rainbowPhase: 0x4E0An,
  blobOrder: 0x4E0Bn,
  paletteStart: 0x4E0Cn,
});

// MARK: Motion curves (NotificationsPlan.swift: NotifyMath, NotifySpring)

export const ATTACK = 0.025;       // every decaying wobble fades in over this, so nothing jumps
export const SETTLED = 0.0005;

export function smooth(value) {
  const x = Math.min(Math.max(value, 0), 1);
  return x * x * (3 - 2 * x);
}

export function lerp(from, to, fraction) {
  return from + (to - from) * fraction;
}

// A decaying sine with a soft attack: e^(-t/decay) * sin(omega * t).
export function ring(time, decay, omega) {
  return time > 0 ? Math.exp(-time / decay) * Math.sin(omega * time) * (1 - Math.exp(-time / ATTACK)) : 0;
}

// `ring`, rescaled so that its first peak is 1.
export function kick(time, decay, omega) {
  if (!(time > 0)) return 0;
  const peak = Math.atan(decay * omega) / omega;
  return (Math.exp(-(time - peak) / decay) * Math.sin(omega * time)) / Math.sin(omega * peak) * (1 - Math.exp(-time / ATTACK));
}

// An under-damped spring's step response: 0 until it is released, a small overshoot, then 1.
export function springValue(spring, time) {
  if (!(time > 0)) return 0;
  const natural = (2 * Math.PI) / spring.response;
  const root = Math.sqrt(1 - spring.damping * spring.damping);
  const phase = natural * root * time;
  const value = 1 - Math.exp(-spring.damping * natural * time) * (Math.cos(phase) + (spring.damping / root) * Math.sin(phase));
  return Math.abs(1 - value) < SETTLED ? 1 : value;
}

export const SPRINGS = Object.freeze({
  push: Object.freeze({ response: 0.5, damping: 0.8 }),
  panel: Object.freeze({ response: 0.51, damping: 0.6 }),
  stack: Object.freeze({ response: 0.44, damping: 0.68 }),
  word: Object.freeze({ response: 0.32, damping: 0.57 }),
  pill: Object.freeze({ response: 0.37, damping: 0.6 }),
});

// MARK: Deterministic seeding (OverlayView.swift: seededUnit)

// SplitMix64 finaliser over the seed's IEEE bits, exactly as the source mixes them, so seeded
// rolls in the plan match Stanza's own.
const bits = new DataView(new ArrayBuffer(8));

export function seededUnit(seed, salt) {
  bits.setFloat64(0, seed, true);
  let value = bits.getBigUint64(0, true);
  value = BigInt.asUintN(64, value * 0x9E3779B97F4A7C15n + salt);
  value = BigInt.asUintN(64, (value ^ (value >> 31n)) * 0x94D049BB133111EBn);
  return Number((value ^ (value >> 29n)) % 10000n) / 10000;
}

// MARK: Rules (NotificationsPlan.swift: NotifyRules)

export const RULES = Object.freeze({
  glanceGap: 6.0, glanceDelay: 1.0, firstGlanceLead: 14.0, firstGlanceEarliest: 0.2,
  longGap: 12.0,
  widgetSpacing: 16.0, widgetMinWords: 2, widgetRoll: 0.24,
  panelSpacing: 9.0, panelMinWords: 3, panelRoll: 0.14,
  stackGap: 1.6, stackMaxRun: 2, stackSkipRoll: 0.3,
  tintStepSpread: 3.0,
  leadMinGap: 1.0, leadTrim: 0.25, leadMax: 2.4,
  longWord: 1.6, minAveragedDuration: 0.01,
  holdAfterEnd: 0.4, holdAfterStart: 1.2,
  // Banner title
  shortLine: 4,
  headBreakPause: 0.28,
  headBreakMarks: Object.freeze([",", ".", ";", ":", "!", "?", "\u2026"]),
  // Widget text fit
  widgetSizes: Object.freeze([30, 26, 22, 19, 16]), widgetMinSize: 10,
  widgetLineHeight: 34, widgetLineHeightRatio: 1.12,
  widgetMaxTextHeight: 86,
  rebalanceWidest: 294.8498, rebalanceStep: 18.8202, rebalanceNarrowest: 156.835,
  cacheSize: 2,
});

// MARK: Text types (NotificationsPlan.swift: NotifyTextType)

export const TYPE_HEAD = Object.freeze({ key: "head", size: 15, weight: 600, lineHeight: 17 });
export const TYPE_BODY = Object.freeze({ key: "body", size: 15, weight: 400, lineHeight: 18 });
export const TYPE_PANEL = Object.freeze({ key: "panel", size: 20, weight: 400, lineHeight: 22 });

const WIDGET_TYPES = new Map();
export function widgetType(size) {
  let type = WIDGET_TYPES.get(size);
  if (!type) {
    type = Object.freeze({
      key: "widget-" + size,
      size,
      weight: 700,
      // The largest size keeps the source's fixed leading; smaller ones scale it and round.
      lineHeight: size === RULES.widgetSizes[0] ? RULES.widgetLineHeight : Math.round(RULES.widgetLineHeightRatio * size),
    });
    WIDGET_TYPES.set(size, type);
  }
  return type;
}

// MARK: Measured lines (NotificationsPlan.swift: NotifyMeasuredLine)

const CJK = [
  [0x2e80, 0x9fff],
  [0xf900, 0xfaff],
  [0xff00, 0xffef],
];

function isCJK(code) {
  return CJK.some(([from, to]) => code >= from && code <= to);
}

// A line that reads as a continuous run (two CJK characters) gets no space between its words.
function runTogether(left, right) {
  if (!left || !right) return false;
  return isCJK(left.codePointAt(left.length - 1)) && isCJK(right.codePointAt(0));
}

// One lyric line measured in one font: word widths and the space in front of each word, ready to
// be wrapped at any width without measuring again.
export function measuredLine(words, type, measure) {
  const widths = words.map((word) => measure(word.text, type));
  const space = measure(" ", type);
  const gaps = words.map((word, index) => (index === 0 || runTogether(words[index - 1].text, word.text) ? 0 : space));
  return { type, words, widths, gaps };
}

export function widthOfFirst(measured, count) {
  let width = 0;
  for (let index = 0; index < count; index++) {
    width += measured.widths[index] + (index > 0 ? measured.gaps[index] : 0);
  }
  return width;
}

export const EMPTY_LAYOUT = Object.freeze({
  type: TYPE_BODY,
  words: Object.freeze([]),
  rows: Object.freeze([]),
  size: Object.freeze({ width: 0, height: 0 }),
  until: -Infinity,
});

// Greedy wrap. A word wider than the limit gets a row to itself; nothing is truncated.
export function layoutLine(measured, limit, longDuration) {
  const { type, words, widths, gaps } = measured;
  const placed = [];
  const rows = [];
  let cursor = 0;
  let widest = 0;
  let text = "";
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (cursor > 0 && cursor + gaps[index] + widths[index] > limit) {
      rows.push({ text, y: rows.length * type.lineHeight });
      cursor = 0;
      text = "";
    }
    const left = cursor > 0 ? cursor + gaps[index] : 0;
    text += (cursor > 0 && gaps[index] > 0 ? " " : "") + word.text;
    placed.push({
      text: word.text,
      start: word.start,
      end: word.end,
      x: left,
      y: rows.length * type.lineHeight,
      width: widths[index],
      // A piece of a word the last resort broke up: no space in front of it (`itemText`).
      joined: word.joined === true,
      // Held clearly longer than the line's other words: gets a bigger entrance.
      isLong: word.end - word.start >= longDuration,
      // Which way the word leans as it lands (+1 or -1).
      sign: seededUnit(word.start, SALTS.wobbleSign) >= 0.5 ? 1 : -1,
    });
    cursor = left + widths[index];
    widest = Math.max(widest, cursor);
  }
  if (words.length) rows.push({ text, y: rows.length * type.lineHeight });
  const until = words.reduce(
    (latest, word) => Math.max(latest, word.end + RULES.holdAfterEnd, word.start + RULES.holdAfterStart),
    -Infinity,
  );
  return { type, words: placed, rows, size: { width: widest, height: rows.length * type.lineHeight }, until };
}

// MARK: Question lines (NotificationsPlan.swift: NotifyQuestion)

const OPENERS = new Set(["what", "whats", "where", "wheres", "who", "whos", "why", "when", "how", "hey", "siri", "tell"]);
const AUXILIARIES = new Set(["do", "does", "did", "can", "could", "would", "will", "should", "are", "is", "was", "have", "has"]);
const SUBJECTS = new Set(["you", "it", "this", "we", "i", "she", "he", "they"]);

// A line that reads like something said to an assistant.
export function matchesQuestion(texts) {
  const plain = texts.slice(0, 2).map((text) => text.toLowerCase().replace(/[^\p{L}]/gu, ""));
  if (!plain.length) return false;
  const first = plain[0];
  const asksBack = plain.length > 1 && AUXILIARIES.has(first) && SUBJECTS.has(plain[1]);
  return texts.some((text) => text.endsWith("?")) || OPENERS.has(first) || asksBack;
}

// MARK: Typesetter (NotificationsPlan.swift: NotifyTypesetter)

function longDurationOf(line) {
  if (line.length <= 1) return Infinity;
  const total = line.reduce((sum, word) => sum + Math.max(word.end - word.start, RULES.minAveragedDuration), 0);
  return (RULES.longWord * total) / line.length;
}

// How many leading words form the banner's one-row title: up to the first natural break,
// shortened until it fits.
export function headCount(line, measure) {
  const count = line.length;
  const measured = measuredLine(line.slice(0, RULES.shortLine), TYPE_HEAD, measure);
  const fits = (words) => widthOfFirst(measured, words) <= METRICS.bannerHeadFit;
  if (count < RULES.shortLine) return fits(count) ? count : 1;
  const furthest = Math.min(count - 2, RULES.shortLine);
  const fallback = Math.min(furthest, RULES.shortLine - 1);
  let natural = fallback;
  for (let words = 2; words <= furthest; words++) {
    if (breaksAfter(words, line)) {
      natural = words;
      break;
    }
  }
  for (let words = natural; words >= 2; words--) {
    if (fits(words)) return words;
  }
  return 1;
}

function breaksAfter(count, line) {
  const word = line[count - 1];
  const last = word.text.slice(-1);
  const endsPhrase = RULES.headBreakMarks.includes(last);
  return endsPhrase || line[count].start - word.end >= RULES.headBreakPause;
}

function banner(line, long, measure) {
  const count = headCount(line, measure);
  const head = layoutLine(measuredLine(line.slice(0, count), TYPE_HEAD, measure), Infinity, long);
  const body = layoutLine(measuredLine(line.slice(count), TYPE_BODY, measure), METRICS.bannerBodyWrap, long);
  const height = Math.max(body.size.height + METRICS.bannerBodyY + METRICS.bannerBottomPad, METRICS.bannerMinHeight);
  return { head, body, size: { width: METRICS.bannerWidth, height } };
}

// Narrows a multi-row layout as far as it goes without adding a row, so the rows come out
// similar in length.
function balanced(measured, long) {
  const full = layoutLine(measured, METRICS.widgetTextWidth, long);
  if (full.rows.length <= 1) return full;
  let best = full;
  for (let step = 0; ; step++) {
    const width = RULES.rebalanceWidest - step * RULES.rebalanceStep;
    if (width < RULES.rebalanceNarrowest) break;
    const narrower = layoutLine(measured, width, long);
    if (narrower.rows.length > full.rows.length) break;
    best = narrower;
  }
  return best;
}

// The widget's big lyric: the largest size whose rows fit, with rows evened out. A row has to fit
// the text column in both directions: a lyric word with no space in it (a hyphenated run, say) gets
// a row of its own and cannot be wrapped, so the height alone would let it run off the card's edge.
function widgetText(line, long, measure) {
  const attempt = (size) => balanced(measuredLine(line, widgetType(size), measure), long);
  const fits = (layout) => layout.size.height <= RULES.widgetMaxTextHeight
    && layout.size.width <= METRICS.widgetTextWidth;
  let layout = null;
  for (const size of RULES.widgetSizes) {
    layout = attempt(size);
    if (fits(layout)) return layout;
  }
  // Wider than the column even at the smallest size in the table: step down from it until the word
  // is inside the card, so a line is shrunk rather than cut off at the edge.
  let size = RULES.widgetSizes[RULES.widgetSizes.length - 1];
  while (layout.size.width > METRICS.widgetTextWidth && size > RULES.widgetMinSize) {
    size -= 1;
    layout = attempt(size);
  }
  if (fits(layout)) return layout;
  return wholeLine(widgetType(RULES.widgetSizes.at(-1)), line, long, measure);
}

// MARK: A line taller than the widget's text block

// A measured line with every word wider than a row broken into its characters: the widget's wrap
// only breaks between words, so one long word would otherwise draw past the column. The pieces of a
// word keep its own timing, and read as the one word they were (`itemText`).
export function splitWide(measured, limit, measure) {
  const { type } = measured;
  const words = [];
  const widths = [];
  const gaps = [];
  measured.words.forEach((word, index) => {
    const gap = index > 0 ? measured.gaps[index] : 0;
    const parts = Array.from(word.text);
    const split = measured.widths[index] > limit && parts.length > 1;
    (split ? parts : [word.text]).forEach((text, part) => {
      words.push(part > 0 ? { ...word, text, joined: true } : { ...word, text });
      widths.push(split ? measure(text, type) : measured.widths[index]);
      gaps.push(part > 0 ? 0 : gap);
    });
  });
  return { type, words, widths, gaps };
}

// The smallest widget size, its long words broken up, and every row the line makes: the widget shows
// the rows that hold the word being sung (`windowRows`), so a line taller than the block scrolls
// with the song instead of ending in an ellipsis it would keep for the line's whole life.
function wholeLine(type, line, long, measure) {
  const limit = METRICS.widgetTextWidth;
  const measured = splitWide(measuredLine(line, type, measure), limit, measure);
  return layoutLine(measured, limit, long);
}

// A split word has one timestamp but its pieces can cover many rows.
function sungRow(layout, position) {
  const word = layout.words[timedIndex(layout.words, position)];
  return word ? Math.round(word.y / layout.type.lineHeight) : 0;
}

// The window of rows a text block of `blockHeight` shows at `position`: the rows that hold the word
// being sung, as many as the block takes. A layout the block holds in full is shown whole; a taller
// one scrolls a row at a time, and `above` and `below` say which edge cuts it.
export function windowRows(layout, blockHeight, position) {
  const total = layout.rows.length;
  const fits = Math.floor(blockHeight / layout.type.lineHeight);
  const count = Math.max(1, Math.min(total, fits));
  if (total <= count) return { first: 0, count: total, above: false, below: false };
  const first = Math.min(Math.max(sungRow(layout, position) - count + 1, 0), total - count);
  return { first, count, above: first > 0, below: first + count < total };
}

export function fitLine(line, kind, measure) {
  const long = longDurationOf(line);
  switch (kind) {
    case KIND.banner:
      return banner(line, long, measure);
    case KIND.assistant: {
      const body = layoutLine(measuredLine(line, TYPE_PANEL, measure), METRICS.panelWrap, long);
      return {
        head: EMPTY_LAYOUT,
        body,
        size: { width: METRICS.panelWidth, height: body.size.height + 2 * METRICS.panelPadding },
      };
    }
    case KIND.widget:
      return { head: EMPTY_LAYOUT, body: widgetText(line, long, measure), size: { width: METRICS.widgetWidth, height: METRICS.widgetHeight } };
    default:
      return { head: EMPTY_LAYOUT, body: EMPTY_LAYOUT, size: { width: METRICS.glanceWidth, height: METRICS.glanceHeight } };
  }
}

// MARK: Plan builder (NotificationsPlan.swift: NotifyPlanBuilder)

function glanceItem(from, to) {
  return {
    kind: KIND.glance,
    start: from,
    end: to,
    lead: 0,
    head: EMPTY_LAYOUT,
    body: EMPTY_LAYOUT,
    words: [],
    size: { width: METRICS.glanceWidth, height: METRICS.glanceHeight },
    tint: "#ffffff",
    icon: TABLES.glanceSymbol,
    seed: from,
  };
}

function makeBuilder(firstStart, measure) {
  const items = [];
  const slots = [];
  let isFirst = true;
  let previousEnd = 0;
  let previousKind = null;
  let lastWidget = -Infinity;
  let lastPanel = -Infinity;
  let run = 0;
  let tintIndex = Math.trunc(seededUnit(firstStart, SALTS.firstTint) * TABLES.tints.length);
  let app = TABLES.apps[0];

  // A long silence gets a glance row in a slot of its own. Returns the gap the remaining rules see.
  function addGlance(before, rawGap) {
    if (rawGap < RULES.glanceGap) return rawGap;
    // A first glance never starts before 0.2 s, nor more than 14 s before the line it waits for.
    const from = isFirst ? Math.max(RULES.firstGlanceEarliest, before - RULES.firstGlanceLead) : previousEnd + RULES.glanceDelay;
    slots.push([items.length, items.length + 1]);
    items.push(glanceItem(from, before));
    previousKind = KIND.glance;
    return isFirst ? rawGap : 0;
  }

  function kindFor(line, start, afterGap) {
    const widgetDue = line.length >= RULES.widgetMinWords && start - lastWidget >= RULES.widgetSpacing;
    const panelDue = line.length >= RULES.panelMinWords && start - lastPanel >= RULES.panelSpacing;
    const roll = seededUnit(start, SALTS.kind);
    let wanted;
    if (widgetDue && afterGap) wanted = KIND.widget;
    else if (panelDue && (matchesQuestion(line.map((word) => word.text)) || roll < RULES.panelRoll)) wanted = KIND.assistant;
    else if (widgetDue && roll < RULES.widgetRoll) wanted = KIND.widget;
    else wanted = KIND.banner;
    // Two panels or two widgets back to back would read as one card changing its text.
    return wanted !== KIND.banner && wanted === previousKind ? KIND.banner : wanted;
  }

  function addItem(kind, line, start, end, lead) {
    const fit = fitLine(line, kind, measure);
    return {
      kind,
      start,
      end,
      lead,
      head: fit.head,
      body: fit.body,
      words: fit.head.words.concat(fit.body.words),
      size: fit.size,
      tint: TABLES.tints[tintIndex % TABLES.tints.length],
      icon: app,
      seed: start,
    };
  }

  function add(line) {
    // Overlapping voices need not be in time order: a line spans its earliest start to its latest end.
    const starts = line.map((word) => word.start);
    const ends = line.map((word) => word.end);
    const start = Math.min(...starts);
    const end = Math.max(...ends);
    const rawGap = start - previousEnd;
    const gap = addGlance(start, rawGap);
    const kind = kindFor(line, start, isFirst || rawGap >= RULES.longGap);
    const joins = kind === KIND.banner && previousKind === KIND.banner
      && gap < RULES.stackGap && run <= RULES.stackMaxRun
      && seededUnit(start, SALTS.stack) >= RULES.stackSkipRoll;
    if (joins) {
      run += 1;
      slots[slots.length - 1][1] = items.length + 1;
    } else {
      run = 1;
      tintIndex += Math.trunc(seededUnit(start, SALTS.tintStep) * RULES.tintStepSpread) + 1;
      app = TABLES.apps[Math.trunc(seededUnit(start, SALTS.app) * TABLES.apps.length) % TABLES.apps.length];
      slots.push([items.length, items.length + 1]);
    }
    const lead = kind === KIND.assistant && gap >= RULES.leadMinGap
      ? Math.min(gap - RULES.leadTrim, RULES.leadMax)
      : 0;
    items.push(addItem(kind, line, start, end, lead));
    if (kind === KIND.widget) lastWidget = start;
    if (kind === KIND.assistant) lastPanel = start;
    isFirst = false;
    previousEnd = end;
    previousKind = kind;
  }

  return {
    add,
    get items() { return items; },
    get slots() { return slots; },
  };
}

// MARK: The plan (NotificationsPlan.swift: NotifyPlan)

export function buildPlan(lines, { measure }) {
  // An empty word would leave a doubled space in its row.
  const clean = lines
    .map((line) => line.filter((word) => word.text !== ""))
    .filter((line) => line.length > 0);
  const firstStart = clean.length ? clean[0][0].start : 0;
  const builder = makeBuilder(firstStart, measure);
  clean.forEach((line) => builder.add(line));
  const items = builder.items;
  const slots = builder.slots;
  const slotOf = [];
  slots.forEach((range, index) => {
    for (let item = range[0]; item < range[1]; item++) slotOf.push(index);
  });
  let length = 0;
  for (const line of lines) for (const word of line) length = Math.max(length, word.end);
  return {
    items,
    slots,
    slotOf,
    length,
    // The newest item that has started. Not a binary search: with overlapping voices the starts
    // need not be in order.
    currentIndex(at) {
      for (let index = items.length - 1; index >= 0; index--) {
        if (items[index].start <= at) return index;
      }
      return null;
    },
  };
}

// Compared whole, so corrected lyrics of the same shape get a new plan. Built only when the
// lyrics message changes, never inside a frame.
export function lyricsSignature(lines) {
  return lines
    .map((line) => line.map((word) => `${word.start.toFixed(3)}:${word.end.toFixed(3)}:${word.text}`).join("|"))
    .join("\n");
}

// The plans of the last two songs, so a song never rebuilds one. Stanza also keys this on the
// word-picture revision; pictures are resolved by the painter here, so no rebuild is needed.
export function createPlanCache({ size = RULES.cacheSize } = {}) {
  const entries = [];
  return {
    plan(lines, signature, options) {
      const hit = entries.find((entry) => entry.signature === signature);
      if (hit) return hit.plan;
      const plan = buildPlan(lines, options);
      const others = entries.filter((entry) => entry.signature !== signature);
      entries.length = 0;
      entries.push(...others, { signature, plan });
      while (entries.length > size) entries.shift();
      return plan;
    },
    get entries() { return entries; },
  };
}

// MARK: Item text

// The words of an item in sung order, as one string (accessibility text and tests). The pieces of a
// word the last resort broke up are read back as the one word they were.
export function itemText(item) {
  return item.words.map((word, index) => (index > 0 && !word.joined ? " " : "") + word.text).join("");
}
