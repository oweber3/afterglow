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

// ---- the record, and what it costs to turn it ------------------------------------------------

const { RECORD_TURN_MS, recordAngle } = await import("../web/views/aura/card.js");

test("the record: one turn in 24 seconds, the speed the CSS animation uses", () => {
  assert.equal(RECORD_TURN_MS, 24000);
  assert.equal(recordAngle(0), 0);
  assert.equal(recordAngle(6000), 90);
  assert.equal(recordAngle(12000), 180);
  assert.ok(Math.abs(recordAngle(24000)) < 1e-9, "a whole turn is back to the start");
  assert.ok(Math.abs(recordAngle(-6000) - 270) < 1e-9, "before the start it wraps the other way");
  assert.equal(recordAngle(NaN), 0);
  // 15 degrees a second, as the CSS animation turns it
  assert.ok(Math.abs(recordAngle(1000) - 15) < 1e-9);
});

test("the record turns on its own layer, and the frame cap turns it when Balanced", () => {
  const art = css.slice(css.indexOf("#card-art {"), css.indexOf("}", css.indexOf("#card-art {")));
  assert.match(art, /animation: spin 24s linear infinite;/, "Full keeps the CSS animation");
  assert.doesNotMatch(art, /will-change/, "Full's record is composited by its animation already");
  assert.match(css, /html\.art-steps #card-art \{ animation: none; will-change: transform; \}/,
    "Balanced turns it from the loop, on its own layer");
  assert.match(css, /html\.paused #card-art \{ animation-play-state: paused; \}/, "a paused song holds its angle");
  assert.match(css, /html\.still #card-art, html\.reduced #card-art \{ animation: none; \}/);

  const js = readFileSync(new URL("../web/views/aura/aura.js", import.meta.url), "utf8");
  assert.match(js, /const steps = renderQuality\(ag\.settings\) === "balanced"/);
  assert.match(js, /root\.classList\.toggle\("art-steps", steps\)/);
  assert.match(js, /artEl\.style\.rotate = recordAngle\(artMs\)\.toFixed\(2\) \+ "deg"/, "the loop turns it at its own rate");
});

test("the pause mark's dots are still while the mark is hidden", () => {
  assert.match(css, /#rest:not\(\.on\) span \{ animation-play-state: paused; \}/);
  const js = readFileSync(new URL("../web/views/aura/aura.js", import.meta.url), "utf8");
  assert.match(js, /classList\.toggle\("on", on\)/, "the mark still comes and goes the same way");
});
