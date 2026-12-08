// Liquid, ported from Stanza: the layout, the timing and the seeded maths, with no DOM.
//
// Source: Stanza @ a98885b (MIT, Copyright (c) 2026 Harvey Rayhanson / Rayhanson-Git).
//   Sources/LiquidStyle.swift   Metrics, Salt, LiquidScene.init (fontSize, rows, drops, frame, melt),
//                               melt, flow, thread, sag, balancedRows, rows
//   Sources/OverlayView.swift   StyleContext, seededUnit(_:salt:), Layout.bandTop / bandHeight,
//                               LyricStyle.footprint
//   Sources/Model.swift         TimedWord, ActiveLine, Timing.lineLinger
//   docs/STYLES.md              "Liquid"
// Full notice: web/shared/third-party/stanza-LICENSE.txt
//
// Everything here is a closed-form function of the song position, as in the source: nothing is
// remembered between frames, so the same moment of a song always draws the same picture.

// ---- LiquidStyle.Metrics ----------------------------------------------------------------------

export const METRICS = Object.freeze({
  // Type (fractions of the screen) and rows
  fontSize: 0.088, rowWidth: 0.5, widestRow: 0.92, lineHeight: 1.2, maxRows: 3,
  // The smallest the line is set in, at which it wraps into more rows instead of shrinking further.
  minSize: 0.022,
  maxBlock: 0.9, measuringSize: 100, shrinkStep: 0.9, shrinkTries: 14, balanceStep: 1.03,
  margin: 0.7, dripRoom: 2.4, // of the font size, around and below the block

  // Goo (of the font size)
  blur: 0.05, threshold: 0.5, dilation: 0.018, gooOpacity: 0.92, // the text is drawn thickened so thin strokes survive

  // Flowing in: seconds, and share of the gap before a word
  longestFlow: 0.42, shortestFlow: 0.12, flowShare: 0.85,
  firstFlow: 0.24, firstFirm: 0.14, firmTime: 0.2,
  threadRadius: 0.17, frontRadius: 0.2, swellRadius: 0.3, beadSpacing: 0.6,

  // Melting
  meltTime: 0.7, shortestMelt: 0.25, vanishMargin: 0.03, crispHandover: 0.3,
  sag: 0.35, droop: 0.35, thinning: 0.45, thinFrom: 0.3, swellBy: 0.5, drainFrom: 0.6,
  dripFall: 2, dripTop: 0.22, dripRadius: 0.09, dripRadiusSpread: 0.06, dripDelay: 0.3,
  maxDrips: 2, dripSpan: 0.7, neckBreak: 0.6,

  threadSag: 0.2, threadNeck: 0.3, sourceInset: 0.08, sourceDrop: 0.12,

  shadowOpacity: 0.5, shadowRadius: 12, shadowY: 3,
});

// Seeds for the drips each melting word lets fall.
export const SALT = Object.freeze({
  drips: 0x11c0, place: 0x11c1, size: 0x11c2, delay: 0x11c3, stride: 0x100,
});

// LyricStyle.footprint, and Layout's band (the lyrics' strip: 56% of the screen, from 28% down).
export const FOOTPRINT = 1.1;
export const BAND_TOP = 0.28;
export const BAND_HEIGHT = 0.56;
// Timing.lineLinger: a finished line stays on screen this long before the overlay goes blank.
export const LINGER_MS = 800;

// ---- the source's small helpers ----------------------------------------------------------------

export function unit(value) {
  return Math.min(1, Math.max(0, value));
}

export function smooth(value) {
  const x = unit(value);
  return x * x * (3 - 2 * x);
}

export function easeOut(value) {
  const x = unit(value);
  return 1 - (1 - x) * (1 - x);
}

// ---- seededUnit ---------------------------------------------------------------------------------

const GOLDEN = 0x9e3779b97f4a7c15n;
const MIX = 0x94d049bb133111ebn;
const MASK = (1n << 64n) - 1n;

const bitPattern = (() => {
  const view = new DataView(new ArrayBuffer(8));
  return (value) => {
    view.setFloat64(0, value, true);
    return view.getBigUint64(0, true);
  };
})();

// Stanza's seededUnit: a SplitMix64 finaliser over the word's start time, so a drip keeps its
// place, size and delay on every frame and every replay. 64-bit wrapping needs BigInt in JS.
export function seededUnit(seed, salt) {
  let value = (bitPattern(seed) * GOLDEN + BigInt(salt)) & MASK;
  value = ((value ^ (value >> 31n)) * MIX) & MASK;
  return Number((value ^ (value >> 29n)) % 10000n) / 10000;
}

// ---- colours ------------------------------------------------------------------------------------

// "rgb(r, g, b)", "rgba(...)", "color(srgb r g b)" or "#rrggbb" as [r, g, b] in 0..255. White when
// nothing parses. A computed color-mix() serialises as color(srgb ...), whose channels are 0..1.
export function rgbOf(css) {
  const text = String(css || "").trim();
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    return [1, 2, 3].map((i) => parseInt(text.slice(i, i + 1).repeat(2), 16));
  }
  if (/^#[0-9a-f]{6}$/i.test(text)) {
    return [1, 3, 5].map((i) => parseInt(text.slice(i, i + 2), 16));
  }
  const parts = text.match(/-?[\d.]+%?/g);
  if (!parts || parts.length < 3) return [255, 255, 255];
  // rgb() channels are 0..255, color(srgb ...) channels are 0..1, both may be percentages.
  const scale = /^color\(/i.test(text) ? 255 : 1;
  const channel = (raw) => {
    const value = parseFloat(raw);
    if (!Number.isFinite(value)) return 255;
    const scaled = raw.endsWith("%") ? (value / 100) * 255 : value * scale;
    return Math.round(Math.min(255, Math.max(0, scaled)));
  };
  return [channel(parts[0]), channel(parts[1]), channel(parts[2])];
}

// ---- text direction ------------------------------------------------------------------------------

// The scripts written right to left (Unicode scripts, so a plain regex does not need a table).
const RIGHT_TO_LEFT = /[\p{Script=Adlam}\p{Script=Arabic}\p{Script=Hanifi_Rohingya}\p{Script=Hebrew}\p{Script=Mandaic}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Yezidi}]/u;
const LETTER = /\p{L}/u;

/**
 * A line's base direction, as the browser resolves it (UAX #9 rules P2 and P3): the first letter
 * with a strong direction decides, and everything weaker — digits, punctuation, spaces — is skipped.
 * A line with no strong character at all reads left to right, as the default does.
 */
export function baseDirection(text) {
  for (const character of String(text || "")) {
    if (!LETTER.test(character)) continue;
    return RIGHT_TO_LEFT.test(character) ? "rtl" : "ltr";
  }
  return "ltr";
}

// ---- wrapping: rows(_:space:limit:) and balancedRows(_:space:limit:) -----------------------------

// Breaks widths into rows no wider than `limit`, greedily: [start, end) ranges.
export function rowRanges(widths, space, limit) {
  const result = [];
  let start = 0;
  let used = 0;
  for (let index = 0; index < widths.length; index += 1) {
    const width = widths[index];
    if (index > start && used + space + width > limit) {
      result.push([start, index]);
      start = index;
      used = width;
    } else {
      used += (index > start ? space : 0) + width;
    }
  }
  if (start < widths.length) result.push([start, widths.length]);
  return result;
}

// As few rows as fit (at most `maxRows`), then evened out so a line does not end in a lone short
// word. null when the words cannot fit; [] for no words.
export function balancedRows(widths, space, limit, maxRows = METRICS.maxRows) {
  if (!widths.length) return [];
  const widest = Math.max(...widths);
  if (widest > limit) return null;
  const greedy = rowRanges(widths, space, limit);
  if (greedy.length > maxRows) return null;
  const total = widths.reduce((sum, width) => sum + width, 0) + space * Math.max(0, widths.length - 1);
  let target = Math.max(widest, total / greedy.length);
  // The source grows `target` by Metrics.balanceStep until the rows stop splitting; the count is
  // bounded here only so a limit of Infinity can never spin.
  for (let attempt = 0; attempt < 400 && target < limit; attempt += 1) {
    const even = rowRanges(widths, space, target);
    if (even.length <= greedy.length) return even;
    target *= METRICS.balanceStep;
  }
  return greedy;
}

// ---- one line's scene ---------------------------------------------------------------------------

/**
 * LiquidScene.init: the type size that fits the line, the rows it wraps into, where every word
 * sits, where it flows from and when, the canvas that covers the block and its drips, and the
 * window in which the line melts away.
 *
 * words      [{ text, start, end }] with start/end in seconds, the line's own words in order
 * canvas     { width, height } of the screen, in CSS pixels
 * band       the lyric band's height (height * BAND_HEIGHT)
 * scale      Size times LyricStyle.footprint
 * measure    { width(text, px, direction), space(px) }, the font's advance widths
 * nextStart  when the next line starts, in seconds (Infinity for the last line)
 * offsetX/Y  where the band's top-left sits on the screen (BAND_TOP * height for y)
 * meltAllowed  Afterglow's Melt option: false draws no melt at all
 * plain      lyrics without word timing: the whole line arrives together and is never melted
 */
export function buildScene({
  words, canvas, band, scale = 1, measure, nextStart = Infinity, offsetX = 0, offsetY = 0,
  lineIndex = 0, meltAllowed = true, plain = false,
}) {
  const M = METRICS;
  if (!words.length) return null;

  // A line is laid out in its own direction: an Arabic or Hebrew line reads from the right.
  const direction = baseDirection(words.map((word) => word.text).join(" "));

  const limit = Math.min(canvas.width * M.rowWidth * scale, canvas.width * M.widestRow);
  const referenceSpace = measure.space(M.measuringSize);
  const startSize = canvas.height * M.fontSize * scale;

  // A word is one unit of the layout, but a word no row can hold at any size — a long word without
  // spaces, or a whole line of CJK, which has none — is laid out as its characters instead, so a
  // line always fits the screen rather than running past its edge.
  const units = words.map((word, index) => ({ text: word.text, word: index }));
  const characters = words.flatMap((word, index) => Array.from(word.text).map((text) => ({ text, word: index })));

  // Stanza measures every word at 100 pt and scales the result to the size it needs.
  const reference = new Map();
  const referenceWidth = (text) => {
    let width = reference.get(text);
    if (width === undefined) {
      width = measure.width(text, M.measuringSize, direction);
      reference.set(text, width);
    }
    return width;
  };
  const rowsAt = (list, size, maxRows = M.maxRows) => {
    const ratio = size / M.measuringSize;
    const fitted = balancedRows(list.map((unit) => referenceWidth(unit.text) * ratio), referenceSpace * ratio, limit, maxRows);
    return fitted && fitted.length * size * M.lineHeight <= band * M.maxBlock ? fitted : null;
  };
  // The smallest the line is set in: past it a long line wraps instead of shrinking further, and a
  // line longer than the band holds pours through it a window of rows at a time (scrollAt).
  const floor = Math.max(1, canvas.height * M.minSize * scale);
  // The rows the band can hold at a size: the source's three, or every row that fits at the floor.
  const rowCap = (size) => Math.max(M.maxRows, Math.floor((band * M.maxBlock) / (size * M.lineHeight)));
  // The size: start at the screen's own figure and step down 10% until the line fits, and never
  // under the floor. There the line wraps into as many rows as the band holds rather than shrinking.
  const fit = (list, fromSize) => {
    let size = Math.max(fromSize, floor);
    for (let attempt = 0; attempt < M.shrinkTries && size > floor; attempt += 1) {
      const fitted = rowsAt(list, size);
      if (fitted) return { size, rows: fitted };
      size = Math.max(floor, size * M.shrinkStep);
    }
    const fitted = rowsAt(list, floor, rowCap(floor));
    return fitted ? { size: floor, rows: fitted } : null;
  };
  // A line too long for the band even at the floor, one character to a row: every row it makes is
  // kept, and the view shows the window of them that holds the word being sung.
  const squeeze = (list) => {
    const ratio = floor / M.measuringSize;
    const widths = list.map((unit) => referenceWidth(unit.text) * ratio);
    const space = referenceSpace * ratio;
    return rowRanges(widths, space, limit);
  };

  let laid = units;
  let fitted = fit(units, startSize);
  if (!fitted) {
    // Even the smallest of those steps leaves a word wider than a row: break the line into
    // characters and fit those.
    laid = characters;
    fitted = fit(characters, startSize);
  }
  if (!fitted) fitted = { size: floor, rows: squeeze(characters) };
  const size = fitted.size;
  const rows = fitted.rows;

  const widths = laid.map((unit) => measure.width(unit.text, size, direction));
  const space = measure.space(size);
  const lineHeight = size * M.lineHeight;
  const top = band / 2 - (lineHeight * rows.length) / 2;

  const rects = laid.map(() => ({ x: 0, y: 0, width: 0, height: 0 }));
  rows.forEach(([first, last], rowIndex) => {
    let rowWidth = space * Math.max(0, last - first - 1);
    for (let index = first; index < last; index += 1) rowWidth += widths[index];
    // A right-to-left line starts at its row's right edge, so its first word is the rightmost one.
    let x = canvas.width / 2 + (direction === "rtl" ? rowWidth / 2 : -rowWidth / 2);
    for (let index = first; index < last; index += 1) {
      if (direction === "rtl") x -= widths[index];
      rects[index] = {
        x: x + offsetX,
        y: top + lineHeight * rowIndex + offsetY,
        width: widths[index],
        height: lineHeight,
      };
      x += direction === "rtl" ? -space : widths[index] + space;
    }
  });

  // Each word flows out of the end of the one before it, except one that begins a row: that one
  // swells up in place from its middle. Lyrics without timing have nothing to flow from and nothing
  // to flow to: the whole line arrives together.
  const rowStarts = new Set(rows.map(([first]) => first));
  const drops = laid.map((unit, index) => {
    const rect = rects[index];
    const word = words[unit.word];
    const base = { index, text: unit.text, start: word.start, end: word.end, rect };
    if (plain) {
      return { ...base, source: null, flowStart: word.start, firmStart: word.start + M.firstFirm, plain: true };
    }
    if (index === 0) {
      return { ...base, source: null, flowStart: word.start, firmStart: word.start + M.firstFirm };
    }
    const gap = word.start - words[laid[index - 1].word].start;
    const flow = Math.min(M.longestFlow, Math.max(M.shortestFlow, gap * M.flowShare));
    const before = rects[index - 1];
    const source = rowStarts.has(index)
      ? null
      : {
        // From the previous word's own end: its left edge in a right-to-left line.
        x: direction === "rtl" ? before.x + size * M.sourceInset : before.x + before.width - size * M.sourceInset,
        y: before.y + before.height / 2 + size * M.sourceDrop,
      };
    return {
      ...base,
      source,
      flowStart: word.start - Math.min(flow, Math.max(0, gap)),
      firmStart: word.start,
    };
  });

  // The canvas covers only the text block and the room its drips need (blur costs by area).
  const block = rects.reduce((box, rect) => ({
    x: Math.min(box.x, rect.x),
    y: Math.min(box.y, rect.y),
    right: Math.max(box.right, rect.x + rect.width),
    bottom: Math.max(box.bottom, rect.y + rect.height),
  }), { x: rects[0].x, y: rects[0].y, right: rects[0].x + rects[0].width, bottom: rects[0].y + rects[0].height });
  const margin = size * M.margin;
  const frame = {
    x: block.x - margin,
    y: block.y - margin,
    width: block.right - block.x + 2 * margin,
    height: block.bottom - block.y + margin + size * M.dripRoom,
  };

  // The line is gone at the earlier of its linger running out and the next line starting; the melt
  // must be over by then, and never starts before the last word has been sung and has firmed.
  // Lyrics without timing never melt: nothing is known about when the line is sung, so it is held
  // whole until the next one replaces it.
  const lastEnd = words[words.length - 1].end;
  const vanish = Math.min(lastEnd + LINGER_MS / 1000, nextStart) - M.vanishMargin;
  const firmed = Math.max(drops[drops.length - 1].firmStart + M.firmTime, lastEnd);
  const meltStart = Math.max(firmed, vanish - M.meltTime);
  const melting = meltAllowed && !plain && vanish - meltStart >= M.shortestMelt;

  return {
    lineIndex,
    words: drops,
    rows,
    fontSize: size,
    lineHeight,
    space,
    frame,
    direction,
    plain,
    band,
    blockHeight: lineHeight * rows.length,
    // When each row is first sung, the first word of a row being the earliest of its words.
    rowStarts: rows.map(([first]) => words[laid[first].word].start),
    meltStart: melting ? meltStart : Infinity,
    meltEnd: melting ? vanish : Infinity,
  };
}

// The row the song has reached: the last row whose first word has been sung, or the first row before
// any of them is.
function sungRow(scene, position) {
  const starts = scene.rowStarts;
  const last = starts.length - 1;
  if (last < 1) return 0;
  // Every row is first sung at the same moment — one word holding the whole line, or lyrics without
  // word timing — so the rows cannot follow the words: they follow the line's own time instead.
  if (starts[0] === starts[last]) {
    const from = scene.words[0].start;
    const to = scene.words[scene.words.length - 1].end;
    if (!(to > from)) return 0;
    return Math.min(last, Math.max(0, Math.floor(((position - from) / (to - from)) * (last + 1))));
  }
  let row = 0;
  for (let index = 0; index <= last; index += 1) {
    if (starts[index] > position) break;
    row = index;
  }
  return row;
}

// How far the block is moved so the band shows the rows that hold the word being sung, in px: 0 for
// a line the band holds whole, and otherwise the shift that brings the sung row's middle to the
// band's, stopped where the block would leave a gap at either end of the band. The view adds it to
// everything it draws, so a line taller than the band pours through it as it is sung.
export function scrollAt(scene, position) {
  const { blockHeight, band, lineHeight, rows } = scene;
  if (blockHeight <= band) return 0;
  const limit = (blockHeight - band) / 2;
  const wanted = -lineHeight * (sungRow(scene, position) + 0.5 - rows.length / 2);
  return Math.min(limit, Math.max(-limit, wanted));
}

// LiquidScene.melt: 0 before the melt, 1 at the end; 0 when the line has no melt at all.
export function meltAt(scene, position) {
  const span = scene.meltEnd - scene.meltStart;
  if (!Number.isFinite(span) || span <= 0) return 0;
  return unit((position - scene.meltStart) / span);
}

// The words on their way in: those that have started flowing but have not finished firming.
export function flowingAt(scene, position) {
  return scene.words.filter((drop) => position >= drop.flowStart && position < drop.firmStart + METRICS.firmTime);
}

// flow(_:at:font:motion:in:): how far one word has spread, how far it has firmed, and how pinched
// the thread still pulling it in is.
export function flowAt(drop, position) {
  const M = METRICS;
  const span = drop.source === null ? M.firstFlow : Math.max(0.01, drop.firmStart - drop.flowStart);
  const progress = unit((position - drop.flowStart) / span);
  return {
    span,
    progress,
    firming: smooth((position - drop.firmStart) / M.firmTime),
    spread: easeOut(progress),
    pinch: Math.sqrt(1 - smooth(progress)),
  };
}

// The crisp text's share, as the goo drains into it: gone by crispHandover of the melt (with
// Reduce Motion, the source fades it over the whole melt instead).
export function crispAt(melt, motion) {
  return 1 - smooth(melt / (motion ? METRICS.crispHandover : 1));
}

// A word melting: the drips it lets fall, seeded from its start time and place in the line. Each
// is { x, top, y, radius, neck }: the drop at y, and the tapering thread back up to the word.
export function dripsOf(drop, index, melt, size) {
  const M = METRICS;
  const rect = drop.rect;
  const seed = drop.start + index;
  const count = 1 + Math.floor(seededUnit(seed, SALT.drips) * M.maxDrips);
  const drips = [];
  for (let number = 0; number < Math.min(count, M.maxDrips); number += 1) {
    const salt = number * SALT.stride;
    const delay = M.dripDelay * seededUnit(seed, SALT.delay + salt);
    const fall = unit((melt - delay) / (1 - delay));
    if (fall <= 0) continue;
    const x = rect.x + rect.width * ((1 - M.dripSpan) / 2 + M.dripSpan * seededUnit(seed, SALT.place + salt));
    const top = rect.y + rect.height / 2 + size * M.dripTop;
    const radius = size * (M.dripRadius + M.dripRadiusSpread * seededUnit(seed, SALT.size + salt));
    const y = top + size * M.dripFall * fall * fall;
    drips.push({
      x,
      top,
      y,
      // It rounds out as it falls...
      radius: radius * (0.6 + 0.4 * smooth(fall * 3)),
      // ...and the neck tapers towards the word and snaps once it has fallen far enough.
      neck: radius * 0.55 * (1 - smooth((fall - M.neckBreak) / (1 - M.neckBreak))),
    });
  }
  return drips;
}
