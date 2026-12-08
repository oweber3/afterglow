// Header and background options of the bubbles view. They are chosen in the app's settings
// window and arrive on the feed's `settings` message; a URL parameter overrides them (for
// testing). Pure, no DOM.
export const HEADER_VALUES = ["song", "clock", "both", "none"];
export const BG_VALUES = ["black", "art", "color", "pools", "cover"];

// URL parameter, then the settings field, then the default (the first value).
export function pickOption(values, fromUrl, fromSettings) {
  if (values.includes(fromUrl)) return fromUrl;
  if (values.includes(fromSettings)) return fromSettings;
  return values[0];
}

// localStorage keys an earlier version used for a per-monitor choice: to be removed.
export function staleKeys(keys) {
  return keys.filter((k) => /^afterglow\.bubbles\.(header|background)\./.test(k));
}

// Clicking the header steps through every option: song, clock, both, none, song, ...
// ("none" leaves an empty strip; a click there brings the song back).
const CLICK_CYCLE = ["song", "clock", "both", "none"];
export function nextHeader(current) {
  const i = CLICK_CYCLE.indexOf(current);
  return CLICK_CYCLE[(i + 1) % CLICK_CYCLE.length];
}

// ---- look options ---------------------------------------------------------------
// Each option: its setting key, the URL parameter that overrides it (for testing), a label and
// one line of help for the settings window, and its values (the first listed is not
// necessarily the default: see `default`). Read with readOptions(settings, params).
const choice = (key, param, label, help, values, def) =>
  ({ key, param, label, help, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def });
const toggle = (key, param, label, help, def) => ({ key, param, label, help, kind: "toggle", default: def });

export const OPTIONS = Object.freeze([
  choice("bubbles_card_style", "card", "Song card", "How the song looks at the top of the chat",
    [["row", "Side by side"], ["stack", "Contact"], ["compact", "Compact"]], "row"),
  toggle("bubbles_card_album", "album", "Album name", "Show the album under the artist in the song card", false),
  choice("bubbles_theme", "theme", "Bubble color", "The color of the sung side's bubbles",
    [["classic", "Blue"], ["album", "Album color"], ["gradient", "Album gradient"], ["green", "Green"], ["mono", "Gray"]], "classic"),
  choice("bubbles_bounce", "bounce", "Bounce", "How much the words and bubbles bounce as they're sung",
    [["calm", "Calm"], ["normal", "Normal"], ["lively", "Lively"]], "normal"),
  toggle("bubbles_duet_sides", "duet", "Singers on their own sides",
    "A duet gives each singer a side and their own bubble color", true),
  toggle("bubbles_backing", "backing", "Backing vocals",
    "Backing vocals get a small bubble of their own", false),
  toggle("bubbles_timestamp", "stamp", "Time stamp",
    "The time over the first bubble, and again after a long silence", false),
  toggle("bubbles_pause_sides", "pause", "Sides by pause",
    "Lines swap sides after a pause, never more than three in a row", false),
]);

const TRUE = new Set(["1", "on", "true", "yes"]), FALSE = new Set(["0", "off", "false", "no"]);
function readOne(o, fromUrl, fromSettings) {
  if (o.kind === "toggle") {
    const u = fromUrl == null ? "" : String(fromUrl).toLowerCase();
    if (TRUE.has(u)) return true;
    if (FALSE.has(u)) return false;
    return typeof fromSettings === "boolean" ? fromSettings : o.default;
  }
  const ok = (v) => o.values.some((x) => x.value === v);
  if (ok(fromUrl)) return fromUrl;
  if (ok(fromSettings)) return fromSettings;
  return o.default;
}

// { [param]: value } for every option: URL parameter, then the setting, then the default.
// `params` is a URLSearchParams (or anything with get()), `settings` the feed's settings.
export function readOptions(settings, params) {
  const s = settings || {};
  const out = {};
  for (const o of OPTIONS) out[o.param] = readOne(o, params && params.get ? params.get(o.param) : null, s[o.key]);
  return out;
}

// Bubbles on screen, newest included (bubbles_history is retired: always "Some").
export function visibleCount(portrait) {
  return portrait ? 7 : 4;
}
// Multiplier of the word hop and bubble bump for the "Bounce" option.
export function bounceScale(bounce) {
  return bounce === "calm" ? 0.45 : bounce === "lively" ? 1.6 : 1;
}

// Text colour on a bubble of colour `hex` (or the mean of a gradient's colours): white unless
// the bubble is too light for it, then near-black. Pure.
export function inkFor(hexes) {
  const list = (Array.isArray(hexes) ? hexes : [hexes]).filter((h) => /^#[0-9a-f]{6}$/i.test(h || ""));
  if (!list.length) return "#ffffff";
  const lum = (h) => {
    const n = parseInt(h.slice(1), 16);
    const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const L = list.reduce((a, h) => a + lum(h), 0) / list.length;
  // white, as on the classic blue bubble, while it keeps large-text contrast (3:1); else
  // whichever of white and #111 reads better
  const cw = 1.05 / (L + 0.05), cb = (L + 0.05) / (0.0056 + 0.05);
  return cw >= 3 || cw >= cb ? "#ffffff" : "#111111";
}

// Lighter tint of a hex colour, for ripple rings.
export function tint(hex, k) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return "#c8c8d0";
  const n = parseInt(m[1], 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (255 - v) * k));
  return `rgb(${c.join(",")})`;
}

// ---- who sits on which side (pure) ---------------------------------------
// "Sides by pause" (bubbles_pause_sides): lines swap sides after a pause, and never more than
// three in a row sit on one side; between those two rules a seeded coin decides.
export const SIDE_GAP_MS = 700;
export const SIDE_RUN = 3;
export const SIDE_CHANCE = 0.25;
// "Time stamp" (bubbles_timestamp): a stamp over the song's first bubble, and after a silence.
export const STAMP_GAP_MS = 12000;
// Delivered -> Read: how long the other side types before the receipt says Read.
export const READ_MS = 350;

const SIDE_SALT = 0x4d51;

// A deterministic 0..1 from a whole number: an unsigned 32-bit hash, every step ending with
// >>> 0. A signed hash (the concept's first try) went negative, so every coin "fired" and the
// side rule never showed.
export function seeded01(n) {
  let h = Math.round(n) >>> 0;
  h = Math.imul(h ^ SIDE_SALT, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// One seed per song, from its id: the same song always lays its sides out the same.
export function songSeed(id) {
  let h = 0x811c9dc5;
  const s = String(id == null ? "" : id);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

// When a line stops being sung: sung_end_ms, else its last word's end, else end_ms (never
// past end_ms). end_ms alone runs on to the next line, so it hides the pause. Pure.
export function sungEndOf(line) {
  const end = line.end_ms;
  if (Number.isFinite(line.sung_end_ms)) return Math.min(line.sung_end_ms, end);
  const w = Array.isArray(line.words) && line.words.length ? line.words[line.words.length - 1] : null;
  return w && Number.isFinite(w.end_ms) ? Math.min(w.end_ms, end) : end;
}

// The side each real line sits on, in the order the lines are sung: 0 left, 1 right.
// `lines` are the lines with words, each {start_ms, end_ms, singer}. A duet with `duetSides`
// gives each singer a side; with it off the view lays out as if there were no duet. Without
// `pauseSides`, strict alternation as before. Pure.
export function sidePlan(lines, { duet = false, duetSides = true, pauseSides = false, seed = 0 } = {}) {
  const sung = Array.isArray(lines) ? lines : [];
  if (duet && duetSides) return sung.map((l) => Number(l.singer === 2));
  const sides = [];
  let side = 0, run = 0, prevEnd = null;
  for (let i = 0; i < sung.length; i++) {
    const line = sung[i];
    if (prevEnd !== null) {
      const quiet = line.start_ms - prevEnd;
      const coin = seeded01((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
      const flip = pauseSides ? quiet >= SIDE_GAP_MS || run >= SIDE_RUN || coin < SIDE_CHANCE : true;
      if (flip) { side = side ? 0 : 1; run = 0; }
    }
    run += 1;
    prevEnd = sungEndOf(line);
    sides.push(side);
  }
  return sides;
}

// Which lines get a time stamp over their bubble: the song's first one, and any line that
// comes after STAMP_GAP_MS of quiet. Same input as sidePlan. Pure.
export function stampPlan(lines) {
  let prevEnd = null;
  return (Array.isArray(lines) ? lines : []).map((line) => {
    const stamp = prevEnd === null || line.start_ms - prevEnd >= STAMP_GAP_MS;
    prevEnd = sungEndOf(line);
    return stamp;
  });
}

// Backing vocals (bubbles_backing): whether a line's backing vocal gets a smaller bubble of
// its own. Off, the line behaves as if it had none.
export function backingBubble(line, backing) {
  return !!backing && Array.isArray(line && line.bg && line.bg.words) && line.bg.words.length > 0;
}

// ...and whether that backing vocal brings the line in before its own words start. Off, never.
export function appearsEarly(line, pos, backing) {
  const at = line && line.bg ? line.bg.start_ms : undefined;
  return !!backing && at != null && at <= pos;
}

// Bubble colours for `theme` ("classic", "album", "gradient", "green", "mono") given
// `ac = accentFor(track, settings)`. Classic, green and mono ignore the album/accent colour.
export function themeColors(theme, ac) {
  const hex = (c) => (/^#[0-9a-f]{6}$/i.test(c || "") ? c : null);
  const accent = hex(ac && ac.color) || "#0a84ff";
  const pal = (Array.isArray(ac && ac.palette) ? ac.palette : []).map(hex).filter(Boolean);
  let bg = "", tail = "", ink = "", ring = "#d6ebff";
  if (theme === "album") { bg = tail = accent; ink = inkFor(accent); ring = tint(accent, 0.7); }
  else if (theme === "gradient") {
    const a = pal[0] || accent, b = pal[1] || pal[0] || accent;
    bg = `linear-gradient(160deg, ${a}, ${b})`; tail = b; ink = inkFor([a, b]); ring = tint(a, 0.7);
  } else if (theme === "green") { bg = tail = "#2fae55"; ink = "#ffffff"; ring = "#d4f5dd"; }
  else if (theme === "mono") { bg = tail = "#4a4a4f"; ink = "#ffffff"; ring = "#e5e5ea"; }
  let duetBg = bg, duetTail = tail, duetInk = ink;
  const second = pal[1] || pal[0] || accent;
  if (theme === "album") {
    duetBg = duetTail = second;
    duetInk = inkFor(second);
  } else if (theme === "gradient") {
    duetTail = pal[2] || second;
    duetBg = `linear-gradient(160deg, ${second}, ${duetTail})`;
    duetInk = inkFor([second, duetTail]);
  }
  const duetRing = theme === "album" || theme === "gradient" ? tint(second, 0.7) : ring;
  return { bg, tail, ink, ring, duetBg, duetTail, duetInk, duetRing };
}
