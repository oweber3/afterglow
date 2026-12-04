// A small settings panel with only the look settings of the view on screen. Each view lists
// its options with quickOptions(view, own, lyrics) and mounts the panel with mountQuickPanel:
// a gear button on the hover player bar (bar.addButton) or an existing button (anchor).
// Changes apply at once through ag.setSettings (the global keys, as the settings window does).
// Pure helpers are exported first so they can be tested in Node without a browser.
import {
  BACKGROUNDS, LYRICS_FONTS, LYRICS_ALIGNS, TEXT_SCALE_MIN, TEXT_SCALE_MAX,
  backgroundMode, textScale, fixedAccent, accentFor,
} from "./prefs.js";

const STYLE_ID = "afterglow-quickpanel-style";
export const IDLE_CLOSE_MS = 4000;
const RANGE_SEND_MS = 90;

// Labels as the settings window words them (electron/settings/renderer/index.html).
const BACKGROUND_VALUES = [["black", "Black"], ["art", "Album art"], ["color", "Album colours"]];
const FONT_VALUES = [["system", "System"], ["rounded", "Rounded"], ["clean", "Clean"], ["thin", "Thin"], ["serif", "Serif"], ["condensed", "Condensed"]];
export const ACCENT_SWATCHES = [
  ["#ff5a5f", "Coral"], ["#ff9f1c", "Amber"], ["#f4d35e", "Gold"], ["#4ade80", "Green"],
  ["#22d3ee", "Cyan"], ["#8a8aff", "Violet"], ["#f472b6", "Pink"], ["#ffffff", "White"],
];

const choice = (key, label, values, def) => ({ key, label, kind: "choice", values: values.map(([value, text]) => ({ value, label: text })), default: def });

// Every option a view may list, by setting key. `<view>_background` is made by backgroundOption.
export const OPTIONS = Object.freeze({
  motion_artwork: { key: "motion_artwork", label: "Motion artwork", kind: "toggle", default: false },
  bubbles_header: choice("bubbles_header", "Header", [["song", "Song"], ["clock", "Clock"], ["both", "Both"], ["none", "None"]], "song"),
  bubbles_place_card: { key: "bubbles_place_card", label: "Place card", kind: "toggle", default: true },
  bubbles_clock_font: { ...choice("bubbles_clock_font", "Clock font", FONT_VALUES, "rounded"), display: "select" },
  bubbles_song_font: { ...choice("bubbles_song_font", "Song font", FONT_VALUES, "system"), display: "select" },
  lyrics_text_scale: { key: "lyrics_text_scale", label: "Text size", kind: "range", min: TEXT_SCALE_MIN, max: TEXT_SCALE_MAX, step: 0.05, default: 1 },
  lyrics_font: { ...choice("lyrics_font", "Lyric font", [["view", "View's own"], ...FONT_VALUES], "view"), display: "select" },
  lyrics_align: choice("lyrics_align", "Alignment", [["view", "View's own"], ["left", "Left"], ["center", "Centre"]], "view"),
  accent_color: { key: "accent_color", label: "Accent colour", kind: "accent", values: [{ value: "album", label: "Follow the album" }, ...ACCENT_SWATCHES.map(([value, label]) => ({ value, label }))], default: "album" },
});

export function backgroundOption(view) {
  const def = view === "album" ? "color" : "black";
  return { ...choice(view + "_background", "Background", BACKGROUND_VALUES, def), view };
}

// The panel's groups for a view: its own options (keys of OPTIONS, or "background"), then the
// lyric options shared by every screen. Unknown keys are left out.
export function quickOptions(view, own = [], lyrics = []) {
  const pick = (k) => (k === "background" ? backgroundOption(view) : OPTIONS[k] || null);
  const groups = [{ title: "This view", options: own.map(pick).filter(Boolean) }];
  const shared = lyrics.filter((k) => k.startsWith("lyrics_") || k === "accent_color").map(pick).filter(Boolean);
  if (shared.length) groups.push({ title: "Lyrics — all screens", options: shared });
  return groups.filter((g) => g.options.length);
}

// The value the panel shows for an option: the setting when valid, else the default.
export function currentValue(option, settings) {
  const s = settings || {};
  switch (option.kind) {
    case "toggle":
      return typeof s[option.key] === "boolean" ? s[option.key] : option.default;
    case "range":
      return textScale(s);
    case "accent":
      return fixedAccent(s) || "album";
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
      return { [option.key]: v };
    }
    case "accent":
      return value === "album" || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value))
        ? { [option.key]: value.toLowerCase() } : null;
    default:
      return option.values.some((v) => v.value === value) ? { [option.key]: value } : null;
  }
}

const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Where the panel goes. Tried in order, the first that fits the viewport and covers none of
// the `avoid` rects wins: above the anchor (centred on it); beside `row` (the anchor's row of
// buttons; right, then left), bottoms aligned; above the highest `avoid` rect. Otherwise above
// the anchor, scrolling inside. Rects are {left, top, right, bottom}; returns CSS pixels
// {left, bottom, maxHeight}.
export function panelPlacement({ anchor, panel, viewport, row = null, avoid = [], gap = 12, margin = 12 }) {
  const { width: w, height: h } = panel;
  const vw = viewport.width, vh = viewport.height;
  const centreLeft = (cx) => Math.round(Math.min(Math.max(margin, vw - w - margin), Math.max(margin, cx - w / 2)));
  const cx = (anchor.left + anchor.right) / 2;
  const fits = (left, top) => left >= margin - 0.5 && left + w <= vw - margin + 0.5 && top >= margin && top + h <= vh - margin + 0.5
    && !avoid.some((a) => overlaps({ left, top, right: left + w, bottom: top + h }, a));
  const at = (left, bottomEdge) => ({ left: Math.round(left), bottom: Math.round(vh - bottomEdge), maxHeight: Math.round(bottomEdge - margin) });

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
.ag-qp { --ag-qp-accent: #ffffff;
  position: fixed; z-index: 1001; box-sizing: border-box;
  width: min(calc(100vw - 24px), 24em);
  overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: #ffffff33 transparent;
  padding: clamp(12px, 1.7vmin, 24px) clamp(12px, 1.7vmin, 24px) clamp(10px, 1.3vmin, 18px);
  border-radius: clamp(16px, 2.4vmin, 32px);
  background: rgba(22, 22, 28, 0.6);
  -webkit-backdrop-filter: blur(60px) saturate(1.6) brightness(.8); backdrop-filter: blur(60px) saturate(1.6) brightness(.8);
  box-shadow: inset 0 0 0 1px #ffffff1f, 0 1.4vmin 5vmin #00000066;
  color: #fff; text-align: left;
  font: 500 clamp(12px, 1.5vmin, 22px)/1.3 "Segoe UI Variable Text", "Segoe UI", -apple-system, system-ui, sans-serif;
  opacity: 0; transform: translateY(1vmin) scale(.98); transform-origin: 50% 100%;
  transition: opacity .18s ease, transform .22s cubic-bezier(.2,.8,.2,1); }
.ag-qp.open { opacity: 1; transform: none; }
.ag-qp[hidden] { display: none; }
.ag-qp:focus { outline: none; }
.ag-qp.reduced, .ag-qp.reduced * { transition: none !important; }
.ag-qp h2 { margin: 0 0 .9em; font-size: 1.1em; font-weight: 650; letter-spacing: .01em; }
.ag-qp section + section { margin-top: 1.1em; padding-top: 1em; border-top: 1px solid #ffffff1a; }
.ag-qp h3 { margin: 0 0 .7em; font-size: .78em; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: #ffffff8c; }
.ag-qp fieldset { margin: 0 0 .85em; padding: 0; border: 0; min-width: 0; }
.ag-qp legend, .ag-qp .ag-qp-label { padding: 0; margin-bottom: .45em; color: #ffffffd9; font-size: .92em; }
.ag-qp .ag-qp-chips { display: flex; flex-wrap: wrap; gap: .4em; }
.ag-qp .ag-qp-chips label { position: relative; display: inline-flex; }
.ag-qp input.ag-qp-vh { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.ag-qp .ag-qp-chip { display: inline-flex; align-items: center; gap: .45em; padding: .42em .85em; border-radius: 999px;
  background: #ffffff14; box-shadow: inset 0 0 0 1px #ffffff1f; color: #ffffffe6; font-size: .9em; white-space: nowrap;
  transition: background .2s ease, color .2s ease, transform .15s ease, box-shadow .25s ease; pointer-events: none; }
.ag-qp label:hover .ag-qp-chip { background: #ffffff2b; color: #fff; }
.ag-qp label:active .ag-qp-chip { transform: scale(.92); }
.ag-qp input:checked + .ag-qp-chip { color: var(--ag-qp-accent);
  background: color-mix(in srgb, var(--ag-qp-accent) 22%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ag-qp-accent) 55%, transparent), 0 0 1.6vmin color-mix(in srgb, var(--ag-qp-accent) 30%, transparent); }
.ag-qp input:focus-visible + .ag-qp-chip, .ag-qp input:focus-visible + .ag-qp-swatch { outline: 2px solid #fff; outline-offset: 2px; }
.ag-qp .ag-qp-swatch { display: block; width: 1.75em; height: 1.75em; border-radius: 50%; background: var(--sw);
  box-shadow: inset 0 0 0 1px #ffffff40; pointer-events: none; transition: transform .15s ease, box-shadow .2s ease; }
.ag-qp label:hover .ag-qp-swatch { transform: scale(1.1); }
.ag-qp label:active .ag-qp-swatch { transform: scale(.92); }
.ag-qp input:checked + .ag-qp-swatch { box-shadow: 0 0 0 2px #000a, 0 0 0 4px #fff; }
.ag-qp .ag-qp-row { display: flex; align-items: center; justify-content: space-between; gap: 1em; margin: 0 0 .85em; }
.ag-qp .ag-qp-row .ag-qp-label { margin: 0; }
.ag-qp input[role="switch"] { appearance: none; -webkit-appearance: none; position: relative; flex: none; margin: 0; cursor: pointer;
  width: 2.6em; height: 1.5em; border-radius: 999px; background: #ffffff24; box-shadow: inset 0 0 0 1px #ffffff1f; transition: background .2s ease; }
.ag-qp input[role="switch"]::after { content: ""; position: absolute; top: .18em; left: .18em; width: 1.14em; height: 1.14em; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 3px #0006; transition: transform .2s cubic-bezier(.2,.8,.2,1); }
.ag-qp input[role="switch"]:checked { background: var(--ag-qp-accent); }
.ag-qp input[role="switch"]:checked::after { transform: translateX(1.1em); }
.ag-qp input[role="switch"]:active::after { width: 1.35em; }
.ag-qp input[role="switch"]:focus-visible, .ag-qp input[type="range"]:focus-visible, .ag-qp .ag-qp-link:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
.ag-qp .ag-qp-range { display: flex; margin-top: .2em; align-items: center; gap: .8em; }
.ag-qp input[type="range"] { flex: 1; min-width: 0; margin: 0; accent-color: var(--ag-qp-accent); cursor: pointer; }
.ag-qp output { min-width: 3.2em; text-align: right; font-variant-numeric: tabular-nums; color: #ffffffcc; font-size: .9em; }
.ag-qp .ag-qp-foot { margin-top: .6em; text-align: right; }
.ag-qp .ag-qp-foot[hidden] { display: none; }
.ag-qp .ag-qp-link { appearance: none; border: 0; background: none; padding: .3em .2em; color: #ffffff99; font: inherit; font-size: .85em; cursor: pointer; border-radius: 6px; }
.ag-qp .ag-qp-link:hover { color: #fff; text-decoration: underline; }
.ag-qp select.ag-qp-select { flex: none; min-width: 9em; margin: 0; padding: .4em 2em .4em .9em; border: 0; border-radius: 999px;
  font: inherit; font-size: .9em; color: #fff; cursor: pointer;
  background: #ffffff14 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 4.5l3 3 3-3' fill='none' stroke='%23ffffffb3' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right .7em center / .8em;
  box-shadow: inset 0 0 0 1px #ffffff1f; appearance: none; -webkit-appearance: none;
  transition: background-color .2s ease, transform .15s ease; }
.ag-qp select.ag-qp-select:hover { background-color: #ffffff2b; }
.ag-qp select.ag-qp-select:active { transform: scale(.96); }
.ag-qp select.ag-qp-select:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.ag-qp select.ag-qp-select option { background: #1c1c22; color: #fff; }
@supports (appearance: base-select) {
  .ag-qp select.ag-qp-select, .ag-qp select.ag-qp-select::picker(select) { appearance: base-select; }
  .ag-qp select.ag-qp-select { background-image: none; padding-right: .9em; }
  .ag-qp select.ag-qp-select::picker-icon { color: #ffffffb3; }
  .ag-qp select.ag-qp-select::picker(select) { margin-top: .4em; padding: .35em; border: 0; border-radius: 1em;
    background: rgba(22, 22, 28, 0.72); -webkit-backdrop-filter: blur(40px) saturate(1.6); backdrop-filter: blur(40px) saturate(1.6);
    box-shadow: inset 0 0 0 1px #ffffff1f, 0 1vmin 3vmin #0008; color: #fff; }
  .ag-qp select.ag-qp-select option { background: transparent; padding: .4em .8em; border-radius: .7em; font-size: .9em; }
  .ag-qp select.ag-qp-select option:hover, .ag-qp select.ag-qp-select option:focus-visible { background: #ffffff2b; outline: none; }
  .ag-qp select.ag-qp-select option:checked { color: var(--ag-qp-accent); }
  .ag-qp select.ag-qp-select option::checkmark { display: none; }
}
@media (orientation: portrait) { .ag-qp { font-size: clamp(12px, 2vmin, 26px); } }
@media (prefers-reduced-motion: reduce) { .ag-qp, .ag-qp * { transition: none !important; } }
`;

function injectStyle(doc) {
  if (doc.getElementById(STYLE_ID)) return;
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
  const groups = options.groups || [];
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
  panel.append(el("h2", null, title));

  const controls = []; // {option, sync(value)}
  let rangeTimer = null;
  let rangePending = null;
  const send = (option, value) => {
    const patch = settingsPatch(option, value);
    if (patch) ag.setSettings(patch);
  };

  for (const group of groups) {
    const section = el("section");
    section.append(el("h3", null, group.title));
    for (const option of group.options) {
      const name = `${id}-${option.key}`;
      if (option.kind === "toggle") {
        const row = el("label", "ag-qp-row");
        const input = el("input");
        input.type = "checkbox";
        input.setAttribute("role", "switch");
        input.addEventListener("change", () => send(option, input.checked));
        row.append(el("span", "ag-qp-label", option.label), input);
        section.append(row);
        controls.push({ option, sync: (v) => { input.checked = v; } });
      } else if (option.kind === "range") {
        const wrap = el("div");
        const label = el("label", "ag-qp-label", option.label);
        label.htmlFor = name;
        const row = el("div", "ag-qp-range");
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
        const showValue = (v) => { const s = formatScale(v); out.textContent = s; input.setAttribute("aria-valuetext", s); };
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
        row.append(input, out);
        wrap.append(label, row);
        section.append(wrap);
        controls.push({ option, sync: (v) => { if (busy()) return; input.value = String(v); showValue(v); } });
        wrap.style.marginBottom = ".85em";
      } else if (option.display === "select") {
        const row = el("div", "ag-qp-row");
        const label = el("label", "ag-qp-label", option.label);
        label.htmlFor = name;
        const select = el("select", "ag-qp-select");
        select.id = name;
        for (const v of option.values) {
          const o = el("option", null, v.label);
          o.value = v.value;
          select.append(o);
        }
        select.addEventListener("change", () => send(option, select.value));
        row.append(label, select);
        section.append(row);
        controls.push({ option, sync: (v) => { select.value = v; } });
      } else {
        const fs = el("fieldset");
        fs.append(el("legend", null, option.label));
        const chips = el("div", "ag-qp-chips");
        const inputs = [];
        let custom = null; // a fixed accent colour that is not one of the swatches
        const addChoice = (value, text, isSwatch) => {
          const label = el("label");
          const input = el("input", "ag-qp-vh");
          Object.assign(input, { type: "radio", name, value });
          if (isSwatch) {
            input.setAttribute("aria-label", text);
            label.title = text;
            const sw = el("span", "ag-qp-swatch");
            sw.style.setProperty("--sw", value);
            label.append(input, sw);
          } else {
            label.append(input, el("span", "ag-qp-chip", text));
          }
          input.addEventListener("change", () => { if (input.checked) send(option, value); });
          chips.append(label);
          inputs.push(input);
          return label;
        };
        for (const v of option.values) {
          addChoice(v.value, v.label, option.kind === "accent" && v.value !== "album");
        }
        fs.append(chips);
        section.append(fs);
        controls.push({
          option,
          sync: (value) => {
            if (option.kind === "accent" && value !== "album" && !inputs.some((i) => i.value === value)) {
              if (custom) {
                custom.remove();
                inputs.splice(inputs.indexOf(custom.querySelector("input")), 1);
              }
              custom = addChoice(value, "Your colour", true);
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
    for (const c of controls) c.sync(currentValue(c.option, ag.settings));
    panel.style.setProperty("--ag-qp-accent", accentFor(ag.track, ag.settings).color || "#ffffff");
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
    const p = panelPlacement({
      anchor: rect(anchorEl),
      panel: { width: panel.offsetWidth, height: panel.offsetHeight },
      viewport: { width: win.innerWidth, height: win.innerHeight },
      row,
      avoid: (options.avoid || []).filter((e) => e && e.getClientRects().length).map(rect),
      gap: Math.max(8, Math.round(Math.min(win.innerWidth, win.innerHeight) * 0.012)),
    });
    panel.style.left = p.left + "px";
    panel.style.bottom = p.bottom + "px";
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

  const unsubs = [ag.on("settings", () => { if (openNow) syncAll(); }), ag.on("track", () => { if (openNow) syncAll(); })];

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
