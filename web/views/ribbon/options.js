// The Ribbon view's own options, in the order the quick panel shows them. Each is a choice or a
// switch, so the quick panel (web/shared/quickpanel.js) can show it as it is. Pure, no DOM.
// optionstore.js works out each value (URL parameter, backend setting, local choice, default).

const choice = (key, label, values, def, extra = {}) =>
  ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def, ...extra });
const toggle = (key, label, def, extra = {}) => ({ key, label, kind: "toggle", default: def, ...extra });

export const OPTIONS = Object.freeze([
  choice("ribbon_card", "Song card", [["always", "Always"], ["start", "At start"], ["off", "Off"]], "always",
    { group: "Song card", help: "The song and artist at the top on a small ribbon of their own: always, or for the first few seconds of each song" }),
  choice("ribbon_card_place", "Card position", [["left", "Left"], ["center", "Centre"]], "left",
    { group: "Song card", help: "Where the song card sits along the top" }),
  toggle("ribbon_card_progress", "Song progress", true,
    { group: "Song card", help: "The card's ribbon lights up as the song plays" }),
  choice("ribbon_wave", "Wave", [["flat", "Flat"], ["gentle", "Gentle"], ["deep", "Deep"]], "gentle",
    { group: "Ribbon", help: "How far the lines curve" }),
  choice("ribbon_trail", "Trail", [["off", "Off"], ["thin", "Thin"], ["normal", "Normal"], ["bold", "Bold"]], "normal",
    { group: "Ribbon", help: "The coloured trail under the words" }),
  choice("ribbon_head", "Light at the tip", [["off", "Off"], ["soft", "Soft"], ["bright", "Bright"]], "soft",
    { group: "Ribbon", help: "The glow where the trail reaches the word being sung" }),
  toggle("ribbon_idle", "Ribbon between lines", true,
    { group: "Ribbon", help: "A faint ribbon keeps moving in the gaps between lines" }),
  choice("ribbon_speed", "Speed", [["calm", "Calm"], ["normal", "Normal"], ["snappy", "Snappy"]], "normal",
    { group: "Words", help: "How quickly lines slide in and out" }),
  toggle("ribbon_lift", "Lift the sung word", true,
    { group: "Words", help: "The word being sung rises a little off the curve" }),
  choice("ribbon_sung", "Sung words", [["white", "White"], ["accent", "Accent"], ["dim", "Dimmed"]], "white",
    { group: "Words", help: "The colour of words already sung" }),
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

// ---- what the options mean (used by ribbon.js) --------------------------------

// Curve amplitude as a fraction of the screen height: [landscape, portrait].
export const WAVE = { flat: [0.018, 0.008], gentle: [0.05, 0.02], deep: [0.085, 0.034] };
export function waveAmplitude(wave, H, portrait) {
  const w = WAVE[wave] || WAVE.gentle;
  return (portrait ? w[1] : w[0]) * H;
}

// Trail line width factor.
export const TRAIL = { off: 0, thin: 0.55, normal: 1, bold: 1.7 };

// The glow at the trail's tip: [inner radius, inner alpha, halo radius, halo alpha] in units of
// the type size, or null for none. "bright" is the earlier look; "soft" is smaller and keeps
// the halo off the neighbouring words.
export const HEAD = {
  off: null,
  soft: [0.55, 0.8, 1.05, 0.14],
  bright: [0.8, 0.85, 1.9, 0.22],
};

// Slide spring for a speed (stiffness scaled; damping by its square root, so the same bounce).
export const SPEED = { calm: 0.55, normal: 1, snappy: 1.7 };
export function springFor(speed, stiffness, damping) {
  const f = SPEED[speed] || 1;
  return { stiffness: stiffness * f, damping: damping * Math.sqrt(f) };
}
