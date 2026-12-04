// The Bubbles view's look options (web/views/bubbles/options.js): song card, bubble colour,
// shape, tails, earlier lines, chat width, bounce, ripples and typing dots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPTIONS, readOptions, visibleCount, bounceScale, inkFor } from "../web/views/bubbles/options.js";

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
  assert.ok(OPTIONS.length >= 8);
});

test("defaults keep today's look", () => {
  assert.deepEqual(readOptions({}, params("")), {
    card: "row", album: false, theme: "classic", shape: "round", tail: "corner",
    history: "normal", column: "normal", bounce: "normal", ripples: true, typing: true,
  });
  assert.deepEqual(readOptions(undefined, undefined), readOptions({}, params("")));
});

test("URL parameter, then the setting, then the default", () => {
  const s = { bubbles_theme: "album", bubbles_ripples: false, bubbles_card_style: "stack" };
  const o = readOptions(s, params("theme=green&ripples=1"));
  assert.equal(o.theme, "green");
  assert.equal(o.ripples, true);
  assert.equal(o.card, "stack");
  assert.equal(readOptions({ bubbles_theme: "neon" }, params("")).theme, "classic", "unknown setting ignored");
  assert.equal(readOptions(s, params("theme=neon")).theme, "album", "unknown URL value ignored");
  assert.equal(readOptions({ bubbles_typing: "no" }, params("")).typing, true, "a toggle needs a real boolean");
  for (const [q, v] of [["typing=0", false], ["typing=off", false], ["typing=false", false], ["typing=on", true], ["typing=maybe", true]]) {
    assert.equal(readOptions({}, params(q)).typing, v, q);
  }
});

test("earlier lines: how many bubbles stay on screen", () => {
  assert.equal(visibleCount("normal", false), 4);   // today's numbers
  assert.equal(visibleCount("normal", true), 7);
  assert.ok(visibleCount("few", false) < visibleCount("normal", false));
  assert.ok(visibleCount("many", true) > visibleCount("normal", true));
  assert.equal(visibleCount("bogus", true), 7);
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
  const attr = { card: "card", shape: "shape", tail: "tail", column: "column" };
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

test("every chat width leaves room at the screen edge for a bubble's bounce and its tail", () => {
  const css = readFileSync(new URL("../web/views/bubbles/bubbles.css", import.meta.url), "utf8");
  const widths = css.slice(css.indexOf("/* chat width (bubbles_column) */"), css.indexOf("/* chat area */"));
  const block = widths.slice(widths.indexOf("@media (orientation: portrait)"));
  const rules = [...block.matchAll(/data-column="(\w+)"\]\s*\{\s*--col:\s*([\d.]+)vw;\s*--bw:\s*([\d.]+)%/g)];
  assert.equal(rules.length, 2, "portrait narrow and wide rules found");
  // Portrait (1vmin = 1vw, --k 1.3), text 100%, the default bounce: a bubble at the edge of the
  // chat grows about its centre by up to (1 + 0.08)(1 + 0.018)(1 + 0.0075) (bubbles.js BUMP_*,
  // the sung emphasis), and a curl tail reaches 1.6vmin x --k beyond it.
  const halfGrow = ((1 + 0.08) * (1 + 0.018) * (1 + 0.0075) - 1) / 2;
  const tail = 1.6 * 1.3;
  for (const [, name, col, bw] of rules) {
    const margin = (100 - Number(col)) / 2;
    const need = (Number(col) * Number(bw) / 100) * halfGrow + tail;
    assert.ok(margin >= need, `${name}: ${margin}vw margin < ${need.toFixed(2)}vw needed`);
  }
});
