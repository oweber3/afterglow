// The Aura view: options, colours from the art, the colour fields' paths, the lyric stack and the card.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  auraOptions, pickOption, pickSwitch, DRIFT_VALUES, INTENSITY_VALUES, SOFTNESS_VALUES, INTENSITY, SOFTNESS, DRIFT_SPEED,
} from "../web/views/aura/options.js";
import {
  extractColors, fieldColors, tone, baseColor, warmHue, varyRgb, fieldPose, FIELD_COUNT, idleBreath,
  rgbToHsv, hexToRgb, contrast, FALLBACK, fieldSpriteGeometry,
} from "../web/views/aura/field.js";
import { stackAt, slotsFor, slotOffsets, stackPlacement, SLOT_LOOK, approach, wordStates, LINGER_MS, wordLook, fadeToward, WORD_DIM, WORD_FADE_MS } from "../web/views/aura/stack.js";
import { songFraction } from "../web/views/aura/card.js";

const root = new URL("../", import.meta.url);

test("Aura sprite buckets preserve the live radius and leave room for the baked blur", () => {
  assert.deepEqual(fieldSpriteGeometry(48.2, 1.5), { radius: 48, side: 110 });
  assert.deepEqual(fieldSpriteGeometry(48.4, 1.5), { radius: 48, side: 110 });
  assert.deepEqual(fieldSpriteGeometry(48.6, 1.5), { radius: 49, side: 112 });
  assert.deepEqual(fieldSpriteGeometry(24.1, 0.75), { radius: 24, side: 58 });
  assert.deepEqual(fieldSpriteGeometry(24.1, 0), { radius: 64, side: 132 });
  assert.deepEqual(fieldSpriteGeometry(60.2, 0), { radius: 64, side: 132 });
});

// ---- options ------------------------------------------------------------------------------

test("options: defaults when nothing is set", () => {
  const o = auraOptions({}, "");
  assert.equal(o.drift, "medium");
  assert.equal(o.intensity, "rich");
  assert.equal(o.softness, "soft");
  assert.equal(o.card, true);
  assert.equal(o.pulse, true);
  assert.equal(o.speed, 1);
  assert.deepEqual(o.tone, INTENSITY.rich);
  assert.deepEqual(o.edge, SOFTNESS.soft);
  assert.deepEqual(auraOptions(null, undefined), o, "no settings at all: the same");
});

test("options: settings are followed, invalid values ignored, the URL wins", () => {
  const s = { aura_drift: "slow", aura_intensity: "vivid", aura_softness: "dreamy", aura_card: false, aura_pulse: false };
  const o = auraOptions(s, "");
  assert.deepEqual([o.drift, o.intensity, o.softness, o.card, o.pulse], ["slow", "vivid", "dreamy", false, false]);
  assert.equal(o.speed, DRIFT_SPEED.slow);
  const bad = auraOptions({ aura_drift: "warp", aura_intensity: 3, aura_card: "no", aura_pulse: 0 }, "");
  assert.deepEqual([bad.drift, bad.intensity, bad.card, bad.pulse], ["medium", "rich", true, true]);
  const url = auraOptions(s, "?drift=fast&intensity=soft&softness=defined&card=1&pulse=true");
  assert.deepEqual([url.drift, url.intensity, url.softness, url.card, url.pulse], ["fast", "soft", "defined", true, true]);
  assert.equal(auraOptions({}, "?card=0").card, false);
  assert.equal(auraOptions({}, "?drift=nope").drift, "medium");
});

test("options: pickOption and pickSwitch", () => {
  assert.equal(pickOption(["a", "b"], "b", "a"), "b");
  assert.equal(pickOption(["a", "b"], null, "b"), "b");
  assert.equal(pickOption(["a", "b"], "x", "y"), "a");
  assert.equal(pickSwitch(null, undefined), true);
  assert.equal(pickSwitch("false", true), false);
  assert.equal(pickSwitch(null, false), false);
  for (const values of [DRIFT_VALUES, INTENSITY_VALUES, SOFTNESS_VALUES]) assert.equal(new Set(values).size, 3);
  assert.ok(DRIFT_SPEED.slow < DRIFT_SPEED.medium && DRIFT_SPEED.medium < DRIFT_SPEED.fast);
  assert.ok(INTENSITY.soft.value < INTENSITY.rich.value && INTENSITY.rich.value < INTENSITY.vivid.value);
  assert.ok(SOFTNESS.defined.blur < SOFTNESS.soft.blur && SOFTNESS.soft.blur < SOFTNESS.dreamy.blur);
});

// ---- colours ------------------------------------------------------------------------------

function pixels(colors) {   // [[r,g,b,count], ...] -> RGBA bytes
  const out = [];
  for (const [r, g, b, n] of colors) for (let i = 0; i < n; i++) out.push(r, g, b, 255);
  return Uint8ClampedArray.from(out);
}

test("extractColors: the cover's main colours, most prominent first, near-black skipped", () => {
  const data = pixels([[220, 40, 40, 300], [30, 60, 200, 120], [0, 0, 0, 500], [10, 200, 90, 40]]);
  const c = extractColors(data, 5);
  assert.equal(c.length, 3);
  assert.equal(c[0], "#dc2828");
  assert.equal(c[1], "#1e3cc8");
  assert.equal(c[2], "#0ac85a");
  assert.deepEqual(extractColors(pixels([[0, 0, 0, 50]])), [], "all black: nothing");
  assert.deepEqual(extractColors(new Uint8ClampedArray(0)), []);
});

test("extractColors: greys count less than colours and transparent pixels not at all", () => {
  const data = pixels([[200, 200, 200, 400], [200, 120, 30, 200]]);
  const c = extractColors(data);
  assert.equal(c[0], "#c8781e", "the orange wins over a larger grey area");
  const clear = Uint8ClampedArray.from([255, 0, 0, 0, 255, 0, 0, 0]);
  assert.deepEqual(extractColors(clear), []);
});

test("fieldColors: art first, palette after, no near-duplicates, 3..max", () => {
  assert.deepEqual(fieldColors(["#ff0000"], ["#fe0101", "#00ff00", "#0000ff"]), ["#ff0000", "#00ff00", "#0000ff"]);
  assert.equal(fieldColors(["#111111", "#222222", "#333333", "#444444", "#555555", "#666666"].map((c, i) => c.replace(/.$/, String(i))), [], 3).length <= 3, true);
  const one = fieldColors(["#8a4fff"], []);
  assert.equal(one.length, 3, "a one-colour cover gets a gentle spread");
  assert.equal(one[0], "#8a4fff");
  assert.notEqual(one[1], one[2]);
  assert.deepEqual(fieldColors([], []), FALLBACK);
  assert.deepEqual(fieldColors(null, ["bad", 5, "#ABCDEF"]).slice(0, 1), ["#abcdef"]);
});

test("warmHue: yellows are pulled toward orange, other hues untouched", () => {
  assert.equal(warmHue(20), 20);
  assert.equal(warmHue(200), 200);
  assert.equal(warmHue(35), 35);
  assert.ok(warmHue(60) < 45);
  assert.ok(warmHue(84) < 50);
  assert.equal(warmHue(-340), 20);
});

test("tone: never brighter than the intensity's ceiling, never grey", () => {
  for (const [name, t] of Object.entries(INTENSITY)) {
    for (const hex of ["#ffffff", "#ffe0a3", "#8a4fff", "#2ec4b6", "#101010", "#ff0000"]) {
      const [, s, v] = rgbToHsv(tone(hex, t));
      assert.ok(v <= t.value + 0.01, `${name} ${hex}: v ${v}`);
      assert.ok(v >= t.value * 0.7, `${name} ${hex}: lifted to a glow`);
      assert.ok(s >= 0.3, `${name} ${hex}: s ${s}`);
    }
  }
  const [, , vb] = rgbToHsv(baseColor("#ff9f1c"));
  assert.ok(vb < 0.08, "the base is nearly black");
});

test("readability: white words stay readable over the brightest field (with the centre shade)", () => {
  // The scrim lays at least 30% black (--ag-black-30) under the lyrics.
  const SHADE = 0.7;
  for (const [name, t] of Object.entries(INTENSITY)) {
    for (const hex of ["#ffe0a3", "#ff9f1c", "#2ec4b6", "#4ade80", "#f4d35e", "#ffffff", "#22d3ee"]) {
      for (const lift of [1, 0.85]) {
        const rgb = varyRgb(tone(hex, t), 0, lift).map((c) => c * SHADE);
        const c = contrast([255, 255, 255], rgb);
        assert.ok(c >= 3, `${name} ${hex}: contrast ${c.toFixed(2)} (large text needs 3)`);
      }
    }
  }
});

test("varyRgb: a field's shade never passes the colour's own brightness", () => {
  const rgb = hexToRgb("#a05020");
  const [, , v] = rgbToHsv(rgb);
  for (let i = 0; i < FIELD_COUNT; i++) {
    const p = fieldPose(i, 0);
    assert.ok(p.lift <= 1, `field ${i}: lift ${p.lift}`);
    const [, , v2] = rgbToHsv(varyRgb(rgb, p.hue, p.lift));
    assert.ok(v2 <= v + 0.01);
  }
});

// ---- the fields' paths --------------------------------------------------------------------

test("fieldPose: slow, smooth and mostly on screen", () => {
  for (let i = 0; i < FIELD_COUNT; i++) {
    let prev = fieldPose(i, 0);
    for (let t = 0; t < 600; t += 0.5) {
      const p = fieldPose(i, t);
      assert.ok(p.x > -0.15 && p.x < 1.15 && p.y > -0.15 && p.y < 1.15, `field ${i} at ${t}`);
      assert.ok(p.r > 0.15 && p.r < 0.5);
      // at most ~2.5% of the screen per half second at drift speed 1: a drift, not a dash
      assert.ok(Math.hypot(p.x - prev.x, p.y - prev.y) < 0.025, `field ${i} jumps at ${t}`);
      prev = p;
    }
  }
  const a = fieldPose(0, 10), b = fieldPose(0, 70);
  assert.notDeepEqual(a, b, "it moves");
});

test("idleBreath: 0..1, about ten seconds a breath", () => {
  for (let ms = 0; ms < 20000; ms += 250) {
    const v = idleBreath(ms);
    assert.ok(v >= 0 && v <= 1);
  }
  assert.ok(Math.abs(idleBreath(0) - idleBreath(10000)) < 1e-9);
});

// ---- the lyric stack ----------------------------------------------------------------------

const LINES = [
  { start_ms: 0, end_ms: 3000, text: "" },
  { start_ms: 3000, end_ms: 6000, text: "Lanterns over quiet water" },
  { start_ms: 6000, end_ms: 9000, text: "Count the ripples one by one" },
  { start_ms: 9000, end_ms: 14000, text: "" },
  { start_ms: 14000, end_ms: 17000, text: "Morning finds the paper boats" },
  { start_ms: 17000, end_ms: 19000, text: "Folded slow" },
];

test("stackAt: intro, lines, a gap and the end", () => {
  assert.deepEqual(stackAt(LINES, 500), { current: -1, prev: -1, next: 1, rest: true });
  assert.deepEqual(stackAt(LINES, -100), { current: -1, prev: -1, next: 1, rest: true });
  assert.deepEqual(stackAt(LINES, 3500), { current: 1, prev: -1, next: 2, rest: false });
  assert.deepEqual(stackAt(LINES, 7000), { current: 2, prev: 1, next: 4, rest: false });
  assert.deepEqual(stackAt(LINES, 10000), { current: -1, prev: 2, next: 4, rest: true });
  assert.deepEqual(stackAt(LINES, 18000), { current: 5, prev: 4, next: -1, rest: false });
  assert.deepEqual(stackAt(LINES, 19000 + LINGER_MS - 1).current, 5, "the last line lingers a moment");
  assert.deepEqual(stackAt(LINES, 19000 + LINGER_MS + 1), { current: -1, prev: 5, next: -1, rest: false });
  assert.deepEqual(stackAt([], 100), { current: -1, prev: -1, next: -1, rest: false });
  assert.deepEqual(stackAt(null, 100), { current: -1, prev: -1, next: -1, rest: false });
});

test("stackAt: a long silence without a gap line ends the line, the next line takes over on time", () => {
  const lines = [
    { start_ms: 0, end_ms: 2000, text: "Hold the lantern high" },
    { start_ms: 12000, end_ms: 14000, text: "Let it burn" },
  ];
  assert.equal(stackAt(lines, 2000 + LINGER_MS - 10).current, 0);
  assert.deepEqual(stackAt(lines, 2000 + LINGER_MS + 10), { current: -1, prev: 0, next: 1, rest: true });
  assert.equal(stackAt(lines, 12000).current, 1);
});

test("slotsFor: current in the middle, neighbours around it, one more waiting on each side", () => {
  const m = slotsFor(LINES, stackAt(LINES, 7000));
  assert.deepEqual([...m.entries()].sort((a, b) => a[1] - b[1]), [[1, -1], [2, 0], [4, 1], [5, 2]]);
  const gap = slotsFor(LINES, stackAt(LINES, 10000));
  assert.deepEqual([...gap.entries()].sort((a, b) => a[1] - b[1]), [[1, -2], [2, -1], [4, 1], [5, 2]]);
  assert.equal(slotsFor(LINES, { current: -1, prev: -1, next: -1 }).size, 0);
});

test("slotOffsets: stacked outward from the middle without overlap", () => {
  const y = slotOffsets({ 0: 200, "-1": 100, 1: 100 }, 20, 100);
  assert.equal(y[0], 0);
  assert.equal(y[-1], -(100 + 20 + 100 * SLOT_LOOK[-1].s / 2));
  assert.equal(y[1], 100 + 20 + 100 * SLOT_LOOK[1].s / 2);
  assert.ok(y[-2] < y[-1] && y[2] > y[1]);
  const empty = slotOffsets({}, 20, 100);
  assert.equal(empty[1], -empty[-1], "an empty middle keeps the neighbours where a one-row line would put them");
  for (const s of [-2, -1, 0, 1, 2]) assert.ok(SLOT_LOOK[s].o >= 0 && SLOT_LOOK[s].o <= 1);
  assert.ok(SLOT_LOOK[0].s === 1 && SLOT_LOOK[0].o === 1);
  assert.ok(SLOT_LOOK[-1].o < SLOT_LOOK[1].o, "the line just sung is fainter than the one coming");
});

// AG26: a wrapped line taller than the window must not run off it. The stack shrinks as a whole
// (offsets and sizes together), and with room to spare it is drawn exactly as slotOffsets has it.
const edges = (heights, gap, row, fit) => Object.keys(heights).map((key) => {
  const slot = Number(key);
  const half = ((heights[key] || row) * SLOT_LOOK[slot].s * fit) / 2;
  const y = slotOffsets(heights, gap, row)[slot] * fit;
  return { slot, above: half - y, below: half + y };
});

test("stackPlacement: a line taller than the window shrinks the stack to fit it", () => {
  const up = 700, down = 600, gap = 20, row = 60;
  const short = { 0: 120, "-1": 80, 1: 80 };
  const plain = stackPlacement(short, gap, row, up, down);
  assert.equal(plain.fit, 1, "a line that fits is not touched");
  assert.deepEqual(plain.y, slotOffsets(short, gap, row));

  const long = { 0: 3000, "-1": 300, 1: 300 };
  const fitted = stackPlacement(long, gap, row, up, down);
  assert.ok(fitted.fit > 0 && fitted.fit < 1, `shrunk, not dropped: ${fitted.fit}`);
  for (const edge of edges(long, gap, row, fitted.fit)) {
    assert.ok(edge.above <= up + 1e-6, `slot ${edge.slot} stays below the top: ${edge.above}`);
    assert.ok(edge.below <= down + 1e-6, `slot ${edge.slot} stays above the bottom: ${edge.below}`);
  }
  const tightest = Math.max(...edges(long, gap, row, fitted.fit).map((e) => Math.max(e.above / up, e.below / down)));
  assert.ok(Math.abs(tightest - 1) < 1e-9, "shrunk exactly as far as the tightest edge needs, no further");
});

test("stackPlacement: a line far too tall is still fully inside the window", () => {
  const up = 900, down = 500;
  const tall = { 0: 8000 };
  const fitted = stackPlacement(tall, 20, 60, up, down);
  assert.ok(fitted.fit > 0.05, `still readable: ${fitted.fit}`);
  assert.ok((8000 * fitted.fit) / 2 <= down + 1e-6, "the current line's lower half stays on the screen");
  assert.ok((8000 * fitted.fit) / 2 <= up + 1e-6);
});

// AG26: the two slots waiting off the screen are invisible (SLOT_LOOK opacity 0), so a long line in
// one of them must not shrink the line being read: only the slots in sight are part of the fit.
test("stackPlacement: a long line out of sight leaves the line being read its size", () => {
  const up = 700, down = 600, gap = 20, row = 60;
  const inSight = { 0: 900, "-1": 300, 1: 300 };
  const waiting = { ...inSight, "-2": 4000, 2: 4000 };
  const plain = stackPlacement(inSight, gap, row, up, down);
  const withFar = stackPlacement(waiting, gap, row, up, down);
  assert.ok(plain.fit < 1, "the lines in sight already need a little shrinking");
  assert.equal(withFar.fit, plain.fit, "the one two lines ahead changes nothing");
  for (const slot of [-1, 0, 1]) assert.equal(withFar.y[slot], plain.y[slot], `slot ${slot} keeps its place`);
  // once that line is where the reader sees it, it counts (and the view eases the change, aura.js)
  const arriving = stackPlacement({ ...inSight, 1: 4000 }, gap, row, up, down);
  assert.ok(arriving.fit < plain.fit, `the line below, on screen, is part of the fit: ${arriving.fit}`);
});

test("approach: eases toward the target, snaps with no time constant", () => {
  assert.equal(approach(0, 10, 100, 0), 10);
  const a = approach(0, 10, 100, 100);
  assert.ok(a > 6 && a < 7);
  assert.equal(approach(5, 10, 0, 100), 5);
  assert.equal(approach(5, 10, -50, 100), 5);
});

test("wordStates: sung, now and soon", () => {
  const words = [{ start_ms: 0, end_ms: 100 }, { start_ms: 100, end_ms: 200 }, { start_ms: 200, end_ms: 300 }];
  assert.deepEqual(wordStates(words, 150), ["sung", "now", "soon"]);
  assert.deepEqual(wordStates(words, -1), ["soon", "soon", "soon"]);
  assert.deepEqual(wordStates(words, 300), ["sung", "sung", "sung"]);
});

// ---- the card ----------------------------------------------------------------------------

test("songFraction: 0..1, 0 without a duration", () => {
  assert.equal(songFraction(30000, 60000), 0.5);
  assert.equal(songFraction(90000, 60000), 1);
  assert.equal(songFraction(-5, 60000), 0);
  assert.equal(songFraction(1000, 0), 0);
  assert.equal(songFraction(1000, undefined), 0);
  assert.equal(songFraction(NaN, 1000), 0);
});

// ---- the page follows the views' shared rules ---------------------------------------------

test("aura.js: demo client, quick panel, frame cap, shared look settings", () => {
  const src = readFileSync(new URL("web/views/aura/aura.js", root), "utf8");
  assert.match(src, /import \{ createClient \} from "\.\.\/\.\.\/shared\/demo\.js";/);
  assert.match(src, /const ag = createClient\(\);/);
  assert.match(src, /mountQuickPanel\(ag,/);
  assert.match(src, /viewQuickOptions\("aura"\)/);
  assert.match(src, /frameGate\(\)/);
  assert.match(src, /quietCap\(/);
  for (const f of ["textScale", "lyricsFont", "lyricsAlign", "accentFor", "reduced_motion"]) assert.ok(src.includes(f), f);
});

test("aura.css: no hard-coded colours where a token exists", () => {
  const css = readFileSync(new URL("web/views/aura/aura.css", root), "utf8");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "hex colours come from tokens.css");
  assert.doesNotMatch(css, /rgba?\(/, "rgba colours come from tokens.css");
  assert.match(css, /var\(--lyrics-font,/);
  assert.match(css, /var\(--ts\)/);
});

test("aura: the sung word's glow fades by opacity, never by a text-shadow transition (GPU cost)", () => {
  const css = readFileSync(new URL("web/views/aura/aura.css", root), "utf8");
  const src = readFileSync(new URL("web/views/aura/aura.js", root), "utf8");
  // a transition of text-shadow repaints the blurred glow on every frame
  for (const [, body] of css.matchAll(/\{([^}]*)\}/g)) {
    const t = body.match(/transition:([^;]*)/)?.[1] ?? "";
    assert.doesNotMatch(t, /text-shadow|all/, `no text-shadow transition: ${t}`);
  }
  assert.match(css, /\.w > \.gl \{[^}]*opacity: 0;[^}]*transition: opacity[^}]*text-shadow:/);
  assert.match(css, /\.line\.cur \.w\.now > \.gl \{ opacity: 1; \}/);
  assert.match(css, /\.w > \.sh, \.w > \.gl \{[^}]*width: 0;[^}]*color: transparent/, "the copies take no room");
  // each word carries its two hidden copies (shadow, glow) before its own text
  assert.match(src, /for \(const cls of \["sh", "gl"\]\)/);
  assert.match(src, /setAttribute\("aria-hidden", "true"\)/, "screen readers read each word once");
});

test("posterNote: the shared wording, and an empty screen names itself (AG33, AG34)", async () => {
  const { posterNote } = await import("../web/views/aura/card.js");
  const { STATUS } = await import("../web/shared/lyricstatus.js");
  const track = { id: "a", duration_ms: 60000 };
  const lines = [{ start_ms: 0, text: "Paper boats at noon" }];
  assert.equal(posterNote(track, null, null), STATUS.loading);
  assert.equal(posterNote(track, { track_id: "b", status: "synced" }, lines), STATUS.loading, "lyrics of the last song");
  assert.equal(posterNote(track, { track_id: "a", status: "loading" }, null), STATUS.loading);
  assert.equal(posterNote(track, { track_id: "a", status: "instrumental" }, null), STATUS.instrumental);
  assert.ok(!/lyrics/i.test(posterNote(track, { track_id: "a", status: "instrumental" }, null)),
    "an instrumental is not missing lyrics");
  assert.equal(posterNote(track, { track_id: "a", status: "not_found" }, null), STATUS.unavailable);
  assert.equal(posterNote(track, { track_id: "a", status: "synced" }, [{ start_ms: 0, text: " " }]), STATUS.unavailable);
  assert.equal(posterNote(track, { track_id: "a", status: "synced" }, lines), "", "timed lyrics: no note");
  // Untimed lyrics are read as text, so there is nothing to explain either (AG34).
  assert.equal(posterNote(track, { track_id: "a", status: "plain", plain: "Paper boats at noon" }, null), "");
  // Nothing playing at all: the poster is the only thing on screen, so it says so (AG33).
  assert.equal(posterNote(null, null, null), STATUS.idle);
  assert.equal(posterNote(null, null, null, false), STATUS.waiting, "the app is not there");
});

test("a screen with no lyric shows the poster, and the poster without a song shows only its note", () => {
  const js = readFileSync(new URL("../web/views/aura/aura.js", import.meta.url), "utf8");
  // Untimed lyrics go through the same rows as timed ones.
  assert.match(js, /const lines = timedLines\(track, lyr, ag\.syncedLines\)/);
  assert.match(js, /drawStack\(track, lines, /);
  // The poster is up whenever there is no lyric to read, including with nothing playing.
  assert.match(js, /setPoster\(track, !reading, reading \? "" : posterNote/);
  assert.match(js, /posterTitle\.textContent = track \? track\.title \|\| "" : ""/,
    "no song: no title, just the note");
});

test("the poster has a line for the note", () => {
  const html = readFileSync(new URL("../web/views/aura/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="poster-note"'));
  const js = readFileSync(new URL("../web/views/aura/aura.js", import.meta.url), "utf8");
  assert.ok(js.includes("posterNote("));
});

// ---- Balanced: the loop fades the words (a CSS transition ignores the frame cap) -----------
test("wordLook: the same targets as aura.css", () => {
  assert.deepEqual(wordLook("soon", true), { w: WORD_DIM, g: 0 });
  assert.deepEqual(wordLook("", true), { w: WORD_DIM, g: 0 });
  assert.deepEqual(wordLook("now", true), { w: 1, g: 1 });
  assert.deepEqual(wordLook("sung", true), { w: 1, g: 0 });
  assert.deepEqual(wordLook("now", false), { w: 1, g: 0 }, "off the current line every word is full, unlit");
  const css = readFileSync(new URL("web/views/aura/aura.css", root), "utf8");
  assert.match(css, new RegExp(`\\.w \\{ opacity: ${WORD_DIM};`), "the dim word matches the stylesheet");
});

test("fadeToward: linear, lands exactly, never overshoots", () => {
  assert.equal(fadeToward(0, 1, 225, 450), 0.5);
  assert.equal(fadeToward(0.9, 1, 100, 450), 1);
  assert.equal(fadeToward(1, WORD_DIM, WORD_FADE_MS, WORD_FADE_MS), WORD_DIM);
  assert.equal(fadeToward(0.5, 0, 50, 0), 0, "no length: jump");
  assert.equal(fadeToward(0.5, 1, -10, 450), 0.5, "time never runs backwards");
  let o = 0; for (let i = 0; i < 14; i++) o = fadeToward(o, 1, 1000 / 30, WORD_FADE_MS);
  assert.equal(o, 1, "a 450 ms fade is done within 14 frames at 30 fps");
});

test("aura.css: at Balanced the words' fades are not CSS transitions", () => {
  const css = readFileSync(new URL("web/views/aura/aura.css", root), "utf8");
  assert.match(css, /html\.art-steps \.w, html\.art-steps \.w > \.gl \{ transition: none; \}/);
  const still = css.indexOf("html.still .w,"), steps = css.indexOf("html.art-steps .w,");
  assert.ok(still >= 0 && steps > still, "comes after the still/reduced rule of the same weight, so it wins");
});

test("aura.css: at Balanced a written word opacity is blended on a layer, under the letters", () => {
  const css = readFileSync(new URL("web/views/aura/aura.css", root), "utf8");
  // A write onto a span with no layer paints the word again, its blurred glow copy with it; the
  // layer Full's transitions make on demand is kept under the current line's words instead.
  assert.match(css, /html\.art-steps \.line\.cur \.w, html\.art-steps \.line\.cur \.w > \.gl \{ will-change: opacity; \}/);
  // A layer is stacked above the text it covers, so a layered glow would tint the sung word: the two
  // copies go back to the order they have without one (dark shadow, glow, letters).
  assert.match(css, /html\.art-steps \.line\.cur \.w > \.sh \{ position: relative; z-index: -2; \}/);
  assert.match(css, /html\.art-steps \.line\.cur \.w > \.gl \{ position: relative; z-index: -1; \}/);
  // the glow keeps its blurred shadows at every level: only the way it fades changes
  assert.match(css, /\.w > \.gl \{[^}]*text-shadow:\s*\n?\s*0 0 0\.12em[^}]*0 0 1em/);
});

test("fadeWords: a word is written only while its value changes, and never again once it lands", () => {
  const js = readFileSync(new URL("web/views/aura/aura.js", root), "utf8");
  // only the element whose value changed is touched (a settled word is left alone: no repaint)
  assert.match(js, /if \(ws !== w\.ws\) \{ w\.el\.style\.opacity = ws; w\.ws = ws; \}/);
  assert.match(js, /if \(gs !== w\.gs\) \{ w\.gl\.style\.opacity = gs; w\.gs = gs; \}/);
  assert.match(js, /if \(w\.done && w\.wo === look\.w && w\.go === look\.g\) continue;/,
    "a word that reached its target is skipped, not re-faded");
  // the loop's own maths (aura.js + stack.js): a fade lands on its target exactly, so the written
  // string stops changing, and at 30 fps a 450 ms fade is a handful of writes, not one a frame
  let o = 0, last = "", writes = 0;
  for (let i = 0; i < 40; i++) {
    o = fadeToward(o, 1, 1000 / 30, WORD_FADE_MS);
    const s = o.toFixed(3);
    if (s !== last) { writes++; last = s; }
  }
  assert.equal(o, 1, "landed exactly");
  assert.ok(writes > 5 && writes <= 15, `a 450 ms fade is ${writes} writes, not 40`);
  const settled = writes;
  for (let i = 0; i < 40; i++) {
    o = fadeToward(o, 1, 1000 / 30, WORD_FADE_MS);
    if (o.toFixed(3) !== last) writes++;
  }
  assert.equal(writes, settled, "a settled word is not written again, frame after frame");
});
