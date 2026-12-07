import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import {
  LINES_AFTER, LINES_BEFORE, ROLL_LEAD_MS, anchorLine, driftKeyframes, driftPlan, driftPose,
  easeDrift, farCornerScale, lineOpacity, lineRole, lineScale, lineWindow, perspectiveFor,
  plainTimeline, restingPose, trackOffset, wordProgress, wordsLit,
} from "../web/views/glass/layout.js";
import {
  DEFAULTS, MIN_CONTRAST, ROTATION, SETTING_KEYS, SPEED, TILT, contrastOnBlack, highlightFor, readOptions,
} from "../web/views/glass/options.js";

const glassFile = (name) => readFileSync(new URL(`../web/views/glass/${name}`, import.meta.url), "utf8");

// Made-up lyrics, three lines of word timings.
const LINES = [
  { text: "glass birds hum", start_ms: 1000, end_ms: 2600, words: [{ start_ms: 1000 }, { start_ms: 1500 }, { start_ms: 2100 }] },
  { text: "under the tin moon", start_ms: 3000, end_ms: 5000, words: [{ start_ms: 3000 }, { start_ms: 3400 }, { start_ms: 3900 }, { start_ms: 4400 }] },
  { text: "we fold the map", start_ms: 6000, end_ms: 7800, words: [{ start_ms: 6000 }, { start_ms: 6500 }, { start_ms: 7000 }, { start_ms: 7300 }] },
];

// Every line's lit words at a position, as the view lights them.
function litAt(position) {
  const anchor = anchorLine(LINES, position);
  return LINES.map((line, index) => wordsLit(line, lineRole(index, anchor), position));
}

// ---- highlighting: only the line being sung ----------------------------------------------

test("only the line being sung lights up; the lines below it stay plain", () => {
  const lit = litAt(3500); // second word of the second line
  assert.deepEqual(lit[1], { lit: 2, active: 1 });
  assert.deepEqual(lit[2], { lit: 0, active: -1 }, "a waiting line is never lit");
});

test("a sung line keeps its lit look as it rolls up and away", () => {
  for (const position of [3500, 6200, 9000]) {
    const lit = litAt(position);
    assert.deepEqual(lit[0], { lit: 3, active: -1 }, `at ${position}`);
  }
  assert.deepEqual(litAt(9000)[2], { lit: 4, active: -1 }, "the last line stays lit after the song's words end");
});

test("a line sung right up to the next one keeps its box until its last word is over", () => {
  // The card starts rolling ROLL_LEAD_MS before the next line; the words still follow the clock.
  const tight = [
    { start_ms: 8000, end_ms: 10000, words: [{ start_ms: 8000 }, { start_ms: 9000 }, { start_ms: 9600 }] },
    { start_ms: 10100, end_ms: 12000, words: [{ start_ms: 10100 }, { start_ms: 11000 }] },
  ];
  const at = (position) => {
    const anchor = anchorLine(tight, position);
    return tight.map((line, index) => wordsLit(line, lineRole(index, anchor), position));
  };
  assert.equal(anchorLine(tight, 9800), 1, "the roll has begun");
  assert.deepEqual(at(9800), [{ lit: 3, active: 2 }, { lit: 0, active: -1 }]);
  assert.deepEqual(at(10050), [{ lit: 3, active: -1 }, { lit: 0, active: -1 }]);
  assert.deepEqual(at(10200), [{ lit: 3, active: -1 }, { lit: 1, active: 0 }]);
});

test("the box sits on one word at a time, never on a waiting line", () => {
  for (const position of [500, 1200, 2000, 3450, 4500, 6100, 7400]) {
    const boxes = litAt(position).filter(({ active }) => active >= 0);
    assert.ok(boxes.length <= 1, `at ${position}`);
  }
});

test("words light as they start and the box leaves when the line is over", () => {
  const words = LINES[1].words;
  assert.deepEqual(wordProgress(words, 2900, 5000), { lit: 0, active: -1 }, "before the line");
  assert.deepEqual(wordProgress(words, 3000, 5000), { lit: 1, active: 0 });
  assert.deepEqual(wordProgress(words, 3899, 5000), { lit: 2, active: 1 }, "the box stays between words");
  assert.deepEqual(wordProgress(words, 4999, 5000), { lit: 4, active: 3 });
  assert.deepEqual(wordProgress(words, 5000, 5000), { lit: 4, active: -1 }, "all lit, no box");
  assert.deepEqual(wordProgress([], 4000), { lit: 0, active: -1 });
});

test("plain lyrics light a whole line at its turn, never word by word", () => {
  const line = { start_ms: 6000, end_ms: 12000, words: [] };
  assert.deepEqual(wordsLit(line, "now", 5000, 5), { lit: 0, active: -1 });
  assert.deepEqual(wordsLit(line, "now", 6000, 5), { lit: 5, active: -1 });
  assert.deepEqual(wordsLit(line, "next", 9000, 5), { lit: 0, active: -1 });
  assert.deepEqual(wordsLit(line, "sung", 0, 5), { lit: 5, active: -1 });
});

// ---- which line is on the card, and where --------------------------------------------------

test("the card rolls to the next line a moment before it is sung", () => {
  assert.equal(anchorLine(LINES, 0), 0, "the first line waits on the card during the intro");
  assert.equal(anchorLine(LINES, 3000 - ROLL_LEAD_MS - 1), 0);
  assert.equal(anchorLine(LINES, 3000 - ROLL_LEAD_MS), 1);
  assert.equal(anchorLine(LINES, 5500), 1, "the gap keeps the line just sung");
  assert.equal(anchorLine(LINES, 60000), 2);
  assert.equal(anchorLine([], 1000), -1);
  assert.equal(lineRole(0, 1), "sung");
  assert.equal(lineRole(1, 1), "now");
  assert.equal(lineRole(2, 1), "next");
});

test("a few sung lines above and waiting lines below share the card", () => {
  assert.deepEqual(lineWindow(0, 40), [0, LINES_AFTER]);
  assert.deepEqual(lineWindow(10, 40), [10 - LINES_BEFORE, 10 + LINES_AFTER]);
  assert.deepEqual(lineWindow(39, 40), [39 - LINES_BEFORE, 39]);
  assert.deepEqual(lineWindow(-1, 40), [0, -1]);
});

test("the current line is clearest; sung lines fade slower than waiting ones", () => {
  assert.equal(lineOpacity(0), 1);
  assert.equal(lineScale(0), 1);
  assert.ok(lineScale(1) < 1 && lineScale(-1) < 1);
  for (let distance = 1; distance <= LINES_BEFORE; distance++) {
    assert.ok(lineOpacity(-distance) > 0 && lineOpacity(-distance) < lineOpacity(-distance + 1));
    assert.ok(lineOpacity(distance) < lineOpacity(distance - 1));
  }
  assert.ok(lineOpacity(-1) >= 0.7, "the line just sung still reads clearly");
  for (let distance = 1; distance <= LINES_AFTER; distance++) assert.ok(lineOpacity(distance) > 0);
  assert.equal(lineOpacity(-(LINES_BEFORE + 1)), 0, "a line leaving the card is gone before it is removed");
  assert.equal(lineOpacity(LINES_AFTER + 1), 0);
});

test("the current line sits a third of the way down the lyrics", () => {
  assert.equal(trackOffset(0, 100, 1000), 310);
  assert.equal(trackOffset(600, 100, 1000), -290);
});

test("plain lyrics share the song evenly, a line at most six seconds", () => {
  const { interval, lines } = plainTimeline(["a", "b", "c", "d"], 12000);
  assert.equal(interval, 3000);
  assert.deepEqual(lines[2], { text: "c", start_ms: 6000, end_ms: 9000 });
  assert.equal(plainTimeline(["a", "b"], 600000).interval, 6000);
  assert.equal(plainTimeline(["a"], undefined).interval, 6000);
  assert.deepEqual(plainTimeline([], 1000).lines, []);
});

// ---- the drift -----------------------------------------------------------------------------

test("the card sways, leans and turns by the chosen amounts", () => {
  const plan = driftPlan(DEFAULTS);
  assert.equal(plan.moving, true);
  assert.equal(plan.sway, ROTATION.gentle);
  assert.equal(plan.swayMs, SPEED.slow);
  assert.equal(plan.tilt, TILT.slight);
  assert.ok(plan.nod > 0 && plan.nod < plan.sway && plan.turn < plan.nod);
  assert.notEqual(plan.nodMs, plan.swayMs, "the two motions never line up into an obvious loop");
  const frames = driftKeyframes(plan);
  assert.deepEqual(frames.sway, [{ transform: "rotateY(-7deg)" }, { transform: "rotateY(7deg)" }]);
  assert.match(frames.lean[0].transform, /^rotateX\([\d.]+deg\) rotateZ\(-[\d.]+deg\)$/);
  assert.ok(SPEED.fast < SPEED.medium && SPEED.medium < SPEED.slow);
});

test("reduced motion and rotation off keep the card still, at its resting angle", () => {
  assert.equal(driftPlan(DEFAULTS, { reduced: true }).moving, false);
  assert.equal(driftPlan({ ...DEFAULTS, rotation: "off" }).moving, false);
  const pose = restingPose(driftPlan({ ...DEFAULTS, tilt: "medium" }, { reduced: true }));
  assert.match(pose.lean, /^rotateX\(12deg\)/);
  assert.deepEqual(restingPose(driftPlan({ ...DEFAULTS, rotation: "off", tilt: "flat" })),
    { sway: "rotateY(0deg)", lean: "rotateX(0deg) rotateZ(0deg)" });
});

test("the drift's pose: the same two swings the animations run, at the easing they run with", () => {
  const plan = driftPlan(DEFAULTS);
  const half = plan.swayMs / 2, nodHalf = plan.nodMs / 2;
  // The animations start partway through a swing; at the end of the first swing they are at "to".
  assert.equal(driftPose(plan, half * 0.22).sway, `rotateY(${plan.sway}deg)`);
  assert.equal(driftPose(plan, -half * 0.78).sway, `rotateY(${-plan.sway}deg)`);
  assert.equal(driftPose(plan, nodHalf * 0.7).lean,
    `rotateX(${+(plan.tilt + plan.nod).toFixed(3)}deg) rotateZ(${+plan.turn.toFixed(3)}deg)`);
  // Alternate: a whole cycle later it is back where it started.
  assert.equal(driftPose(plan, plan.swayMs).sway, driftPose(plan, 0).sway);
  assert.equal(driftPose(plan, plan.swayMs * 3).sway, driftPose(plan, 0).sway);
  // A pair either side of a swing's end mirror each other (the pendulum's symmetry).
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const at = (ms) => parseFloat(driftPose(plan, ms).sway.slice(8));
  const end = half * 0.22;                        // where the first swing reaches its far side
  assert.ok(near(at(end - 1000), at(end + 1000)), "mirrored around the end of the swing");
  assert.ok(near(at(end - 3000), at(end + 3000)), "mirrored around the end of the swing, further out");
  assert.ok(at(end - 3000) < at(end - 1000), "and still climbing towards it");
});

test("the drift's pose: smooth at 30 frames a second, and never past its amounts", () => {
  const plan = driftPlan({ rotation: "strong", speed: "fast", tilt: "steep" });
  let last = driftPose(plan, 0), biggest = 0, biggestLean = 0;
  for (let ms = 1000 / 30; ms < 120000; ms += 1000 / 30) {
    const pose = driftPose(plan, ms);
    const sway = parseFloat(pose.sway.slice(8)), lean = parseFloat(pose.lean.slice(8));
    const prevSway = parseFloat(last.sway.slice(8));
    biggest = Math.max(biggest, Math.abs(sway - prevSway));
    biggestLean = Math.max(biggestLean, Math.abs(lean - plan.tilt));
    assert.ok(Math.abs(sway) <= plan.sway + 1e-9, `sway ${sway} past ${plan.sway}`);
    last = pose;
  }
  // half a degree per step at most: the card is turned so slowly that 30 steps a second look even
  assert.ok(biggest < 0.5, `biggest sway step ${biggest} deg`);
  assert.ok(biggestLean <= plan.nod + 1e-9);
});

test("the drift's easing is the animations' curve: symmetric, slow at both ends", () => {
  assert.equal(easeDrift(0), 0);
  assert.equal(easeDrift(1), 1);
  assert.equal(easeDrift(-1), 0);
  assert.equal(easeDrift(2), 1);
  assert.ok(Math.abs(easeDrift(0.5) - 0.5) < 1e-9);
  for (const x of [0.1, 0.25, 0.4]) {
    assert.ok(Math.abs(easeDrift(x) + easeDrift(1 - x) - 1) < 1e-6, `symmetric at ${x}`);
    assert.ok(easeDrift(x) < x, `slower than the clock at ${x}`);
  }
  // monotonic
  let prev = 0;
  for (let x = 0; x <= 1; x += 0.02) { const v = easeDrift(x); assert.ok(v >= prev - 1e-9); prev = v; }
});

test("a still card has one pose, however it is drawn", () => {
  const still = driftPlan(DEFAULTS, { reduced: true });
  assert.deepEqual(driftPose(still, 0), restingPose(still));
  assert.deepEqual(driftPose(still, 30000), restingPose(still));
  assert.deepEqual(driftPose(undefined, 0), { sway: "rotateY(0deg)", lean: "rotateX(0deg) rotateZ(0deg)" });
});

test("readability: even the strongest settings keep the far corner at 85% of full size", () => {
  const strongest = driftPlan({ rotation: "strong", speed: "fast", tilt: "steep" });
  for (const [width, height] of [[1997, 1181], [950, 1613], [998, 590], [1440, 1150]]) {
    const scale = farCornerScale(strongest, width, height, perspectiveFor(width, height));
    assert.ok(scale >= 0.85, `${width}x${height}: ${scale}`);
  }
  assert.equal(farCornerScale(driftPlan({ rotation: "off", tilt: "flat" }), 1000, 800, 2400), 1);
});

// ---- options -------------------------------------------------------------------------------

test("options: defaults, then the settings, then a URL override", () => {
  assert.deepEqual(readOptions(undefined, ""), DEFAULTS);
  assert.deepEqual(readOptions({}, "?rotation=wild&tilt=&surface=paper"), DEFAULTS, "unknown values are ignored");
  const fromSettings = readOptions({
    glass_rotation: "strong", glass_speed: "fast", glass_tilt: "steep", glass_highlight: "white",
    glass_surface: "clear", glass_song_card: false,
  });
  assert.deepEqual(fromSettings, { rotation: "strong", speed: "fast", tilt: "steep", highlight: "white", surface: "clear", songCard: false });
  const overridden = readOptions({ glass_rotation: "strong", glass_song_card: false }, "?rotation=off&songcard=1&highlight=FF9F1C");
  assert.equal(overridden.rotation, "off");
  assert.equal(overridden.songCard, true);
  assert.equal(overridden.highlight, "#ff9f1c");
  assert.equal(readOptions({ glass_highlight: "#22D3EE" }).highlight, "#22d3ee");
  assert.equal(readOptions({ glass_highlight: "teal" }).highlight, "accent");
  assert.equal(readOptions({ glass_song_card: "no" }).songCard, true, "only a real false hides the card");
  assert.deepEqual(Object.values(SETTING_KEYS).sort(),
    ["glass_highlight", "glass_rotation", "glass_song_card", "glass_speed", "glass_surface", "glass_tilt"]);
});

test("highlight colour: the song's colour when it reads well, else lifted toward white", () => {
  assert.equal(highlightFor("white", "#123456", []), "#fff");
  assert.equal(highlightFor("accent", "#ff9f1c", ["#ffe0a3"]), "#ff9f1c");
  assert.equal(highlightFor("accent", "#1a1040", ["#2b1a66", "#d9b8ff"]), "#d9b8ff", "a palette colour that reads well");
  assert.equal(highlightFor("accent", "#1a1040", []), "color-mix(in srgb, #1a1040 45%, white)");
  assert.equal(highlightFor("accent", undefined, undefined), "#fff");
  assert.equal(highlightFor("#F4D35E", "#000000", []), "#f4d35e", "a fixed bright colour is used as it is");
  assert.equal(highlightFor("#3b0a45", "#ffffff", []), "color-mix(in srgb, #3b0a45 45%, white)", "a fixed dark colour is lifted");
  assert.ok(contrastOnBlack("#ffffff") > 20 && contrastOnBlack("#000000") === 1);
  assert.ok(MIN_CONTRAST >= 4.5);
});

// ---- the view's files --------------------------------------------------------------------------

test("Glass builds its own song card and imports nothing from another view", () => {
  const others = readdirSync(new URL("../web/views/", import.meta.url)).filter((v) => v !== "glass");
  const otherView = new RegExp(`(^|[^.])\.\./(${others.join("|")})/|views/(${others.join("|")})/`);
  for (const name of readdirSync(new URL("../web/views/glass/", import.meta.url))) {
    if (!/\.(js|html|css)$/.test(name)) continue;
    assert.doesNotMatch(glassFile(name), otherView, name);
  }
  assert.ok(otherView.test('import x from "../bubbles/placecard.js"'));
  const html = glassFile("index.html");
  for (const id of ["song", "song-title", "song-artist", "cover-img", "lyrics", "track", "status", "current-text"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /shared\/tokens\.css/, "the shared tokens are loaded");
});

test("glass.css takes its colours from the shared tokens", () => {
  const css = glassFile("glass.css");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "no hard-coded hex colours");
  assert.doesNotMatch(css, /rgba?\(\s*\d/i, "no hard-coded rgb colours");
  assert.match(css, /\.line\.next \.w \{ color: var\(--ag-white-30\); \}/, "waiting lines are never lit, and dim");
  assert.doesNotMatch(css, /\.w[^{]*\{[^}]*transition/, "a word never fades between looks");
  assert.match(css, /\.w::before \{[^}]*z-index: -1;/, "the tile is behind the letters");
});

test("the drift runs on the compositor; under Balanced the frame cap steps it", () => {
  const js = glassFile("glass.js");
  assert.match(js, /sway\.animate\(/);
  assert.match(js, /lean\.animate\(/);
  // Quality: Balanced caps the frame rate, and an animation runs at the screen's rate whatever the
  // cap says: the loop steps the same motion itself then, at the cap, with layout.js driftPose.
  assert.match(js, /const stepped = quality === "balanced" && plan\.moving/);
  assert.match(js, /if \(plan\.moving && !stepped\) \{/);
  assert.match(js, /const pose = driftPose\(drift\.plan, drift\.ms\)/);
  assert.match(js, /stepDrift\(now, /);
  const loop = js.slice(js.indexOf("startLoop("));
  assert.doesNotMatch(loop, /rotate[XYZ]\(/, "no rotation is written each frame");
});

test("glass.css: a word longer than the card breaks inside itself instead of running off the card", () => {
  const css = readFileSync(new URL("../web/views/glass/glass.css", import.meta.url), "utf8");
  const rule = css.match(/\n\.w \{([^}]*)\}/);
  assert.ok(rule, ".w rule");
  assert.match(rule[1], /max-width:\s*100%/, "a word is never wider than its line");
  assert.match(rule[1], /overflow-wrap:\s*anywhere/, "and may break anywhere when it must");
});
