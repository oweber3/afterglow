// The Glass view's own options. They come from the app's settings (`glass_*` fields on the feed's
// `settings` message); a URL parameter overrides each one, for testing. A missing or unknown
// value means the default, so an older backend that sends none of them still gets the full look.
// Pure, no DOM (tests/test_glass.mjs).
//
//   setting          URL            values
//   glass_rotation    ?rotation=     off | subtle | gentle | strong   how far the card sways
//   glass_speed       ?speed=        slow | medium | fast             how quickly it sways
//   glass_tilt        ?tilt=         flat | slight | medium | steep   how far it leans back
//   glass_highlight   ?highlight=    accent | white | #rrggbb         the sung words' colour
//                                   (in a URL the "#" may be left out: ?highlight=ff9f1c)
//   glass_surface     ?surface=      glass | clear | frosted          the card behind the words
//   glass_song_card   ?songcard=     true | false (URL: 1 | 0)        the song and artist on top
//
// Text size, the lyric font and the accent colour are the shared lyric options
// (lyrics_text_scale, lyrics_font, accent_color): Glass follows them like every other view.

export const ROTATION = Object.freeze({ off: 0, subtle: 4, gentle: 7, strong: 12 }); // degrees each way
export const SPEED = Object.freeze({ slow: 34000, medium: 21000, fast: 12000 });    // ms per sway, there and back
export const TILT = Object.freeze({ flat: 0, slight: 6, medium: 12, steep: 18 });    // degrees, top edge away
export const SURFACES = Object.freeze(["glass", "clear", "frosted"]);
export const HIGHLIGHTS = Object.freeze(["accent", "white"]);

export const DEFAULTS = Object.freeze({
  rotation: "gentle", speed: "slow", tilt: "slight", highlight: "accent", surface: "glass", songCard: true,
});

// The setting each option reads, in the order a settings page would list them.
export const SETTING_KEYS = Object.freeze({
  rotation: "glass_rotation", speed: "glass_speed", tilt: "glass_tilt",
  highlight: "glass_highlight", surface: "glass_surface", songCard: "glass_song_card",
});

const HEX = /^#[0-9a-f]{6}$/i;

function pick(allowed, fromUrl, fromSettings, fallback) {
  if (allowed.includes(fromUrl)) return fromUrl;
  if (allowed.includes(fromSettings)) return fromSettings;
  return fallback;
}

function pickHighlight(fromUrl, fromSettings) {
  const url = typeof fromUrl === "string" && /^[0-9a-f]{6}$/i.test(fromUrl) ? `#${fromUrl}` : fromUrl;
  for (const v of [url, fromSettings]) {
    if (HIGHLIGHTS.includes(v)) return v;
    if (typeof v === "string" && HEX.test(v)) return v.toLowerCase();
  }
  return DEFAULTS.highlight;
}

function pickSwitch(fromUrl, fromSettings, fallback) {
  if (fromUrl === "1" || fromUrl === "true") return true;
  if (fromUrl === "0" || fromUrl === "false") return false;
  return typeof fromSettings === "boolean" ? fromSettings : fallback;
}

// settings: the feed's settings object (or undefined); search: location.search (or "").
export function readOptions(settings, search = "") {
  const s = settings && typeof settings === "object" ? settings : {};
  let q;
  try { q = new URLSearchParams(search || ""); } catch { q = new URLSearchParams(); }
  return {
    rotation: pick(Object.keys(ROTATION), q.get("rotation"), s.glass_rotation, DEFAULTS.rotation),
    speed: pick(Object.keys(SPEED), q.get("speed"), s.glass_speed, DEFAULTS.speed),
    tilt: pick(Object.keys(TILT), q.get("tilt"), s.glass_tilt, DEFAULTS.tilt),
    highlight: pickHighlight(q.get("highlight"), s.glass_highlight),
    surface: pick(SURFACES, q.get("surface"), s.glass_surface, DEFAULTS.surface),
    songCard: pickSwitch(q.get("songcard"), s.glass_song_card, DEFAULTS.songCard),
  };
}

// ---- highlight colour -----------------------------------------------------------------------

// WCAG contrast of a colour against black.
export function contrastOnBlack(hex) {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red, green, blue] = channels;
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05) / 0.05;
}

// Lit words sit on a dark card and carry dark type in the word box, so they need more contrast
// than the usual 4.5:1 for large text to read well at a glance.
export const MIN_CONTRAST = 6;

// The song's colour for highlights: the first of the accent and its palette that reads well on a
// dark card (and under dark text in the word box), else the accent lifted halfway to white.
export function songHighlight(accent, palette) {
  const colors = [accent, ...(Array.isArray(palette) ? palette : [])]
    .filter((value) => typeof value === "string" && HEX.test(value));
  const themeColor = colors.find((value) => contrastOnBlack(value) >= MIN_CONTRAST);
  return themeColor ?? (colors.length ? `color-mix(in srgb, ${colors[0]} 45%, white)` : "#fff");
}

// The colour sung words take: the option, resolved against the song (or fixed) accent.
// A dark fixed colour is lifted the same way, so lit words never sink into the card.
export function highlightFor(option, accent, palette) {
  if (option === "white") return "#fff";
  if (typeof option === "string" && HEX.test(option)) {
    return contrastOnBlack(option) >= MIN_CONTRAST ? option.toLowerCase() : `color-mix(in srgb, ${option.toLowerCase()} 45%, white)`;
  }
  return songHighlight(accent, palette);
}
