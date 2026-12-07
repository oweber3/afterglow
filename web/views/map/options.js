// The Map view's own options: the two framing switches Stanza's Map window offers, and the
// distance system the arrival card counts in.
//
// Adapted from Stanza, the macOS lyric overlay by Harvey Rayhanson (MIT), revision a98885b:
//   Sources/AppSettings.swift - mapIn3D, mapFillsDisplay (and their defaults)
//   Sources/MapStyle.swift    - Metrics.designWidth / designHeight / band (the window the layout
//                               is built for), Eta's Locale.current.measurementSystem
//   docs/STYLES.md            - the Map entry: "In the window, the Map has two extra buttons:
//                               3D or Flat, and Window or Whole display"
// The full MIT notice is in web/shared/third-party/stanza-LICENSE.txt.
//
//   setting             URL       values                Stanza default
//   map_fills_display   ?fills=   true | false (1 | 0)  false   the map fills the whole display
//   map_tilted              ?3d=      true | false (1 | 0)  true    tilt the city, or look straight down
//   (none)              ?units=   metric | imperial      Locale.current.measurementSystem
//
// The Map brings its own typeface and colours (docs/STYLES.md: "System font, its own colours"),
// so it has no background, font, highlight or accent option; the lyric size is the one shared
// option it follows, and the two switches above are the only look options of its own. Pure, so
// tests/test_stanza_map.mjs runs it in Node.

export const DEFAULTS = Object.freeze({ fillsDisplay: false, tilted: true, units: null });

const SWITCHES = Object.freeze({ "1": true, "0": false, true: true, false: false, on: true, off: false });
const UNIT_SYSTEMS = Object.freeze(["metric", "imperial"]);

// A URL switch wins when it is one of the words above; else the setting, else Stanza's default.
function pickSwitch(fromUrl, fromSettings, fallback) {
  if (typeof fromUrl === "string" && Object.hasOwn(SWITCHES, fromUrl.toLowerCase())) {
    return SWITCHES[fromUrl.toLowerCase()];
  }
  return typeof fromSettings === "boolean" ? fromSettings : fallback;
}

// settings: the feed's settings object (or undefined); search: location.search (or "").
export function readOptions(settings, search = "") {
  const s = settings && typeof settings === "object" ? settings : {};
  let query;
  try { query = new URLSearchParams(search || ""); } catch { query = new URLSearchParams(); }
  const units = UNIT_SYSTEMS.includes(query.get("units")) ? query.get("units") : null;
  return {
    fillsDisplay: pickSwitch(query.get("fills"), s.map_fills_display, DEFAULTS.fillsDisplay),
    tilted: pickSwitch(query.get("3d"), s.map_tilted, DEFAULTS.tilted),
    units,
  };
}

// ---- distances ---------------------------------------------------------------------------------

// CLDR gives three regions a customary (imperial) distance system: the United States, Liberia and
// Myanmar. MKDistanceFormatter reads the same locale data, which is what the arrival card uses.
const CUSTOMARY = Object.freeze(["US", "LR", "MM"]);

function regionOf(locale) {
  const text = String(locale || "");
  try {
    const parsed = new Intl.Locale(text);
    if (parsed.region) return parsed.region;
    // "en" on its own: the likely subtags say which region the language is usually written in.
    return parsed.maximize().region || null;
  } catch {
    const found = /[-_]([A-Za-z]{2})(?:$|[-_])/.exec(text);
    return found ? found[1].toUpperCase() : null;
  }
}

function appLocale() {
  try {
    if (typeof Intl !== "undefined" && typeof Intl.DateTimeFormat === "function") {
      return Intl.DateTimeFormat().resolvedOptions().locale;
    }
  } catch { /* no Intl: fall through */ }
  return "en-US"; // the app's own default; a Mac or a PC set to the States reads miles
}

// Whether the arrival card should count in metres and kilometres.
export function localeIsMetric(locale = appLocale()) {
  const region = regionOf(locale);
  return !region || !CUSTOMARY.includes(region);
}

// What the card uses: the URL override, else the app's locale.
export function distanceIsMetric(options, locale) {
  if (options && options.units === "metric") return true;
  if (options && options.units === "imperial") return false;
  return localeIsMetric(locale);
}
