// The Bubbles view's look options (web/views/bubbles/options.js): song card, bubble colour and
// bounce. Shape, tails, earlier lines, chat width, ripples and typing dots are retired.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPTIONS, readOptions, visibleCount, bounceScale, inkFor, tint, themeColors } from "../web/views/bubbles/options.js";

const params = (q) => new URLSearchParams(q);

test("every option is well formed, with a unique key and URL parameter", () => {
  const keys = new Set(), names = new Set();
  for (const o of OPTIONS) {
    assert.match(o.key, /^bubbles_[a-z_]+$/);
    assert.ok(!["bubbles_header", "bubbles_background", "bubbles_place_card", "bubbles_map_moments",
      "bubbles_clock_font", "bubbles_song_font"].includes(o.key), `${o.key} clashes with an existing setting`);
    assert.ok(!keys.has(o.key) && !names.has(o.param));
    keys.add(o.key); names.add(o.param);
    assert.ok(o.label && o.help && !o.help.endsWith("."));
    if (o.kind === "choice") {
      assert.ok(o.values.length >= 2);
      assert.ok(o.values.some((v) => v.value === o.default), `${o.key} default is one of its values`);
    } else {
      assert.equal(o.kind, "toggle");
      assert.equal(typeof o.default, "boolean");
    }
  }
  assert.equal(OPTIONS.length, 8);
});

test("defaults keep today's look", () => {
  assert.deepEqual(readOptions({}, params("")), {
    card: "row", album: false, theme: "classic", bounce: "normal",
    duet: true, backing: false, stamp: false, pause: false,
  });
  assert.deepEqual(readOptions(undefined, undefined), readOptions({}, params("")));
});

test("URL parameter, then the setting, then the default", () => {
  const s = { bubbles_theme: "album", bubbles_card_album: false, bubbles_card_style: "stack" };
  const o = readOptions(s, params("theme=green&album=1"));
  assert.equal(o.theme, "green");
  assert.equal(o.album, true);
  assert.equal(o.card, "stack");
  assert.equal(readOptions({ bubbles_theme: "neon" }, params("")).theme, "classic", "unknown setting ignored");
  assert.equal(readOptions(s, params("theme=neon")).theme, "album", "unknown URL value ignored");
  assert.equal(readOptions({ bubbles_card_album: "yes" }, params("")).album, false, "a toggle needs a real boolean");
  for (const [q, v] of [["album=0", false], ["album=off", false], ["album=false", false], ["album=on", true], ["album=maybe", false]]) {
    assert.equal(readOptions({}, params(q)).album, v, q);
  }
});

test("earlier lines: how many bubbles stay on screen (always \"Some\")", () => {
  assert.equal(visibleCount(false), 4);   // the numbers from before the option was retired
  assert.equal(visibleCount(true), 7);
});

test("the retired options are read nowhere: settings for them change nothing", () => {
  const js = readFileSync(new URL("../web/views/bubbles/bubbles.js", import.meta.url), "utf8");
  for (const word of ["opts.shape", "opts.tail", "opts.column", "opts.history", "opts.ripples", "opts.typing", "lyricsAlign"]) {
    assert.ok(!js.includes(word), `bubbles.js still reads ${word}`);
  }
  const retired = { bubbles_shape: "pill", bubbles_tail: "curl", bubbles_column: "wide", bubbles_history: "many",
    bubbles_ripples: false, bubbles_typing: false };
  assert.deepEqual(readOptions(retired, params("shape=square&typing=0")), readOptions({}, params("")));
});

test("bounce scales the motion, normal leaves it alone", () => {
  assert.equal(bounceScale("normal"), 1);
  assert.ok(bounceScale("calm") < 1 && bounceScale("calm") > 0);
  assert.ok(bounceScale("lively") > 1);
  assert.equal(bounceScale(undefined), 1);
});

test("text on a coloured bubble stays readable", () => {
  assert.equal(inkFor("#0a84ff"), "#ffffff");
  assert.equal(inkFor("#202040"), "#ffffff");
  assert.equal(inkFor("#ffe0a3"), "#111111");
  assert.equal(inkFor(["#ff9f1c", "#ffe0a3"]), "#111111");
  assert.equal(inkFor("nope"), "#ffffff");
  assert.equal(inkFor([]), "#ffffff");
});

test("the stylesheet has a rule for every non-default choice", () => {
  const css = readFileSync(new URL("../web/views/bubbles/bubbles.css", import.meta.url), "utf8");
  const attr = { card: "card" };
  for (const o of OPTIONS) {
    const a = attr[o.param];
    if (!a) continue;
    for (const v of o.values) {
      if (v.value === o.default) continue;
      assert.ok(css.includes(`[data-${a}="${v.value}"]`), `bubbles.css styles ${a}=${v.value}`);
    }
  }
  assert.ok(css.includes('[data-card-album="1"]'));
});

test("the page has the album line and no mis-encoded text", () => {
  const html = readFileSync(new URL("../web/views/bubbles/index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="album"') && html.includes('id="who"'));
  const js = readFileSync(new URL("../web/views/bubbles/bubbles.js", import.meta.url), "utf8");
  assert.ok(!/â€|Ã/.test(js), "no mojibake in bubbles.js");
});

test("the chat leaves room at the screen edge for a bubble's bounce", () => {
  const css = readFileSync(new URL("../web/views/bubbles/bubbles.css", import.meta.url), "utf8");
  const m = /@media \(orientation: portrait\) \{ :root \{ --k: 1.3; --col: ([\d.]+)vw; --bw: ([\d.]+)%/.exec(css);
  assert.ok(m, "portrait column rule found");
  // Portrait (1vmin = 1vw, --k 1.3), text 100%, the default bounce: a bubble at the edge of the
  // chat grows about its centre by up to (1 + 0.08)(1 + 0.018)(1 + 0.0075) (bubbles.js BUMP_*,
  // the sung emphasis).
  const halfGrow = ((1 + 0.08) * (1 + 0.018) * (1 + 0.0075) - 1) / 2;
  const [, col, bw] = m;
  const margin = (100 - Number(col)) / 2;
  assert.ok(margin >= (Number(col) * Number(bw) / 100) * halfGrow);
});

test("bubble colour themes: Blue stays classic #0a84ff even with album accent, and each theme keeps its own colours", () => {
  const css = readFileSync(new URL("../web/views/bubbles/bubbles.css", import.meta.url), "utf8");
  assert.match(css, /--blue:\s*#0a84ff/i);
  assert.match(css, /\.s1 \.bubble\s*\{[^}]*--bubble-fill:\s*var\(--me-bg,\s*var\(--blue\)\)/);

  const ac = { color: "#e03a6c", palette: ["#e03a6c", "#f4a261", "#ffd166"] };

  assert.deepEqual(themeColors("classic", ac), {
    bg: "", tail: "", ink: "", ring: "#d6ebff",
    duetBg: "", duetTail: "", duetInk: "", duetRing: "#d6ebff",
  });

  assert.deepEqual(themeColors("green", ac), {
    bg: "#2fae55", tail: "#2fae55", ink: "#ffffff", ring: "#d4f5dd",
    duetBg: "#2fae55", duetTail: "#2fae55", duetInk: "#ffffff", duetRing: "#d4f5dd",
  });

  assert.deepEqual(themeColors("mono", ac), {
    bg: "#4a4a4f", tail: "#4a4a4f", ink: "#ffffff", ring: "#e5e5ea",
    duetBg: "#4a4a4f", duetTail: "#4a4a4f", duetInk: "#ffffff", duetRing: "#e5e5ea",
  });

  assert.deepEqual(themeColors("album", ac), {
    bg: "#e03a6c", tail: "#e03a6c", ink: "#ffffff", ring: tint("#e03a6c", 0.7),
    duetBg: "#f4a261", duetTail: "#f4a261", duetInk: inkFor("#f4a261"), duetRing: tint("#f4a261", 0.7),
  });

  assert.deepEqual(themeColors("gradient", ac), {
    bg: "linear-gradient(160deg, #e03a6c, #f4a261)", tail: "#f4a261",
    ink: inkFor(["#e03a6c", "#f4a261"]), ring: tint("#e03a6c", 0.7),
    duetBg: "linear-gradient(160deg, #f4a261, #ffd166)", duetTail: "#ffd166",
    duetInk: inkFor(["#f4a261", "#ffd166"]), duetRing: tint("#f4a261", 0.7),
  });
});
