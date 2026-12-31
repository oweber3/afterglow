// A small glass settings panel with the look settings of the view on screen. Each view lists
// its options with viewQuickOptions(view) and mounts the panel with mountQuickPanel: a gear
// button on the hover player bar (bar.addButton) or an existing button (anchor).
// The panel: "Lyrics" (this song's timing, the view's lyric size), "Look" (the background and the
// view's pinned options), then a "More options" row that unfolds the view's other groups and the
// options shared by every view. Every choice is a dropdown (a glass menu, .ag-menu); on/off is a
// switch. Changes apply at once through ag.setSettings (the global keys, as the settings window
// does). Pure helpers are exported first so they can be tested in Node without a browser.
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
const SINGER_SEND_MS = 50;
const TIMING_LIMIT_MS = 5000;
// The open and close: a rounded window growing out of the gear, and shrinking back into it.
export const OPEN_MS = 560;
export const CLOSE_MS = 300;
const FADE_MS = 150; // reduced motion: a plain fade
const SPRING = "cubic-bezier(.16, 1, .3, 1)";

// Labels as the settings window words them (electron/settings/renderer/index.html).
const BACKGROUND_VALUES = [["black", "Black"], ["cover", "Album art"], ["art", "Blurred album art"], ["color", "Album colors"], ["pools", "Color pools"]];
const FONT_VALUES = [["system", "System"], ["rounded", "Rounded"], ["clean", "Clean"], ["thin", "Thin"], ["serif", "Serif"], ["condensed", "Condensed"], ["heros", "Helvetica-like"]];
export const ACCENT_SWATCHES = [
  ["#ff5a5f", "Coral"], ["#ff9f1c", "Amber"], ["#f4d35e", "Gold"], ["#4ade80", "Green"],
  ["#22d3ee", "Cyan"], ["#8a8aff", "Violet"], ["#f472b6", "Pink"], ["#ffffff", "White"],
];

const choice = (key, label, values, def) => ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def });

// Every shared option a view may list, by setting key. `<view>_background` is made by backgroundOption.
export const OPTIONS = Object.freeze({
  motion_artwork: { key: "motion_artwork", label: "Motion artwork", kind: "toggle", default: true },
  motion_backgrounds: { key: "motion_backgrounds", label: "Play live album art in backgrounds", kind: "toggle", default: true },
  bubbles_header: choice("bubbles_header", "Header", [["song", "Song"], ["clock", "Clock"], ["both", "Both"], ["none", "None"]], "song"),
  bubbles_place_card: { key: "bubbles_place_card", label: "Place card", kind: "toggle", default: true },
  bubbles_map_moments: { key: "bubbles_map_moments", label: "Journey and mood maps", kind: "toggle", default: true },
  bubbles_clock_font: choice("bubbles_clock_font", "Clock font", FONT_VALUES, "rounded"),
  bubbles_song_font: choice("bubbles_song_font", "Song font", FONT_VALUES, "system"),
  lyrics_full_line: { key: "lyrics_full_line", label: "Show full line", kind: "toggle", default: false },
  lyrics_text_scale: { key: "lyrics_text_scale", label: "Size", kind: "range", min: TEXT_SCALE_MIN, max: TEXT_SCALE_MAX, step: 0.05, default: 1 },
  lyrics_font: choice("lyrics_font", "Lyric font", [["view", "View's own"], ...FONT_VALUES], "view"),
  lyrics_align: choice("lyrics_align", "Alignment", [["view", "View's own"], ["left", "Left"], ["center", "Center"]], "view"),
  accent_color: { key: "accent_color", label: "Accent", kind: "accent", values: [{ value: "album", label: "Follow the album" }, ...ACCENT_SWATCHES.map(([value, label]) => ({ value, label }))], default: "album" },
});

export function backgroundOption(view) {
  const allowed = backgroundsFor(view);
  const values = BACKGROUND_VALUES.filter(([v]) => allowed.includes(v));
  return { ...choice(view + "_background", "Background", values, backgroundDefault(view)), view };
}

// A colour option's named values that are a colour of their own (the rest, "accent", follow the song).
const NAMED_COLORS = { white: "#ffffff", black: "#000000" };
const HEX = /^#[0-9a-f]{6}$/i;

// A view's own look option from the shared list (data/viewoptions.json "options"), as the panel
// shows it: a switch, or a dropdown (a colour option's dropdown lists its named values, then the
// accent swatches by name). null for an unknown key or a retired option.
export function specOption(key) {
  const s = Object.hasOwn(VIEW_OPTIONS.options || {}, key) ? VIEW_OPTIONS.options[key] : null;
  if (!s || s.retired) return null;
  if (s.kind === "toggle") return { key, label: s.label, kind: "toggle", default: s.default };
  const named = s.values.map(([value, label]) => ({ value, label }));
  if (s.kind === "color") {
    const taken = new Set(named.map((v) => NAMED_COLORS[v.value]).filter(Boolean));
    const swatches = ACCENT_SWATCHES.filter(([hex]) => !taken.has(hex)).map(([value, label]) => ({ value, label }));
    return { key, label: s.label, kind: "color", named: named.map((v) => v.value), values: [...named, ...swatches], default: s.default };
  }
  return { key, label: s.label, kind: "choice", values: named, default: s.default };
}

// One option by key: the view's background, its lyric size, a shared one (OPTIONS) or a view's own.
function optionFor(view, key) {
  if (key === "background") return backgroundOption(view);
  // the lyric size is the view's own (lyrics_text_scale_views); lyrics_text_scale is the fallback
  if (key === "lyrics_text_scale") return { ...OPTIONS.lyrics_text_scale, sizeOf: view };
  return Object.hasOwn(OPTIONS, key) ? OPTIONS[key] : specOption(key);
}

// The panel's sections. Each group is {title, place, options}; place is where it sits:
//   "lyrics" the Lyrics card (under this song's timing): the view's lyric size
//   "look"   the Look card: the background and the pinned options
//   "more"   a group behind "More options", in the list's order
//   "all"    "All looks", also behind "More options": the lyric font, alignment and accent colour
export const PLACES = Object.freeze(["lyrics", "look", "more", "all"]);
const isShared = (k) => k.startsWith("lyrics_") || k === "accent_color";
function lyricGroups(view, lyrics) {
  const keys = (lyrics || []).filter(isShared);
  const size = keys.includes("lyrics_text_scale") ? [optionFor(view, "lyrics_text_scale")] : [];
  const all = keys.filter((k) => k !== "lyrics_text_scale").map((k) => optionFor(view, k)).filter(Boolean);
  return [{ title: "Lyrics", place: "lyrics", options: size }, { title: "All looks", place: "all", options: all }];
}
const ordered = (groups) => PLACES.flatMap((p) => groups.filter((g) => g.place === p)).filter((g) => g.options.length);

// The groups for a view from plain key lists: `own` all in the Look card, `lyrics` as the view follows them.
export function quickOptions(view, own = [], lyrics = []) {
  const [size, all] = lyricGroups(view, lyrics);
  return ordered([size, { title: "Look", place: "look", options: own.map((k) => optionFor(view, k)).filter(Boolean) }, all]);
}

// A view's groups from the shared list (data/viewoptions.json): the background and its options
// with `pin` in Look, then one group per `group` in the list's order (behind "More options"),
// then the lyric options it follows. An option with `needs` keeps it (greyed out while that switch is off).
export { VIEW_OPTIONS };
export function viewQuickOptions(view) {
  const v = Object.hasOwn(VIEW_OPTIONS.views, view) ? VIEW_OPTIONS.views[view] : null;
  if (!v) return [];
  const look = { title: "Look", place: "look", options: [] };
  const more = [];
  for (const o of v.own) {
    const base = optionFor(view, o.key);
    if (!base) continue;
    const option = o.needs ? { ...base, needs: o.needs } : base;
    if (o.key === "background" || o.pin || !o.group) { look.options.push(option); continue; }
    let g = more.find((x) => x.title === o.group);
    if (!g) more.push((g = { title: o.group, place: "more", options: [] }));
    g.options.push(option);
  }
  const [size, all] = lyricGroups(view, v.lyrics);
  return ordered([size, look, ...more, all]);
}

// The quiet line on the "More options" row: what it holds ("Words, song card, all looks").
export function moreSummary(groups) {
  const titles = (groups || []).filter((g) => g.place === "more" || g.place === "all").map((g) => g.title);
  const s = titles.join(", ").toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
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
      // null: the view's own size goes, it follows the size for every view again
      if (value === null) return option.sizeOf ? { lyrics_text_scale_views: { [option.sizeOf]: null } } : null;
      const n = Number(value);
      if (!Number.isFinite(n)) return null;
      const v = Math.round(Math.min(option.max, Math.max(option.min, n)) * 100) / 100;
      return option.sizeOf ? { lyrics_text_scale_views: { [option.sizeOf]: v } } : { [option.key]: v };
    }
    case "accent":
      return value === "album" || (typeof value === "string" && HEX.test(value))
        ? { [option.key]: value.toLowerCase() } : null;
    case "color":
      if (option.named.includes(value)) return { [option.key]: value };
      return typeof value === "string" && HEX.test(value) ? { [option.key]: value.toLowerCase() } : null;
    default:
      return option.values.some((v) => v.value === value) ? { [option.key]: value } : null;
  }
}

// What a dropdown lists for an option and its current value: its values, plus "Your color" for
// a colour set elsewhere (the settings window's picker) that is not one of them.
export function menuItems(option, value) {
  const items = option.values.map((v) => ({ value: v.value, label: v.label }));
  if ((option.kind === "color" || option.kind === "accent") && typeof value === "string" && !items.some((i) => i.value === value)) {
    items.push({ value, label: "Your color" });
  }
  return items;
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

// The clip-path that shows only the anchor's pill inside the panel's box: where the panel's
// window grows from and shrinks back to. Rects are {left, top, right, bottom} in the same pixels.
export function anchorClip(panel, anchor) {
  const r = Math.max(0, (anchor.bottom - anchor.top) / 2);
  const px = (n) => `${Math.round(n * 10) / 10}px`;
  return `inset(${px(anchor.top - panel.top)} ${px(panel.right - anchor.right)} ${px(panel.bottom - anchor.bottom)} ${px(anchor.left - panel.left)} round ${px(r)})`;
}

// Where a dropdown's menu goes: under its button, right edges aligned, or above it when there is
// no room below; never past the viewport. Returns {left, top, width, maxHeight, below}.
export function menuPlacement({ button, menu, viewport, gap = 6, margin = 8 }) {
  const w = Math.min(Math.max(button.right - button.left, menu.width), viewport.width - 2 * margin);
  const room = viewport.height - 2 * margin;
  const h = Math.min(menu.height, room);
  let top = button.bottom + gap;
  let below = true;
  if (top + h > viewport.height - margin) {
    const up = button.top - gap - h;
    if (up >= margin) { top = up; below = false; } else top = Math.max(margin, viewport.height - margin - h);
  }
  const left = Math.max(margin, Math.min(viewport.width - w - margin, button.right - w));
  return { left: Math.round(left), top: Math.round(top), width: Math.round(w), maxHeight: Math.round(room), below };
}

export const formatScale = (v) => `${Math.round(v * 100)}%`;
const formatOffset = (ms) => `${ms > 0 ? "+" : ""}${(ms / 1000).toFixed(1)} s`;

// Values kept in step with prefs.js, checked by tests/test_quickpanel.mjs.
export const VALID = { BACKGROUNDS, LYRICS_FONTS, LYRICS_ALIGNS };

const GEAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M10.3 2.6c.2-.9 1-1.4 1.7-1.4s1.5.5 1.7 1.4l.3 1.3c.5.2 1 .4 1.5.7l1.2-.7c.8-.5 1.8-.3 2.3.3.6.6.8 1.5.3 2.3l-.7 1.2c.3.5.5 1 .7 1.5l1.3.3c.9.2 1.4 1 1.4 1.7s-.5 1.5-1.4 1.7l-1.3.3c-.2.5-.4 1-.7 1.5l.7 1.2c.5.8.3 1.8-.3 2.3-.6.6-1.5.8-2.3.3l-1.2-.7c-.5.3-1 .5-1.5.7l-.3 1.3c-.2.9-1 1.4-1.7 1.4s-1.5-.5-1.7-1.4l-.3-1.3c-.5-.2-1-.4-1.5-.7l-1.2.7c-.8.5-1.8.3-2.3-.3-.6-.6-.8-1.5-.3-2.3l.7-1.2c-.3-.5-.5-1-.7-1.5l-1.3-.3C2.7 13.5 2.2 12.7 2.2 12s.5-1.5 1.4-1.7l1.3-.3c.2-.5.4-1 .7-1.5l-.7-1.2c-.5-.8-.3-1.8.3-2.3.6-.6 1.5-.8 2.3-.3l1.2.7c.5-.3 1-.5 1.5-.7l.3-1.3ZM12 15.4a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8Z"/></svg>';
const ICONS = {
  minus: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6h7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  plus: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6h7M6 2.5v7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  reset: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.3 6a3.7 3.7 0 1 0 1.2-2.7M2.3 1.6v2.2h2.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 1.5 7 5l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  check: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.3 5 8.8l4.5-5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// Closed, the panel is display:none (hidden): no layer, nothing running. Open, its darker
// glass keeps small labels readable over bright art. It grows out of the gear (animatePanel, a Web
// Animation of clip-path and opacity that is cancelled once done, so no compositor hint stays).
const CSS = `
.ag-qp, .ag-menu {
  background: var(--ag-glass-sheen), var(--ag-quick-panel-fill);
  -webkit-backdrop-filter: var(--ag-floating-bar-backdrop); backdrop-filter: var(--ag-floating-bar-backdrop);
  box-shadow: var(--ag-floating-bar-ring), var(--ag-glass-rim), var(--ag-player-bar-shadow);
  color: var(--ag-white); text-align: left;
  font: 400 var(--ag-text-quick)/1.25 var(--ag-font-system);
  text-shadow: 0 1px 2px var(--ag-black-25);
  -webkit-font-smoothing: antialiased;
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--ag-white-20) transparent; }
.ag-qp { position: fixed; z-index: 1001; box-sizing: border-box;
  width: min(calc(100vw - 24px), 19.5em);
  padding: .7em; border-radius: 2em; }
.ag-qp[hidden], .ag-menu[hidden] { display: none; }
.ag-qp:focus { outline: none; }
.ag-qp *, .ag-menu * { box-sizing: border-box; }
.ag-qp input, .ag-qp button, .ag-menu button { font: inherit; color: inherit; }
/* the content settles in row by row as the glass opens */
.ag-qp > :not(.ag-qp-morewrap) { opacity: 0; transition: opacity .12s ease-in; }
.ag-qp.open > :not(.ag-qp-morewrap) { opacity: 1; transition: opacity .4s cubic-bezier(.22, 1, .36, 1) calc(.1s + var(--i, 0) * 25ms); }
.ag-qp.enter .ag-qp-row > :not(.ag-qp-label) { animation: ag-qp-slide-in .55s ${SPRING} calc(.1s + var(--j, 0) * 22ms) backwards; }
@keyframes ag-qp-slide-in { from { opacity: 0; transform: translateX(20px); } }
.ag-qp .ag-qp-heading { margin: .65em .8em .3em; font-size: .8em; font-weight: 500; color: var(--ag-quick-muted); }
.ag-qp .ag-qp-heading[hidden], .ag-qp .ag-qp-card[hidden], .ag-qp .ag-qp-row[hidden] { display: none; }
.ag-qp .ag-qp-first { margin-top: .2em; }
.ag-qp .ag-qp-card { border-radius: 1.5em; background: var(--ag-glass-card); box-shadow: var(--ag-glass-card-ring); overflow: hidden; }
.ag-qp .ag-qp-gap { margin-top: .45em; }
.ag-qp .ag-qp-row { position: relative; display: flex; align-items: center; justify-content: space-between; gap: .6em; height: 2.2em; padding: 0 .9em; }
.ag-qp .ag-qp-row + .ag-qp-row::before { content: ""; position: absolute; top: 0; left: .75em; right: 0; height: 1px; background: var(--ag-white-08); }
.ag-qp .ag-qp-label { flex: 1 1 auto; min-width: 0; font-size: .95em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ag-qp .ag-qp-row.dim { opacity: .45; }

/* dropdown button: a pill with the chosen value; its list is the .ag-menu below */
.ag-qp .ag-qp-select { display: block; flex: none; min-width: 7.5em; max-width: 60%; height: 1.75em; margin: 0; padding: 0 2em 0 .9em; border: 0; border-radius: var(--ag-radius-pill);
  font-size: .875em; font-weight: 500; text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer;
  background: var(--ag-control-fill) var(--ag-quick-select-icon) no-repeat right .6em center / .75em; appearance: none; -webkit-appearance: none;
  transition: background-color .15s ease, transform .15s ease; }
.ag-qp .ag-qp-select:hover, .ag-qp .ag-qp-select[aria-expanded="true"] { background-color: var(--ag-quick-control-hover); }
.ag-qp .ag-qp-select:active { transform: scale(.97); }
.ag-qp .ag-qp-select:focus-visible { outline: 2px solid var(--ag-white-85); outline-offset: 2px; }

/* the dropdown's list: the same glass, growing out of its button */
.ag-menu { background-color: var(--ag-quick-menu-fill); position: fixed; z-index: 1002; box-sizing: border-box; padding: .4em; border-radius: 1.6em; }
.ag-menu button { appearance: none; display: flex; align-items: center; gap: .4em; width: 100%; height: 2.1em; margin: 0; padding: 0 1em 0 .5em; border: 0; border-radius: var(--ag-radius-pill);
  background: none; font-size: .95em; text-align: left; white-space: nowrap; cursor: pointer; transition: background-color .15s ease; }
.ag-menu button:hover, .ag-menu button:focus-visible { background: var(--ag-white-12); outline: none; }
.ag-menu button:focus-visible { box-shadow: inset 0 0 0 1.5px var(--ag-white-60); }
.ag-menu button[aria-selected="true"] { font-weight: 600; }
.ag-menu i { flex: none; display: grid; place-items: center; width: 1.1em; height: 1.1em; }
.ag-menu i svg { width: .85em; height: .85em; opacity: 0; }
.ag-menu button[aria-selected="true"] i svg { opacity: 1; }
.ag-menu.enter button { animation: ag-qp-item-in .55s ${SPRING} calc(.08s + var(--k, 0) * 24ms) backwards; }
@keyframes ag-qp-item-in { from { opacity: 0; transform: translateY(-5px); } }

/* switch: white when on, like the settings window (the song's colour stays in the lyrics) */
.ag-qp input.ag-qp-switch { appearance: none; -webkit-appearance: none; position: relative; flex: none; margin: 0; cursor: pointer;
  width: 2.5em; height: 1.5em; border-radius: var(--ag-radius-pill); background: var(--ag-quick-switch-off); transition: background-color .2s ease; }
.ag-qp input.ag-qp-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: calc(1.5em - 4px); height: calc(1.5em - 4px); border-radius: var(--ag-radius-circle);
  background: var(--ag-white); box-shadow: var(--ag-quick-switch-shadow); transition: transform .3s ${SPRING}; }
.ag-qp input.ag-qp-switch:checked { background: var(--ag-switch-on); }
.ag-qp input.ag-qp-switch:checked::after { background: var(--ag-control-ink); box-shadow: none; transform: translateX(1em); }
.ag-qp input.ag-qp-switch:disabled { cursor: default; }
.ag-qp input.ag-qp-switch:focus-visible, .ag-qp .ag-qp-link:focus-visible, .ag-qp .ag-qp-more:focus-visible { outline: 2px solid var(--ag-white-85); outline-offset: -2px; }

/* slider */
.ag-qp .ag-qp-range { flex: none; display: flex; align-items: center; gap: .6em; }
.ag-qp input[type="range"] { --fill: 33%; appearance: none; -webkit-appearance: none; width: 5.25em; height: 1.5em; margin: 0; background: transparent; cursor: pointer; }
.ag-qp input[type="range"]::-webkit-slider-runnable-track { height: .25em; border-radius: var(--ag-radius-pill);
  background: linear-gradient(to right, var(--ag-slider-fill) var(--fill), var(--ag-slider-track) var(--fill)); }
.ag-qp input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 1.25em; height: 1.25em; margin-top: -.5em; border-radius: var(--ag-radius-circle);
  background: var(--ag-white); box-shadow: var(--ag-quick-thumb-shadow); transition: transform .15s ease; }
.ag-qp input[type="range"]:active::-webkit-slider-thumb { transform: scale(1.08); }
.ag-qp input[type="range"]:focus-visible { outline: none; }
.ag-qp input[type="range"]:focus-visible::-webkit-slider-thumb { box-shadow: var(--ag-quick-focus-ring), var(--ag-quick-thumb-shadow); }
.ag-qp output { min-width: 2.75em; text-align: right; font-size: .875em; font-variant-numeric: tabular-nums; color: var(--ag-quick-muted); }

/* accent colour: one row of swatches, Auto first */
.ag-qp .ag-qp-swatches { flex: none; display: flex; flex-wrap: nowrap; align-items: center; gap: .15em; }
.ag-qp .ag-qp-swatches label { position: relative; display: flex; padding: .06em; }
.ag-qp input.ag-qp-vh { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.ag-qp .ag-qp-swatch { display: block; width: 1.05em; height: 1.05em; border-radius: var(--ag-radius-circle); background: var(--sw);
  box-shadow: inset 0 0 0 1px var(--ag-white-15); pointer-events: none; transition: transform .15s ease, box-shadow .15s ease; }
.ag-qp .ag-qp-auto { background: conic-gradient(var(--ag-qp-auto1, var(--ag-auto-swatch-light)) 0 33.4%, var(--ag-qp-auto2, var(--ag-qp-auto1, var(--ag-auto-swatch-dark))) 0 66.7%, var(--ag-qp-auto3, var(--ag-qp-auto1, var(--ag-auto-swatch-pale))) 0); }
.ag-qp .ag-qp-swatches label:hover .ag-qp-swatch { transform: scale(1.1); }
.ag-qp .ag-qp-swatches label:active .ag-qp-swatch { transform: scale(.92); }
.ag-qp .ag-qp-swatches input:checked + .ag-qp-swatch { box-shadow: 0 0 0 2px var(--ag-swatch-ring), 0 0 0 3.5px var(--ag-white); }
.ag-qp .ag-qp-swatches input:focus-visible + .ag-qp-swatch { box-shadow: 0 0 0 2px var(--ag-swatch-focus-ring), 0 0 0 3.5px var(--ag-white-60); }

/* this song's timing: - / value / + / reset */
.ag-qp .ag-qp-link { appearance: none; border: 0; background: none; padding: .25em .75em; color: var(--ag-quick-muted); font-size: .8em; cursor: pointer; border-radius: var(--ag-radius-pill);
  transition: color .15s ease, background-color .15s ease, transform .15s ease; }
.ag-qp .ag-qp-link:hover { color: var(--ag-white); background: var(--ag-white-08); }
.ag-qp .ag-qp-link:active:not(:disabled) { transform: scale(.96); }
.ag-qp .ag-qp-timing { flex: none; display: flex; align-items: center; gap: .35em; white-space: nowrap; }
.ag-qp .ag-qp-timing output { min-width: 4.5ch; text-align: center; }
.ag-qp .ag-qp-icon { display: grid; place-items: center; width: 1.75em; height: 1.75em; padding: 0; border-radius: var(--ag-radius-circle); color: var(--ag-white); background: var(--ag-control-fill); font-size: 1em; }
.ag-qp .ag-qp-icon svg { width: .85em; height: .85em; }
.ag-qp .ag-qp-icon:hover:not(:disabled) { background: var(--ag-quick-control-hover); }
.ag-qp .ag-qp-icon:disabled { opacity: .45; cursor: default; }

/* More options / Fewer options: one row that folds the rest in and out */
.ag-qp .ag-qp-more { appearance: none; border: 0; background: none; width: 100%; cursor: pointer; text-align: left; transition: background-color .15s ease; }
.ag-qp .ag-qp-more:hover { background: var(--ag-white-05); }
.ag-qp .ag-qp-more:active { background: var(--ag-white-08); }
.ag-qp .ag-qp-more .ag-qp-label { flex: none; font-weight: 500; }
.ag-qp .ag-qp-more .ag-qp-sum { flex: 1 1 auto; min-width: 0; text-align: right; font-size: .875em; color: var(--ag-quick-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ag-qp .ag-qp-more svg { flex: none; width: .75em; height: .75em; color: var(--ag-quick-muted); transition: transform .18s ease; }
.ag-qp .ag-qp-more[aria-expanded="true"] svg { transform: rotate(90deg); }
.ag-qp .ag-qp-more[aria-expanded="true"] .ag-qp-sum { visibility: hidden; }
.ag-qp .ag-qp-more.ag-qp-less svg { transform: rotate(-90deg); }
.ag-qp .ag-qp-morewrap { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .32s cubic-bezier(.22, 1, .36, 1), opacity .22s ease; }
.ag-qp .ag-qp-morewrap > div { min-height: 0; overflow: hidden; }
.ag-qp .ag-qp-morewrap.open { grid-template-rows: 1fr; opacity: 1; }
.ag-qp:not(.open) > .ag-qp-morewrap.open { opacity: 0; transition: opacity .1s ease-in; }
.ag-qp .ag-qp-note { margin: .5em .8em 0; font-size: .75em; color: var(--ag-quick-muted); }
.ag-qp .ag-qp-foot { display: flex; justify-content: flex-end; align-items: center; margin-top: .3em; }
.ag-qp .ag-qp-foot[hidden] { display: none; }

/* the gear: turns and stays lit while its panel is open */
.ag-qp-gear svg { transition: transform .6s ${SPRING}; }
.ag-qp-gear[aria-expanded="true"] svg { transform: rotate(60deg); }
.ag-cb-btn.ag-qp-gear[aria-expanded="true"], .ag-cb-btn.ag-qp-gear[aria-expanded="true"]:hover {
  background: var(--ag-white-20); color: var(--ag-white); box-shadow: inset 0 0 0 1px var(--ag-white-22), 0 0 14px var(--ag-white-16); }

@media (orientation: portrait) { .ag-qp, .ag-menu { font-size: var(--ag-text-quick-portrait); } }
.ag-qp.reduced > *, .ag-qp.reduced .ag-qp-row > * { opacity: 1; transition: none !important; animation: none !important; }
.ag-qp.reduced *, .ag-menu.reduced *, .ag-qp-gear.reduced svg { transition: none !important; animation: none !important; }
@media (prefers-reduced-motion: reduce) {
  .ag-qp > *, .ag-qp.open > * { opacity: 1; transition: none !important; }
  .ag-qp *, .ag-menu *, .ag-qp-gear svg { transition: none !important; animation: none !important; }
}
`;

function injectStyle(doc) {
  if (typeof doc.getElementById === "function" && doc.getElementById(STYLE_ID)) return;
  loadUITokens(doc);
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = CSS;
  (doc.head || doc.documentElement || doc.body).appendChild(style);
}

let panelCount = 0;

// Mount the panel. options: {title, groups (from viewQuickOptions), bar (a mounted control bar:
// adds a gear button) or anchor (an existing button that opens it), row, avoid}.
export function mountQuickPanel(ag, options = {}) {
  const doc = options.document || globalThis.document;
  const win = options.window || doc?.defaultView || globalThis.window;
  if (!doc || !win || !doc.body) return { open() {}, close() {}, toggle() {}, isOpen: () => false, destroy() {}, button: null };
  injectStyle(doc);
  const id = `ag-qp-${++panelCount}`;
  const groups = (options.groups || []).map((g) => ({ ...g, place: PLACES.includes(g.place) ? g.place : g.title ? "more" : "look" }));
  const title = options.title ? `${options.title} settings` : "Settings";
  const fromBar = !!(options.bar && typeof options.bar.addButton === "function");

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const html = (n, markup) => { n.innerHTML = markup; return n; };

  const panel = el("div", "ag-qp");
  panel.id = id;
  panel.hidden = true;
  panel.tabIndex = -1;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", title);

  const controls = []; // {option, row, sync(value)}
  const rows = []; // every row, for the entrance stagger
  let rangeTimer = null;
  let rangePending = null;
  const send = (option, value) => {
    const patch = settingsPatch(option, value);
    if (patch) ag.setSettings(patch);
  };

  // Every option is one row: its label on the left, its control on the right.
  const makeRow = (key, text, labelFor) => {
    const row = el("div", "ag-qp-row");
    const label = el(labelFor ? "label" : "span", "ag-qp-label", text);
    label.id = `${id}-${key}-label`;
    if (labelFor) label.htmlFor = labelFor;
    row.append(label);
    rows.push(row);
    return row;
  };

  // ---- the dropdown list (one at a time) ----
  let menuEl = null;
  let menuBtn = null;
  let menuAnim = null;
  const closingMenus = new Map(); // a menu shrinking away -> its clean-up
  // reduced motion: the app's setting, the system's, or the views' ?motion=reduced
  let motionParam = false;
  try { motionParam = new URLSearchParams(win.location?.search || "").get("motion") === "reduced"; } catch { /* ignore */ }
  const reducedMotion = () => motionParam || ag.settings?.reduced_motion === true
    || (typeof win.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const rectOf = (n) => { const b = n.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
  // a menu grows from a pill as wide as its button, on the edge next to the button
  const menuClip = (menu, btn) => {
    const m = rectOf(menu), b = rectOf(btn), bh = b.bottom - b.top, below = m.top >= b.top;
    const pill = { left: Math.max(m.left, b.left), right: Math.min(m.right, b.right), top: below ? m.top : m.bottom - bh, bottom: below ? m.top + bh : m.bottom };
    return { from: anchorClip(m, pill), full: `inset(0px round ${Math.round(parseFloat(win.getComputedStyle(menu).fontSize) * 1.6)}px)` };
  };
  function openMenu(btn, items, current, pick) {
    closeMenu(false, true);
    const menu = el("div", "ag-menu enter");
    menu.setAttribute("role", "listbox");
    menu.setAttribute("aria-label", btn.dataset.label || "Options");
    menu.dataset.noPan = "";
    menu.classList.toggle("reduced", reducedMotion());
    items.forEach((it, k) => {
      const b = el("button");
      b.type = "button";
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(it.value === current));
      b.style.setProperty("--k", String(k));
      html(b, `<i>${ICONS.check}</i>`);
      b.append(it.label);
      b.addEventListener("click", () => { pick(it.value); closeMenu(true); });
      menu.append(b);
    });
    for (const type of ["keydown", "keyup", "click", "dblclick", "pointerdown", "wheel", "contextmenu"]) {
      menu.addEventListener(type, (e) => { if (!(type === "keydown" && e.key === "Escape")) e.stopPropagation(); });
    }
    menu.addEventListener("pointerenter", onEnter);
    menu.addEventListener("pointerleave", onLeave);
    menu.addEventListener("keydown", (e) => {
      const list = [...menu.children];
      const i = list.indexOf(doc.activeElement);
      const go = (n) => { e.preventDefault(); list[(n + list.length) % list.length].focus(); };
      if (e.key === "ArrowDown") go(i + 1);
      else if (e.key === "ArrowUp") go(i < 0 ? -1 : i - 1);
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(-1);
      else if (e.key === "Tab") { e.preventDefault(); closeMenu(true); }
    });
    menu.style.visibility = "hidden";
    doc.body.append(menu);
    const p = menuPlacement({
      button: rectOf(btn), menu: { width: menu.offsetWidth, height: menu.scrollHeight },
      viewport: { width: win.innerWidth, height: win.innerHeight },
    });
    Object.assign(menu.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.width}px`, maxHeight: `${p.maxHeight}px`, visibility: "" });
    menuEl = menu;
    menuBtn = btn;
    btn.setAttribute("aria-expanded", "true");
    if (!reducedMotion() && typeof menu.animate === "function") {
      const c = menuClip(menu, btn);
      menuAnim = menu.animate([{ clipPath: c.from, opacity: 0 }, { opacity: 1, offset: 0.18 }, { clipPath: c.full, opacity: 1 }], { duration: 520, easing: SPRING });
      menuAnim.onfinish = () => { menuAnim = null; };
    }
    win.setTimeout(() => { if (menuEl === menu) menu.classList.remove("enter"); }, 900);
    const sel = [...menu.children].find((b) => b.getAttribute("aria-selected") === "true") || menu.children[0];
    if (sel) sel.focus({ preventScroll: true });
  }
  function closeMenu(focusBtn, instant = false) {
    if (!menuEl) return;
    const menu = menuEl, btn = menuBtn;
    menuEl = menuBtn = null;
    if (menuAnim) { menuAnim.cancel(); menuAnim = null; }
    btn.setAttribute("aria-expanded", "false");
    // out of reach at once: no focus, no clicks, while it shrinks away
    menu.inert = true;
    menu.style.pointerEvents = "none";
    if (instant || reducedMotion() || !btn.isConnected || typeof menu.animate !== "function") { menu.remove(); return focusBack(); }
    const c = menuClip(menu, btn);
    const a = menu.animate([{ clipPath: c.full, opacity: 1 }, { clipPath: c.from, opacity: 0 }], { duration: 240, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "forwards" });
    let timer = null;
    const gone = () => {
      if (!closingMenus.has(menu)) return;
      closingMenus.delete(menu);
      win.clearTimeout(timer);
      a.cancel();
      menu.remove();
    };
    closingMenus.set(menu, gone);
    a.onfinish = gone;
    timer = win.setTimeout(gone, 240 + 150); // a page that draws no frames never finishes it
    focusBack();
    function focusBack() {
      if (focusBtn && btn.isConnected) btn.focus({ preventScroll: true });
    }
  }

  // ---- controls ----
  function addControl(card, option) {
    const name = `${id}-${option.key}`;
    if (option.kind === "toggle") {
      const row = makeRow(option.key, option.label, name);
      const input = el("input", "ag-qp-switch");
      input.type = "checkbox";
      input.id = name;
      input.setAttribute("role", "switch");
      input.addEventListener("change", () => send(option, input.checked));
      row.append(input);
      card.append(row);
      controls.push({ option, row, input, sync: (v) => { input.checked = v; } });
    } else if (option.kind === "range") {
      const row = makeRow(option.key, option.label, name);
      const box = el("div", "ag-qp-range");
      const input = el("input");
      Object.assign(input, { type: "range", id: name, min: option.min, max: option.max, step: option.step });
      input.title = option.sizeOf ? "Double-click to follow the size for every look" : "Double-click for 100%";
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
      // double-click: back to the default (a view's own size goes: it follows the size for every view)
      input.addEventListener("dblclick", () => {
        endDrag();
        lastInput = Date.now();
        const s = { ...(ag.settings || {}) };
        if (option.sizeOf && s.lyrics_text_scale_views && typeof s.lyrics_text_scale_views === "object") {
          const { [option.sizeOf]: _gone, ...rest } = s.lyrics_text_scale_views;
          s.lyrics_text_scale_views = rest;
        }
        const v = option.sizeOf ? textScale(s, option.sizeOf) : option.default;
        input.value = String(v);
        showValue(v);
        send(option, option.sizeOf ? null : option.default);
      });
      box.append(input, out);
      row.append(box);
      card.append(row);
      controls.push({ option, row, input, sync: (v) => { if (busy()) return; input.value = String(v); showValue(v); } });
    } else if (option.kind === "accent") {
      // the accent colour: a row of swatches, Auto (follow the album) first
      const row = makeRow(option.key, option.label, null);
      const group = el("div", "ag-qp-swatches");
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-labelledby", `${id}-${option.key}-label`);
      const inputs = [];
      let custom = null; // a fixed accent colour that is not one of the swatches
      const addChoice = (value, text) => {
        const label = el("label");
        const input = el("input", "ag-qp-vh");
        Object.assign(input, { type: "radio", name, value });
        input.setAttribute("aria-label", text);
        label.title = text;
        const sw = el("span", value === "album" ? "ag-qp-swatch ag-qp-auto" : "ag-qp-swatch");
        if (value !== "album") sw.style.setProperty("--sw", value);
        label.append(input, sw);
        input.addEventListener("change", () => { if (input.checked) send(option, value); });
        group.append(label);
        inputs.push(input);
        return label;
      };
      for (const v of option.values) addChoice(v.value, v.value === "album" ? "Auto: follow the album" : v.label);
      row.append(group);
      card.append(row);
      controls.push({
        option, row,
        sync: (value) => {
          // "Your color" stands for a fixed colour set elsewhere (the settings window's picker) that
          // is not one of the swatches, so it follows the setting: it takes the new colour, and it
          // goes as soon as the value is a named one again (AG65: no swatch of a colour no longer set).
          const own = custom ? custom.firstChild : null;
          const named = value === "album" || inputs.some((i) => i !== own && i.value === value);
          if (custom && (named || own.value !== value)) {
            const at = inputs.indexOf(own);
            if (at >= 0) inputs.splice(at, 1);
            custom.remove();
            custom = null;
          }
          if (!named && !custom) custom = addChoice(value, "Your color");
          for (const i of inputs) i.checked = i.value === value;
        },
      });
    } else {
      // every choice (a colour option too): a dropdown
      const row = makeRow(option.key, option.label, name);
      const btn = el("button", "ag-qp-select");
      btn.type = "button";
      btn.id = name;
      btn.dataset.label = option.label;
      btn.setAttribute("aria-haspopup", "listbox");
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-labelledby", `${id}-${option.key}-label ${name}`);
      let current = option.default;
      const show = (v) => {
        current = v;
        const it = menuItems(option, v).find((i) => i.value === v);
        btn.textContent = it ? it.label : "";
      };
      btn.addEventListener("click", () => {
        if (menuBtn === btn) { closeMenu(true); return; }
        openMenu(btn, menuItems(option, current), current, (v) => { show(v); send(option, v); });
      });
      btn.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (menuBtn !== btn) openMenu(btn, menuItems(option, current), current, (v) => { show(v); send(option, v); });
        }
      });
      row.append(btn);
      card.append(row);
      controls.push({ option, row, input: btn, sync: show });
    }
  }

  const heading = (text, cls = "") => el("h3", `ag-qp-heading${cls ? " " + cls : ""}`, text);
  const byPlace = (p) => groups.filter((g) => g.place === p);

  // Lyrics: this song's timing (only while a song with a key plays), then the view's lyric size.
  const lyricsHead = heading("Lyrics", "ag-qp-first");
  const lyricsCard = el("div", "ag-qp-card");
  const songRow = makeRow("song-timing", "Timing", null);
  songRow.title = "Lyrics timing for this song";
  const timing = el("div", "ag-qp-timing");
  timing.setAttribute("role", "group");
  timing.setAttribute("aria-label", "Lyrics timing for this song");
  const timingButton = (icon, label, delta) => {
    const button = html(el("button", "ag-qp-link ag-qp-icon"), ICONS[icon]);
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => ag.nudgeSongTiming(delta));
    return button;
  };
  const later = timingButton("minus", "Later", -100);
  const earlier = timingButton("plus", "Earlier", 100);
  const reset = timingButton("reset", "Reset timing", null);
  const songValue = el("output");
  timing.append(later, songValue, earlier, reset);
  songRow.append(timing);
  lyricsCard.append(songRow);
  for (const g of byPlace("lyrics")) for (const o of g.options) addControl(lyricsCard, o);
  const hasSize = byPlace("lyrics").some((g) => g.options.length);
  panel.append(lyricsHead, lyricsCard);

  // Look: the background and the pinned options.
  const look = byPlace("look").flatMap((g) => g.options);
  const lookCard = look.length ? el("div", "ag-qp-card") : null;
  if (lookCard) {
    for (const o of look) addControl(lookCard, o);
    panel.append(heading("Look"), lookCard);
  }

  let karaokeRow, karaokeInput, karaokeNote;
  let singerRow, singerInput, singerOut;
  let singerTimer = null;
  let singerPending = null;
  let singerDragging = false;
  let singerLastSent = null;
  const SINGER_DRAG_END = ["pointerup", "pointercancel", "blur"];
  const clearSingerTimer = () => {
    if (singerTimer !== null) { win.clearTimeout(singerTimer); singerTimer = null; }
  };
  const showSingerLevel = (v) => {
    const pct = Math.round(Math.min(100, Math.max(0, v)));
    const s = `${pct}%`;
    singerOut.textContent = s;
    singerInput.setAttribute("aria-valuetext", s);
    singerInput.style.setProperty("--fill", `${pct}%`);
  };
  const sendSinger = (raw) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return false;
    const clamped = Math.round(Math.min(100, Math.max(0, n)));
    if (!ag.setSingerLevel(clamped)) {
      singerPending = null;
      singerLastSent = null;
      clearSingerTimer();
      endSingerDrag(false);
      syncKaraoke(true);
      return false;
    }
    singerLastSent = clamped;
    return true;
  };
  const endSingerDrag = (flush = true) => {
    if (singerDragging) {
      singerDragging = false;
      for (const t of SINGER_DRAG_END) win.removeEventListener(t, onSingerDragEnd, true);
    }
    if (flush && singerPending !== null) {
      const next = singerPending;
      singerPending = null;
      clearSingerTimer();
      sendSinger(next);
    }
  };
  const onSingerDragEnd = () => endSingerDrag(true);
  const singerBusy = () => singerDragging || singerPending !== null || singerTimer !== null;

  function addKaraoke() {
    karaokeRow = makeRow("karaoke", "Karaoke", `${id}-karaoke`);
    karaokeRow.hidden = true;
    karaokeRow.title = "Lower the singer so you can sing along";
    karaokeInput = el("input", "ag-qp-switch");
    karaokeInput.type = "checkbox";
    karaokeInput.id = `${id}-karaoke`;
    karaokeInput.setAttribute("role", "switch");
    karaokeInput.setAttribute("aria-description", karaokeRow.title);
    karaokeInput.addEventListener("change", () => {
      if (!ag.setKaraoke(karaokeInput.checked)) syncKaraoke();
    });

    const singerName = `${id}-singer-level`;
    const singerDesc = "How loud the singer is while Karaoke is on";
    singerRow = makeRow("singer-level", "Singer volume", singerName);
    singerRow.hidden = true;
    singerRow.title = singerDesc;
    const box = el("div", "ag-qp-range");
    singerInput = el("input");
    Object.assign(singerInput, { type: "range", id: singerName, min: 0, max: 100, step: 5 });
    singerInput.title = singerDesc;
    singerInput.setAttribute("aria-description", singerDesc);
    singerOut = el("output");
    singerOut.htmlFor = singerName;
    singerInput.addEventListener("pointerdown", () => {
      if (!singerDragging) {
        singerDragging = true;
        for (const t of SINGER_DRAG_END) win.addEventListener(t, onSingerDragEnd, true);
      }
    });
    singerInput.addEventListener("lostpointercapture", onSingerDragEnd);
    singerInput.addEventListener("input", () => {
      const v = Number(singerInput.value);
      showSingerLevel(v);
      singerPending = v;
      if (singerTimer === null) {
        singerPending = null;
        if (sendSinger(v)) {
          singerTimer = win.setTimeout(function tick() {
            singerTimer = null;
            if (singerPending !== null) {
              const next = singerPending;
              singerPending = null;
              if (sendSinger(next)) singerTimer = win.setTimeout(tick, SINGER_SEND_MS);
            }
          }, SINGER_SEND_MS);
        }
      }
    });
    singerInput.addEventListener("change", () => {
      endSingerDrag(false);
      singerPending = null;
      clearSingerTimer();
      const v = Math.round(Math.min(100, Math.max(0, Number(singerInput.value))));
      if (!Number.isFinite(v)) return;
      showSingerLevel(v);
      if (v !== singerLastSent) sendSinger(v);
    });
    box.append(singerInput, singerOut);
    singerRow.append(box);

    karaokeNote = el("p", "ag-qp-note");
    karaokeNote.setAttribute("role", "status");
    karaokeNote.hidden = true;
    karaokeRow.append(karaokeInput);
    // A look with no options of its own (Vinyl) has no Look card: the switch sits with the lyrics.
    (lookCard || lyricsCard).append(karaokeRow, singerRow, karaokeNote);
  }

  function syncKaraoke(forceSinger = false) {
    const k = ag.karaoke;
    const visible = groups.length > 0 && k?.available === true && ag.connected !== false;
    const hasSingerLevel = Number.isFinite(k?.singer_level);
    const singerVisible = visible && k?.enabled === true && hasSingerLevel;
    if (visible && !karaokeRow) addKaraoke();
    if (!karaokeRow) return;
    const wasSingerFocused = doc.activeElement === singerInput;
    const wasKaraokeFocused = doc.activeElement === karaokeInput;
    karaokeRow.hidden = !visible;
    karaokeInput.checked = k?.enabled === true;
    singerRow.hidden = !singerVisible;
    if (!singerVisible) {
      endSingerDrag(false);
      clearSingerTimer();
      singerPending = null;
      singerLastSent = null;
    } else if (forceSinger || !singerBusy()) {
      const level = Math.round(Math.min(100, Math.max(0, k.singer_level)));
      singerInput.value = String(level);
      showSingerLevel(level);
      singerLastSent = null;
    }
    const note = k?.reason || (k?.state === "starting" ? "Starting Karaoke…"
      : k?.state === "waiting" ? "Waiting for Apple Music playback." : "");
    karaokeNote.textContent = note;
    karaokeNote.hidden = karaokeRow.hidden || !note;
    if (openNow && wasSingerFocused && !singerVisible) {
      (visible ? karaokeInput : panel).focus({ preventScroll: true });
    } else if (openNow && wasKaraokeFocused && !visible) {
      panel.focus({ preventScroll: true });
    }
  }

  // More options: the view's other groups and the options for all views, folded by default.
  const moreGroups = [...byPlace("more"), ...byPlace("all")];
  let moreOpen = false;
  let moreRow = null, moreWrap = null, moreInner = null;
  const moreButton = (label, less) => {
    const b = el("button", `ag-qp-row ag-qp-more${less ? " ag-qp-less" : ""}`);
    b.type = "button";
    b.setAttribute("aria-expanded", "false");
    b.setAttribute("aria-controls", `${id}-more`);
    b.append(el("span", "ag-qp-label", label), el("span", "ag-qp-sum", less ? "" : moreSummary(moreGroups)));
    b.insertAdjacentHTML("beforeend", ICONS.chevron);
    b.addEventListener("click", () => setMore(!moreOpen, less));
    return b;
  };
  if (moreGroups.length) {
    const card = el("div", "ag-qp-card ag-qp-gap");
    moreRow = moreButton("More options", false);
    card.append(moreRow);
    panel.append(card);
    moreWrap = el("div", "ag-qp-morewrap");
    moreWrap.id = `${id}-more`;
    moreInner = el("div");
    moreInner.inert = true;
    for (const g of moreGroups) {
      const c = el("div", "ag-qp-card");
      for (const o of g.options) addControl(c, o);
      moreInner.append(heading(g.title), c);
    }
    if (fromBar) moreInner.append(el("p", "ag-qp-note", "Player bar options are in Settings."));
    const lessCard = el("div", "ag-qp-card ag-qp-gap");
    lessCard.append(moreButton("Fewer options", true));
    moreInner.append(lessCard);
    moreWrap.append(moreInner);
    panel.append(moreWrap);
  }
  function setMore(open, fromEnd = false) {
    if (!moreWrap) return;
    moreOpen = open;
    closeMenu(false, true);
    moreWrap.classList.toggle("open", open);
    moreInner.inert = !open;
    moreRow.setAttribute("aria-expanded", String(open));
    if (fromEnd) moreRow.focus({ preventScroll: true });
    if (!open) panel.scrollTop = 0;
    if (reducedMotion()) place();
    else moreWrap.addEventListener("transitionend", (e) => { if (e.propertyName === "grid-template-rows" && openNow) place(); }, { once: true });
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
  [...panel.children].forEach((c, i) => c.style.setProperty("--i", String(i)));
  rows.forEach((r, j) => r.style.setProperty("--j", String(Math.min(j, 10))));
  doc.body.append(panel);

  // Keys and clicks inside the panel stay in the panel (views use keys and clicks of their own).
  for (const type of ["keydown", "keyup", "click", "dblclick", "pointerdown", "wheel", "contextmenu"]) {
    panel.addEventListener(type, (e) => {
      if (type === "keydown" && e.key === "Escape") return;
      e.stopPropagation();
    });
  }
  panel.addEventListener("scroll", () => closeMenu(false, true), { passive: true });

  function syncAll() {
    syncKaraoke();
    const hasSong = !!ag.track?.song_key && ag.connected !== false;
    songRow.hidden = !hasSong;
    lyricsHead.hidden = lyricsCard.hidden = !hasSong && !hasSize;
    const ms = ag.songOffsetMs || 0;
    songValue.textContent = formatOffset(ms);
    earlier.disabled = ms >= TIMING_LIMIT_MS;
    later.disabled = ms <= -TIMING_LIMIT_MS;
    reset.disabled = ms === 0;
    const s = ag.settings || {};
    for (const c of controls) {
      c.sync(currentValue(c.option, s));
      if (c.option.needs) {
        const on = s[c.option.needs] !== false;
        c.row.classList.toggle("dim", !on);
        if (c.input) c.input.disabled = !on;
      }
    }
    panel.style.setProperty("--ag-qp-accent", accentFor(ag.track, s).color || "#ffffff");
    const pal = (ag.track && Array.isArray(ag.track.palette) && ag.track.palette.length ? ag.track.palette : ["#8e8e93", "#636366", "#aeaeb2"]);
    pal.slice(0, 3).forEach((c, i) => panel.style.setProperty(`--ag-qp-auto${i + 1}`, c));
    const reduced = s.reduced_motion === true;
    panel.classList.toggle("reduced", reduced);
    if (button) button.classList.toggle("reduced", reduced);
  }

  let anchorEl = null;
  let openNow = false;
  let pointerInside = false;
  let lastInputKeyboard = false;
  let idleTimer = null;
  let enterTimer = null;
  let anim = null;
  let settleTimer = null;

  function place() {
    if (!anchorEl) return;
    // the row: the visible buttons around the anchor (its parent's children)
    let row = null;
    if (options.row) {
      for (const c of options.row.children) {
        if (c.hidden || !c.getClientRects().length) continue;
        const b = rectOf(c);
        row = row ? { left: Math.min(row.left, b.left), top: Math.min(row.top, b.top), right: Math.max(row.right, b.right), bottom: Math.max(row.bottom, b.bottom) } : b;
      }
    }
    panel.style.maxHeight = "none";
    const below = !!button && anchorEl === button && ag.settings?.controlbar_position === "top";
    // Center on the gear, but leave the gap outside the whole player bar.
    const anchor = rectOf(anchorEl);
    const bar = anchorEl === button && button.closest?.(".ag-cb");
    if (bar) {
      const bounds = rectOf(bar);
      anchor.top = bounds.top;
      anchor.bottom = bounds.bottom;
    }
    const p = panelPlacement({
      anchor,
      panel: { width: panel.offsetWidth, height: panel.offsetHeight },
      viewport: { width: win.innerWidth, height: win.innerHeight },
      row,
      avoid: (options.avoid || []).filter((e) => e && e.getClientRects().length).map(rectOf),
      gap: Math.max(8, Math.round(Math.min(win.innerWidth, win.innerHeight) * 0.012)),
      below,
    });
    panel.style.left = p.left + "px";
    panel.style.bottom = below ? "auto" : p.bottom + "px";
    panel.style.top = below ? p.top + "px" : "auto";
    panel.style.maxHeight = p.maxHeight + "px";
  }

  // The glass opens as a rounded window growing out of the gear and closes back into it (one
  // clip-path animation; the panel is never scaled, so the text stays crisp). A new open or
  // close mid-way starts from where the last one is. Reduced motion: a plain fade.
  function animatePanel(opening) {
    if (typeof panel.animate !== "function") {
      if (!opening) panel.hidden = true;
      return;
    }
    const cur = win.getComputedStyle(panel);
    const midway = anim !== null;
    const fromOpacity = midway ? cur.opacity : opening ? "0" : "1";
    const fromClip = midway && cur.clipPath && cur.clipPath !== "none" ? cur.clipPath : null;
    if (anim) { anim.cancel(); anim = null; }
    let kf, timing;
    if (reducedMotion()) {
      kf = [{ opacity: fromOpacity }, { opacity: opening ? 1 : 0 }];
      timing = { duration: FADE_MS, easing: "ease", fill: "forwards" };
    } else {
      const gear = anchorEl ? anchorClip(rectOf(panel), rectOf(anchorEl)) : "inset(50% round 0px)";
      const full = `inset(0px round ${Math.round(parseFloat(cur.fontSize) * 2)}px)`;
      kf = opening
        ? [{ clipPath: fromClip || gear, opacity: fromOpacity }, { opacity: 1, offset: 0.18 }, { clipPath: full, opacity: 1 }]
        : [{ clipPath: fromClip || full, opacity: fromOpacity }, { clipPath: gear, opacity: 0 }];
      timing = opening ? { duration: OPEN_MS, easing: SPRING, fill: "forwards" } : { duration: CLOSE_MS, easing: "cubic-bezier(.4, 0, .6, 1)", fill: "forwards" };
    }
    const a = (anim = panel.animate(kf, timing));
    const settle = () => {
      if (settleTimer !== null) { win.clearTimeout(settleTimer); settleTimer = null; }
      if (anim !== a) return;
      anim = null;
      if (!opening) panel.hidden = true;
      a.cancel(); // nothing stays on the panel once it has landed
    };
    a.onfinish = settle;
    // a page that draws no frames (a hidden window) never fires onfinish: land it anyway
    if (settleTimer !== null) win.clearTimeout(settleTimer);
    settleTimer = win.setTimeout(settle, timing.duration + 150);
  }

  function armIdle() {
    if (idleTimer !== null) win.clearTimeout(idleTimer);
    idleTimer = win.setTimeout(() => {
      idleTimer = null;
      if (!openNow) return;
      const focusIn = panel.contains(doc.activeElement) || (menuEl && menuEl.contains(doc.activeElement));
      if (pointerInside || (lastInputKeyboard && focusIn)) { armIdle(); return; }
      close(false);
    }, IDLE_CLOSE_MS);
  }

  const onActivity = (e) => {
    lastInputKeyboard = e.type === "keydown";
    armIdle();
  };
  const onOutside = (e) => {
    if (menuEl && (menuEl.contains(e.target) || menuBtn.contains(e.target))) return;
    if (menuEl) closeMenu(false);
    if (panel.contains(e.target) || (anchorEl && anchorEl.contains(e.target))) return;
    close(false);
  };
  const onKey = (e) => {
    if (e.key === "Escape" && openNow) {
      lastInputKeyboard = true;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return; // a held Esc closes one thing, not the menu and then the panel
      // an open dropdown takes this Esc itself
      if (menuEl) closeMenu(true);
      else close(true);
    }
  };
  // a new window size moves the panel; an open menu would be left behind: it closes
  const onResize = () => {
    if (menuEl) closeMenu(true, true);
    place();
  };
  const onEnter = () => { pointerInside = true; };
  const onLeave = () => { pointerInside = false; armIdle(); };
  panel.addEventListener("pointerenter", onEnter);
  panel.addEventListener("pointerleave", onLeave);

  function setExpanded(v) {
    for (const a of anchors) a.setAttribute("aria-expanded", String(v));
  }

  function open(from) {
    if (openNow) return;
    anchorEl = from || anchorEl || anchors[0] || null;
    openNow = true;
    syncAll();
    panel.hidden = false;
    panel.inert = false;
    place();
    void panel.offsetWidth; // the closed look lands first, so the content fades in
    panel.classList.add("open", "enter");
    if (enterTimer !== null) win.clearTimeout(enterTimer);
    enterTimer = win.setTimeout(() => { enterTimer = null; panel.classList.remove("enter"); }, 1000);
    animatePanel(true);
    setExpanded(true);
    panel.dataset.afterglowEsc = "open"; // electron/viewpreload.js: Esc closes this, not full screen
    holdAwake(true);
    pointerInside = false;
    panel.focus({ preventScroll: true });
    win.addEventListener("pointerdown", onOutside, true);
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("resize", onResize);
    for (const t of ["pointermove", "pointerdown", "keydown", "wheel"]) win.addEventListener(t, onActivity, { passive: true, capture: true });
    armIdle();
  }

  function close(restoreFocus = true) {
    if (!openNow) return;
    openNow = false;
    closeMenu(false, true);
    setExpanded(false);
    delete panel.dataset.afterglowEsc;
    holdAwake(false); // wakes the bar (and the cursor) before focus goes back to the gear
    const wasFocused = panel.contains(doc.activeElement);
    panel.classList.remove("open", "enter");
    panel.inert = true;
    if (enterTimer !== null) { win.clearTimeout(enterTimer); enterTimer = null; }
    animatePanel(false);
    if (idleTimer !== null) { win.clearTimeout(idleTimer); idleTimer = null; }
    win.removeEventListener("pointerdown", onOutside, true);
    win.removeEventListener("keydown", onKey, true);
    win.removeEventListener("resize", onResize);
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
  if (fromBar) {
    button = options.bar.addButton({ id: "settings", label: "Settings", icon: GEAR, onClick: (e) => { lastInputKeyboard = e.detail === 0; toggle(button); } });
    if (button) {
      attach(button);
      button.classList.add("ag-qp-gear");
    }
  }
  const onAnchorClick = (e) => { lastInputKeyboard = e.detail === 0; toggle(e.currentTarget); };
  if (options.anchor) {
    attach(options.anchor);
    options.anchor.addEventListener("click", onAnchorClick);
  }

  const unsubs = ["settings", "track", "status", "karaoke"].map((event) => ag.on(event, () => {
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
      if (anim) { anim.cancel(); anim = null; }
      if (settleTimer !== null) { win.clearTimeout(settleTimer); settleTimer = null; }
      for (const gone of [...closingMenus.values()]) gone();
      panel.hidden = true;
      for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
      if (options.anchor) options.anchor.removeEventListener("click", onAnchorClick);
      if (rangeTimer !== null) { win.clearTimeout(rangeTimer); rangeTimer = null; }
      clearSingerTimer();
      endSingerDrag(false);
      singerPending = null;
      if (enterTimer !== null) { win.clearTimeout(enterTimer); enterTimer = null; }
      panel.remove();
    },
  };
}
