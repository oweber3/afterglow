// The Kinetic view's own options, in the order the quick panel shows them. Each is a choice or
// a switch, so the quick panel (web/shared/quickpanel.js) can show it as it is. Pure, no DOM.
// optionstore.js works out each value (URL parameter, backend setting, local choice, default).

const choice = (key, label, values, def, extra = {}) =>
  ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def, ...extra });
const toggle = (key, label, def, extra = {}) => ({ key, label, kind: "toggle", default: def, ...extra });

export const CARD_VALUES = [["always", "Always"], ["start", "At start"], ["off", "Off"]];

export const OPTIONS = Object.freeze([
  // Off by default: Kinetic's default look stays exactly as it was (the owner's wish).
  choice("kinetic_card", "Song card", CARD_VALUES, "off",
    { group: "Song card", help: "The song and artist at the top: always, or for the first few seconds of each song" }),
  choice("kinetic_card_place", "Card position", [["left", "Left"], ["center", "Centre"]], "left",
    { group: "Song card", help: "Where the song card sits along the top" }),
  toggle("kinetic_card_art", "Cover in card", true, { group: "Song card", help: "The album cover beside the song name" }),
  choice("kinetic_entrance", "Entrance", [["rise", "Rise"], ["zoom", "Zoom"], ["slide", "Slide"]], "rise",
    { group: "Words", help: "How each new word comes in" }),
  choice("kinetic_speed", "Speed", [["calm", "Calm"], ["normal", "Normal"], ["snappy", "Snappy"]], "normal",
    { group: "Words", help: "How quickly words spring into place" }),
  choice("kinetic_history", "Earlier words", [["0", "None"], ["1", "One"], ["3", "Three"]], "3",
    { group: "Words", help: "How many of the line's earlier words stay above the current one" }),
  choice("kinetic_position", "Word position", [["middle", "Middle"], ["lower", "Lower"]], "middle",
    { group: "Words", help: "Where the current word sits on screen" }),
  choice("kinetic_colour", "Word colour", [["accent", "Accent"], ["palette", "Palette"], ["white", "White"]], "accent",
    { group: "Look", help: "Accent: the song's colour. Palette: each word takes the next album colour" }),
  choice("kinetic_glow", "Glow", [["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]], "soft",
    { group: "Look", help: "The light around the words" }),
  toggle("kinetic_blur", "Motion blur", true, { group: "Look", help: "Soft blur while words move. Off uses less graphics power" }),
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

// ---- what the options mean (used by kinetic.js) --------------------------------

// Spring stiffness factor for each speed. Damping is scaled by its square root so the springs
// keep the same bounce, only faster or slower.
export const SPEED = { calm: 0.55, normal: 1, snappy: 1.7 };
export function springFor(speed, stiffness, damping) {
  const f = SPEED[speed] || 1;
  return { stiffness: stiffness * f, damping: damping * Math.sqrt(f) };
}

// Opacity factor for a word at `slot` (0 = current) with `history` earlier words kept: words past
// the last kept slot fade out over one slot as they move up.
export function historyFade(slot, history) {
  const h = Number(history);
  if (!(h >= 0)) return 1;
  const v = h + 1 - slot;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

// Vertical offset of the current word, in vmin from the middle.
export const POSITION_Y = { middle: 6, lower: 16 };

// The enter animation of a word: progress sp (a spring, 0 -> 1 with overshoot) for an entrance
// style. Returns scale, x and y (fractions of the drift distance; y down is positive).
export function entranceAt(style, sp) {
  if (style === "zoom") return { sc: 1.45 - 0.45 * sp, x: 0, y: 0 };
  if (style === "slide") return { sc: 0.85 + 0.15 * sp, x: 2.4 * (1 - sp), y: 0 };
  return { sc: 0.6 + 0.4 * sp, x: 0, y: 1 - sp };   // rise
}

// The colour of word i of a line: the accent, white, or the palette in turn.
export function wordColour(mode, i, accent, palette) {
  if (mode === "white") return "#ffffff";
  if (mode === "palette" && Array.isArray(palette) && palette.length) return palette[i % palette.length];
  return accent;
}
