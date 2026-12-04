// Look options of the Cascade view. They are chosen in the app's settings window and arrive on
// the feed's `settings` message; a URL parameter overrides each one (for testing, e.g. ?card=off).
// Pure, no DOM: cascade.js turns the values into CSS variables, classes and cached numbers.

const choice = (pairs) => pairs.map(([value, label]) => ({ value, label }));

export const OPTIONS = [
  {
    key: "cascade_card", param: "card", label: "Song card", kind: "choice",
    help: "The cover, title and artist of the song playing",
    values: choice([["off", "Off"], ["glass", "Glass"], ["minimal", "Minimal"]]),
    default: "off",
  },
  {
    key: "cascade_card_position", param: "cardpos", label: "Card position", kind: "choice",
    help: "Where the song card sits; bottom shares the player bar's strip on wide screens",
    values: choice([["top-left", "Top left"], ["top", "Top"], ["top-right", "Top right"], ["bottom-left", "Bottom left"]]),
    default: "top-left",
  },
  {
    key: "cascade_size", param: "size", label: "Current line size", kind: "choice",
    help: "How big the line being sung is drawn",
    values: choice([["small", "Small"], ["medium", "Medium"], ["large", "Large"]]),
    default: "medium",
  },
  {
    key: "cascade_echo", param: "echo", label: "Previous line", kind: "choice",
    help: "How clearly the line just sung stays below the current one",
    values: choice([["off", "Hidden"], ["faint", "Faint"], ["clear", "Clear"]]),
    default: "faint",
  },
  {
    key: "cascade_spacing", param: "spacing", label: "Line spacing", kind: "choice",
    help: "Space between the stepped rows of a line",
    values: choice([["tight", "Tight"], ["normal", "Normal"], ["airy", "Airy"]]),
    default: "normal",
  },
  {
    key: "cascade_underline", param: "underline", label: "Underline", kind: "choice",
    help: "The line that sweeps under the words as they are sung",
    values: choice([["sweep", "Glowing sweep"], ["line", "Simple line"], ["off", "Off"]]),
    default: "sweep",
  },
  {
    key: "cascade_highlight", param: "highlight", label: "Word highlight", kind: "choice",
    help: "How the word being sung stands out",
    values: choice([["glow", "Glow"], ["color", "Colour"], ["none", "None"]]),
    default: "glow",
  },
  {
    key: "cascade_glow", param: "glow", label: "Glow strength", kind: "choice",
    help: "Brightness of the glow around words and behind the lyrics",
    values: choice([["off", "Off"], ["soft", "Soft"], ["normal", "Normal"], ["strong", "Strong"]]),
    default: "normal",
  },
  {
    key: "cascade_theme", param: "theme", label: "Colours", kind: "choice",
    help: "Follow the album colours or use a fixed colour theme",
    values: choice([["album", "Album"], ["warm", "Warm"], ["cool", "Cool"], ["mono", "Mono"]]),
    default: "album",
  },
  {
    key: "cascade_movement", param: "movement", label: "Movement", kind: "choice",
    help: "How much words bounce and lines tilt as they arrive and leave",
    values: choice([["calm", "Calm"], ["normal", "Normal"], ["lively", "Lively"]]),
    default: "normal",
  },
  {
    key: "cascade_case", param: "case", label: "Letter case", kind: "choice",
    help: "Show lyrics as written, in capitals or in small letters",
    values: choice([["as-is", "As written"], ["upper", "CAPITALS"], ["lower", "small"]]),
    default: "as-is",
  },
];

const TRUE_WORDS = ["1", "on", "true", "yes"];
const FALSE_WORDS = ["0", "off", "false", "no"];

// One option's value from a raw input (URL string or settings field); undefined when invalid.
export function parseOptionValue(opt, raw) {
  if (opt.kind === "toggle") {
    if (typeof raw === "boolean") return raw;
    if (typeof raw === "string") {
      const s = raw.trim().toLowerCase();
      if (TRUE_WORDS.includes(s)) return true;
      if (FALSE_WORDS.includes(s)) return false;
    }
    return undefined;
  }
  if (typeof raw !== "string") return undefined;
  return opt.values.some((v) => v.value === raw) ? raw : undefined;
}

// { [param]: value } for every option: the URL parameter wins if valid, then settings[key] if
// valid, then the default. `params` is a URLSearchParams, a plain object or nothing.
export function readOptions(settings, params) {
  const fromUrl = (name) => {
    if (!params) return undefined;
    if (typeof params.get === "function") {
      const v = params.get(name);
      return v === null ? undefined : v;
    }
    return params[name];
  };
  const out = {};
  for (const opt of OPTIONS) {
    let v = parseOptionValue(opt, fromUrl(opt.param));
    if (v === undefined) v = parseOptionValue(opt, settings ? settings[opt.key] : undefined);
    out[opt.param] = v === undefined ? opt.default : v;
  }
  return out;
}

// ---- what each value means to the drawing code ----

export const SIZE_SCALE = { small: 0.82, medium: 1, large: 1.16 };
export const ECHO_GAIN = { off: 0, faint: 1, clear: 1.75 };
export const ROW_PITCH = { tight: 1.26, normal: 1.4, airy: 1.58 };
export const GLOW_GAIN = { off: 0, soft: 0.5, normal: 1, strong: 1.55 };
// word bounce, emphasis lift and block tilt are scaled by this
export const MOVEMENT_GAIN = { calm: 0.4, normal: 1, lively: 1.45 };

// Fixed colour themes, in the shape pickColors() reads (album = the track's own colours).
export const THEMES = {
  warm: { color: "#ff9a3c", palette: ["#ff9a3c", "#d9502e", "#ffd9a0"] },
  cool: { color: "#4fb0ff", palette: ["#4fb0ff", "#6a5cff", "#b8f1ff"] },
  mono: { color: "#dcdce4", palette: ["#dcdce4", "#8c8c98", "#ffffff"] },
};

// The colours to draw with: a fixed theme, or the album's (accent = accentFor(track, settings),
// which already applies the user's fixed accent colour).
export function themeColors(theme, track, accent) {
  if (THEMES[theme]) return THEMES[theme];
  if (!track) return null;
  return { color: accent ? accent.color : track.color, palette: accent ? accent.palette : track.palette };
}

// Where the card really goes: bottom-left only fits beside the player bar on a wide screen
// (the bar is about 0.62 x the short side wide, centred); otherwise it moves to the top left.
export function cardPlacement(position, W, H) {
  if (position !== "bottom-left") return position;
  const minDim = Math.min(W, H);
  const room = W / 2 - 0.37 * minDim;   // from the left edge to the bar, minus margins
  return room >= 0.42 * minDim ? "bottom-left" : "top-left";
}
