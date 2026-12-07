// Run: node --test tests/test_liquid.mjs
// The Liquid view's layout, timing and seeded maths, ported from Stanza's Sources/LiquidStyle.swift
// (MIT, revision a98885b). The drawing itself is canvas-only and is not exercised here; these are
// the rules and the geometry the drawing depends on, written with a stand-in text measurer so they
// run without a browser.
import assert from "node:assert/strict";
import test from "node:test";

import {
  BAND_HEIGHT, BAND_TOP, FOOTPRINT, LINGER_MS, METRICS, SALT,
  balancedRows, baseDirection, buildScene, crispAt, dripsOf, easeOut, flowAt, flowingAt, meltAt,
  rgbOf, rowRanges, seededUnit, smooth, unit,
} from "../web/views/liquid/stanza.js";
import { PLAIN_LINE_MS, plainLineAt, plainLineWords, plainLines } from "../web/views/liquid/lines.js";
import { WIDTH_CACHE_LIMIT, createWidthCache } from "../web/views/liquid/cache.js";
import {
  DEFAULTS, HIGHLIGHTS, MIN_CONTRAST, SETTING_KEYS, contrastOnBlack, highlightFor, readOptions,
  songHighlight,
} from "../web/views/liquid/options.js";

// A deterministic stand-in for canvas text: advance widths scale with the size, not the glyphs.
const measure = {
  width: (text, size) => String(text).length * size * 0.55,
  space: (size) => size * 0.3,
};

const VERSE = ["Paint", "the", "quiet", "harbour,", "every", "lamp", "still", "burning"];

function line(words, start = 1, step = 0.4, hold = 0.35) {
  return words.map((text, index) => ({ text, start: start + step * index, end: start + step * index + hold }));
}

const close = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

function sceneOf(words, overrides = {}) {
  return buildScene({
    words, canvas: { width: 1440, height: 900 }, band: 900 * BAND_HEIGHT, scale: 1.1, measure,
    nextStart: Infinity, ...overrides,
  });
}

const blockOf = (rects) => rects.reduce((box, rect) => ({
  left: Math.min(box.left, rect.x),
  top: Math.min(box.top, rect.y),
  right: Math.max(box.right, rect.x + rect.width),
  bottom: Math.max(box.bottom, rect.y + rect.height),
}), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });

// --- the source's numbers -----------------------------------------------------------

test("the metrics are LiquidStyle.Metrics, and the app's band", () => {
  assert.equal(METRICS.fontSize, 0.088);
  assert.equal(METRICS.rowWidth, 0.5);
  assert.equal(METRICS.widestRow, 0.92);
  assert.equal(METRICS.lineHeight, 1.2);
  assert.equal(METRICS.maxRows, 3);
  assert.equal(METRICS.maxBlock, 0.9);
  assert.equal(METRICS.measuringSize, 100);
  assert.equal(METRICS.shrinkStep, 0.9);
  assert.equal(METRICS.shrinkTries, 14);
  assert.equal(METRICS.balanceStep, 1.03);
  assert.equal(METRICS.margin, 0.7);
  assert.equal(METRICS.dripRoom, 2.4);
  assert.equal(METRICS.blur, 0.05);
  assert.equal(METRICS.threshold, 0.5);
  assert.equal(METRICS.dilation, 0.018);
  assert.equal(METRICS.gooOpacity, 0.92);
  assert.equal(METRICS.longestFlow, 0.42);
  assert.equal(METRICS.shortestFlow, 0.12);
  assert.equal(METRICS.flowShare, 0.85);
  assert.equal(METRICS.firstFlow, 0.24);
  assert.equal(METRICS.firstFirm, 0.14);
  assert.equal(METRICS.firmTime, 0.2);
  assert.equal(METRICS.meltTime, 0.7);
  assert.equal(METRICS.shortestMelt, 0.25);
  assert.equal(METRICS.crispHandover, 0.3);
  assert.equal(METRICS.maxDrips, 2);
  assert.equal(METRICS.dripFall, 2);
  assert.equal(METRICS.threadSag, 0.2);
  assert.equal(METRICS.threadNeck, 0.3);
  assert.equal(METRICS.shadowRadius, 12);
  assert.equal(FOOTPRINT, 1.1, "LyricStyle.footprint");
  assert.equal(BAND_HEIGHT, 0.56);
  assert.equal(BAND_TOP, 0.28);
  assert.equal(LINGER_MS, 800, "Timing.lineLinger");
  assert.deepEqual(SALT, { drips: 0x11c0, place: 0x11c1, size: 0x11c2, delay: 0x11c3, stride: 0x100 });
});

// --- the seeded variety ---------------------------------------------------------------

// The same SplitMix64 mix, written out here, so the test proves the view's seeding is deterministic
// rather than depending on Math.random.
function seededByHand(seed, salt) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, seed, true);
  let value = view.getBigUint64(0, true);
  value = BigInt.asUintN(64, value * 0x9E3779B97F4A7C15n + BigInt(salt));
  value = BigInt.asUintN(64, (value ^ (value >> 31n)) * 0x94D049BB133111EBn);
  return Number((value ^ (value >> 29n)) % 10000n) / 10000;
}

test("seededUnit is the source's SplitMix64 mix: stable, in [0, 1), different per salt", () => {
  for (const seed of [0, 1, 2.5, 3.8, 10.55, 1234.567]) {
    for (const salt of [SALT.drips, SALT.place, SALT.size, SALT.delay, SALT.delay + SALT.stride]) {
      const value = seededUnit(seed, salt);
      assert.equal(value, seededByHand(seed, salt), `${seed} / ${salt}`);
      assert.ok(value >= 0 && value < 1, String(value));
    }
  }
  assert.notEqual(seededUnit(4, SALT.drips), seededUnit(4, SALT.place), "salts separate the rolls");
  assert.equal(seededUnit(4.2, SALT.drips), seededUnit(4.2, SALT.drips), "a drip keeps its look");
});

test("unit, smooth and easeOut clamp to 0..1", () => {
  assert.equal(unit(-3), 0);
  assert.equal(unit(3), 1);
  assert.equal(unit(0.25), 0.25);
  assert.equal(smooth(0), 0);
  assert.equal(smooth(0.5), 0.5);
  assert.equal(smooth(1), 1);
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  assert.ok(easeOut(0.5) > 0.5, "eased out: fast at first");
});

// --- wrapping ---------------------------------------------------------------------------

test("rows break greedily at the limit", () => {
  assert.deepEqual(rowRanges([100, 100, 100, 100], 0, 250), [[0, 2], [2, 4]]);
  assert.deepEqual(rowRanges([100, 100], 50, 1000), [[0, 2]]);
  assert.deepEqual(rowRanges([], 0, 100), []);
  assert.deepEqual(rowRanges([10, 10, 10], 0, 15), [[0, 1], [1, 2], [2, 3]], "a word too wide still gets a row");
});

test("balancedRows even the rows out, and refuse a word wider than the line", () => {
  assert.deepEqual(balancedRows([], 0, 100), []);
  assert.equal(balancedRows([500, 100], 0, 400), null, "one word will not fit");
  const wide = Array.from({ length: 6 }, () => 10);
  assert.deepEqual(rowRanges(wide, 0, 40), [[0, 4], [4, 6]], "greedy leaves a short last row");
  assert.deepEqual(balancedRows(wide, 0, 40), [[0, 3], [3, 6]], "balanced splits them evenly");
  const many = Array.from({ length: 13 }, () => 10);
  assert.equal(balancedRows(many, 0, 40), null, "more than Metrics.maxRows rows will not fit");
});

// --- the scene: size, rows, drops, the canvas and the melt ------------------------------

test("the line is set centred in the band, in rows at the source's pitch", () => {
  const words = line(VERSE);
  const scene = sceneOf(words);
  assert.ok(scene.fontSize > 0);
  assert.ok(scene.rows.length <= METRICS.maxRows);

  const rects = scene.words.map((drop) => drop.rect);
  const block = blockOf(rects);
  assert.ok(close((block.left + block.right) / 2, 720), "centred across the screen");
  assert.ok(close((block.top + block.bottom) / 2, (900 * BAND_HEIGHT) / 2), "centred in the band");
  for (const drop of scene.words) {
    assert.ok(close(drop.rect.height, scene.fontSize * METRICS.lineHeight));
    assert.ok(close(drop.rect.width, drop.text.length * scene.fontSize * 0.55), "the measured advance");
  }
  // Two rows apart is exactly one line height.
  const rowOf = (index) => scene.rows.findIndex(([first, last]) => index >= first && index < last);
  const firsts = scene.rows.map(([first]) => first);
  if (firsts.length > 1) {
    const a = scene.words[firsts[0]].rect;
    const b = scene.words[firsts[1]].rect;
    assert.ok(close(b.y - a.y, scene.fontSize * METRICS.lineHeight));
  }
  assert.equal(new Set(scene.words.map((drop, index) => rowOf(index))).size, scene.rows.length);

  // Every row fits the width the source allows (the size was stepped down until it did).
  const limit = Math.min(1440 * METRICS.rowWidth * 1.1, 1440 * METRICS.widestRow);
  for (const [first, last] of scene.rows) {
    let width = 0;
    for (let index = first; index < last; index += 1) width += scene.words[index].rect.width;
    width += scene.space * (last - first - 1);
    assert.ok(width <= limit + 1e-9, `${width} > ${limit}`);
  }
});

test("the band's offset moves the block down the screen, not out of the band", () => {
  const words = line(VERSE);
  const band = 900 * BAND_HEIGHT;
  const scene = sceneOf(words, { offsetY: 900 * BAND_TOP });
  const block = blockOf(scene.words.map((drop) => drop.rect));
  assert.ok(close((block.top + block.bottom) / 2, band / 2 + 900 * BAND_TOP));
  assert.ok(close((block.top + block.bottom) / 2, 900 * (BAND_TOP + BAND_HEIGHT / 2)), "the band's centre");
});

test("a long line on a small screen steps the type down until it fits", () => {
  const words = line(VERSE);
  const big = sceneOf(words);
  const small = sceneOf(words, { canvas: { width: 420, height: 300 }, band: 300 * BAND_HEIGHT });
  assert.ok(small.fontSize < big.fontSize);
  assert.ok(small.fontSize <= 300 * METRICS.fontSize * 1.1 + 1e-9, "never larger than the screen's figure");
  assert.ok(big.fontSize <= 900 * METRICS.fontSize * 1.1 + 1e-9);
});

// --- direction ---------------------------------------------------------------------------------

test("a line is laid out in its own direction: its first strong character decides", () => {
  assert.equal(baseDirection("Paint the quiet harbour"), "ltr");
  assert.equal(baseDirection("שלום לכולם"), "rtl");
  assert.equal(baseDirection("مرحبا بكم"), "rtl");
  assert.equal(baseDirection("123 שלום"), "rtl", "digits are weak: they are skipped");
  assert.equal(baseDirection("hello שלום"), "ltr", "the first strong character wins");
  assert.equal(baseDirection("… — 42"), "ltr", "nothing strong at all");
  assert.equal(baseDirection(""), "ltr");
  assert.equal(baseDirection(undefined), "ltr");
});

test("a right-to-left line runs from its right edge, and its words flow out of their right", () => {
  const words = [
    { text: "שלום", start: 1, end: 1.4 },
    { text: "לכולם", start: 1.4, end: 1.8 },
  ];
  const scene = sceneOf(words);
  assert.equal(scene.direction, "rtl");
  const [first, second] = scene.words;
  assert.ok(first.rect.x > second.rect.x, "the first word is the rightmost");
  assert.ok(close(first.rect.x, second.rect.x + second.rect.width + scene.space), "one space between them");
  const block = blockOf(scene.words.map((drop) => drop.rect));
  assert.ok(close((block.left + block.right) / 2, 720), "still centred across the screen");
  // The thread comes out of the first word's left edge: the end a right-to-left line is read to.
  assert.ok(close(second.source.x, first.rect.x + scene.fontSize * METRICS.sourceInset));

  const across = sceneOf(line(["hello", "world"], 1, 0.4));
  assert.equal(across.direction, "ltr");
  assert.ok(across.words[1].rect.x > across.words[0].rect.x, "left to right, as before");
  assert.ok(close(across.words[1].source.x,
    across.words[0].rect.x + across.words[0].rect.width - across.fontSize * METRICS.sourceInset));
});

test("the words are measured in the line's direction", () => {
  const seen = [];
  const recording = {
    width: (text, size, direction) => {
      seen.push(direction);
      return String(text).length * size * 0.55;
    },
    space: (size) => size * 0.3,
  };
  sceneOf(line(["Paint", "the"]), { measure: recording });
  assert.ok(seen.length > 0);
  assert.ok(seen.every((direction) => direction === "ltr"), "a left-to-right line measures left to right");
  seen.length = 0;
  sceneOf(line(["שלום", "לכולם"]), { measure: recording });
  assert.ok(seen.length > 0);
  assert.ok(seen.every((direction) => direction === "rtl"), "and a right-to-left one measures right to left");
});

test("a word too long for any row is broken into its characters, so a line always fits", () => {
  // A line of CJK has no spaces: the whole line is one word, and it used to run off the screen once
  // the shrink steps ran out.
  const text = "夜の海に灯りがともる静かな港で君を待つ";
  const canvas = { width: 620, height: 300 };
  const band = 300 * BAND_HEIGHT;
  const limit = Math.min(canvas.width * METRICS.rowWidth * 1.1, canvas.width * METRICS.widestRow);
  const fits = (scene) => {
    assert.ok(scene.fontSize > 0);
    assert.ok(scene.rows.length <= METRICS.maxRows);
    assert.ok(scene.rows.length * scene.fontSize * METRICS.lineHeight <= band * METRICS.maxBlock);
    for (const [first, last] of scene.rows) {
      let width = scene.space * Math.max(0, last - first - 1);
      for (let index = first; index < last; index += 1) width += scene.words[index].rect.width;
      assert.ok(width <= limit + 1e-9, `${width} > ${limit}`);
    }
    const block = blockOf(scene.words.map((drop) => drop.rect));
    assert.ok(block.left >= -1e-9 && block.right <= canvas.width + 1e-9,
      `inside the screen: ${block.left}..${block.right}`);
  };

  const short = sceneOf([{ text, start: 1, end: 6 }], { canvas, band });
  assert.equal(short.words.length, 1, "one word: the type simply shrinks to fit");
  fits(short);

  const long = sceneOf([{ text: text.repeat(5), start: 1, end: 6 }], { canvas, band });
  assert.ok(long.words.length > 1, "broken into characters the rows can wrap");
  assert.equal(long.words.map((drop) => drop.text).join(""), text.repeat(5), "the same line, in order");
  fits(long);
});

test("a word flows out of the one before it, and one that begins a row swells in place", () => {
  const words = line(VERSE);
  const scene = sceneOf(words);
  const [first, second] = scene.words;

  assert.equal(first.source, null, "the first word of the line has nothing to flow from");
  assert.equal(first.flowStart, first.start);
  assert.ok(close(first.firmStart, first.start + METRICS.firstFirm));

  const gap = second.start - first.start;
  const flow = Math.min(METRICS.longestFlow, Math.max(METRICS.shortestFlow, gap * METRICS.flowShare));
  assert.ok(close(second.flowStart, second.start - Math.min(flow, Math.max(0, gap))));
  assert.equal(second.firmStart, second.start, "a later word firms on its sung time");

  const sameRow = scene.rows.find(([from, to]) => from === 0 && to > 1);
  if (sameRow) {
    assert.ok(close(second.source.x, first.rect.x + first.rect.width - scene.fontSize * METRICS.sourceInset));
    assert.ok(close(second.source.y, first.rect.y + first.rect.height / 2 + scene.fontSize * METRICS.sourceDrop));
  }
  for (const [index] of scene.rows) {
    if (index === 0) continue;
    assert.equal(scene.words[index].source, null, "a row's first word swells from its middle");
  }
});

test("the flow's window is the gap before the word, between 0.12 s and 0.42 s", () => {
  const tight = sceneOf(line(["one", "two"], 5, 0.1));
  assert.ok(close(tight.words[1].flowStart, 5), "never earlier than the word before it");
  const slow = sceneOf(line(["one", "two"], 5, 3));
  assert.ok(close(slow.words[1].flowStart, 8 - METRICS.longestFlow), "a slow one is capped at 0.42 s");
  const along = sceneOf(line(["one", "two"], 5, 0.4));
  assert.ok(close(along.words[1].flowStart, 5.4 - 0.34), "in between it takes 85% of the gap");
});

test("the canvas covers the block, its margin and the room its drips need", () => {
  const scene = sceneOf(line(VERSE));
  const block = blockOf(scene.words.map((drop) => drop.rect));
  const margin = scene.fontSize * METRICS.margin;
  assert.ok(close(scene.frame.x, block.left - margin));
  assert.ok(close(scene.frame.y, block.top - margin));
  assert.ok(close(scene.frame.width, block.right - block.left + 2 * margin));
  assert.ok(close(scene.frame.height, block.bottom - block.top + margin + scene.fontSize * METRICS.dripRoom));
});

test("the melt ends just before the line's linger does, never before the last word has firmed", () => {
  const words = line(VERSE);
  const scene = sceneOf(words);
  const last = words[words.length - 1];
  const vanish = last.end + LINGER_MS / 1000 - METRICS.vanishMargin;
  assert.ok(close(scene.meltEnd, vanish));
  assert.ok(close(scene.meltEnd - scene.meltStart, METRICS.meltTime), "the whole melt fits in 0.7 s");
  assert.ok(scene.meltStart >= last.end);

  assert.equal(meltAt(scene, scene.meltStart - 0.001), 0);
  assert.equal(meltAt(scene, scene.meltStart), 0);
  assert.ok(close(meltAt(scene, (scene.meltStart + scene.meltEnd) / 2), 0.5));
  assert.equal(meltAt(scene, scene.meltEnd), 1);
});

test("with too little room there is no melt at all", () => {
  const words = line(VERSE);
  const last = words[words.length - 1];
  // The next line starts 0.2 s after the last word ends: vanish - firmed is under Metrics.shortestMelt.
  const squeezed = sceneOf(words, { nextStart: last.end + 0.2 });
  assert.equal(squeezed.meltStart, Infinity);
  assert.equal(squeezed.meltEnd, Infinity);
  assert.equal(meltAt(squeezed, last.end + 0.1), 0);

  const held = sceneOf(words, { meltAllowed: false });
  assert.equal(held.meltStart, Infinity, "the Melt option turns it off");
});

test("the next line's start ends the melt early", () => {
  const words = line(VERSE);
  const last = words[words.length - 1];
  const scene = sceneOf(words, { nextStart: last.end + 0.6 });
  assert.ok(close(scene.meltEnd, last.end + 0.6 - METRICS.vanishMargin));
  assert.ok(close(scene.meltEnd - scene.meltStart, 0.6 - METRICS.vanishMargin), "shorter than the full 0.7 s");
  assert.ok(scene.meltStart >= last.end, "still not before the last word has been sung");
});

test("the flow spreads along the word and firms into crisp type", () => {
  const scene = sceneOf(line(VERSE));
  const drop = scene.words[1];
  const atStart = flowAt(drop, drop.flowStart);
  assert.equal(atStart.progress, 0);
  assert.equal(atStart.spread, 0);
  assert.equal(atStart.firming, 0);
  assert.ok(close(atStart.pinch, 1));

  const middle = flowAt(drop, (drop.flowStart + drop.firmStart) / 2);
  assert.ok(middle.progress > 0 && middle.progress < 1);
  assert.ok(close(middle.spread, easeOut(middle.progress)));
  assert.ok(middle.pinch > 0 && middle.pinch < 1);

  const sung = flowAt(drop, drop.firmStart);
  assert.equal(sung.progress, 1);
  assert.ok(close(sung.spread, 1));
  assert.ok(close(sung.pinch, 0));
  assert.ok(close(flowAt(drop, drop.firmStart + METRICS.firmTime).firming, 1));
});

test("a word is flowing from its flow start until it has finished firming", () => {
  const scene = sceneOf(line(VERSE));
  const drop = scene.words[1];
  assert.deepEqual(flowingAt(scene, 0), []);
  assert.ok(flowingAt(scene, drop.firmStart).includes(drop));
  assert.ok(flowingAt(scene, drop.flowStart).includes(drop));
  assert.ok(!flowingAt(scene, drop.firmStart + METRICS.firmTime).includes(drop));
});

test("crisp type hands over early in the melt, and only fades over all of it with Reduce Motion", () => {
  assert.equal(crispAt(0, true), 1);
  assert.equal(crispAt(METRICS.crispHandover, true), 0);
  assert.ok(close(crispAt(METRICS.crispHandover / 2, true), 0.5));
  assert.ok(close(crispAt(0.5, false), 1 - smooth(0.5)));
  assert.equal(crispAt(1, false), 0);
});

// --- the drips ------------------------------------------------------------------------------

test("a melting word lets fall one or two drips, seeded from its start time and place", () => {
  const scene = sceneOf(line(VERSE));
  const drop = scene.words[2];
  const size = scene.fontSize;

  assert.deepEqual(dripsOf(drop, 2, 0, size), [], "nothing falls before the melt");
  const drips = dripsOf(drop, 2, 1, size);
  assert.ok(drips.length >= 1 && drips.length <= METRICS.maxDrips, String(drips.length));
  const radius = size * METRICS.dripRadius;
  for (const drip of drips) {
    assert.ok(drip.x >= drop.rect.x + drop.rect.width * 0.15 - 1e-9, "inside dripSpan");
    assert.ok(drip.x <= drop.rect.x + drop.rect.width * 0.85 + 1e-9, "inside dripSpan");
    assert.ok(close(drip.top, drop.rect.y + drop.rect.height / 2 + size * METRICS.dripTop));
    assert.ok(close(drip.y, drip.top + size * METRICS.dripFall), "fallen fully at the end of the melt");
    assert.ok(drip.radius >= radius * 1.0 - 1e-9, "rounded out as it falls");
    assert.ok(drip.radius <= radius * (1 + METRICS.dripRadiusSpread / METRICS.dripRadius) * 1.0 + 1e-9);
    assert.ok(drip.neck >= 0 && drip.neck <= radius * 0.55 + 1e-9, "the neck snaps");
  }
  assert.deepEqual(dripsOf(drop, 2, 1, size), drips, "the same word drips the same way every time");
});

test("a drip's fall is its own: nothing has moved at the very start of the melt", () => {
  const scene = sceneOf(line(VERSE));
  const drop = scene.words[0];
  const early = dripsOf(drop, 0, 0.01, scene.fontSize);
  for (const drip of early) assert.ok(drip.y - drip.top < scene.fontSize * METRICS.dripFall * 0.01);
});

// --- lyrics without timing (plain) ---------------------------------------------------------------

const PLAIN = Array.from({ length: 28 }, (_, index) => `a made up line, number ${index}`);

test("plain lyrics: a line at a time, no gaps between them, the last one held to the end", () => {
  assert.equal(PLAIN_LINE_MS, 6000);
  const duration = 210_000;   // 3:30, where the per-line cap leaves the timeline short
  const lines = plainLines(PLAIN, duration);
  assert.equal(lines.length, PLAIN.length);
  lines.forEach((entry, index) => {
    assert.equal(entry.text, PLAIN[index]);
    assert.equal(entry.start_ms, index * PLAIN_LINE_MS);
    if (index < lines.length - 1) assert.equal(entry.end_ms, lines[index + 1].start_ms, "no gap between lines");
  });
  assert.equal(lines[lines.length - 1].end_ms, duration, "the last line is held to the end of the song");

  // A song short enough to give every line an even share: the same, ending with the track.
  const short = plainLines(["one", "two", "three"], 9_000);
  assert.deepEqual(short.map((entry) => [entry.start_ms, entry.end_ms]), [[0, 3000], [3000, 6000], [6000, 9000]]);
  assert.deepEqual(plainLines([], 9_000), [], "nothing to show");
});

test("plain lyrics: the screen never goes blank, from the first line to the last", () => {
  const duration = 210_000;
  const lines = plainLines(PLAIN, duration);
  assert.equal(plainLineAt(lines, -1), null, "nothing before the song starts");
  for (let position = 0; position <= duration; position += 250) {
    const shown = plainLineAt(lines, position);
    assert.ok(shown, `no line at ${position}`);
    assert.equal(shown.index, Math.min(lines.length - 1, Math.floor(position / PLAIN_LINE_MS)), String(position));
  }
  // Where the old timeline ran out (28 x 6 s = 168 s) the last line is still there, to the end.
  assert.equal(plainLineAt(lines, 168_000).index, lines.length - 1);
  assert.equal(plainLineAt(lines, duration).index, lines.length - 1);
  assert.equal(plainLineAt(lines, duration + 5_000).index, lines.length - 1, "held past the end too");
  assert.equal(plainLineAt([], 0), null);
  assert.equal(plainLineAt(undefined, 0), null);
});

test("a plain line is shown whole: every word arrives with the line, and nothing melts", () => {
  const [line] = plainLines(["Paint the quiet harbour"], 20_000);
  const words = plainLineWords(line);
  assert.deepEqual(words.map((word) => word.text), ["Paint", "the", "quiet", "harbour"]);
  assert.ok(words.every((word) => word.start === 0 && word.end === 20), "the line's own window, no word timing");

  const scene = sceneOf(words, { plain: true, nextStart: line.end_ms / 1000 });
  assert.equal(scene.plain, true);
  assert.equal(scene.meltStart, Infinity, "nothing is known about when the line ends: it never melts");
  assert.equal(scene.meltEnd, Infinity);
  assert.equal(meltAt(scene, 19), 0);

  for (const drop of scene.words) {
    assert.equal(drop.source, null, "no word is pulled out of the one before it");
    assert.equal(drop.flowStart, words[0].start, "no word flows in on its own");
    assert.ok(close(drop.firmStart, words[0].start + METRICS.firstFirm));
  }
  assert.equal(flowingAt(scene, words[0].start).length, scene.words.length, "they all arrive at once");
  assert.deepEqual(flowingAt(scene, words[0].start + 1), [], "and none is still flowing a second later");

  // The same words with word timing melt at the end of their line, as every synced line does.
  const timed = sceneOf(wordTimedLine(words), { nextStart: line.end_ms / 1000 });
  assert.equal(timed.plain, false);
  assert.ok(Number.isFinite(timed.meltStart), "a timed line still drains away");
});

// The words of a plain line spread over the line, as the counted-word estimate does.
function wordTimedLine(words) {
  return words.map((word, index) => ({
    text: word.text,
    start: 1 + index * 0.4,
    end: 1 + index * 0.4 + 0.35,
  }));
}

// --- the width cache ---------------------------------------------------------------------------

test("the width cache empties itself instead of growing all day", () => {
  assert.equal(WIDTH_CACHE_LIMIT, 2000);
  const cache = createWidthCache(3);
  cache.set("a", 1);
  cache.set("b", 2);
  cache.set("c", 3);
  assert.equal(cache.size, 3);
  assert.equal(cache.get("a"), 1);
  cache.set("d", 4);
  assert.equal(cache.size, 1, "past the limit it starts again");
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("d"), 4);
  assert.equal(cache.set("d", 5), 5, "set returns the width it kept");
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get("d"), undefined);
});

// --- colours ---------------------------------------------------------------------------------

test("rgbOf reads the shapes a computed colour comes in", () => {
  assert.deepEqual(rgbOf("rgb(255, 128, 0)"), [255, 128, 0]);
  assert.deepEqual(rgbOf("rgba(12, 34, 56, 0.5)"), [12, 34, 56]);
  assert.deepEqual(rgbOf("#fff"), [255, 255, 255]);
  assert.deepEqual(rgbOf("#0a84ff"), [10, 132, 255]);
  assert.deepEqual(rgbOf("color(srgb 1 0.5 0)"), [255, 128, 0], "a computed color-mix()");
  assert.deepEqual(rgbOf("rgb(100%, 0%, 50%)"), [255, 0, 128]);
  assert.deepEqual(rgbOf("not a colour"), [255, 255, 255]);
});

// --- the view's options ------------------------------------------------------------------------

test("the options are Liquid's own, with the defaults the view reads", () => {
  assert.deepEqual(Object.values(SETTING_KEYS).sort(), ["liquid_highlight", "liquid_melt"]);
  assert.deepEqual(HIGHLIGHTS, ["accent", "white"]);
  assert.equal(DEFAULTS.highlight, "accent");
  assert.equal(DEFAULTS.melt, true);
  assert.deepEqual(readOptions(undefined, ""), { ...DEFAULTS }, "no settings at all");
  assert.deepEqual(readOptions({}, "?melt=0"), { highlight: "accent", melt: false });
});

test("a URL parameter wins over the setting, and nonsense falls back to the default", () => {
  assert.equal(readOptions({ liquid_highlight: "white" }, "").highlight, "white");
  assert.equal(readOptions({ liquid_highlight: "white" }, "?highlight=accent").highlight, "accent");
  assert.equal(readOptions({ liquid_highlight: "#a0b0c0" }, "").highlight, "#a0b0c0");
  assert.equal(readOptions({}, "?highlight=ff9f1c").highlight, "#ff9f1c", "the # may be left out");
  assert.equal(readOptions({ liquid_highlight: "purple" }, "").highlight, "accent");
  assert.equal(readOptions({ liquid_melt: false }, "").melt, false);
  assert.equal(readOptions({ liquid_melt: true }, "?melt=off").melt, false);
  assert.equal(readOptions({ liquid_melt: "later" }, "").melt, true);
});

test("the goo's colour follows the song, and stays readable on black", () => {
  assert.equal(highlightFor("white", "#ff0000", []), "#fff");
  assert.equal(highlightFor("accent", "#ff9f1c", []), "#ff9f1c", "a bright accent is used as it is");
  const dark = "#101010";
  assert.ok(contrastOnBlack(dark) < MIN_CONTRAST);
  assert.match(highlightFor(dark, "#ff9f1c", []), /^color-mix\(in srgb, #101010/);
  assert.equal(songHighlight("#ff9f1c", ["#123456", "#ff9f1c"]), "#ff9f1c", "the first that reads well");
  assert.match(songHighlight("#101010", ["#111111"]), /^color-mix\(in srgb, #101010/);
  assert.equal(songHighlight(undefined, undefined), "#fff", "nothing playing");
});
