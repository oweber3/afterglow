// Render quality: how much a view draws (settings.render_quality, set in the Settings window).
//
//   "full"      everything as designed.
//   "balanced"  soft effect layers (glows, blurs, bloom, haze) drawn at BALANCED_EFFECT_SCALE of
//               their resolution and stretched up, and ambient/background motion capped at
//               BALANCED_FPS. Lyrics, text and album art are not meant to change.
//   "auto"      (the default) balanced on a high-density Mac screen (devicePixelRatio >= 2: a
//               Retina MacBook draws ~4x the pixels on a laptop GPU), full everywhere else.
//
// A view only ever sees "full" or "balanced":
//
//   import { renderQuality, BALANCED_EFFECT_SCALE, effectScale } from "../../shared/quality.js";
//   ag.on("settings", (s) => { quality = renderQuality(s); glowCanvasScale = effectScale(quality); });
//
// For the frame cap of ambient motion see ambientCap() in framecap.js.
//
// URL override, for comparing the two on one machine: ?quality=full or ?quality=balanced wins over
// the setting. Battery power is not detected (the app has no power information yet); resolveQuality
// takes onBattery so it can be passed once something reports it.
//
// No imports and no DOM in the pure part; a missing or unknown setting means "auto", so an older
// backend works.

export const RENDER_QUALITIES = ["auto", "full", "balanced"];
export const BALANCED_FPS = 30;            // cap for ambient/background motion when balanced
export const BALANCED_EFFECT_SCALE = 0.5;  // resolution scale for soft effect layers when balanced
export const HIGH_DPR = 2;                 // devicePixelRatio from which a Mac screen counts as Retina

// render_quality as stored: "auto", "full" or "balanced". Anything else: "auto".
export function qualitySetting(settings) {
  const v = settings ? settings.render_quality : undefined;
  return RENDER_QUALITIES.includes(v) ? v : "auto";
}

// Pure: whether a navigator.platform / userAgentData.platform string names macOS
// ("MacIntel" on every Mac, Apple Silicon too; "macOS" from userAgentData).
export function isMacPlatform(platform) {
  return typeof platform === "string" && /^mac/i.test(platform.trim());
}

// Pure: the level to draw at. setting: "auto" | "full" | "balanced" (anything else: auto).
// env: { dpr, platform, onBattery } (all optional; unknown means "not a reason to go balanced").
export function resolveQuality(setting, env = {}) {
  if (setting === "full" || setting === "balanced") return setting;
  const { dpr = 1, platform = "", onBattery = false } = env || {};
  if (onBattery === true) return "balanced";
  return isMacPlatform(platform) && Number(dpr) >= HIGH_DPR ? "balanced" : "full";
}

// Pure: ?quality=full | balanced from a location.search string, else null.
export function parseQualityOverride(search) {
  let raw = null;
  try { raw = new URLSearchParams(search || "").get("quality"); } catch { return null; }
  const s = raw === null ? "" : String(raw).trim().toLowerCase();
  return s === "full" || s === "balanced" ? s : null;
}

// What this page runs on: devicePixelRatio and the OS platform string.
export function browserEnv(g = globalThis) {
  const nav = g.navigator || {};
  const platform = (nav.userAgentData && nav.userAgentData.platform) || nav.platform || "";
  const dpr = typeof g.devicePixelRatio === "number" && g.devicePixelRatio > 0 ? g.devicePixelRatio : 1;
  return { dpr, platform, onBattery: false };
}

// The level for this page: "full" or "balanced". Call it again when settings arrive; the screen
// density is read each call, so a window moved to another monitor picks up the new one.
export function renderQuality(settings, env = browserEnv(), search = globalThis.location?.search || "") {
  return parseQualityOverride(search) || resolveQuality(qualitySetting(settings), env);
}

// Resolution scale for a soft effect layer at a level: 1 (full) or BALANCED_EFFECT_SCALE.
export function effectScale(level) {
  return level === "balanced" ? BALANCED_EFFECT_SCALE : 1;
}

// Canvas backing stores need whole pixels and must stay drawable at small sizes.
export function effectPixels(size, scale) {
  return Math.max(1, Math.round(size * scale));
}
