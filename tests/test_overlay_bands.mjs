// The glow page's structure: only the border is ever painted, so the page is
// built as four edge bands and every layer is boxed to the band it draws in.
// This keeps the GPU cost of one glow page to the border: a full-screen layer of
// transparent pixels still costs its whole area every frame. The geometry itself
// is tested in electron/overlay/test/bands.test.mjs; these tests read the three
// files to make sure the page keeps that shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(HERE, "..", "web", "shared", "overlay");
const html = readFileSync(path.join(RENDERER, "index.html"), "utf8");
const css = readFileSync(path.join(RENDERER, "overlay.css"), "utf8");
const js = readFileSync(path.join(RENDERER, "overlay.mjs"), "utf8");
const glowJs = readFileSync(path.join(RENDERER, "glow.mjs"), "utf8");

const rules = css.replace(/\/\*[\s\S]*?\*\//g, ""); // comments out of the way

test("the wallpaper iframe uses the glow page's default color scheme for a transparent canvas", () => {
  const bubbles = readFileSync(path.join(HERE, "..", "web", "views", "bubbles", "bubbles.css"), "utf8");
  assert.match(bubbles, /\.wallpaper-glow\s*\{[^}]*color-scheme:\s*normal\s*;/);
  assert.doesNotMatch(rules, /color-scheme\s*:/);
  assert.match(rules, /html, body\s*\{[^}]*background:\s*transparent\s*;/);
});

test("the page is four edge bands, each with both palette layers and its drift canvas", () => {
  const lines = html.split("\n").filter((l) => l.includes('class="edge '));
  assert.equal(lines.length, 4, "four bands");
  const bands = lines.map((line) => [line.match(/class="edge ([trbl])"/)[1], line]);
  assert.deepEqual(bands.map(([side]) => side), ["t", "r", "b", "l"]);
  for (const [side, body] of bands) {
    assert.match(body, /<div class="pal" data-slot="0">/, `band ${side}: palette slot 0`);
    assert.match(body, /<div class="pal" data-slot="1">/, `band ${side}: palette slot 1`);
    assert.match(body, new RegExp(`<canvas class="de ${side}">`), `band ${side}: its drift canvas`);
  }
  assert.doesNotMatch(html, /class="slot"/, "no full-screen palette slots");
  assert.doesNotMatch(html, /id="drift"/, "no full-screen drift container");
});

test("the whole glow is the only group over everything; the bands are plain boxes", () => {
  // #glow: one opacity over everything (the fade), which is what makes the
  // layers' overlap add up correctly. Only when it is below 1 is it a group.
  assert.match(rules, /#glow \{[^}]*opacity: 0;/);
  assert.match(rules, /#glow \{[^}]*will-change: opacity;/);
  // The bands hold layers but paint nothing themselves, so they are no groups:
  // an opacity per band would fade overlapping corner content twice.
  const edgeRule = rules.match(/\n\.edge \{[^}]*\}/);
  assert.ok(edgeRule, ".edge rule");
  assert.doesNotMatch(edgeRule[0], /opacity/, "the band has no opacity of its own");
  assert.doesNotMatch(edgeRule[0], /will-change/, "the band is not promoted");
  assert.match(edgeRule[0], /isolation: isolate/, "the band isolates the palette cross-fade");
});

test("only layers that change are promoted, and the cross-fade is the only blend", () => {
  const willChange = [...rules.matchAll(/([^{}]+)\{[^}]*will-change: opacity;[^}]*\}/g)].map((m) => m[1].trim());
  assert.deepEqual(willChange.sort(), ["#glow", "#glow.xfade .pal", ".grp"], "promoted: the fade, the layers, the cross-fade");
  const blends = [...rules.matchAll(/([^{}]+)\{[^}]*mix-blend-mode: plus-lighter[^}]*\}/g)].map((m) => m[1].trim());
  assert.deepEqual(blends, ["#glow.xfade .pal"], "plus-lighter only while both palettes are on screen");
  assert.match(js, /classList\.toggle\("xfade"/, "the page turns the cross-fade on itself");
});

test("every layer's box is only as big as the band it lights up", () => {
  // Group boxes: as deep as the layer's own depth (--w), as long as the band.
  for (const [side, box] of [
    ["t", "left: 0; top: 0;    width: 100vw; height: var\\(--w\\)"],
    ["b", "left: 0; bottom: 0; width: 100vw; height: var\\(--w\\)"],
    ["l", "left: 0; top: 0;    width: var\\(--w\\); height: 100vh"],
    ["r", "right: 0; top: 0;   width: var\\(--w\\); height: 100vh"],
  ]) {
    assert.match(rules, new RegExp(`\\.edge\\.${side} \\.grp \\{ ${box}; \\}`), `band ${side}'s layer boxes`);
  }
  assert.doesNotMatch(rules, /\.grp \{[^}]*inset: 0/, "no layer is the whole screen");
  // The band depth comes from the model's deepest layer, set on :root.
  assert.match(rules, /--hd: 0px;/, "the band depth variable");
  assert.match(js, /root\.style\.setProperty\("--hd"/, "and is set from the deepest layer");
  assert.match(js, /bandBoxes\(/, "the bands come from the tested layout");
  assert.match(glowJs, /export function bandBoxes\(/, "bandBoxes is the pure layout");
});

test("the script builds into the bands, and never looks for the old full-screen layers", () => {
  assert.match(js, /querySelector\(`\.edge\.\$\{k\}`\)/, "bands are looked up by side");
  assert.match(js, /\.pal\[data-slot="\$\{i\}"\]/, "palette layers are looked up per band");
  assert.match(js, /BANDS, SOFT_PIECES, CORNER_BAND, bandBoxes/, "the layout tables come from glow.mjs");
  assert.doesNotMatch(js, /querySelector(All)?\("\.slot/, "no full-screen slots");
  assert.doesNotMatch(js, /getElementById\("drift"\)/, "no full-screen drift container");
  // The corner canvases, the comet strips and the drift strips all live in a band.
  assert.match(js, /document\.querySelector\(`\.de\.\$\{k\}`\)/, "drift canvases come from the bands");
  assert.match(js, /built\[si\]\.bands\[e\]\.sprites/, "comet sprites are per band");
  assert.match(js, /built\[si\]\.bands\[band\]\.corners/, "corner canvases are per band");
});

test("nothing is drawn twice: each piece sits in exactly one band", () => {
  // glow.mjs owns the tables overlay.mjs builds from; the geometry test checks
  // that every piece fits inside its band.
  assert.match(glowJs, /export const SOFT_PIECES = Object\.freeze\(\{/);
  assert.match(glowJs, /export const CORNER_BAND = Object\.freeze\(\{/);
  assert.match(glowJs, /export const BANDS = Object\.freeze\(\["t", "r", "b", "l"\]\)/);
});
