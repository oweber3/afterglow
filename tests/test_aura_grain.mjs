import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { grainMask } from "../web/views/aura/card.js";

const css = readFileSync(new URL("../web/views/aura/aura.css", import.meta.url), "utf8");
const svgOf = (m) => decodeURIComponent(m.slice(m.indexOf("data:image/svg+xml,") + 19, m.lastIndexOf('")')));

test("no cut-out while the card is hidden or has no size", () => {
  assert.equal(grainMask(null, 1), "");
  assert.equal(grainMask({ left: 10, top: 10, width: 0, height: 40 }, 1), "");
  assert.equal(grainMask({ left: 10, top: 10, width: 300, height: 60 }, 0), "");
});

test("the cut-out is the card's pill, at the card's opacity", () => {
  const m = grainMask({ left: 570.123, top: 37.8, width: 300, height: 60 }, 0.5);
  assert.match(m, /^linear-gradient\(#000 0 0\), url\("data:image\/svg\+xml,/);
  const svg = svgOf(m);
  assert.match(svg, /x='570.12' y='37.8'/);
  assert.match(svg, /width='300' height='60' rx='30'/);   // a full pill: half the height
  assert.match(svg, /fill-opacity='0.500'/);
  assert.equal(svgOf(grainMask({ left: 0, top: 0, width: 300, height: 60 }, 1.4)).includes("fill-opacity='1.000'"), true);
});

test("the card has no backdrop blur; the grain is cut out under it instead", () => {
  const card = css.slice(css.indexOf("#card {"), css.indexOf("}", css.indexOf("#card {")));
  assert.doesNotMatch(card, /backdrop-filter:/);
  // the grain's average under the glass, as the old blur left it
  assert.match(card, /background: linear-gradient\(var\(--ag-glass\), var\(--ag-glass\)\),\s*color-mix\(in srgb, color-mix\(in srgb, var\(--ag-white\), var\(--ag-black\)\) calc\(var\(--grain\) \* 100%\), transparent\);/);
  assert.match(css, /#grain \{[^}]*opacity: var\(--grain\)/);
  assert.match(css, /#grain \{[^}]*mask-composite: exclude/);
});

test("the pause mark's dots are still while the mark is hidden", () => {
  // Three compositor animations used to run every frame behind lyrics, where the dots are invisible.
  assert.match(css, /#rest:not\(\.on\) span \{ animation-play-state: paused; \}/);
  const js = readFileSync(new URL("../web/views/aura/aura.js", import.meta.url), "utf8");
  assert.match(js, /classList\.toggle\("on", on\)/, "the mark still comes and goes the same way");
});
