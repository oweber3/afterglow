// A small settings panel with only the look settings of the view on screen. Each view lists
// its options with quickOptions(view, own, lyrics) and mounts the panel with mountQuickPanel:
// a gear button on the hover player bar (bar.addButton) or an existing button (anchor).
// Changes apply at once through ag.setSettings (the global keys, as the settings window does).
// Pure helpers are exported first so they can be tested in Node without a browser.
import {
  BACKGROUNDS, LYRICS_FONTS, LYRICS_ALIGNS, TEXT_SCALE_MIN, TEXT_SCALE_MAX,
  backgroundMode, backgroundsFor, backgroundDefault, textScale, fixedAccent, accentFor,
} from "./prefs.js";
// Which options each view has, in order: the same list the settings window shows.
import VIEW_OPTIONS from "./data/viewoptions.json" with { type: "json" };
import { loadUITokens } from "./tokens.js";

const STYLE_ID = "afterglow-quickpanel-style";
export const IDLE_CLOSE_MS = 4000;
const RANGE_SEND_MS = 90;

// Labels as the settings window words them (electron/settings/renderer/index.html).
const BACKGROUND_VALUES = [["black", "Black"], ["cover", "Album art"], ["art", "Blurred album art"], ["color", "Album colours"]];
const FONT_VALUES = [["system", "System"], ["rounded", "Rounded"], ["clean", "Clean"], ["thin", "Thin"], ["serif", "Serif"], ["condensed", "Condensed"], ["heros", "Helvetica-like"]];
export const ACCENT_SWATCHES = [
  ["#ff5a5f", "Coral"], ["#ff9f1c", "Amber"], ["#f4d35e", "Gold"], ["#4ade80", "Green"],
  ["#22d3ee", "Cyan"], ["#8a8aff", "Violet"], ["#f472b6", "Pink"], ["#ffffff", "White"],
];

const choice = (key, label, values, def) => ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def });

// Every option a view may list, by setting key. `<view>_background` is made by backgroundOption.
export const OPTIONS = Object.freeze({
  motion_artwork: { key: "motion_artwork", label: "Motion artwork", kind: "toggle", default: true },
  motion_backgrounds: { key: "motion_backgrounds", label: "Live art in backgrounds", kind: "toggle", default: true },
  bubbles_header: choice("bubbles_header", "Header", [["song", "Song"], ["clock", "Clock"], ["both", "Both"], ["none", "None"]], "song"),
  bubbles_place_card: { key: "bubbles_place_card", label: "Place card", kind: "toggle", default: true },
  bubbles_map_moments: { key: "bubbles_map_moments", label: "Journey and mood maps", kind: "toggle", default: true },
  bubbles_clock_font: { ...choice("bubbles_clock_font", "Clock font", FONT_VALUES, "rounded"), display: "select" },
  bubbles_song_font: { ...choice("bubbles_song_font", "Song font", FONT_VALUES, "system"), display: "select" },
  lyrics_text_scale: { key: "lyrics_text_scale", label: "Text size", kind: "range", min: TEXT_SCALE_MIN, max: TEXT_SCALE_MAX, step: 0.05, default: 1 },
  lyrics_font: { ...choice("lyrics_font", "Lyric font", [["view", "View's own"], ...FONT_VALUES], "view"), display: "select" },
  lyrics_align: choice("lyrics_align", "Alignment", [["view", "View's own"], ["left", "Left"], ["center", "Centre"]], "view"),
  accent_color: { key: "accent_color", label: "Accent colour", kind: "accent", values: [{ value: "album", label: "Follow the album" }, ...ACCENT_SWATCHES.map(([value, label]) => ({ value, label }))], default: "album" },
});

// The hover player bar's own look, in every view's panel that opens from the bar (a panel opened
// from another button has none): how long the bar stays, where it sits, its size.
export const CONTROLBAR_OPTIONS = Object.freeze([
  choice("controlbar_hide", "Hide after", [["fast", "Fast"], ["normal", "Normal"], ["slow", "Slow"], ["never", "Never"]], "normal"),
  choice("controlbar_position", "Position", [["bottom", "Bottom"], ["top", "Top"]], "bottom"),
  choice("controlbar_size", "Size", [["normal", "Normal"], ["compact", "Compact"]], "normal"),
]);
export const CONTROLBAR_GROUP = Object.freeze({ title: "Player bar", options: CONTROLBAR_OPTIONS });

export function backgroundOption(view) {
  const allowed = backgroundsFor(view);
  const values = BACKGROUND_VALUES.filter(([v]) => allowed.includes(v));
  // the choices do not fit side by side in the panel (the label would be cut): a menu
  const o = { ...choice(view + "_background", "Background", values, backgroundDefault(view)), view };
  if (values.length > 3 || values.reduce((n, [, label]) => n + label.length, 0) > 30) o.display = "select";
  return o;
}

// A colour option's named values that are a colour of their own (the rest, "accent", show as
// the "follow the song" swatch).
const NAMED_COLORS = { white: "#ffffff", black: "#000000" };
const HEX = /^#[0-9a-f]{6}$/i;

// A view's own look option from the shared list (data/viewoptions.json "options"), as the panel
// shows it: a switch, a segmented control (a dropdown when the labels would not fit) or, for a
// colour, the accent colour's row of swatches. null for an unknown key.
export function specOption(key) {
  const s = Object.hasOwn(VIEW_OPTIONS.options || {}, key) ? VIEW_OPTIONS.options[key] : null;
  if (!s) return null;
  if (s.kind === "toggle") return { key, label: s.label, kind: "toggle", default: s.default };
  const named = s.values.map(([value, label]) => ({ value, label }));
  if (s.kind === "color") {
    const taken = new Set(named.map((v) => NAMED_COLORS[v.value]).filter(Boolean));
    const swatches = ACCENT_SWATCHES.filter(([hex]) => !taken.has(hex)).map(([value, label]) => ({ value, label }));
    return { key, label: s.label, kind: "color", named: named.map((v) => v.value), values: [...named, ...swatches], default: s.default };
  }
  const o = { key, label: s.label, kind: "choice", values: named, default: s.default };
  if (named.length > 3 || named.reduce((n, v) => n + v.label.length, 0) > 20) o.display = "select";
  return o;
}

// One option by key: a shared one (OPTIONS), the view's background, or a view's own look option.
function optionFor(view, key) {
  if (key === "background") return backgroundOption(view);
  // the lyric size is the view's own (lyrics_text_scale_views); lyrics_text_scale is the fallback
  if (key === "lyrics_text_scale") return { ...OPTIONS.lyrics_text_scale, label: "Size", sizeOf: view };
  return OPTIONS[key] || specOption(key);
}

// The panel's groups for a view: its own options (keys of OPTIONS, "background" or keys of
// the shared list's options), then the lyric options shared by every screen. Unknown keys are
// left out.
export function quickOptions(view, own = [], lyrics = []) {
  const groups = [{ title: "", options: own.map((k) => optionFor(view, k)).filter(Boolean) }]; // titled by the panel itself
  const shared = lyrics.filter((k) => k.startsWith("lyrics_") || k === "accent_color").map((k) => optionFor(view, k)).filter(Boolean);
  if (shared.length) groups.push({ title: "Lyrics on all screens", options: shared });
  return groups.filter((g) => g.options.length);
}

// A view's groups from the shared list (data/viewoptions.json): its own options without a
// group first (untitled), then one titled group per `group` in the list's order, then the lyric
// options it follows. An option with `needs` keeps it (the view greys it out).
export { VIEW_OPTIONS };
export function viewQuickOptions(view) {
  const v = Object.hasOwn(VIEW_OPTIONS.views, view) ? VIEW_OPTIONS.views[view] : null;
  if (!v) return [];
  const groups = [{ title: "", options: [] }];
  for (const o of v.own) {
    const option = optionFor(view, o.key);
    if (!option) continue;
    const title = o.group || "";
    let g = groups.find((x) => x.title === title);
    if (!g) groups.push((g = { title, options: [] }));
    g.options.push(o.needs ? { ...option, needs: o.needs } : option);
  }
  const lyrics = quickOptions(view, [], v.lyrics);
  return [...groups, ...lyrics].filter((g) => g.options.length);
}

// The value the panel shows for an option: the setting when valid, else the default.
export function currentValue(option, settings) {
  const s = settings || {};
  switch (option.kind) {
    case "toggle":
      return typeof s[option.key] === "boolean" ? s[option.key] : option.default;
    case "range":
      return textScale(s, option.sizeOf);
    case "accent":
      return fixedAccent(s) || "album";
    case "color": {
      const v = s[option.key];
      if (option.named.includes(v)) return v;
      return typeof v === "string" && HEX.test(v) ? v.toLowerCase() : option.default;
    }
    default:
      if (option.view) return backgroundMode(s, option.view);
      return option.values.some((v) => v.value === s[option.key]) ? s[option.key] : option.default;
  }
}

// The set_settings partial for a new value, or null when the value is not allowed.
export function settingsPatch(option, value) {
  switch (option.kind) {
    case "toggle":
      return typeof value === "boolean" ? { [option.key]: value } : null;
    case "range": {
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      const v = Math.round(Math.min(option.max, Math.max(option.min, n)) * 100) / 100;
      return option.sizeOf ? { lyrics_text_scale_views: { [option.sizeOf]: v } } : { [option.key]: v };
    }
    case "accent":
      return value === "album" || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value))
        ? { [option.key]: value.toLowerCase() } : null;
    case "color":
      if (option.named.includes(value)) return { [option.key]: value };
      return typeof value === "string" && HEX.test(value) ? { [option.key]: value.toLowerCase() } : null;
    default:
      return option.values.some((v) => v.value === value) ? { [option.key]: value } : null;
  }
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Where the panel goes. Tried in order, the first that fits the viewport and covers none of
// the `avoid` rects wins: above the anchor (centred on it); beside `row` (the anchor's row of
// buttons; right, then left), bottoms aligned; above the highest `avoid` rect. Otherwise above
// the anchor, scrolling inside. Rects are {left, top, right, bottom}; returns CSS pixels
// {left, bottom, maxHeight}. `below` (the bar sits at the top of the screen): under the anchor
// instead, returning {left, top, maxHeight}.
export function panelPlacement({ anchor, panel, viewport, row = null, avoid = [], gap = 12, margin = 12, below = false }) {
  const { width: w, height: h } = panel;
  const vw = viewport.width, vh = viewport.height;
  const centreLeft = (cx) => Math.round(Math.min(Math.max(margin, vw - w - margin), Math.max(margin, cx - w / 2)));
  const cx = (anchor.left + anchor.right) / 2;
  const fits = (left, top) => left >= margin - 0.5 && left + w <= vw - margin + 0.5 && top >= margin && top + h <= vh - margin + 0.5
    && !avoid.some((a) => overlaps({ left, top, right: left + w, bottom: top + h }, a));
  const at = (left, bottomEdge) => ({ left: Math.round(left), bottom: Math.round(vh - bottomEdge), maxHeight: Math.round(bottomEdge - margin) });

  if (below) {
    const top = anchor.bottom + gap;
    return { left: centreLeft(cx), top: Math.round(top), maxHeight: Math.max(0, Math.round(vh - margin - top)) };
  }
  const above = anchor.top - gap;
  if (fits(centreLeft(cx), above - h)) return at(centreLeft(cx), above);
  if (row) {
    // beside the row, and clear of the avoided rects' sides too (they sit just above the row)
    const right = Math.max(row.right, ...avoid.map((r) => r.right)) + gap;
    const left = Math.min(row.left, ...avoid.map((r) => r.left)) - gap - w;
    if (fits(right, row.bottom - h)) return at(right, row.bottom);
    if (fits(left, row.bottom - h)) return at(left, row.bottom);
  }
  if (avoid.length) {
    const top = Math.min(...avoid.map((a) => a.top)) - gap;
    if (fits(centreLeft(cx), top - h)) return at(centreLeft(cx), top);
  }
  const p = at(centreLeft(cx), above);
  p.maxHeight = Math.max(0, p.maxHeight); // never taller than the room there is
  return p;
}

export const formatScale = (v) => `${Math.round(v * 100)}%`;

// Values kept in step with prefs.js, checked by tests/test_quickpanel.mjs.
export const VALID = { BACKGROUNDS, LYRICS_FONTS, LYRICS_ALIGNS };

const GEAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M10.3 2.6c.2-.9 1-1.4 1.7-1.4s1.5.5 1.7 1.4l.3 1.3c.5.2 1 .4 1.5.7l1.2-.7c.8-.5 1.8-.3 2.3.3.6.6.8 1.5.3 2.3l-.7 1.2c.3.5.5 1 .7 1.5l1.3.3c.9.2 1.4 1 1.4 1.7s-.5 1.5-1.4 1.7l-1.3.3c-.2.5-.4 1-.7 1.5l.7 1.2c.5.8.3 1.8-.3 2.3-.6.6-1.5.8-2.3.3l-1.2-.7c-.5.3-1 .5-1.5.7l-.3 1.3c-.2.9-1 1.4-1.7 1.4s-1.5-.5-1.7-1.4l-.3-1.3c-.5-.2-1-.4-1.5-.7l-1.2.7c-.8.5-1.8.3-2.3-.3-.6-.6-.8-1.5-.3-2.3l.7-1.2c-.3-.5-.5-1-.7-1.5l-1.3-.3C2.7 13.5 2.2 12.7 2.2 12s.5-1.5 1.4-1.7l1.3-.3c.2-.5.4-1 .7-1.5l-.7-1.2c-.5-.8-.3-1.8.3-2.3.6-.6 1.5-.8 2.3-.3l1.2.7c.5-.3 1-.5 1.5-.7l.3-1.3ZM12 15.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8Z"/></svg>';

const CSS = `
.ag-qp { --ag-qp-accent: var(--ag-accent-blue);
  position: fixed; z-index: 1001; box-sizing: border-box;
  width: min(calc(100vw - 24px), 26em);
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--ag-white-20) transparent;
  padding: var(--ag-space-0-75em);
  border-radius: var(--ag-radius-1-25em);
  background: var(--ag-quick-panel-fill);
  -webkit-backdrop-filter: var(--ag-quick-panel-backdrop); backdrop-filter: var(--ag-quick-panel-backdrop);
  box-shadow: var(--ag-quick-glass-ring), var(--ag-quick-panel-shadow);
  color: var(--ag-white); text-align: left;
  font: 400 var(--ag-text-quick)/1.25 var(--ag-font-system);
  -webkit-font-smoothing: antialiased;
  opacity: 0; transform: translateY(.5em) scale(.98); transform-origin: 50% 100%;
  transition: opacity .18s ease, transform .22s cubic-bezier(.2,.8,.2,1); }
.ag-qp * { box-sizing: border-box; }
.ag-qp input, .ag-qp button, .ag-qp select { font: inherit; }
.ag-qp.below { transform: translateY(-.5em) scale(.98); transform-origin: 50% 0; }
.ag-qp.open { opacity: 1; transform: none; }
.ag-qp[hidden] { display: none; }
.ag-qp:focus { outline: none; }
.ag-qp.reduced, .ag-qp.reduced * { transition: none !important; }
.ag-qp .ag-qp-title { margin: var(--ag-space-0-25em) var(--ag-space-0-25em) var(--ag-space-0-75em); font-size: var(--ag-text-1-25em); font-weight: 600; letter-spacing: -.01em; }
.ag-qp .ag-qp-heading { margin: var(--ag-space-1em) var(--ag-space-0-75em) var(--ag-space-0-5em); font-size: var(--ag-text-0-875em); font-weight: 500; color: var(--ag-quick-muted); }
.ag-qp .ag-qp-card { border-radius: var(--ag-radius-0-75em); background: var(--ag-glass); }
.ag-qp .ag-qp-row { position: relative; display: flex; align-items: center; justify-content: space-between; gap: var(--ag-space-1em);
  height: 2.75em; padding: 0 var(--ag-space-0-75em); }
.ag-qp .ag-qp-row + .ag-qp-row::before { content: ""; position: absolute; top: 0; left: .75em; right: 0; height: 1px; background: var(--ag-white-08); }
.ag-qp .ag-qp-label { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* segmented control: one recessed track, the chosen segment raised and light */
.ag-qp .ag-qp-seg { flex: none; display: inline-flex; height: 1.75em; padding: var(--ag-space-2); border-radius: var(--ag-radius-0-5em); background: var(--ag-control-fill); }
.ag-qp .ag-qp-seg label { position: relative; display: flex; }
.ag-qp .ag-qp-seg span { display: flex; align-items: center; padding: 0 var(--ag-space-0-75em); border-radius: calc(var(--ag-radius-0-5em) - var(--ag-radius-2));
  font-size: var(--ag-text-0-875em); font-weight: 500; white-space: nowrap; color: var(--ag-white); pointer-events: none;
  transition: background-color .15s ease, color .15s ease, box-shadow .15s ease; }
.ag-qp .ag-qp-seg label:hover span { background: var(--ag-white-08); }
.ag-qp .ag-qp-seg input:checked + span { background: var(--ag-selected-fill); color: var(--ag-control-ink);
  box-shadow: var(--ag-quick-segment-shadow); }
.ag-qp .ag-qp-seg label:active span { transform: scale(.97); }
.ag-qp input.ag-qp-vh { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.ag-qp .ag-qp-seg input:focus-visible + span { box-shadow: var(--ag-quick-focus-ring); }

/* dropdown: the same height and track as a segmented control */
.ag-qp select.ag-qp-select { flex: none; min-width: 8.5em; height: 1.75em; margin: 0; padding: 0 var(--ag-space-2em) 0 var(--ag-space-0-75em); border: 0; border-radius: var(--ag-radius-0-5em);
  font: inherit; font-size: var(--ag-text-0-875em); font-weight: 500; color: var(--ag-white); text-align: left; cursor: pointer;
  background: var(--ag-control-fill) var(--ag-quick-select-icon) no-repeat right .6em center / .75em;
  appearance: none; -webkit-appearance: none; transition: background-color .15s ease; }
.ag-qp select.ag-qp-select:hover { background-color: var(--ag-quick-control-hover); }
.ag-qp select.ag-qp-select:focus-visible { outline: 2px solid var(--ag-white-85); outline-offset: 2px; }
.ag-qp select.ag-qp-select option { background: var(--ag-quick-select-menu); color: var(--ag-white); }
@supports (appearance: base-select) {
  .ag-qp select.ag-qp-select, .ag-qp select.ag-qp-select::picker(select) { appearance: base-select; }
  .ag-qp select.ag-qp-select { display: flex; align-items: center; }
  .ag-qp select.ag-qp-select::picker-icon { display: none; }
  .ag-qp select.ag-qp-select::picker(select) { margin-top: var(--ag-space-0-25em); padding: var(--ag-space-0-25em); border: 0; border-radius: var(--ag-radius-0-625em);
    background: var(--ag-quick-menu-fill); -webkit-backdrop-filter: var(--ag-quick-menu-backdrop); backdrop-filter: var(--ag-quick-menu-backdrop);
    box-shadow: var(--ag-quick-glass-ring), var(--ag-quick-menu-shadow); color: var(--ag-white); }
  .ag-qp select.ag-qp-select option { display: flex; align-items: center; min-height: 2em; padding: 0 var(--ag-space-0-75em); border-radius: var(--ag-radius-0-375em); background: transparent; }
  .ag-qp select.ag-qp-select option:hover, .ag-qp select.ag-qp-select option:focus-visible { background: var(--ag-white-12); outline: none; }
  .ag-qp select.ag-qp-select option { gap: var(--ag-space-0-5em); font-weight: 400; }
  .ag-qp select.ag-qp-select option::checkmark { content: "✓"; width: 1em; color: var(--ag-white); }
}

/* switch: white when on, like the settings window (the song's colour stays in the lyrics) */
.ag-qp input.ag-qp-switch { appearance: none; -webkit-appearance: none; position: relative; flex: none; margin: 0; cursor: pointer;
  width: 2.5em; height: 1.5em; border-radius: var(--ag-radius-pill); background: var(--ag-quick-switch-off); transition: background-color .2s ease; }
.ag-qp input.ag-qp-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: calc(1.5em - 4px); height: calc(1.5em - 4px); border-radius: var(--ag-radius-circle);
  background: var(--ag-white); box-shadow: var(--ag-quick-switch-shadow); transition: transform .2s cubic-bezier(.2,.8,.2,1); }
.ag-qp input.ag-qp-switch:checked { background: var(--ag-switch-on); }
.ag-qp input.ag-qp-switch:checked::after { background: var(--ag-control-ink); box-shadow: none; }
.ag-qp input.ag-qp-switch:checked::after { transform: translateX(1em); }
.ag-qp input.ag-qp-switch:disabled { cursor: default; }
.ag-qp input.ag-qp-switch:focus-visible, .ag-qp .ag-qp-link:focus-visible { outline: 2px solid var(--ag-white-85); outline-offset: 2px; }

/* slider */
.ag-qp .ag-qp-range { flex: none; display: flex; align-items: center; gap: var(--ag-space-0-75em); }
.ag-qp input[type="range"] { --fill: 33%; appearance: none; -webkit-appearance: none; width: 9em; height: 1.5em; margin: 0; background: transparent; cursor: pointer; }
.ag-qp input[type="range"]::-webkit-slider-runnable-track { height: .25em; border-radius: var(--ag-radius-pill);
  background: linear-gradient(to right, var(--ag-slider-fill) var(--fill), var(--ag-slider-track) var(--fill)); }
.ag-qp input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 1.25em; height: 1.25em; margin-top: calc(-1 * var(--ag-space-0-5em)); border-radius: var(--ag-radius-circle);
  background: var(--ag-white); box-shadow: var(--ag-quick-thumb-shadow); transition: transform .15s ease; }
.ag-qp input[type="range"]:active::-webkit-slider-thumb { transform: scale(1.08); }
.ag-qp input[type="range"]:focus-visible { outline: none; }
.ag-qp input[type="range"]:focus-visible::-webkit-slider-thumb { box-shadow: var(--ag-quick-focus-ring), var(--ag-quick-thumb-shadow); }
.ag-qp output { min-width: 2.75em; text-align: right; font-size: var(--ag-text-0-875em); font-variant-numeric: tabular-nums; color: var(--ag-quick-muted); }

/* accent colour: one row of swatches, Auto first */
.ag-qp .ag-qp-swatches { flex: none; display: flex; flex-wrap: nowrap; align-items: center; gap: var(--ag-space-0-3em); }
.ag-qp .ag-qp-swatches label { position: relative; display: flex; padding: var(--ag-space-0-125em); }
.ag-qp .ag-qp-swatch { display: block; width: 1.25em; height: 1.25em; border-radius: var(--ag-radius-circle); background: var(--sw);
  box-shadow: inset 0 0 0 1px var(--ag-white-15); pointer-events: none; transition: transform .15s ease, box-shadow .15s ease; }
.ag-qp .ag-qp-auto { background: conic-gradient(var(--ag-qp-auto1, var(--ag-auto-swatch-light)) 0 33.4%, var(--ag-qp-auto2, var(--ag-qp-auto1, var(--ag-auto-swatch-dark))) 0 66.7%, var(--ag-qp-auto3, var(--ag-qp-auto1, var(--ag-auto-swatch-pale))) 0); }
.ag-qp .ag-qp-swatches label:hover .ag-qp-swatch { transform: scale(1.1); }
.ag-qp .ag-qp-swatches label:active .ag-qp-swatch { transform: scale(.92); }
.ag-qp .ag-qp-swatches input:checked + .ag-qp-swatch { box-shadow: 0 0 0 2px var(--ag-swatch-ring), 0 0 0 3.5px var(--ag-white); }
.ag-qp .ag-qp-swatches input:focus-visible + .ag-qp-swatch { box-shadow: 0 0 0 2px var(--ag-swatch-focus-ring), 0 0 0 3.5px var(--ag-white-60); }

.ag-qp .ag-qp-foot { display: flex; justify-content: flex-end; margin-top: var(--ag-space-0-5em); }
.ag-qp .ag-qp-foot[hidden] { display: none; }
.ag-qp .ag-qp-link { appearance: none; border: 0; background: none; padding: var(--ag-space-0-25em) var(--ag-space-0-75em); color: var(--ag-quick-muted); font: inherit; font-size: var(--ag-text-0-875em); cursor: pointer; border-radius: var(--ag-radius-0-375em); }
.ag-qp .ag-qp-link:hover { color: var(--ag-white); }
.ag-qp .ag-qp-timing { display: flex; align-items: center; gap: var(--ag-space-0-35em); white-space: nowrap; }
.ag-qp .ag-qp-timing output { min-width: 5ch; text-align: center; font-variant-numeric: tabular-nums; }
.ag-qp .ag-qp-timing button { background: var(--ag-control-fill); }
.ag-qp .ag-qp-timing button:disabled { opacity: .45; cursor: default; }
@media (orientation: portrait) { .ag-qp { font-size: var(--ag-text-quick-portrait); } }
@media (prefers-reduced-motion: reduce) { .ag-qp, .ag-qp * { transition: none !important; } }
`;

function injectStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  loadUITokens(doc);
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

let panelCount = 0;

// Mount the panel. options: {title, groups (from quickOptions), bar (a mounted control bar:
// adds a gear button) or anchor (an existing button that opens it)}.
export function mountQuickPanel(ag, options = {}) {
  const doc = options.document || globalThis.document;
  const win = options.window || doc?.defaultView || globalThis.window;
  if (!doc || !win || !doc.body) return { open() {}, close() {}, toggle() {}, isOpen: () => false, destroy() {}, button: null };
  injectStyle(doc);
  const id = `ag-qp-${++panelCount}`;
  // a panel that opens from the player bar also holds the bar's own options
  const groups = [...(options.groups || []), ...(options.bar && typeof options.bar.addButton === "function" ? [CONTROLBAR_GROUP] : [])];
  const title = options.title ? `${options.title} settings` : "Settings";

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const panel = el("div", "ag-qp");
  panel.id = id;
  panel.hidden = true;
  panel.tabIndex = -1;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", title);
  panel.append(el("h2", "ag-qp-title", options.title || "Settings"));

  const controls = []; // {option, sync(value)}
  let rangeTimer = null;
  let rangePending = null;
  const send = (option, value) => {
    const patch = settingsPatch(option, value);
    if (patch) ag.setSettings(patch);
  };

  // Every option is one row: its label on the left, its control on the right.
  const makeRow = (option, labelFor) => {
    const row = el("div", "ag-qp-row");
    const label = el(labelFor ? "label" : "span", "ag-qp-label", option.label);
    label.id = `${id}-${option.key}-label`;
    if (labelFor) label.htmlFor = labelFor;
    row.append(label);
    return row;
  };

  const song = el("section", "ag-qp-group");
  song.hidden = true;
  song.append(el("h3", "ag-qp-heading", "This song"));
  const songCard = el("div", "ag-qp-card");
  const songRow = makeRow({ key: "song-timing", label: "Lyrics timing" });
  const timing = el("div", "ag-qp-timing");
  timing.setAttribute("role", "group");
  timing.setAttribute("aria-labelledby", `${id}-song-timing-label`);
  const timingButton = (label, delta) => {
    const button = el("button", "ag-qp-link", label);
    button.type = "button";
    button.addEventListener("click", () => ag.nudgeSongTiming(delta));
    return button;
  };
  const earlier = timingButton("Earlier", 100);
  const later = timingButton("Later", -100);
  const reset = timingButton("Reset", null);
  const songValue = el("output");
  timing.append(earlier, songValue, later, reset);
  songRow.append(timing);
  songCard.append(songRow);
  song.append(songCard);
  panel.append(song);

  for (const group of groups) {
    const section = el("section", "ag-qp-group");
    if (group.title) section.append(el("h3", "ag-qp-heading", group.title));
    const card = el("div", "ag-qp-card");
    section.append(card);
    for (const option of group.options) {
      const name = `${id}-${option.key}`;
      if (option.kind === "toggle") {
        const row = makeRow(option, name);
        const input = el("input", "ag-qp-switch");
        input.type = "checkbox";
        input.id = name;
        input.setAttribute("role", "switch");
        input.addEventListener("change", () => send(option, input.checked));
        row.append(input);
        card.append(row);
        controls.push({ option, sync: (v) => { input.checked = v; } });
      } else if (option.kind === "range") {
        const row = makeRow(option, name);
        const box = el("div", "ag-qp-range");
        const input = el("input");
        Object.assign(input, { type: "range", id: name, min: option.min, max: option.max, step: option.step });
        const out = el("output");
        out.htmlFor = name;
        let dragging = false;
        let lastInput = 0; // the slider is busy while dragged and just after a change, so echoes don't pull it back
        const busy = () => dragging || rangeTimer !== null || Date.now() - lastInput < 600;
        const DRAG_END = ["pointerup", "pointercancel", "blur"];
        const endDrag = () => {
          dragging = false;
          for (const t of DRAG_END) win.removeEventListener(t, endDrag, true);
        };
        input.addEventListener("pointerdown", () => {
          dragging = true;
          // a release anywhere ends the drag, even outside the slider with no change event
          for (const t of DRAG_END) win.addEventListener(t, endDrag, true);
        });
        input.addEventListener("lostpointercapture", endDrag);
        const showValue = (v) => {
          const s = formatScale(v);
          out.textContent = s;
          input.setAttribute("aria-valuetext", s);
          input.style.setProperty("--fill", `${((v - option.min) / (option.max - option.min)) * 100}%`);
        };
        input.addEventListener("input", () => {
          lastInput = Date.now();
          showValue(Number(input.value));
          rangePending = () => send(option, input.value);
          if (rangeTimer === null) {
            rangePending();
            rangePending = null;
            rangeTimer = win.setTimeout(function tick() {
              rangeTimer = null;
              if (rangePending) { const f = rangePending; rangePending = null; f(); rangeTimer = win.setTimeout(tick, RANGE_SEND_MS); }
            }, RANGE_SEND_MS);
          }
        });
        input.addEventListener("change", () => { dragging = false; lastInput = Date.now(); send(option, input.value); });
        box.append(input, out);
        row.append(box);
        card.append(row);
        controls.push({ option, sync: (v) => { if (busy()) return; input.value = String(v); showValue(v); } });
      } else if (option.display === "select") {
        const row = makeRow(option, name);
        const select = el("select", "ag-qp-select");
        select.id = name;
        for (const v of option.values) {
          const o = el("option", null, v.label);
          o.value = v.value;
          select.append(o);
        }
        select.addEventListener("change", () => send(option, select.value));
        row.append(select);
        card.append(row);
        controls.push({ option, sync: (v) => { select.value = v; } });
      } else {
        // a segmented control, or for the accent colour (and a view's colour option) a row of swatches
        const isAccent = option.kind === "accent" || option.kind === "color";
        // the swatch that follows the song: "album" for the accent, a colour option's named value without a colour of its own
        const follows = (value) => value === "album" || (option.kind === "color" && option.named.includes(value) && !NAMED_COLORS[value]);
        const row = makeRow(option, null);
        const group = el("div", isAccent ? "ag-qp-swatches" : "ag-qp-seg");
        group.setAttribute("role", "radiogroup");
        group.setAttribute("aria-labelledby", `${id}-${option.key}-label`);
        const inputs = [];
        let custom = null; // a fixed accent colour that is not one of the swatches
        const addChoice = (value, text) => {
          const label = el("label");
          const input = el("input", "ag-qp-vh");
          Object.assign(input, { type: "radio", name, value });
          if (isAccent) {
            input.setAttribute("aria-label", text);
            label.title = text;
            const sw = el("span", follows(value) ? "ag-qp-swatch ag-qp-auto" : "ag-qp-swatch");
            if (!follows(value)) sw.style.setProperty("--sw", NAMED_COLORS[value] || value);
            label.append(input, sw);
          } else {
            label.append(input, el("span", null, text));
          }
          input.addEventListener("change", () => { if (input.checked) send(option, value); });
          group.append(label);
          inputs.push(input);
          return label;
        };
        for (const v of option.values) {
          addChoice(v.value, v.value === "album" ? "Auto: follow the album" : follows(v.value) ? `${v.label}: follow the song` : v.label);
        }
        row.append(group);
        card.append(row);
        controls.push({
          option,
          sync: (value) => {
            if (isAccent && !follows(value) && !inputs.some((i) => i.value === value)) {
              if (custom) {
                custom.remove();
                inputs.splice(inputs.indexOf(custom.querySelector("input")), 1);
              }
              custom = addChoice(value, "Your colour");
            }
            for (const i of inputs) i.checked = i.value === value;
          },
        });
      }
    }
    panel.append(section);
  }

  const foot = el("div", "ag-qp-foot");
  const allBtn = el("button", "ag-qp-link", "All settings…");
  allBtn.type = "button";
  foot.append(allBtn);
  const app = win.afterglow;
  foot.hidden = !(app && typeof app.openSettings === "function");
  allBtn.addEventListener("click", () => {
    close();
    try { const r = app.openSettings(); if (r && typeof r.catch === "function") r.catch(() => {}); } catch { /* ignore */ }
  });
  panel.append(foot);
  doc.body.append(panel);

  // Keys and clicks inside the panel stay in the panel (views use keys and clicks of their own).
  for (const type of ["keydown", "keyup", "click", "dblclick", "pointerdown", "wheel", "contextmenu"]) {
    panel.addEventListener(type, (e) => {
      if (type === "keydown" && e.key === "Escape") return;
      e.stopPropagation();
    });
  }

  function syncAll() {
    song.hidden = !ag.track?.song_key || ag.connected === false;
    const ms = ag.songOffsetMs || 0;
    songValue.textContent = `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} s`;
    earlier.disabled = ms >= 5000;
    later.disabled = ms <= -5000;
    reset.disabled = ms === 0;
    for (const c of controls) c.sync(currentValue(c.option, ag.settings));
    panel.style.setProperty("--ag-qp-accent", accentFor(ag.track, ag.settings).color || "#ffffff");
    const pal = (ag.track && Array.isArray(ag.track.palette) && ag.track.palette.length ? ag.track.palette : ["#8e8e93", "#636366", "#aeaeb2"]);
    pal.slice(0, 3).forEach((c, i) => panel.style.setProperty(`--ag-qp-auto${i + 1}`, c));
    const reduced = ag.settings?.reduced_motion === true;
    panel.classList.toggle("reduced", reduced);
  }

  let anchorEl = null;
  let openNow = false;
  let pointerInside = false;
  let lastInputKeyboard = false;
  let idleTimer = null;
  let closeTimer = null;

  function place() {
    if (!anchorEl) return;
    const rect = (e) => { const b = e.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
    // the row: the visible buttons around the anchor (its parent's children)
    let row = null;
    if (options.row) {
      for (const c of options.row.children) {
        if (c.hidden || !c.getClientRects().length) continue;
        const b = rect(c);
        row = row ? { left: Math.min(row.left, b.left), top: Math.min(row.top, b.top), right: Math.max(row.right, b.right), bottom: Math.max(row.bottom, b.bottom) } : b;
      }
    }
    panel.style.maxHeight = "none";
    const below = !!button && anchorEl === button && ag.settings?.controlbar_position === "top";
    panel.classList.toggle("below", below);
    const p = panelPlacement({
      anchor: rect(anchorEl),
      panel: { width: panel.offsetWidth, height: panel.offsetHeight },
      viewport: { width: win.innerWidth, height: win.innerHeight },
      row,
      avoid: (options.avoid || []).filter((e) => e && e.getClientRects().length).map(rect),
      gap: Math.max(8, Math.round(Math.min(win.innerWidth, win.innerHeight) * 0.012)),
      below,
    });
    panel.style.left = p.left + "px";
    panel.style.bottom = below ? "auto" : p.bottom + "px";
    panel.style.top = below ? p.top + "px" : "auto";
    panel.style.maxHeight = p.maxHeight + "px";
  }

  function armIdle() {
    if (idleTimer !== null) win.clearTimeout(idleTimer);
    idleTimer = win.setTimeout(() => {
      idleTimer = null;
      if (!openNow) return;
      if (pointerInside || (lastInputKeyboard && panel.contains(doc.activeElement))) { armIdle(); return; }
      close(false);
    }, IDLE_CLOSE_MS);
  }

  const onActivity = (e) => {
    lastInputKeyboard = e.type === "keydown";
    armIdle();
  };
  const onOutside = (e) => {
    if (panel.contains(e.target) || (anchorEl && anchorEl.contains(e.target))) return;
    close(false);
  };
  const onKey = (e) => {
    if (e.key === "Escape" && openNow) {
      lastInputKeyboard = true;
      // an open dropdown takes this Esc itself (focus is then on one of its options)
      try { if (panel.querySelector("select:open")) return; } catch { /* :open unsupported */ }
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };
  const onEnter = () => { pointerInside = true; };
  const onLeave = () => { pointerInside = false; armIdle(); };
  panel.addEventListener("pointerenter", onEnter);
  panel.addEventListener("pointerleave", onLeave);

  function setExpanded(v) {
    for (const a of anchors) a.setAttribute("aria-expanded", String(v));
  }

  function open(from) {
    anchorEl = from || anchorEl || anchors[0] || null;
    if (closeTimer !== null) { win.clearTimeout(closeTimer); closeTimer = null; }
    syncAll();
    panel.hidden = false;
    place();
    // next frame: let the hidden -> shown change land before the fade-in starts
    win.requestAnimationFrame(() => { if (openNow) panel.classList.add("open"); });
    openNow = true;
    setExpanded(true);
    panel.dataset.afterglowEsc = "open"; // electron/viewpreload.js: Esc closes this, not full screen
    holdAwake(true);
    pointerInside = false;
    panel.focus({ preventScroll: true });
    win.addEventListener("pointerdown", onOutside, true);
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("resize", place);
    for (const t of ["pointermove", "pointerdown", "keydown", "wheel"]) win.addEventListener(t, onActivity, { passive: true, capture: true });
    armIdle();
  }

  function close(restoreFocus = true) {
    if (!openNow) return;
    openNow = false;
    setExpanded(false);
    delete panel.dataset.afterglowEsc;
    holdAwake(false); // wakes the bar (and the cursor) before focus goes back to the gear
    panel.classList.remove("open");
    const wasFocused = panel.contains(doc.activeElement);
    closeTimer = win.setTimeout(() => { closeTimer = null; if (!openNow) panel.hidden = true; }, panel.classList.contains("reduced") ? 0 : 220);
    if (idleTimer !== null) { win.clearTimeout(idleTimer); idleTimer = null; }
    win.removeEventListener("pointerdown", onOutside, true);
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("resize", place);
    for (const t of ["pointermove", "pointerdown", "keydown", "wheel"]) win.removeEventListener(t, onActivity, { capture: true });
    if (wasFocused) {
      if (restoreFocus && anchorEl && lastInputKeyboard) anchorEl.focus({ preventScroll: true });
      else doc.activeElement.blur();
    }
  }

  // While open, the screen stays awake (cursor.js): the bar stays shown, the cursor visible.
  function holdAwake(hold) {
    try { win.dispatchEvent(new win.CustomEvent("afterglow:hold-awake", { detail: { hold } })); } catch { /* ignore */ }
  }

  const toggle = (from) => (openNow ? close(true) : open(from));

  const anchors = [];
  const attach = (a) => {
    anchors.push(a);
    a.setAttribute("aria-haspopup", "dialog");
    a.setAttribute("aria-controls", id);
    a.setAttribute("aria-expanded", "false");
  };
  let button = null;
  if (options.bar && typeof options.bar.addButton === "function") {
    button = options.bar.addButton({ id: "settings", label: "Settings", icon: GEAR, onClick: (e) => { lastInputKeyboard = e.detail === 0; toggle(button); } });
    if (button) attach(button);
  }
  const onAnchorClick = (e) => { lastInputKeyboard = e.detail === 0; toggle(e.currentTarget); };
  if (options.anchor) {
    attach(options.anchor);
    options.anchor.addEventListener("click", onAnchorClick);
  }

  const unsubs = ["settings", "track", "status"].map((event) => ag.on(event, () => {
    if (openNow) {
      syncAll();
      place();
    }
  }));

  return {
    open, close, toggle, button, panel,
    isOpen: () => openNow,
    destroy() {
      close(false);
      for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
      if (options.anchor) options.anchor.removeEventListener("click", onAnchorClick);
      if (rangeTimer !== null) { win.clearTimeout(rangeTimer); rangeTimer = null; }
      if (closeTimer !== null) { win.clearTimeout(closeTimer); closeTimer = null; }
      panel.remove();
    },
  };
}
