// The Neon view's own options, in the order the quick panel shows them. Each is a choice or a
// switch, so the quick panel (web/shared/quickpanel.js) can show it as it is. Pure, no DOM.
// optionstore.js works out each value (URL parameter, backend setting, local choice, default).

const choice = (key, label, values, def, extra = {}) =>
  ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def, ...extra });
const toggle = (key, label, def, extra = {}) => ({ key, label, kind: "toggle", default: def, ...extra });

export const OPTIONS = Object.freeze([
  choice("neon_card", "Song card", [["always", "Always"], ["start", "At start"], ["off", "Off"]], "always",
    { group: "Song card", help: "A small neon sign with the song and artist at the top: always, or for the first few seconds of each song" }),
  choice("neon_card_frame", "Card frame", [["tube", "Tube"], ["pill", "Pill"], ["none", "None"]], "tube",
    { group: "Song card", help: "The glowing tube around the song card" }),
  choice("neon_card_place", "Card position", [["center", "Centre"], ["left", "Left"]], "center",
    { group: "Song card", help: "Where the song card hangs along the top" }),
  choice("neon_colours", "Tube colours", [["album", "Album"], ["classic", "Classic"], ["mono", "One colour"]], "album",
    { group: "Tubes", help: "Album: the cover's colours. Classic: pink, cyan and amber. One colour: the accent only" }),
  choice("neon_glow", "Glow", [["soft", "Soft"], ["normal", "Normal"], ["intense", "Intense"]], "normal",
    { group: "Tubes", help: "How far the light spreads. Soft uses the least graphics power" }),
  choice("neon_flicker", "Flicker", [["off", "Off"], ["subtle", "Subtle"], ["lively", "Lively"]], "subtle",
    { group: "Tubes", help: "Off: words fade on. Subtle: a quick strike as each word lights. Lively: lit words buzz now and then too" }),
  toggle("neon_outline", "Unlit tubes", true, { group: "Tubes", help: "Show the glass outline of words not sung yet" }),
  choice("neon_wall", "Wall", [["brick", "Brick"], ["plain", "Plain"]], "brick",
    { group: "Wall", help: "The wall the sign hangs on" }),
  toggle("neon_wash", "Light on the wall", true, { group: "Wall", help: "The coloured glow the lit tubes throw on the wall" }),
]);

// Groups for the quick panel: the view's background (the first shared group) stays first.
export function panelGroups(shared, options = OPTIONS) {
  const own = [];
  for (const o of options) {
    let g = own.find((x) => x.title === o.group);
    if (!g) { g = { title: o.group, options: [] }; own.push(g); }
    g.options.push({ ...o, display: o.values && o.values.length > 3 ? "select" : undefined });
  }
  const [first, ...rest] = shared;
  return first && first.title === "" ? [first, ...own, ...rest] : [...own, ...shared];
}

// ---- what the options mean (used by neon.js) ----------------------------------

// Classic sign colours: hot pink, cyan, amber (the rows take them in turn).
export const CLASSIC = ["#ff3cac", "#2de2e6", "#ffb000"];

// The three row colours for a colour mode. `album` is what neon.js worked out from the song.
export function tubeColours(mode, album) {
  if (mode === "classic") return CLASSIC.slice();
  if (mode === "mono") return [album[0], album[0], album[0]];
  return album.slice(0, 3);
}

// The strike as a word lights: a fixed flicker over 120 ms ("subtle" and "lively"), or a plain
// 120 ms fade ("off"). e = ms since the word started.
const STRIKE = [[25, 0.85], [50, 0.12], [80, 1], [100, 0.45], [120, 1]];
export function strikeLevel(e, flicker) {
  if (e < 0) return 0;
  if (flicker === "off") return e >= 120 ? 1 : e / 120;
  for (const [t, v] of STRIKE) if (e < t) return v;
  return 1;
}

// "Lively": now and then one lit word buzzes (dips twice) for about 160 ms. Deterministic: a
// pure function of the time and the word, so it looks the same frozen or replayed.
export const BUZZ_PERIOD_MS = 1700;
export function buzzLevel(ms, seed) {
  if (!(ms >= 0)) return 1;
  const slot = Math.floor(ms / BUZZ_PERIOD_MS);
  let h = (slot * 2654435761 + seed * 40503) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  if (h % 7 !== 0) return 1;              // about one chance in seven per word per period
  const t = ms - slot * BUZZ_PERIOD_MS - (h % 900);
  if (t < 0 || t >= 160) return 1;
  return t < 40 ? 0.35 : t < 80 ? 0.9 : t < 110 ? 0.5 : 1;
}
