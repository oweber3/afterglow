// Render quality: how much a view draws (settings.render_quality, set in the Settings window).
//
//   "full"      everything as designed.
//   "balanced"  soft effect layers (glows, blurs, bloom, haze) drawn at BALANCED_EFFECT_SCALE of
//               their resolution and stretched up, and ambient/background motion capped at
//               BALANCED_FPS. Lyrics, text and album art are not meant to change.
//   "auto"      (the default) follows the computer, not the screen: full while it is plugged in
//               and cool, balanced on battery or while it is hot (the system reports serious or
//               critical thermal pressure; the app decides that, with a minute of hysteresis,
//               in electron/lib/power.js). Without power information - a browser tab, the mock
//               feed, an older app build - it keeps the older rule: balanced on a high-density
//               Mac screen (devicePixelRatio >= 2: a Retina MacBook draws ~4x the pixels on a
//               laptop GPU), full everywhere else.
//
// A view only ever sees "full" or "balanced":
//
//   import { renderQuality, BALANCED_EFFECT_SCALE, effectScale } from "../../shared/quality.js";
//   ag.on("settings", (s) => { quality = renderQuality(s); glowCanvasScale = effectScale(quality); });
//
// The power comes from the app's preload (window.afterglow.power, electron/viewpreload.js).
// On a change the frame cap is re-applied at once; a view's own layers take the new scale
// on their next renderQuality call, which its settings handler can also do on a power
// change: pass the same function to onPowerChange(apply).
//
// For the frame cap of ambient motion see ambientCap() in framecap.js.
//
// URL overrides, for comparing on one machine: ?quality=full or ?quality=balanced wins over
// the setting, and ?effects=1x draws soft effect layers at 1 CSS pixel per point on a
// high-density screen (effectScale() then returns 1 / devicePixelRatio, never above 1), to
// see what the screen's own resolution costs. Neither is needed to use Afterglow; without
// them nothing changes.
//
// No DOM and no imports in the pure part; a missing or unknown setting means "auto", so an
// older backend works. (renderQuality does import framecap.js, at the moment a power change
// arrives, to re-apply the cap.)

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
// env: { dpr, platform, onBattery, hot, powerKnown } (all optional). powerKnown: the app
// reported the power; without it the screen decides, as it always has.
export function resolveQuality(setting, env = {}) {
  if (setting === "full" || setting === "balanced") return setting;
  const { dpr = 1, platform = "", onBattery = false, hot = false, powerKnown = false } = env || {};
  if (hot === true) return "balanced";             // heat wins: a hot machine on the charger
  if (powerKnown === true) return onBattery === true ? "balanced" : "full";
  if (onBattery === true) return "balanced";       // battery known, heat not
  return isMacPlatform(platform) && Number(dpr) >= HIGH_DPR ? "balanced" : "full";
}

// Pure: what the app reports ({ onBattery, hot }) as the power part of a resolveQuality env.
// No report (no app, or it hasn't said yet): power unknown.
export function powerEnv(report) {
  if (!report || typeof report !== "object") return { onBattery: false, hot: false, powerKnown: false };
  return { onBattery: report.onBattery === true, hot: report.hot === true, powerKnown: true };
}

// What the app reports right now (electron/viewpreload.js), or null.
export function readPowerReport(g = globalThis) {
  const power = g && g.afterglow && g.afterglow.power;
  if (!power || typeof power.get !== "function") return null;
  try {
    return power.get();
  } catch {
    return null; // a broken bridge is no reason to fail a render
  }
}

const powerListeners = new Set();
let watched = null; // the page's power bridge, once there is one

// Run fn() on every power change the app reports. Returns an unsubscribe function. On a page
// without the app's preload nothing ever fires (and nothing is lost: there is no power news).
export function onPowerChange(fn, g = globalThis) {
  if (typeof fn !== "function") return () => {};
  powerListeners.add(fn);
  listenForPower(g);
  return () => powerListeners.delete(fn);
}

// Subscribe to the page's power bridge, once. Returns false while there is no bridge yet.
function listenForPower(g) {
  const power = g && g.afterglow && g.afterglow.power;
  if (!power || typeof power.onChange !== "function") return false;
  if (watched === power) return true;
  watched = power;
  try {
    power.onChange(() => {
      for (const fn of [...powerListeners]) {
        try {
          fn();
        } catch (err) {
          console.error(err);
        }
      }
    });
    return true;
  } catch (err) {
    watched = null;
    console.error(err);
    return false;
  }
}

// What this page last resolved its quality from, so a power change can resolve it again.
let lastAsk = null;

// Pure: the page's query string ("" outside a browser).
export function searchOf(g = globalThis) {
  return (g && g.location && g.location.search) || "";
}

// Pure: the page's devicePixelRatio, 1 when it makes no sense.
export function dprOf(g = globalThis) {
  return g && typeof g.devicePixelRatio === "number" && g.devicePixelRatio > 0 ? g.devicePixelRatio : 1;
}

// Pure: ?quality=full | balanced from a location.search string, else null.
export function parseQualityOverride(search) {
  let raw = null;
  try { raw = new URLSearchParams(search || "").get("quality"); } catch { return null; }
  const s = raw === null ? "" : String(raw).trim().toLowerCase();
  return s === "full" || s === "balanced" ? s : null;
}

// What this page runs on: devicePixelRatio, the OS platform string and the power.
export function browserEnv(g = globalThis) {
  const nav = g.navigator || {};
  const platform = (nav.userAgentData && nav.userAgentData.platform) || nav.platform || "";
  return { dpr: dprOf(g), platform, ...powerEnv(readPowerReport(g)) };
}

// The level for this page: "full" or "balanced". Call it again when settings arrive; the screen
// density and the power are read each call, so a window moved to another monitor, a charger
// plugged in or a machine that stopped being hot all pick up the new one.
export function renderQuality(settings, env = browserEnv(), search = searchOf()) {
  lastAsk = { setting: qualitySetting(settings), search };
  followPower();
  return parseQualityOverride(search) || resolveQuality(lastAsk.setting, env);
}

// A power change is not a settings message, so nothing would re-run. The frame cap is ours to
// re-apply (framecap.js), which is what the motion in every view follows; a view's own
// handlers register through onPowerChange() and get the rest at once.
let following = false;

function followPower() {
  if (following || !listenForPower(globalThis)) return;
  following = true;
  powerListeners.add(reapplyFrameCap);
}

function reapplyFrameCap() {
  if (!lastAsk) return;
  const level = parseQualityOverride(lastAsk.search) || resolveQuality(lastAsk.setting, browserEnv());
  import("./framecap.js").then((framecap) => framecap.setRenderQuality(level)).catch(() => {});
}

// Resolution scale for a soft effect layer at a level: BALANCED_EFFECT_SCALE when balanced,
// 1 at full. ?effects=1x makes full obey the screen instead of it: one backing pixel per point
// (1 / devicePixelRatio), so a Retina screen draws those layers at 1x instead of 2x. Balanced
// is already below that, so it keeps its own scale.
export function effectScale(level, g = globalThis) {
  if (level === "balanced") return BALANCED_EFFECT_SCALE;
  if (!effectsAt1x(searchOf(g))) return 1;
  return Math.min(1, 1 / dprOf(g));
}

// Pure: ?effects=1x from a location.search string.
export function effectsAt1x(search) {
  let raw = null;
  try { raw = new URLSearchParams(search || "").get("effects"); } catch { return false; }
  return raw !== null && String(raw).trim().toLowerCase() === "1x";
}

// Canvas backing stores need whole pixels and must stay drawable at small sizes.
export function effectPixels(size, scale) {
  return Math.max(1, Math.round(size * scale));
}
