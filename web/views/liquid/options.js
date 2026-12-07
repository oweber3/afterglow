// The Liquid view's own options. They are chosen in the app's settings window and arrive on the
// feed's `settings` message; a URL parameter overrides each one (for testing, e.g. ?melt=0).
// Pure, no DOM.
//
//   setting           URL         values
//   liquid_highlight  ?highlight= accent | white | #rrggbb   the goo a word flows out of
//   liquid_melt       ?melt=      on | off                   the line's sag, drips and drain
//
// Text size, the lyric font and the accent colour are the shared lyric options
// (lyrics_text_scale_views.liquid, lyrics_font, accent_color): Liquid follows them like every other
// view.
//
// Stanza draws the flow in the user's highlight colour and the crisp text in the text colour; its
// highlight colour defaults to white, which is what its reference frame shows. Afterglow's lyric
// views take the song's colour for the moment of singing, so "accent" is this view's default; set
// "white" for Stanza's own default exactly.

export const OPTIONS = Object.freeze([
  {
    key: "liquid_highlight", param: "highlight", label: "Goo", kind: "color",
    help: "The colour a word oozes out of the last one in",
    values: [{ value: "accent", label: "Accent" }, { value: "white", label: "White" }],
    default: "accent",
  },
  {
    key: "liquid_melt", param: "melt", label: "Melt", kind: "toggle",
    help: "The line sags, drips and drains away at its end",
    default: true,
  },
]);

// The defaults and the setting keys, in the same order.
export const DEFAULTS = Object.freeze(Object.fromEntries(OPTIONS.map((option) => [option.param, option.default])));
export const SETTING_KEYS = Object.freeze(Object.fromEntries(OPTIONS.map((option) => [option.param, option.key])));
export const HIGHLIGHTS = Object.freeze(OPTIONS.find((option) => option.param === "highlight").values.map((value) => value.value));

const HEX = /^#[0-9a-f]{6}$/i;
const TRUE_WORDS = ["1", "on", "true", "yes"];
const FALSE_WORDS = ["0", "off", "false", "no"];

// One option's value from a raw input (URL string or settings field); undefined when invalid.
export function parseOptionValue(option, raw) {
  if (option.kind === "toggle") {
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "string") {
      const text = raw.trim().toLowerCase();
      if (TRUE_WORDS.includes(text)) return true;
      if (FALSE_WORDS.includes(text)) return false;
    }
    return undefined;
  }
  if (typeof raw !== "string") return undefined;
  const text = raw.trim();
  if (option.values.some((value) => value.value === text)) return text;
  // A colour option also takes a fixed colour; in a URL the "#" may be left out.
  const hex = /^#?([0-9a-f]{6})$/i.exec(text);
  return hex && option.kind === "color" ? `#${hex[1].toLowerCase()}` : undefined;
}

// { [param]: value } for every option: the URL parameter wins if valid, then settings[key] if
// valid, then the default. `search` is location.search (or "").
export function readOptions(settings, search = "") {
  const s = settings && typeof settings === "object" ? settings : {};
  let query;
  try { query = new URLSearchParams(search || ""); } catch { query = new URLSearchParams(); }
  const out = {};
  for (const option of OPTIONS) {
    let value = parseOptionValue(option, query.get(option.param));
    if (value === undefined) value = parseOptionValue(option, s[option.key]);
    out[option.param] = value === undefined ? option.default : value;
  }
  return out;
}

// ---- the goo's colour ---------------------------------------------------------------------------

// WCAG contrast of a colour against black (the same rule the Glass view uses).
export function contrastOnBlack(hex) {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const [red, green, blue] = channels;
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05) / 0.05;
}

// The goo must stand off the wallpaper: a colour that reads on black, like the sung words of the
// other views.
export const MIN_CONTRAST = 6;

// The song's colour for the goo: the first of the accent and its palette that reads well on a dark
// screen, else the accent lifted halfway to white.
export function songHighlight(accent, palette) {
  const colors = [accent, ...(Array.isArray(palette) ? palette : [])]
    .filter((value) => typeof value === "string" && HEX.test(value));
  const themeColor = colors.find((value) => contrastOnBlack(value) >= MIN_CONTRAST);
  return themeColor ?? (colors.length ? `color-mix(in srgb, ${colors[0]} 45%, white)` : "#fff");
}

// The goo's colour: the option, resolved against the song (or fixed) accent.
export function highlightFor(option, accent, palette) {
  if (option === "white") return "#fff";
  if (typeof option === "string" && HEX.test(option)) {
    return contrastOnBlack(option) >= MIN_CONTRAST ? option.toLowerCase() : `color-mix(in srgb, ${option.toLowerCase()} 45%, white)`;
  }
  return songHighlight(accent, palette);
}
