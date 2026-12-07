import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RENDER_QUALITIES, BALANCED_FPS, BALANCED_EFFECT_SCALE, HIGH_DPR, qualitySetting, isMacPlatform,
  resolveQuality, parseQualityOverride, browserEnv, renderQuality, effectScale, effectPixels,
  powerEnv, readPowerReport, onPowerChange, effectsAt1x, searchOf, dprOf,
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

test("resolveQuality: full and balanced are kept as chosen, whatever the power says", () => {
  for (const env of [
    { dpr: 2, platform: "MacIntel" },
    { dpr: 2, platform: "MacIntel", onBattery: true, hot: true, powerKnown: true },
    { dpr: 1, platform: "Win32", onBattery: false, hot: false, powerKnown: true },
  ]) {
    assert.equal(resolveQuality("full", env), "full", JSON.stringify(env));
    assert.equal(resolveQuality("balanced", env), "balanced", JSON.stringify(env));
  }
});

test("resolveQuality: auto without power information keeps the screen's rule", () => {
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "MacIntel" }), "balanced");
  assert.equal(resolveQuality("auto", { dpr: 3, platform: "macOS" }), "balanced");
  assert.equal(resolveQuality("auto", { dpr: 1, platform: "MacIntel" }), "full");     // external 1080p screen
  assert.equal(resolveQuality("auto", { dpr: 1.5, platform: "MacIntel" }), "full");
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "Win32" }), "full");        // high-DPI gaming laptop
  assert.equal(resolveQuality("auto", { dpr: 1.25, platform: "Win32" }), "full");
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "Linux x86_64" }), "full");
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "MacIntel", powerKnown: false }), "balanced");
  assert.equal(resolveQuality("auto"), "full");
  assert.equal(resolveQuality("auto", null), "full");
  assert.equal(resolveQuality(undefined, { dpr: 2, platform: "MacIntel" }), "balanced"); // unknown: auto
});

test("resolveQuality: auto with the power known is full when plugged in and cool", () => {
  const pc = { dpr: 1, platform: "Win32", powerKnown: true };
  assert.equal(resolveQuality("auto", { ...pc, onBattery: false, hot: false }), "full");
  assert.equal(resolveQuality("auto", { ...pc, onBattery: true, hot: false }), "balanced");
  assert.equal(resolveQuality("auto", { ...pc, onBattery: false, hot: true }), "balanced");
  assert.equal(resolveQuality("auto", { ...pc, onBattery: true, hot: true }), "balanced");
});

test("resolveQuality: a Retina Mac is full on the charger now", () => {
  const retina = { dpr: 2, platform: "MacIntel", powerKnown: true };
  assert.equal(resolveQuality("auto", { ...retina, onBattery: false, hot: false }), "full");
  assert.equal(resolveQuality("auto", { ...retina, onBattery: true, hot: false }), "balanced");
  assert.equal(resolveQuality("auto", { ...retina, onBattery: false, hot: true }), "balanced");
  // a Retina Mac with no battery (a desktop Mac): always plugged in
  assert.equal(resolveQuality("auto", { dpr: 2, platform: "MacIntel", powerKnown: true, onBattery: false }), "full");
});

test("resolveQuality: every combination of the setting, the screen and the power", () => {
  const platforms = ["MacIntel", "Win32"];
  const dpss = [1, 2];
  const batteries = [false, true];
  const heats = [false, true];
  const knowledges = [false, true];
  for (const setting of RENDER_QUALITIES) {
    for (const platform of platforms) {
      for (const dpr of dpss) {
        for (const onBattery of batteries) {
          for (const hot of heats) {
            for (const powerKnown of knowledges) {
              const env = { dpr, platform, onBattery, hot, powerKnown };
              const level = resolveQuality(setting, env);
              const why = JSON.stringify(env);
              assert.ok(level === "full" || level === "balanced", why);
              if (setting === "full") assert.equal(level, "full", why);
              else if (setting === "balanced") assert.equal(level, "balanced", why);
              else if (hot) assert.equal(level, "balanced", `hot: ${why}`);
              else if (powerKnown) assert.equal(level, onBattery ? "balanced" : "full", why);
              else if (onBattery) assert.equal(level, "balanced", why);
              else assert.equal(level, platform === "MacIntel" && dpr >= HIGH_DPR ? "balanced" : "full", why);
            }
          }
        }
      }
    }
  }
});

test("resolveQuality: strings and odd values are not taken for a hot machine", () => {
  for (const hot of ["yes", 1, null, undefined, "critical"]) {
    assert.equal(resolveQuality("auto", { dpr: 1, platform: "Win32", hot }), "full", String(hot));
  }
  for (const onBattery of ["yes", 1, null, undefined, "true"]) {
    assert.equal(resolveQuality("auto", { dpr: 1, platform: "Win32", powerKnown: true, onBattery }), "full", String(onBattery));
  }
});

test("powerEnv: the app's report, or nothing known", () => {
  assert.deepEqual(powerEnv({ onBattery: true, hot: false }), { onBattery: true, hot: false, powerKnown: true });
  assert.deepEqual(powerEnv({ onBattery: false, hot: true }), { onBattery: false, hot: true, powerKnown: true });
  assert.deepEqual(powerEnv({}), { onBattery: false, hot: false, powerKnown: true }, "reported as plugged in and cool");
  for (const nothing of [null, undefined, "battery", 3]) {
    assert.deepEqual(powerEnv(nothing), { onBattery: false, hot: false, powerKnown: false }, String(nothing));
  }
  assert.deepEqual(powerEnv({ onBattery: "yes", hot: 1 }), { onBattery: false, hot: false, powerKnown: true }, "only true is true");
});

test("readPowerReport: whatever the preload says, and nothing without it", () => {
  assert.equal(readPowerReport({}), null);
  assert.equal(readPowerReport({ afterglow: {} }), null);
  assert.equal(readPowerReport({ afterglow: { power: {} } }), null, "no getter");
  assert.equal(readPowerReport({ afterglow: { power: { get: () => null } } }), null, "not reported yet");
  const report = { onBattery: true, hot: false };
  assert.deepEqual(readPowerReport({ afterglow: { power: { get: () => report } } }), report);
  assert.equal(readPowerReport({ afterglow: { power: { get: () => { throw new Error("gone"); } } } }), null);
});

test("parseQualityOverride: ?quality=full|balanced only", () => {
  assert.equal(parseQualityOverride("?quality=full"), "full");
  assert.equal(parseQualityOverride("?a=1&quality=Balanced"), "balanced");
  for (const q of ["", "?quality=", "?quality=auto", "?quality=low", "?x=full", undefined]) assert.equal(parseQualityOverride(q), null, String(q));
});

test("browserEnv: reads devicePixelRatio, the platform, and the power", () => {
  assert.deepEqual(
    browserEnv({ devicePixelRatio: 2, navigator: { platform: "MacIntel" } }),
    { dpr: 2, platform: "MacIntel", onBattery: false, hot: false, powerKnown: false },
  );
  assert.equal(browserEnv({ devicePixelRatio: 2, navigator: { platform: "MacIntel", userAgentData: { platform: "macOS" } } }).platform, "macOS");
  assert.deepEqual(browserEnv({}), { dpr: 1, platform: "", onBattery: false, hot: false, powerKnown: false });
  assert.equal(browserEnv({ devicePixelRatio: 0 }).dpr, 1);
  assert.equal(typeof browserEnv().dpr, "number"); // node: no window
  assert.deepEqual(
    browserEnv({ devicePixelRatio: 2, navigator: { platform: "MacIntel" }, afterglow: { power: { get: () => ({ onBattery: true, hot: false }) } } }),
    { dpr: 2, platform: "MacIntel", onBattery: true, hot: false, powerKnown: true },
  );
});

test("renderQuality: the setting, the page's screen and the URL override together", () => {
  const mac = { dpr: 2, platform: "MacIntel" };
  const pc = { dpr: 1, platform: "Win32" };
  const pluggedMac = { dpr: 2, platform: "MacIntel", powerKnown: true, onBattery: false, hot: false };
  assert.equal(renderQuality({ render_quality: "auto" }, mac, ""), "balanced");
  assert.equal(renderQuality({ render_quality: "auto" }, pc, ""), "full");
  assert.equal(renderQuality({ render_quality: "auto" }, pluggedMac, ""), "full");
  assert.equal(renderQuality({}, pluggedMac, ""), "full"); // an older backend without the field
  assert.equal(renderQuality(null, pc, ""), "full");
  assert.equal(renderQuality({ render_quality: "full" }, mac, ""), "full");
  assert.equal(renderQuality({ render_quality: "balanced" }, pc, ""), "balanced");
  assert.equal(renderQuality({ render_quality: "full" }, mac, "?quality=balanced"), "balanced");
  assert.equal(renderQuality({ render_quality: "balanced" }, mac, "?quality=full"), "full");
  assert.ok(["full", "balanced"].includes(renderQuality({})), "defaults work outside a browser");
});

test("onPowerChange: a change re-runs what registered, and can be stopped", () => {
  const listeners = [];
  const fake = { afterglow: { power: { onChange: (fn) => { listeners.push(fn); return () => {}; } } } };
  const seen = [];
  const off = onPowerChange(() => seen.push("a"), fake);
  onPowerChange(() => seen.push("b"), fake);
  assert.equal(listeners.length, 1, "the page's bridge is subscribed once");
  listeners[0]();
  assert.deepEqual(seen, ["a", "b"]);
  off();
  listeners[0]();
  assert.deepEqual(seen, ["a", "b", "b"], "the unsubscribed one is not run");
  assert.deepEqual(onPowerChange("nope", fake)(), undefined, "a non-function is ignored");
});

test("a power change re-applies the frame cap through framecap.js", async () => {
  // The page: a Mac on the charger when it loads, on battery afterwards.
  let report = { onBattery: false, hot: false };
  let notify = null;
  globalThis.afterglow = { power: { get: () => report, onChange: (fn) => { notify = fn; return () => {}; } } };
  try {
    const { frameGate, frameCap } = await import("../web/shared/framecap.js");
    const gate = frameGate();
    assert.equal(frameCap(), 60, "full: the page's own cap");
    assert.equal(renderQuality({ render_quality: "auto" }), "full");

    report = { onBattery: true, hot: false }; // the charger came out
    notify();
    await new Promise((r) => setTimeout(r, 10)); // the cap is re-applied through an import()
    assert.equal(frameCap(), BALANCED_FPS, "balanced: ambient motion capped like the views");
    assert.equal(gate.fps(), BALANCED_FPS);
    assert.equal(renderQuality({ render_quality: "auto" }), "balanced");

    report = { onBattery: false, hot: false };
    notify();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(gate.fps(), 60, "back on the charger: full again");
  } finally {
    delete globalThis.afterglow;
  }
});

test("effectScale: 0.5 when balanced, 1 otherwise", () => {
  assert.equal(effectScale("balanced"), BALANCED_EFFECT_SCALE);
  assert.equal(effectScale("full"), 1);
  assert.equal(effectScale("auto"), 1);
  assert.equal(effectScale(undefined), 1);
});

test("searchOf and dprOf: the page's query string and pixel ratio, safe outside a browser", () => {
  assert.equal(searchOf({ location: { search: "?a=1" } }), "?a=1");
  assert.equal(searchOf({ location: {} }), "");
  assert.equal(searchOf({}), "");
  assert.equal(dprOf({ devicePixelRatio: 3 }), 3);
  assert.equal(dprOf({ devicePixelRatio: 0 }), 1);
  assert.equal(dprOf({ devicePixelRatio: "2" }), 1);
  assert.equal(dprOf(), 1); // node: no window
});

test("effectsAt1x: ?effects=1x only", () => {
  assert.equal(effectsAt1x("?effects=1x"), true);
  assert.equal(effectsAt1x("?a=1&effects=1X"), true);
  assert.equal(effectsAt1x("?effects=%201x%20"), true);
  for (const q of ["", "?effects=", "?effects=2x", "?effects=1", "?effects=half", "?x=1x", undefined]) {
    assert.equal(effectsAt1x(q), false, String(q));
  }
});

test("effectScale with ?effects=1x: one backing pixel per point, never above 1", () => {
  const mac2x = { devicePixelRatio: 2, location: { search: "?effects=1x" } };
  const pc1x = { devicePixelRatio: 1, location: { search: "?effects=1x" } };
  const frac = { devicePixelRatio: 1.5, location: { search: "?effects=1x" } };
  const off = { devicePixelRatio: 2, location: { search: "?quality=full" } };
  assert.equal(effectScale("full", mac2x), 0.5, "a Retina screen draws soft effects at 2x: half the pixels there");
  assert.equal(effectScale("full", pc1x), 1, "already 1x: nothing to gain");
  assert.equal(effectScale("full", frac), 1 / 1.5);
  assert.equal(effectScale("full", off), 1, "without the parameter nothing changes");
  assert.equal(effectScale("full", {}), 1, "a page without a location");
  assert.equal(effectPixels(2160, effectScale("full", mac2x)), 1080, "a 2160 px effect layer at 1x");
  // balanced keeps its own scale: it is already below the 1x the override asks for
  assert.equal(effectScale("balanced", mac2x), BALANCED_EFFECT_SCALE);
  assert.equal(effectScale("balanced", pc1x), BALANCED_EFFECT_SCALE);
  assert.equal(effectScale("balanced", { devicePixelRatio: 3, location: { search: "?effects=1x" } }), BALANCED_EFFECT_SCALE);
  // a screen denser than the one the override was written for still never goes above 1
  assert.equal(effectScale("full", { devicePixelRatio: 0.8, location: { search: "?effects=1x" } }), 1);
});

test("effect backing stores round to whole pixels and keep thin layers drawable", () => {
  assert.equal(effectPixels(257, effectScale("full")), 257);
  assert.equal(effectPixels(257, effectScale("balanced")), 129);
  assert.equal(effectPixels(2160, effectScale("balanced")), 1080);
  assert.equal(effectPixels(0.1, effectScale("balanced")), 1);
});
