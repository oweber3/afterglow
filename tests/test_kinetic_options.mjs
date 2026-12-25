// Run: node --test tests/test_kinetic_options.mjs
// Kinetic's own options and its song card (the pure parts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPTIONS, springFor, historyFade, POSITION_Y, entranceAt, wordColour } from "../web/views/kinetic/options.js";
import { cardShown, titleWords, START_SHOW_MS } from "../web/views/kinetic/songcard.js";
import { viewQuickOptions, currentValue, settingsPatch } from "../web/shared/quickpanel.js";

test("every option is a well-formed choice or switch the quick panel can show", () => {
  const keys = OPTIONS.map((o) => o.key);
  assert.equal(new Set(keys).size, keys.length, "keys are unique");
  for (const o of OPTIONS) {
    assert.match(o.key, /^kinetic_[a-z_]+$/);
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
  const groups = viewQuickOptions("kinetic");
  assert.deepEqual(groups[0].options.map((o) => o.key), ["lyrics_text_scale"]);
  assert.deepEqual(groups[1].options.map((o) => o.key), ["kinetic_background", "kinetic_entrance", "kinetic_colour", "kinetic_glow", "kinetic_karaoke"]);
  assert.deepEqual(groups.slice(2, -1).map((g) => g.title), ["Words", "Song card"]);
  assert.equal(groups.at(-1).title, "All looks");
  assert.equal(groups.flatMap((g) => g.options).filter((o) => o.key.startsWith("kinetic_") && o.key !== "kinetic_background").length, OPTIONS.length + 1);
});

test("speed scales the springs but keeps their bounce", () => {
  const n = springFor("normal", 300, 16);
  assert.deepEqual(n, { stiffness: 300, damping: 16 });
  for (const s of ["calm", "snappy"]) {
    const v = springFor(s, 300, 16);
    const ratio = (x) => x.damping / (2 * Math.sqrt(x.stiffness));
    assert.ok(Math.abs(ratio(v) - ratio(n)) < 1e-9, s);
  }
  assert.ok(springFor("calm", 300, 16).stiffness < 300 && springFor("snappy", 300, 16).stiffness > 300);
  assert.deepEqual(springFor("bogus", 300, 16), n);
});

test("earlier words fade out past the number kept", () => {
  assert.equal(historyFade(0, "0"), 1);
  assert.equal(historyFade(0.5, "0"), 0.5);
  assert.equal(historyFade(1, "0"), 0);
  assert.equal(historyFade(1, "1"), 1);
  assert.equal(historyFade(1.5, "1"), 0.5);
  assert.equal(historyFade(2.5, "3"), 1);
  assert.equal(historyFade(2, "bogus"), 1);
});

test("every entrance starts away and ends at rest", () => {
  for (const s of ["rise", "zoom", "slide"]) {
    const end = entranceAt(s, 1);
    assert.deepEqual([end.sc, end.x, end.y], [1, 0, 0], s);
    const start = entranceAt(s, 0);
    assert.ok(start.sc !== 1 || start.x !== 0 || start.y !== 0, s);
  }
  assert.ok(entranceAt("zoom", 0).sc > 1, "zoom comes in from larger");
  assert.ok(entranceAt("rise", 0).y > 0, "rise comes up from below");
  assert.ok(POSITION_Y.lower > POSITION_Y.middle);
});

test("word colours: accent, white, or the palette in turn", () => {
  const pal = ["#111111", "#222222", "#333333"];
  assert.equal(wordColour("accent", 4, "#abcdef", pal), "#abcdef");
  assert.equal(wordColour("white", 0, "#abcdef", pal), "#ffffff");
  assert.deepEqual([0, 1, 2, 3].map((i) => wordColour("palette", i, "#abcdef", pal)), ["#111111", "#222222", "#333333", "#111111"]);
  assert.equal(wordColour("palette", 2, "#abcdef", []), "#abcdef");
});

test("song card: shown always, at the start, or never; never over the centre title", () => {
  assert.equal(cardShown("always", 60000, true, true), true);
  assert.equal(cardShown("start", 1000, true, true), true);
  assert.equal(cardShown("start", START_SHOW_MS, true, true), false);
  assert.equal(cardShown("off", 0, true, true), false);
  assert.equal(cardShown("always", 0, false, true), false, "no timed lyrics: the centre card shows the song");
  assert.equal(cardShown("always", 0, true, false), false);
});

test("song card title: words keep their order; very long titles stop staggering", () => {
  assert.deepEqual(titleWords("  Paper   Lanterns "), [{ text: "Paper", i: 0 }, { text: "Lanterns", i: 1 }]);
  assert.deepEqual(titleWords(""), []);
  const long = titleWords(Array.from({ length: 20 }, (_, i) => "w" + i).join(" "));
  assert.equal(long.length, 20);
  assert.equal(Math.max(...long.map((w) => w.i)), 12);
});

test("the page keeps its centre title card and the view's styles use shared tokens", () => {
  const html = readFileSync(new URL("../web/views/kinetic/index.html", import.meta.url), "utf8");
  assert.match(html, /id="card"/);
  const css = readFileSync(new URL("../web/views/kinetic/kinetic.css", import.meta.url), "utf8");
  assert.match(css, /shared\/tokens\.css/);
  assert.match(css, /\.kc\.on/);
  assert.match(css, /html\.reduced \.kc-w[^{]*\{[^}]*animation: none/, "no word animation with reduced motion");
});
