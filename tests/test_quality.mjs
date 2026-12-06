import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RENDER_QUALITIES, BALANCED_FPS, BALANCED_EFFECT_SCALE, HIGH_DPR, qualitySetting, isMacPlatform,
  resolveQuality, parseQualityOverride, browserEnv, renderQuality, effectScale, effectPixels,
} from "../web/shared/quality.js";

test("constants: the values and what balanced means", () => {
  assert.deepEqual(RENDER_QUALITIES, ["auto", "full", "balanced"]);
  assert.equal(BALANCED_FPS, 30);
  assert.equal(BALANCED_EFFECT_SCALE, 0.5);
  assert.equal(HIGH_DPR, 2);
});

test("qualitySetting: a missing or unknown value means auto", () => {
  for (const v of ["auto", "full", "balanced"]) assert.equal(qualitySetting({ render_quality: v }), v);
  for (const s of [undefined, null, {}, { render_quality: "Full" }, { render_quality: 1 }, { render_quality: "low" }]) {
    assert.equal(qualitySetting(s), "auto", JSON.stringify(s));
  }
});

test("isMacPlatform: navigator.platform and userAgentData strings", () => {
  for (const p of ["MacIntel", "macOS", "MacPPC", " macOS "]) assert.equal(isMacPlatform(p), true, p);
  for (const p of ["Win32", "Windows", "Linux x86_64", "iPhone", "", undefined, null, 3]) assert.equal(isMacPlatform(p), false, String(p));
});

test("resolveQuality: full and balanced are kept as chosen", () => {
  const retinaMac = { dpr: 2, platform: "MacIntel" };
  assert.equal(resolveQuality("full", retinaMac), "full");
  assert.equal(resolveQuality("full", { ...retinaMac, onBattery: true }), "full");
  assert.equal(resolveQuality("balanced", { dpr: 1, platform: "Win32" }), "balanced");
});

test("resolveQuality: auto is balanced on a high-density Mac screen, full elsewhere", () => {
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "MacIntel" }), "balanced");
  assert.equal(resolveQuality("auto", { dpr: 3, platform: "macOS" }), "balanced");
  assert.equal(resolveQuality("auto", { dpr: 1, platform: "MacIntel" }), "full");     // external 1080p screen
  assert.equal(resolveQuality("auto", { dpr: 1.5, platform: "MacIntel" }), "full");
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "Win32" }), "full");        // high-DPI gaming laptop
  assert.equal(resolveQuality("auto", { dpr: 1.25, platform: "Win32" }), "full");
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "Linux x86_64" }), "full");
  assert.equal(resolveQuality("auto"), "full");
  assert.equal(resolveQuality("auto", null), "full");
  assert.equal(resolveQuality(undefined, { dpr: 2, platform: "MacIntel" }), "balanced"); // unknown: auto
});

test("resolveQuality: auto is balanced on battery power when that is known", () => {
  assert.equal(resolveQuality("auto", { dpr: 1, platform: "Win32", onBattery: true }), "balanced");
  assert.equal(resolveQuality("auto", { dpr: 1, platform: "Win32", onBattery: false }), "full");
  assert.equal(resolveQuality("auto", { dpr: 1, platform: "Win32", onBattery: "yes" }), "full");
});

test("parseQualityOverride: ?quality=full|balanced only", () => {
  assert.equal(parseQualityOverride("?quality=full"), "full");
  assert.equal(parseQualityOverride("?a=1&quality=Balanced"), "balanced");
  for (const q of ["", "?quality=", "?quality=auto", "?quality=low", "?x=full", undefined]) assert.equal(parseQualityOverride(q), null, String(q));
});

test("browserEnv: reads devicePixelRatio and the platform, preferring userAgentData", () => {
  assert.deepEqual(browserEnv({ devicePixelRatio: 2, navigator: { platform: "MacIntel" } }), { dpr: 2, platform: "MacIntel", onBattery: false });
  assert.deepEqual(browserEnv({ devicePixelRatio: 2, navigator: { platform: "MacIntel", userAgentData: { platform: "macOS" } } }).platform, "macOS");
  assert.deepEqual(browserEnv({}), { dpr: 1, platform: "", onBattery: false });
  assert.equal(browserEnv({ devicePixelRatio: 0 }).dpr, 1);
  assert.equal(typeof browserEnv().dpr, "number"); // node: no window
});

test("renderQuality: the setting, the page's screen and the URL override together", () => {
  const mac = { dpr: 2, platform: "MacIntel" };
  const pc = { dpr: 1, platform: "Win32" };
  assert.equal(renderQuality({ render_quality: "auto" }, mac, ""), "balanced");
  assert.equal(renderQuality({ render_quality: "auto" }, pc, ""), "full");
  assert.equal(renderQuality({}, mac, ""), "balanced"); // an older backend without the field
  assert.equal(renderQuality(null, pc, ""), "full");
  assert.equal(renderQuality({ render_quality: "full" }, mac, ""), "full");
  assert.equal(renderQuality({ render_quality: "balanced" }, pc, ""), "balanced");
  assert.equal(renderQuality({ render_quality: "full" }, mac, "?quality=balanced"), "balanced");
  assert.equal(renderQuality({ render_quality: "balanced" }, mac, "?quality=full"), "full");
  assert.ok(["full", "balanced"].includes(renderQuality({})), "defaults work outside a browser");
});

test("effectScale: 0.5 when balanced, 1 otherwise", () => {
  assert.equal(effectScale("balanced"), BALANCED_EFFECT_SCALE);
  assert.equal(effectScale("full"), 1);
  assert.equal(effectScale("auto"), 1);
  assert.equal(effectScale(undefined), 1);
});

test("effect backing stores round to whole pixels and keep thin layers drawable", () => {
  assert.equal(effectPixels(257, effectScale("full")), 257);
  assert.equal(effectPixels(257, effectScale("balanced")), 129);
  assert.equal(effectPixels(2160, effectScale("balanced")), 1080);
  assert.equal(effectPixels(0.1, effectScale("balanced")), 1);
});
