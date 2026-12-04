// Look options of the Constellation view. They arrive as settings fields (constellation_*);
// a URL parameter overrides each one, for testing (?card=plate&stars=six). Pure, no DOM.
// Every default is the view's look before these options existed (no song card, 4-point stars,
// album colours, normal sky with drift, lines staying 2.1 s, no ghost line).

const choice = (key, param, label, help, values, def) =>
  ({ key, param, label, help, kind: "choice", values: values.map(([value, l]) => ({ value, label: l })), default: def });
const toggle = (key, param, label, help, def) => ({ key, param, label, help, kind: "toggle", default: def });

export const OPTIONS = [
  choice("constellation_card", "card", "Song card", "The star-chart plate with the cover, title and artist at the top",
    [["off", "Off"], ["plate", "Plate"], ["minimal", "Minimal"]], "off"),
  choice("constellation_card_position", "cardpos", "Card position", "Where the song card sits along the top",
    [["left", "Left"], ["center", "Centre"], ["right", "Right"]], "center"),
  choice("constellation_colors", "colors", "Colours", "The glow of the newest star and the tint of links and words",
    [["album", "Album"], ["ice", "Ice"], ["gold", "Gold"], ["rose", "Rose"], ["mono", "Mono"]], "album"),
  choice("constellation_star_shape", "stars", "Star shape", "How each word's star is drawn",
    [["four", "4-point"], ["six", "6-point"], ["dot", "Dot"]], "four"),
  choice("constellation_star_size", "starsize", "Star size", "The size of the stars",
    [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "medium"),
  choice("constellation_label_size", "labelsize", "Word size", "The size of the words under the stars",
    [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "medium"),
  choice("constellation_links", "links", "Links", "The lines joining one word's star to the next",
    [["solid", "Solid"], ["dashed", "Dashed"], ["none", "None"]], "solid"),
  choice("constellation_link_brightness", "linkglow", "Link brightness", "How bright the links between the stars are",
    [["faint", "Faint"], ["normal", "Normal"], ["bright", "Bright"]], "normal"),
  choice("constellation_sky", "sky", "Sky stars", "How many small stars fill the sky behind the lyrics",
    [["none", "None"], ["sparse", "Sparse"], ["normal", "Normal"], ["dense", "Dense"]], "normal"),
  toggle("constellation_drift", "drift", "Sky motion", "The sky drifts slowly and its stars twinkle", true),
  choice("constellation_linger", "linger", "Line stays", "How long a finished line stays before it fades",
    [["short", "Short"], ["normal", "Normal"], ["long", "Long"]], "normal"),
  toggle("constellation_ghost", "ghost", "Keep last line", "The previous line stays as a faint constellation behind the current one", false),
];

const name = (o) => o.param;

function toggleFromUrl(v) {
  if (v == null) return undefined;
  const s = String(v).toLowerCase();
  if (s === "1" || s === "on" || s === "true") return true;
  if (s === "0" || s === "off" || s === "false") return false;
  return undefined;
}
function valid(o, v) {
  if (o.kind === "toggle") return typeof v === "boolean";
  return o.values.some((x) => x.value === v);
}
function getParam(params, p) {
  if (!params) return null;
  if (typeof params.get === "function") return params.get(p);
  return Object.prototype.hasOwnProperty.call(params, p) ? params[p] : null;
}

// { card, cardpos, colors, ... }: the URL parameter if valid, then the settings field if
// valid, then the default.
export function readOptions(settings, params) {
  const out = {};
  for (const o of OPTIONS) {
    let v = getParam(params, o.param);
    if (o.kind === "toggle") v = toggleFromUrl(v);
    if (!valid(o, v)) v = settings ? settings[o.key] : undefined;
    if (!valid(o, v)) v = o.default;
    out[name(o)] = v;
  }
  return out;
}

// ---- what the values mean (numbers the view uses) ----

export const STAR_SIZE = { small: 0.78, medium: 1, large: 1.28 };
export const LABEL_SIZE = { small: 0.82, medium: 1, large: 1.22 };
export const LINK_ALPHA = { faint: 0.45, normal: 1, bright: 1.6 };
export const SKY_COUNT = { none: 0, sparse: 80, normal: 170, dense: 300 };
export const SKY_MAX = 300;
export const LINGER_MS = { short: 800, normal: 2100, long: 4500 };
// star points (0: a round dot)
export const STAR_POINTS = { four: 4, six: 6, dot: 0 };

// Colour themes. accent: the glow and the newest star's core; link: the lines;
// label: the earlier words; core: the dot in the newest star. "album" takes the accent
// from the song (or the user's fixed accent colour).
export const THEMES = {
  album: { accent: null, link: "#aab8ff", label: "#dfe4ff", halo: "#b9c6ff" },
  ice: { accent: "#8fd3ff", link: "#9cc6ff", label: "#dcefff", halo: "#a8d8ff" },
  gold: { accent: "#ffc861", link: "#e6c48a", label: "#fff0d2", halo: "#ffd998" },
  rose: { accent: "#ff8fb1", link: "#e8a4c0", label: "#ffe2ec", halo: "#ffb8cf" },
  mono: { accent: "#ffffff", link: "#c4c7d0", label: "#ececf2", halo: "#d8dbe4" },
};
export const FALLBACK_ACCENT = "#ffd9a0";

// The colours to draw with, for a theme and the song's accent (may be missing).
export function themeColors(theme, songAccent) {
  const t = THEMES[theme] || THEMES.album;
  const accent = t.accent || (typeof songAccent === "string" && /^#[0-9a-f]{6}$/i.test(songAccent) ? songAccent.toLowerCase() : FALLBACK_ACCENT);
  // the newest star's core: the accent, except on mono (white on white) where it is a cool grey
  const core = theme === "mono" ? "#8d93a3" : accent;
  return { accent, link: t.link, label: t.label, halo: t.halo, core };
}
