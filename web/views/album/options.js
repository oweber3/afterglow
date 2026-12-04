// The Album view's own look options. They are chosen in the app's settings window and arrive
// on the feed's `settings` message (key = album_<name>); a URL parameter overrides each one
// for testing (?layout=card&glow=strong&controls=off). Pure, no DOM.
//
// kind "choice": one of `values`; kind "toggle": a boolean (from the URL: 1/0, on/off,
// true/false). The first entry of each list is not necessarily the default: see `default`.
// Every default is the view's look from before these options existed.

const choice = (key, param, label, help, values, def) => ({
  key, param, label, help, kind: "choice",
  values: values.map(([value, text]) => ({ value, label: text })), default: def,
});
const toggle = (key, param, label, help, def) => ({ key, param, label, help, kind: "toggle", default: def });

export const OPTIONS = Object.freeze([
  choice("album_layout", "layout", "Layout", "A big cover, or a song card at the top with the lyrics filling the screen",
    [["cover", "Big cover"], ["card", "Card and lyrics"]], "cover"),
  choice("album_cover_size", "cover", "Cover size", "How big the cover is",
    [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "medium"),
  choice("album_corners", "corners", "Cover corners", "The shape of the cover",
    [["square", "Square"], ["soft", "Soft"], ["round", "Round"], ["circle", "Circle"]], "soft"),
  choice("album_glow", "glow", "Glow", "The coloured light behind the cover",
    [["off", "Off"], ["soft", "Soft"], ["normal", "Normal"], ["strong", "Strong"]], "normal"),
  choice("album_colors", "colors", "Colours", "Follow the album, or one fixed colour theme",
    [["album", "Follow the album"], ["mono", "Mono"], ["ember", "Ember"], ["ocean", "Ocean"],
      ["violet", "Violet"], ["forest", "Forest"]], "album"),
  choice("album_align", "align", "Song details", "Title, artist and album under the cover, centred or on the left",
    [["center", "Centred"], ["left", "Left"]], "center"),
  toggle("album_show_album", "album", "Album name", "Show the album under the artist", false),
  toggle("album_progress", "progress", "Progress bar", "Show the time bar", true),
  toggle("album_controls", "controls", "Player buttons", "Show play, pause, skip, shuffle and repeat", true),
  choice("album_lyrics_size", "lyricsize", "Lyrics size", "Text size of the lyrics",
    [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "medium"),
  choice("album_lyrics_dim", "lyricdim", "Other lines", "How bright the lyric lines around the sung one are",
    [["faint", "Faint"], ["normal", "Normal"], ["bright", "Bright"]], "normal"),
  choice("album_card_style", "card", "Card style", "The song card's surface in the card layout",
    [["glass", "Glass"], ["tint", "Album tint"], ["clear", "Clear"]], "glass"),
  toggle("album_idle_text", "idle", "Nothing playing note", "Show a note while nothing is playing", true),
].map(Object.freeze));

const TRUE = new Set(["1", "on", "true", "yes"]);
const FALSE = new Set(["0", "off", "false", "no"]);

// One option's value from a raw input, or undefined when it is not valid for that option.
export function parseValue(option, raw, fromUrl = false) {
  if (option.kind === "toggle") {
    if (typeof raw === "boolean") return raw;
    if (fromUrl && typeof raw === "string") {
      const s = raw.trim().toLowerCase();
      if (TRUE.has(s)) return true;
      if (FALSE.has(s)) return false;
    }
    return undefined;
  }
  return option.values.some((v) => v.value === raw) ? raw : undefined;
}

// { [param]: value } for every option: the URL parameter if valid, then settings[key] if
// valid, then the default. `params`: URLSearchParams, a plain object, or nothing.
export function readOptions(settings, params) {
  const s = settings && typeof settings === "object" ? settings : {};
  const get = (name) => {
    if (!params) return undefined;
    if (typeof params.get === "function") { const v = params.get(name); return v === null ? undefined : v; }
    return params[name];
  };
  const out = {};
  for (const o of OPTIONS) {
    let v = parseValue(o, get(o.param), true);
    if (v === undefined) v = parseValue(o, s[o.key]);
    out[o.param] = v === undefined ? o.default : v;
  }
  return out;
}

// ---- what the options turn into (numbers and colours album.js and album.css use) ----

// Fixed colour themes: three colours each, like a track's palette (glow, accent, placeholder).
export const THEMES = Object.freeze({
  mono: ["#9a9aa6", "#55555f", "#c4c4ce"],
  ember: ["#ff7a3d", "#c2410c", "#ffb347"],
  ocean: ["#3aa0ff", "#1559a8", "#5eead4"],
  violet: ["#9d6bff", "#5b2bb5", "#f472b6"],
  forest: ["#4ade80", "#1f7a45", "#bef264"],
});
// The palette to show: a theme's, or null to follow the album.
export function themePalette(colors) {
  return Object.prototype.hasOwnProperty.call(THEMES, colors) ? THEMES[colors].slice() : null;
}

// Glow: opacity of the glow at rest (0 = off, nothing drawn) and its size (times the cover's side).
export const GLOW = Object.freeze({
  off: Object.freeze({ on: 0, size: 1.9 }),
  soft: Object.freeze({ on: 0.42, size: 1.6 }),
  normal: Object.freeze({ on: 0.75, size: 1.9 }),
  strong: Object.freeze({ on: 1, size: 2.3 }),
});

// Cover corner radius in px for a cover `side` px wide on a window whose smaller side is
// `vmin100` px (album.css uses the same values in vmin).
export const CORNER_VMIN = Object.freeze({ square: 0.6, soft: 3, round: 6 });
export function cornerRadiusPx(corners, side, vmin100) {
  if (corners === "circle") return side / 2;
  const v = CORNER_VMIN[corners] ?? CORNER_VMIN.soft;
  return Math.min(side / 2, (v * vmin100) / 100);
}

// What album.js writes for a set of options (readOptions' result): data-* attributes on
// <body> that album.css and card.css style by, and CSS variables on :root.
export function lookOf(o) {
  const glow = GLOW[o.glow] || GLOW.normal;
  return {
    data: {
      layout: o.layout, cover: o.cover, corners: o.corners, glow: o.glow, align: o.align,
      lyrsize: o.lyricsize, lyrdim: o.lyricdim, card: o.card,
      progress: o.progress ? "on" : "off", idletext: o.idle ? "on" : "off",
    },
    vars: { "--glow-on": String(glow.on), "--glow-size": String(glow.size) },
  };
}
