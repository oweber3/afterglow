import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import {
  END_HOLD_MS, ROLL_OVERSHOOT, SHORT_GAP_MS, fitScale, focusedLine, lineRoll, projectWord, rollSpring, stepRoll,
  wheelMetrics, wordAngle, wordPose, wordWindow,
} from "../web/views/lens/geometry.js";
import { accentWords, wordLook, wordStyle } from "../web/views/lens/typography.js";
import {
  DEFAULTS, HIGHLIGHTS, MIN_CONTRAST, SETTING_KEYS, contrastOnBlack, highlightFor, readOptions,
} from "../web/views/lens/options.js";

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} ≈ ${expected}`);
const lensFile = (name) => readFileSync(new URL(`../web/views/lens/${name}`, import.meta.url), "utf8");

// ---- the wheel -------------------------------------------------------------------------------

test("the center word is flat, full size, and fully visible", () => {
  assert.deepEqual(projectWord(0), { scale: 1, opacity: 1 });
});

test("the upcoming word stays larger and clearer than the outgoing word, and readable", () => {
  const next = projectWord(1);
  const previous = projectWord(-1);
  assert.ok(next.scale >= 0.50 && next.scale < 0.65);
  assert.ok(next.scale > previous.scale);
  assert.ok(next.opacity > previous.opacity);
  assert.ok(next.opacity >= 0.75, "the word to come is dim by colour, not hidden");
  assert.ok(previous.opacity >= 0.45, "the word just sung still reads as it rolls up");
});

test("off-center words shrink uniformly and fade to the hidden edge", () => {
  const nearCenter = projectWord(0.3);
  const nearEdge = projectWord(1.2);
  assert.ok(nearCenter.scale > nearEdge.scale && nearEdge.scale > 0);
  assert.ok(nearCenter.opacity > nearEdge.opacity && nearEdge.opacity > 0);
  assert.equal(projectWord(1.5).opacity, 0);
  assert.equal(projectWord(-1.5).opacity, 0);
  assert.equal(projectWord(2).opacity, 0);
});

test("a line starts alone and its upcoming word is revealed within the same line", () => {
  assert.deepEqual(wordWindow(0, 0, 8), [0, 0]);
  assert.deepEqual(wordWindow(0, 0, 8, true), [0, 1]);
  assert.deepEqual(wordWindow(1, 1, 8), [0, 2]);
  assert.deepEqual(wordWindow(7, 7, 8), [6, 7]);
  assert.deepEqual(wordWindow(0, 0, 1), [0, 0]);
});

test("words enter and leave the three-word window at the hidden edge", () => {
  assert.deepEqual(wordWindow(3.49, 4, 8), [2, 4]);
  assert.deepEqual(wordWindow(3.5, 4, 8), [3, 5]);
  near(wordAngle(0), 0);
  assert.ok(projectWord(1).opacity > 0);
});

test("the window stays inside the line while it rolls in or away", () => {
  assert.deepEqual(wordWindow(-0.6, 0, 5), [0, 0], "the first word coming up from below");
  assert.deepEqual(wordWindow(4.8, 4, 5), [4, 4], "the last word leaving at the top");
});

test("type size varies through the line and stays stable on repeat", () => {
  assert.deepEqual(wordStyle("out", 2, 0), wordStyle("out", 2, 0));
  const styles = Array.from({ length: 8 }, (_, index) => wordStyle("out", 2, index));
  assert.ok(new Set(styles.map(({ size }) => size)).size > 1);
});

test("a held word stays centered until the short roll into the next timestamp", () => {
  const words = [{ start_ms: 1000 }, { start_ms: 1900 }, { start_ms: 2400 }];
  assert.deepEqual(wordPose(words, 0, 1100), { center: 0, preview: 0 });
  assert.deepEqual(wordPose(words, 0, 1650), { center: 0, preview: 1 });
  near(wordPose(words, 0, 1810).center, 0.5);
  assert.deepEqual(wordPose(words, 1, 1900), { center: 1, preview: 1 });
  assert.deepEqual(wordPose(words, 1, 2210), { center: 1, preview: 1 });
  assert.equal(wordPose(words, 2, 2600).center, 2);
});

test("fast words shorten the roll and an isolated word has no preview", () => {
  const words = [{ start_ms: 1000 }, { start_ms: 1120 }];
  assert.equal(wordPose(words, 0, 1075).center, 0);
  assert.ok(wordPose(words, 0, 1095).center > 0);
  near(wordPose(words, 0, 1120).center, 1);
  assert.deepEqual(wordPose([{ start_ms: 1000 }], 0, 1200), { center: 0, preview: 0 });
});

test("the incoming and outgoing faces turn together at constant angular spacing", () => {
  const first = 5;
  const second = first + 1;
  const midpoint = first + 0.5;
  const outgoing = wordAngle(first) - wordAngle(midpoint);
  const incoming = wordAngle(second) - wordAngle(midpoint);
  near(outgoing, Math.PI / 8);
  near(incoming, -Math.PI / 8);
  near(wordAngle(second) - wordAngle(first), incoming - outgoing);
});

test("the wheel fits both screen shapes and makes room for larger text", () => {
  const landscape = wheelMetrics(2560, 1440, 1);
  const portrait = wheelMetrics(1080, 1920, 1);
  const large = wheelMetrics(2560, 1440, 1.5);
  assert.ok(landscape.radius > portrait.radius && large.radius > landscape.radius);
  assert.ok(large.heightLimit <= 1440 * 0.33);
  assert.ok(large.radius > large.heightLimit && portrait.radius > portrait.heightLimit);
  assert.equal(portrait.perspective, 1512);
});

test("a very long word shrinks to fit the screen instead of being cut off", () => {
  assert.equal(fitScale(400, 200, 300, 1000), 1, "a word that fits keeps its size");
  near(fitScale(3000, 200, 300, 1500), 0.5);
  near(fitScale(400, 600, 300, 1500), 0.5);
  assert.equal(fitScale(0, 0, 300, 1500), 1, "not measured yet");
});

// ---- which line is on the wheel ----------------------------------------------------------------

const LINES = [
  { start_ms: 1000, end_ms: 2600, timings: [{ start_ms: 1000 }, { start_ms: 1500 }] },
  { start_ms: 3000, end_ms: 5000, timings: [{ start_ms: 3000 }, { start_ms: 3900 }] },
  { start_ms: 5000 + SHORT_GAP_MS + 1000, end_ms: 12000, timings: [{ start_ms: 9500 }] },
  { start_ms: 12000, end_ms: 13000, timings: [] },
];

test("a short gap keeps the line on the wheel; a long one shows the card", () => {
  assert.equal(focusedLine(LINES, 500), -1, "before the first line");
  assert.equal(focusedLine(LINES, 1000), 0);
  assert.equal(focusedLine(LINES, 2800), 0, "a short gap: no title card flashing between lines");
  assert.equal(focusedLine(LINES, 3000), 1);
  assert.equal(focusedLine(LINES, 5500), -1, "a long instrumental break");
  assert.equal(focusedLine(LINES, 9500), 2);
  assert.equal(focusedLine(LINES, 12500), -1, "a line without words (a break marker)");
  const last = [{ start_ms: 0, end_ms: 1000, timings: [{ start_ms: 0 }] }];
  assert.equal(focusedLine(last, 1000 + END_HOLD_MS - 1), 0, "the last line stays a moment");
  assert.equal(focusedLine(last, 1000 + END_HOLD_MS), -1);
  assert.equal(focusedLine([], 0), -1);
  assert.equal(focusedLine(undefined, 0), -1);
});

test("the next line rolls in from below as the last one rolls up and away, never cut short", () => {
  assert.deepEqual(lineRoll(0), { outgoing: 0, incoming: -1, outgoingOpacity: 1 });
  assert.deepEqual(lineRoll(1), { outgoing: 1, incoming: 0, outgoingOpacity: 0 });
  const mid = lineRoll(0.5);
  near(mid.outgoing - mid.incoming, 1, "the two lines stay one face apart on the wheel");
  assert.deepEqual(lineRoll(2), lineRoll(1));
});

// ---- highlighting: only the word being sung lights up, and sung words stay lit -----------------

test("words still to come stay dim and unlit", () => {
  assert.equal(wordLook(3, 2, true), "next");
  assert.equal(wordLook(5, 2, true), "next");
  assert.equal(wordLook(0, 0, false), "next", "the line's first word waits unlit until it is sung");
});

test("only the word being sung lights up", () => {
  const looks = [0, 1, 2, 3].map((index) => wordLook(index, 1, true));
  assert.deepEqual(looks, ["sung", "now", "next", "next"]);
  assert.equal(looks.filter((look) => look === "now").length, 1);
});

test("sung words keep their lit look, also as the line rolls away", () => {
  assert.equal(wordLook(0, 3, true), "sung");
  assert.deepEqual([0, 1, 2].map((index) => wordLook(index, 2, true, true)), ["sung", "sung", "sung"]);
  assert.equal(wordLook(3, 2, true, true), "next", "a word never sung stays unlit");
});

test("lens.css: unsung words are dim and plain; the sung and singing ones share the highlight", () => {
  const css = lensFile("lens.css");
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, "no hard-coded hex colours");
  assert.doesNotMatch(css, /rgba?\(\s*\d/i, "no hard-coded rgb colours");
  const rule = (selector) => css.match(new RegExp(`\\n${selector.replace(/[.*]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.match(rule(".next .word-content"), /color: var\(--ag-white-60\)/);
  assert.doesNotMatch(rule(".next .word-content"), /--hl|background/, "the word to come is never highlighted");
  assert.match(rule(".now .word-content"), /color: var\(--hl\)/);
  assert.match(rule(".sung .word-content"), /color: var\(--hl\)/);
  // the colour box is only for the few random words (lens_accent_words), never for a look
  assert.doesNotMatch(css, /\.(next|now|sung)[^{]*\{[^}]*background/, "no highlight tile on the words below");
  assert.doesNotMatch(css, /word-[a-z]+ \{[^}]*transition/, "a word never fades between looks");
});

test("lens.css: a word scales on its own layer, so its glow is not painted again every frame", () => {
  const css = lensFile("lens.css");
  const rule = css.match(/\n\.word-content \{([^}]*)\}/)?.[1] ?? "";
  assert.match(rule, /scale: calc\(var\(--word-fit, 1\) \* var\(--word-scale, 1\)\)/);
  assert.match(rule, /will-change: transform;/);
  // the layer keeps the scale it was first drawn at: a new word's first frame is full size and unseen,
  // so it stays sharp as it grows into the centre
  const js = lensFile("lens.js");
  assert.match(js, /if \(row\.fresh === undefined\) \{[^}]*setProperty\("--word-scale", "1"\);[^}]*opacity = "0";[^}]*continue;/);
});

test("lens.css: a line without timing wraps inside the screen", () => {
  const css = lensFile("lens.css");
  assert.match(css, /\.phrase \.word-text \{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.phrase \{[^}]*max-width: 84vw/);
});

// ---- options -------------------------------------------------------------------------------------

test("options: defaults, then the settings, then a URL override", () => {
  assert.deepEqual(readOptions(undefined, ""), DEFAULTS);
  assert.deepEqual(readOptions({}, "?highlight=teal&songcard=maybe"), DEFAULTS, "unknown values are ignored");
  assert.deepEqual(readOptions({ lens_highlight: "white", lens_song_card: false }), { highlight: "white", songCard: false, text: "glow", accentWords: true });
  const overridden = readOptions({ lens_highlight: "white", lens_song_card: false }, "?songcard=1&highlight=FF9F1C");
  assert.deepEqual(overridden, { highlight: "#ff9f1c", songCard: true, text: "glow", accentWords: true });
  assert.equal(readOptions({ lens_highlight: "#22D3EE" }).highlight, "#22d3ee");
  assert.equal(readOptions({ lens_song_card: "no" }).songCard, true, "only a real false hides the card");
  assert.deepEqual(Object.values(SETTING_KEYS).sort(), ["lens_accent_words", "lens_highlight", "lens_song_card", "lens_text"]);
  assert.deepEqual(HIGHLIGHTS, ["accent", "white"]);
  assert.equal(readOptions({}).text, "glow", "glowing text is the default");
  assert.equal(readOptions({ lens_text: "plain" }).text, "plain");
  assert.equal(readOptions({}).accentWords, true, "random word highlights are on by default");
  assert.equal(readOptions({ lens_accent_words: false }).accentWords, false);
  assert.equal(readOptions({ lens_accent_words: false }, "?lens_accent_words=1").accentWords, true, "the URL wins");
  assert.equal(readOptions({}, "?lens_accent_words=0").accentWords, false);
  assert.equal(readOptions({ lens_accent_words: "off" }).accentWords, true, "only a real boolean counts");
  assert.equal(readOptions({}, "?lens_text=plain").text, "plain");
  assert.equal(readOptions({ lens_text: "plain" }, "?text=glow").text, "glow", "the URL wins");
  assert.equal(readOptions({ lens_text: "neon" }, "?text=bold").text, "glow", "unknown values are ignored");
});

test("the glass card's options are not Lens options any more", () => {
  const options = readOptions({ lens_tilt: "steep", lens_surface: "clear" });
  assert.deepEqual(Object.keys(options).sort(), ["accentWords", "highlight", "songCard", "text"]);
});

test("highlight colour: the song's colour when it reads well, else lifted toward white", () => {
  assert.equal(highlightFor("white", "#123456", []), "#fff");
  assert.equal(highlightFor("accent", "#ff9f1c", ["#ffe0a3"]), "#ff9f1c");
  assert.equal(highlightFor("accent", "#1a1040", ["#2b1a66", "#d9b8ff"]), "#d9b8ff");
  assert.equal(highlightFor("accent", "#1a1040", []), "color-mix(in srgb, #1a1040 45%, white)");
  assert.equal(highlightFor("accent", undefined, undefined), "#fff");
  assert.equal(highlightFor("#F4D35E", "#000000", []), "#f4d35e");
  assert.equal(highlightFor("#3b0a45", "#ffffff", []), "color-mix(in srgb, #3b0a45 45%, white)");
  assert.ok(contrastOnBlack("#ffffff") > 20 && contrastOnBlack("#000000") === 1);
  assert.ok(MIN_CONTRAST >= 4.5);
});

// ---- smooth rolling --------------------------------------------------------------------------------

test("the wheel's spring converges on its target and stays put", () => {
  const spring = rollSpring(0);
  let x = 0;
  for (let i = 0; i < 60; i++) x = stepRoll(spring, 1, 1000 / 60);
  assert.equal(x, 1);
  assert.equal(spring.v, 0);
  assert.equal(stepRoll(spring, 1, 16), 1);
});

test("the spring eases: no jump in one frame, and no overshoot past the limit", () => {
  const spring = rollSpring(0);
  const first = stepRoll(spring, 1, 1000 / 60);
  assert.ok(first > 0 && first < 0.2, `one frame moves only part of the way: ${first}`);
  let max = first;
  let previous = first;
  for (let i = 0; i < 120; i++) {
    const x = stepRoll(spring, 1, 1000 / 60);
    assert.ok(x >= previous - 1e-9, "a critically damped roll never turns back");
    previous = x;
    max = Math.max(max, x);
  }
  assert.ok(max <= 1 + ROLL_OVERSHOOT + 1e-9);
});

test("a target that keeps moving fast is followed smoothly, with no snaps or overshoot", () => {
  const spring = rollSpring(0);
  let last = 0;
  let biggestStep = 0;
  // a word every 150 ms for 3 s, rolled at 60 fps (the target steps one face at a time)
  for (let frame = 1; frame <= 180; frame++) {
    const target = Math.floor((frame * 1000 / 60) / 150);
    const x = stepRoll(spring, target, 1000 / 60);
    biggestStep = Math.max(biggestStep, Math.abs(x - last));
    assert.ok(x <= target + ROLL_OVERSHOOT + 1e-9, "never past the word being sung");
    last = x;
  }
  assert.ok(biggestStep < 0.35, `no frame jumps a whole word: ${biggestStep}`);
  assert.ok(last > 18, "and it keeps up with the song");
});

test("a long pause (a sleeping tab) lands on the target; bad steps change nothing", () => {
  const spring = rollSpring(2);
  spring.v = 5;
  assert.equal(stepRoll(spring, 9, 60_000), 9);
  assert.equal(spring.v, 0);
  const slow = rollSpring(0);
  const x = stepRoll(slow, 1, 900);
  assert.ok(Number.isFinite(x) && x >= 0.99 && x <= 1 + ROLL_OVERSHOOT, "a big but sane step is stable");
  const still = rollSpring(3);
  assert.equal(stepRoll(still, 4, 0), 3);
  assert.equal(stepRoll(still, 4, -50), 3);
  assert.equal(stepRoll(still, NaN, 16), 3);
});

test("the view drives the wheel from the spring and keeps reduced motion unsmoothed", () => {
  const js = lensFile("lens.js");
  assert.match(js, /stepRoll\(/);
  assert.match(js, /reduced \? aimed/);
});

// ---- the view's files ----------------------------------------------------------------------------

const WORDS = "we go go go now on and on run run run to the top of the hill and we do it all again and again hey hey hey we say yes yes yes".split(" ");

test("accent words: the same ones every time, for the same track, line and words", () => {
  const first = accentWords("track-1", 3, WORDS);
  assert.deepEqual(accentWords("track-1", 3, WORDS), first);
  assert.equal(first.length, WORDS.length);
  assert.notDeepEqual(accentWords("track-2", 3, WORDS), first, "another track picks other words");
  assert.notDeepEqual(accentWords("track-1", 4, WORDS), first, "another line picks other words");
});

test("accent words: never two in a row, never a one-letter word or bare punctuation", () => {
  const texts = ["I", "a", "--", "...", "!", "ok", "yes", "Ünï", "x", "—"];
  for (let line = 0; line < 400; line++) {
    const picked = accentWords("t", line, texts);
    picked.forEach((on, index) => {
      if (on) assert.ok(Array.from(texts[index].replace(/[^\p{L}\p{N}]/gu, "")).length >= 2, `${line}:${texts[index]}`);
      if (on && index > 0) assert.ok(!picked[index - 1], "no neighbours");
    });
    const all = accentWords("t", line, WORDS);
    all.forEach((on, index) => { if (on && index > 0) assert.ok(!all[index - 1]); });
  }
});

test("accent words: about one word in five", () => {
  let boxed = 0;
  let total = 0;
  for (let line = 0; line < 600; line++) {
    for (const on of accentWords("density", line, WORDS)) { total++; if (on) boxed++; }
  }
  const share = boxed / total;
  assert.ok(share > 0.15 && share < 0.25, `share ${share}`);
  assert.deepEqual(accentWords("t", 0, []), []);
});

test("accent words: a box behind the text in every mode, with no layout change", () => {
  const css = lensFile("lens.css");
  assert.match(css, /\.accented \.word-text \{[^}]*background: var\(--hl\);[^}]*color: var\(--ag-black\);/);
  assert.doesNotMatch(css, /\.text-plain \.accented/, "plain text keeps the box");
  assert.match(lensFile("lens.js"), /options\.accentWords/);
});

test("plain text: the root class turns off every glow, the colours stay", () => {
  const css = lensFile("lens.css");
  assert.match(css, /html\.text-plain \.word-content \{ text-shadow: none; \}/);
  assert.match(lensFile("lens.js"), /classList\.toggle\("text-plain", options\.text === "plain"\)/);
  assert.match(css, /\.sung \.word-content \{\s*color: var\(--hl\);/);
  assert.match(css, /\.now \.word-content \{[^}]*text-shadow:/, "glow mode really glows");
});

test("Lens is the wheel, builds its own song card and imports nothing from another view", () => {
  const others = readdirSync(new URL("../web/views/", import.meta.url)).filter((v) => v !== "lens");
  const otherView = new RegExp(`(^|[^.])\\.\\./(${others.join("|")})/|views/(${others.join("|")})/`);
  for (const name of readdirSync(new URL("../web/views/lens/", import.meta.url))) {
    if (!/\.(js|html|css)$/.test(name)) continue;
    assert.doesNotMatch(lensFile(name), otherView, name);
  }
  const html = lensFile("index.html");
  for (const id of ["layers", "song", "song-title", "song-artist", "cover-img", "current-text"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /shared\/tokens\.css/);
  const js = lensFile("lens.js");
  assert.match(js, /from "\.\/geometry\.js"/);
  assert.match(js, /const backLayer = mountBackdrop\(ag, "lens", \{ reduced: \(\) => reduced, stepped: true \}\);/,
    "the wheel draws in one loop; the backdrop's drift is posed in it (test_lens_frames.mjs)");
  assert.match(js, /el(?:ement)?\.dir = "auto"/, "right-to-left words and lines take their own direction");
  assert.ok(!readdirSync(new URL("../web/views/lens/", import.meta.url)).includes("layout.js"), "the glass card lives in Glass");
});
