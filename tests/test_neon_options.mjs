// Run: node --test tests/test_neon_options.mjs
// Neon's own options and its song card (the pure parts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPTIONS, tubeColours, CLASSIC, strikeLevel, buzzLevel, BUZZ_PERIOD_MS } from "../web/views/neon/options.js";
import { cardShown, fitScale, MIN_FIT, START_SHOW_MS } from "../web/views/neon/songcard.js";
import { viewQuickOptions, currentValue, settingsPatch } from "../web/shared/quickpanel.js";

test("every option is a well-formed choice or switch the quick panel can show", () => {
  const keys = OPTIONS.map((o) => o.key);
  assert.equal(new Set(keys).size, keys.length, "keys are unique");
  for (const o of OPTIONS) {
    assert.match(o.key, /^neon_[a-z_]+$/);
    assert.ok(o.label && o.group, o.key);
    assert.ok(o.help && !/\.$/.test(o.help), `${o.key}: one line of help, no full stop`);
    if (o.kind === "toggle") {
      assert.equal(typeof o.default, "boolean");
      assert.deepEqual(settingsPatch(o, !o.default), { [o.key]: !o.default });
    } else {
      assert.equal(o.kind, "choice");
      assert.ok(o.values.some((v) => v.value === o.default), `${o.key}: default is a value`);
      for (const v of o.values) assert.deepEqual(settingsPatch(o, v.value), { [o.key]: v.value });
      assert.equal(currentValue(o, {}), o.default);
    }
  }
});

test("the quick panel: its size, Look (background and pinned options), its other groups, then all views", () => {
  const groups = viewQuickOptions("neon");
  assert.deepEqual(groups[0].options.map((o) => o.key), ["lyrics_text_scale"]);
  assert.deepEqual(groups[1].options.map((o) => o.key), ["neon_background", "neon_colours", "neon_glow", "neon_flicker", "lyrics_full_line"]);
  assert.deepEqual(groups.slice(2, -1).map((g) => g.title), ["Tubes and wall", "Song card"]);
  assert.equal(groups.at(-1).title, "All looks");
});

test("tube colours: the album's, the classic sign colours, or one colour", () => {
  const album = ["#ff9f1c", "#ffe0a3", "#d88a5c"];
  assert.deepEqual(tubeColours("album", album), album);
  assert.deepEqual(tubeColours("classic", album), CLASSIC);
  assert.deepEqual(tubeColours("mono", album), ["#ff9f1c", "#ff9f1c", "#ff9f1c"]);
  for (const c of CLASSIC) assert.match(c, /^#[0-9a-f]{6}$/);
});

test("strike: the flicker pattern, or a plain fade with flicker off", () => {
  assert.equal(strikeLevel(-1, "subtle"), 0);
  assert.equal(strikeLevel(30, "subtle"), 0.12, "the dip of the strike");
  assert.equal(strikeLevel(500, "subtle"), 1);
  assert.equal(strikeLevel(30, "lively"), 0.12);
  assert.equal(strikeLevel(60, "off"), 0.5);
  assert.equal(strikeLevel(120, "off"), 1);
  // with flicker off the level only ever rises
  let prev = 0;
  for (let e = 0; e <= 150; e += 5) { const v = strikeLevel(e, "off"); assert.ok(v >= prev); prev = v; }
});

test("lively buzz: rare, brief, deterministic, never brighter than lit", () => {
  let dips = 0, samples = 0;
  for (let seed = 0; seed < 20; seed++) {
    for (let ms = 0; ms < 60000; ms += 10) {
      const v = buzzLevel(ms, seed);
      assert.ok(v > 0 && v <= 1);
      assert.equal(v, buzzLevel(ms, seed), "same time, same word: same level");
      if (v < 1) dips++;
      samples++;
    }
  }
  const share = dips / samples;
  assert.ok(share > 0 && share < 0.03, `a word buzzes now and then (${(share * 100).toFixed(2)}% of the time)`);
  assert.equal(buzzLevel(-5, 1), 1);
  assert.ok(BUZZ_PERIOD_MS > 1000);
});

test("song card: shown always, at the start, or never; never over the centre sign", () => {
  assert.equal(cardShown("always", 60000, true, true), true);
  assert.equal(cardShown("start", 0, true, true), true);
  assert.equal(cardShown("start", START_SHOW_MS + 1, true, true), false);
  assert.equal(cardShown("off", 0, true, true), false);
  assert.equal(cardShown("always", 0, false, true), false);
  assert.equal(cardShown("always", 0, true, false), false);
});

test("song card fit: a title that fits keeps its size; a long one shrinks, but not too far", () => {
  assert.equal(fitScale(300, 500), 1);
  assert.equal(fitScale(1000, 500), 0.5 < MIN_FIT ? MIN_FIT : 0.5);
  assert.equal(fitScale(600, 500), 500 / 600);
  assert.equal(fitScale(0, 500), 1);
  assert.equal(fitScale(100000, 500), MIN_FIT);
});

test("styles: the card strikes on, rests with reduced motion, and the options have CSS", () => {
  const css = readFileSync(new URL("../web/views/neon/neon.css", import.meta.url), "utf8");
  assert.match(css, /shared\/tokens\.css/);
  assert.match(css, /@keyframes nc-strike/);
  assert.match(css, /html\.reduced \.nc\.on \.nc-lit/);
  for (const sel of ['data-glow="soft"', 'data-glow="intense"', 'data-outline="off"', 'data-wall="plain"', 'data-place="left"']) {
    assert.ok(css.includes(sel), sel);
  }
});

test("the card frame and the light on the wall are retired: always the tube and the wash", () => {
  assert.ok(!OPTIONS.some((o) => o.key === "neon_card_frame" || o.key === "neon_wash"));
  const js = readFileSync(new URL("../web/views/neon/neon.js", import.meta.url), "utf8");
  assert.ok(!js.includes("O.neon_card_frame") && !js.includes("O.neon_wash"), "read nowhere");
  assert.match(js, /frame: "tube"/);
});

// A fake document for mountSongCard: an element is 20px a character at 40px type (its own
// font-size when set, else 40px), so widths follow the text and the shrink.
function signDoc(width) {
  const make = (tag) => {
    const e = {
      tagName: tag, className: "", dataset: {}, style: {}, children: [], _text: "",
      classList: { toggle() {} },
      setAttribute() {},
      append(...c) { e.children.push(...c); },
      get textContent() { return e._text || e.children.map((c) => c.textContent || "").join(""); },
      set textContent(v) { e._text = v; e.children = []; },
      get offsetWidth() {
        const px = parseFloat(e.style.fontSize) || 40;
        const own = (n) => (n.className === "t" || n.className === "nc-artist nc-lit" ? [...n.textContent].length : 0);
        const kids = e.className.startsWith("w ") ? e.children.filter((c) => c.className === "t") : [e];
        return kids.reduce((s, c) => s + own(c), 0) * px / 2;
      },
    };
    return e;
  };
  const doc = { createElement: make };
  doc.defaultView = { innerWidth: width, getComputedStyle: (e) => ({ fontSize: e.style.fontSize || "40px" }) };
  return doc;
}

test("song card: a title too long even at its smallest size is cut with an ellipsis, never off screen", async () => {
  const { mountSongCard } = await import("../web/views/neon/songcard.js");
  const doc = signDoc(1080);
  const root = { append() {} };
  const card = mountSongCard(root, doc);
  const title = "An Extraordinarily Long Song Title That Keeps Going Well Past Any Reasonable Width (Live)";
  card.update({ id: "a", title, artist: "Someone" }, { shown: true, frame: "tube", place: "center" });
  const box = card.el.children.find((c) => c.className === "nc-box");
  const tube = box.children[0];
  assert.ok(tube.offsetWidth <= 1080 * 0.7, `title ${tube.offsetWidth}px fits the card`);
  const shown = tube.children.find((c) => c.className === "t").textContent;
  assert.ok(shown.endsWith("…") && title.startsWith(shown.slice(0, -1).trimEnd()), shown);
  for (const layer of tube.children[1].children) assert.equal(layer.textContent, shown, "every light layer matches the glass");
  // a short title is left whole
  card.update({ id: "b", title: "Night Drive", artist: "Someone" }, { shown: true, frame: "tube", place: "center" });
  const t2 = card.el.children.find((c) => c.className === "nc-box").children[0];
  assert.equal(t2.children.find((c) => c.className === "t").textContent, "Night Drive");
});

test("ellipsize keeps whole characters (emoji, accents) and adds one ellipsis", async () => {
  const { ellipsize } = await import("../web/views/neon/songcard.js");
  assert.equal(ellipsize("Paper Lanterns", 1), "Paper Lanterns");
  assert.equal(ellipsize("Paper Lanterns", 0.5), "Paper …".replace(" …", "…"));
  const e = ellipsize("👩‍❤️‍👨👩‍❤️‍👨👩‍❤️‍👨👩‍❤️‍👨", 0.5);
  assert.equal(e, "👩‍❤️‍👨…");
  assert.equal(ellipsize("abc", 0.01), "a…");
});
