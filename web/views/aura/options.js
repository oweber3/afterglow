// The Aura view's own options. They are chosen in the app's settings window and arrive on the
// feed's `settings` message; a URL parameter overrides each one (for testing and previews).
// Pure, no DOM: tests/test_aura.mjs imports it in Node.
//
//   aura_drift      "slow" | "medium" | "fast"      how quickly the colour fields wander
//   aura_intensity  "soft" | "rich" | "vivid"       how bright and saturated the colours are
//   aura_softness   "defined" | "soft" | "dreamy"   how blurred the colour fields' edges are
//   aura_card       true | false                    the song card at the top
//   aura_pulse      true | false                    the colours breathe with the music
// URL: ?drift= ?intensity= ?softness= (same values), ?card=0|1, ?pulse=0|1.

export const DRIFT_VALUES = ["medium", "slow", "fast"];          // first value = default
export const INTENSITY_VALUES = ["rich", "soft", "vivid"];
export const SOFTNESS_VALUES = ["soft", "defined", "dreamy"];

// Time multiplier for the drift: medium is about a minute per loop of a field.
export const DRIFT_SPEED = { slow: 0.45, medium: 1, fast: 2 };

// Colour of the fields: brightness ceiling (HSV value), saturation multiplier and field opacity.
// The ceilings keep white lyrics readable on top (checked by the tests: contrast >= 3, the bar for large text, with the
// scrim the view lays under the words).
export const INTENSITY = {
  soft: { value: 0.42, sat: 0.72, alpha: 0.62 },
  rich: { value: 0.64, sat: 0.95, alpha: 0.78 },
  vivid: { value: 0.8, sat: 1.12, alpha: 0.9 },
};

// Edge of a field: how far in its solid core reaches (0..1 of its radius; smaller = softer) and
// the blur, in pixels of the small canvas the fields are painted on (cheap: it is tiny).
export const SOFTNESS = {
  defined: { core: 0.34, blur: 0 },
  soft: { core: 0.16, blur: 1.5 },
  dreamy: { core: 0.0, blur: 3.5 },
};

// URL parameter, then the settings field, then the default (the first value).
export function pickOption(values, fromUrl, fromSettings) {
  if (values.includes(fromUrl)) return fromUrl;
  if (values.includes(fromSettings)) return fromSettings;
  return values[0];
}

// A switch: the URL's 0/1 (or false/true), then the setting when it is a boolean, then on.
export function pickSwitch(fromUrl, fromSettings) {
  if (fromUrl === "0" || fromUrl === "false") return false;
  if (fromUrl === "1" || fromUrl === "true") return true;
  return typeof fromSettings === "boolean" ? fromSettings : true;
}

// Everything at once, from the settings message and the page's location.search.
export function auraOptions(settings, search = "") {
  const s = settings || {};
  let q;
  try { q = new URLSearchParams(search || ""); } catch { q = new URLSearchParams(); }
  const drift = pickOption(DRIFT_VALUES, q.get("drift"), s.aura_drift);
  const intensity = pickOption(INTENSITY_VALUES, q.get("intensity"), s.aura_intensity);
  const softness = pickOption(SOFTNESS_VALUES, q.get("softness"), s.aura_softness);
  return {
    drift, intensity, softness,
    speed: DRIFT_SPEED[drift],
    tone: INTENSITY[intensity],
    edge: SOFTNESS[softness],
    card: pickSwitch(q.get("card"), s.aura_card),
    pulse: pickSwitch(q.get("pulse"), s.aura_pulse),
  };
}
