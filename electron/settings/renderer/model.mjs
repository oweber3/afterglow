// Settings window: pure logic (no DOM, no Electron). Used by the page
// (settings.mjs), by the main process (to check what the page sends) and by
// the unit tests.

export const VIEW_CHOICES = [
  { value: "kinetic", label: "Kinetic" },
  { value: "bubbles", label: "Bubbles" },
  { value: "constellation", label: "Constellation" },
  { value: "album_art", label: "Album" },
  { value: "ribbon", label: "Ribbon" },
  { value: "neon", label: "Neon" },
  { value: "cascade", label: "Cascade" },
  { value: "lens", label: "Lens" },
];
// Every view the backend accepts (the picker offers all but "off").
export const VIEWS = [...VIEW_CHOICES.map((v) => v.value), "off"];

export const GLOW_STYLES = ["orbit", "pulse"];

// The slider's range; the backend itself accepts ±10000.
export const OFFSET_SLIDER = { min: -2000, max: 2000, step: 50 };
export const OFFSET_LIMIT_MS = 10000;

export const DEFAULTS = Object.freeze({
  lyrics_offset_ms: 0,
  reduced_motion: false,
  glow_enabled: true,
  glow_style: "orbit",
  glow_border_px: 6,
  glow_brightness: 1,
  glow_beat_sensitivity: 0.7,
  all_monitors_enabled: true,
  motion_artwork: false, // unofficial Apple Music motion artwork; off by default
  bubbles_header: "song",
  bubbles_background: "black",
  bubbles_place_card: true,
  bubbles_map_moments: true,
  lyrics_text_scale: 1,
  bubbles_clock_font: "rounded",
  bubbles_song_font: "system",
  kinetic_background: "black",
  constellation_background: "black",
  ribbon_background: "black",
  neon_background: "black",
  cascade_background: "black",
  lens_background: "black",
  album_background: "color", // the Album view shows album colours unless told otherwise
  lyrics_font: "view", // each lyric view's own font
  lyrics_align: "view", // each lyric view's own layout
  accent_color: "album", // "album" follows the album; or a fixed "#rrggbb"
});

// Lyric text size: a factor (the slider shows it as a percentage).
export const TEXT_SCALE = { min: 0.75, max: 1.5, step: 0.05 };
export const ACCENT_ALBUM = "album";
export const isHexColor = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/.test(v);
export const ACCENT_SWATCHES = [
  { value: "#ff5a5f", label: "Coral" },
  { value: "#ff9f1c", label: "Amber" },
  { value: "#f4d35e", label: "Gold" },
  { value: "#4ade80", label: "Green" },
  { value: "#22d3ee", label: "Cyan" },
  { value: "#8a8aff", label: "Violet" },
  { value: "#f472b6", label: "Pink" },
  { value: "#ffffff", label: "White" },
];

// Glow presets: set the three glow numbers together. "normal" is the default look.
export const GLOW_PRESETS = Object.freeze({
  calm: Object.freeze({ glow_brightness: 0.6, glow_beat_sensitivity: 0.3, glow_border_px: 5 }),
  normal: Object.freeze({ glow_brightness: 1, glow_beat_sensitivity: 0.7, glow_border_px: 6 }),
  lively: Object.freeze({ glow_brightness: 1, glow_beat_sensitivity: 1, glow_border_px: 8 }),
});

// The preset whose numbers match `values` (flat settings), or null ("Custom").
export function glowPresetOf(values) {
  for (const [name, p] of Object.entries(GLOW_PRESETS)) {
    if (Object.entries(p).every(([k, v]) => typeof values[k] === "number" && Math.abs(values[k] - v) < 1e-6)) return name;
  }
  return null;
}

// The bubbles view's options (picked here, read by the view from `settings`).
export const BUBBLES_HEADERS = ["song", "clock", "both", "none"];
export const BUBBLES_BACKGROUNDS = ["black", "art", "color"];
// What a view shows behind its lyrics: black, the blurred album art, or soft album colours.
export const BACKGROUNDS = ["black", "art", "color"];
// The views with a `<view>_background` setting (Bubbles has bubbles_background above).
export const BACKGROUND_VIEWS = ["kinetic", "constellation", "ribbon", "neon", "cascade", "lens", "album"];
// Font styles of the Bubbles clock and song header (same list as web/shared/fonts.js).
export const FONT_STYLES = ["system", "rounded", "clean", "thin", "serif", "condensed"];
// The lyric font of every lyric view ("view" = each view's own) and the line alignment.
export const LYRICS_FONTS = ["view", ...FONT_STYLES];
export const LYRICS_ALIGNS = ["view", "left", "center"];
// The lyric views that ignore lyrics_align (their layout is their design).
export const ALIGN_FIXED_VIEWS = ["kinetic", "constellation", "lens"];

// The Alignment row: off (with a note) when every screen showing lyrics shows a view that keeps
// its own layout, so the choice would change nothing anyone sees. eff: the flat state.
export const ALIGN_NOTE = "Bubbles, Ribbon, Neon and Cascade. Kinetic, Constellation and Lens keep their own layout";
export function alignRow(eff) {
  const shown = [];
  for (const [k, v] of Object.entries(eff || {})) {
    const m = /^monitors\.(.+)\.view$/.exec(k);
    if (!m || v === "off" || eff[`monitors.${m[1]}.enabled`] === false) continue;
    shown.push(v);
  }
  if (eff && eff.all_monitors_enabled !== false && shown.length && shown.every((v) => ALIGN_FIXED_VIEWS.includes(v))) {
    return { disabled: true, note: "Your screens show Kinetic, Constellation or Lens, which keep their own layout" };
  }
  return { disabled: false, note: ALIGN_NOTE };
}

// -- Customize: one group per view, holding that view's own options -------------------------
// The page builds these groups from this table (settings.mjs buildViewGroups). Every row sends
// `{ [key]: value }`: a "choice" row one of its option values, a "switch" row true/false.
// To add an option to a view: add one row here (and its rule to RULES below).
export const BACKGROUND_OPTIONS = [["black", "Black"], ["art", "Album art"], ["color", "Album colours"]];
export const FONT_OPTIONS = [["system", "System"], ["rounded", "Rounded"], ["clean", "Clean"], ["thin", "Thin"], ["serif", "Serif"], ["condensed", "Condensed"]];
export const HEADER_OPTIONS = [["song", "Song"], ["clock", "Clock"], ["both", "Both"], ["none", "None"]];
const background = (key, help = "") => ({ key, type: "choice", label: "Background", help, options: BACKGROUND_OPTIONS });
export const VIEW_GROUPS = [
  { view: "album_art", label: "Album", rows: [
    background("album_background", "Behind the cover"),
    { key: "motion_artwork", type: "switch", label: "Motion artwork (unofficial)", help: "Animated Apple Music covers, via an unofficial lookup. May stop working" },
  ] },
  { view: "bubbles", label: "Bubbles", rows: [
    background("bubbles_background"),
    { key: "bubbles_header", type: "choice", label: "Header", help: "Clicking the top of the look switches it too", options: HEADER_OPTIONS },
    { key: "bubbles_clock_font", type: "choice", font: true, label: "Clock font", help: "System: Segoe UI on Windows, SF Pro on a Mac", options: FONT_OPTIONS },
    { key: "bubbles_song_font", type: "choice", font: true, label: "Song font", help: "The song title and artist in the header", options: FONT_OPTIONS },
    { key: "bubbles_place_card", type: "switch", label: "Place card", help: "A small card when a lyric names a place" },
    // `needs`: only matters while that switch is on (greyed out otherwise; not in the summary)
    { key: "bubbles_map_moments", type: "switch", label: "Journey and mood maps", help: "Now and then, a drawn map for lines about leaving, towns, roads, the sea or home", needs: "bubbles_place_card" },
  ] },
  { view: "cascade", label: "Cascade", rows: [background("cascade_background")] },
  { view: "constellation", label: "Constellation", rows: [background("constellation_background")] },
  { view: "kinetic", label: "Kinetic", rows: [background("kinetic_background")] },
  { view: "lens", label: "Lens", rows: [background("lens_background")] },
  { view: "neon", label: "Neon", rows: [background("neon_background")] },
  { view: "ribbon", label: "Ribbon", rows: [background("ribbon_background")] },
];

// One line under a view group's name: its current choices, e.g. "Album art background · Clock header".
export function groupSummary(group, eff) {
  const parts = [];
  for (const row of group.rows) {
    const v = (eff || {})[row.key];
    if (row.needs) continue;
    if (row.type === "switch") {
      if (v === true) parts.push(row.label.replace(/ \(.*\)$/, "") + " on");
    } else if (row.key.endsWith("_background")) {
      const o = row.options.find(([value]) => value === v);
      if (o) parts.push(`${o[1]} background`);
    } else if (row.key === "bubbles_header") {
      const o = row.options.find(([value]) => value === v);
      if (o) parts.push(v === "none" ? "No header" : `${o[1]} header`);
    }
  }
  return parts.join(" · ");
}

// "On screen 2", "On screen 1 and 3", "On screen 1, 2 and 3"; "" for none.
export function onScreensLabel(nums) {
  const n = (nums || []).map(String);
  if (!n.length) return "";
  const list = n.length === 1 ? n[0] : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
  return `On screen ${list}`;
}

// The screen numbers (1-based, as in the diagram and tray) showing `view` right now.
export function screensShowing(view, monitors, eff) {
  const e = eff || {};
  if (e.all_monitors_enabled === false) return [];
  const out = [];
  sortMonitors(monitors || []).forEach((m, i) => {
    const v = e[`monitors.${m.id}.view`];
    if (v === view && monitorOn(e[`monitors.${m.id}.enabled`], v)) out.push(i + 1);
  });
  return out;
}

// One rule per top-level `set_settings` key (same rules as the backend:
// the offset is clamped, anything else out of range is rejected).
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const RULES = {
  lyrics_offset_ms: (v) => (isNum(v) ? { ok: true, value: Math.max(-OFFSET_LIMIT_MS, Math.min(OFFSET_LIMIT_MS, Math.round(v))) } : BAD),
  reduced_motion: bool,
  glow_enabled: bool,
  all_monitors_enabled: bool,
  glow_style: (v) => (GLOW_STYLES.includes(v) ? { ok: true, value: v } : BAD),
  glow_border_px: (v) => (Number.isInteger(v) && v >= 4 && v <= 8 ? { ok: true, value: v } : BAD),
  glow_brightness: unit,
  glow_beat_sensitivity: unit,
  motion_artwork: bool,
  bubbles_header: (v) => (BUBBLES_HEADERS.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_background: (v) => (BUBBLES_BACKGROUNDS.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_place_card: bool,
  bubbles_map_moments: bool,
  bubbles_clock_font: (v) => (FONT_STYLES.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_song_font: (v) => (FONT_STYLES.includes(v) ? { ok: true, value: v } : BAD),
  ...Object.fromEntries(BACKGROUND_VIEWS.map((view) => [`${view}_background`, (v) => (BACKGROUNDS.includes(v) ? { ok: true, value: v } : BAD)])),
  lyrics_font: (v) => (LYRICS_FONTS.includes(v) ? { ok: true, value: v } : BAD),
  lyrics_align: (v) => (LYRICS_ALIGNS.includes(v) ? { ok: true, value: v } : BAD),
  lyrics_text_scale: (v) => (isNum(v) && v >= TEXT_SCALE.min && v <= TEXT_SCALE.max ? { ok: true, value: v } : BAD),
  accent_color: (v) => (v === ACCENT_ALBUM || isHexColor(v) ? { ok: true, value: v } : BAD),
};
const BAD = { ok: false };
function bool(v) {
  return typeof v === "boolean" ? { ok: true, value: v } : BAD;
}
function unit(v) {
  return isNum(v) && v >= 0 && v <= 1 ? { ok: true, value: v } : BAD;
}

export const SETTING_KEYS = Object.keys(RULES);

const MONITOR_ID = /^[\w.\-:]{1,128}$/;
export const isMonitorId = (id) => typeof id === "string" && MONITOR_ID.test(id) && id !== "__proto__";

// Check a `set_settings` patch. Returns { settings, rejected }: settings holds
// only the valid keys (null if none), rejected lists the bad ones.
export function sanitizePatch(patch) {
  const out = {};
  const rejected = [];
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { settings: null, rejected: ["settings"] };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "monitors") {
      const mons = sanitizeMonitors(value, rejected);
      if (mons) out.monitors = mons;
      continue;
    }
    const rule = RULES[key];
    if (!rule) {
      rejected.push(key);
      continue;
    }
    const r = rule(value);
    if (r.ok) out[key] = r.value;
    else rejected.push(key);
  }
  return { settings: Object.keys(out).length ? out : null, rejected };
}

function sanitizeMonitors(value, rejected) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    rejected.push("monitors");
    return null;
  }
  const out = {};
  for (const [id, m] of Object.entries(value)) {
    if (!isMonitorId(id) || !m || typeof m !== "object") {
      rejected.push(`monitors.${id}`);
      continue;
    }
    const one = {};
    if ("view" in m) {
      if (VIEWS.includes(m.view)) one.view = m.view;
      else rejected.push(`monitors.${id}.view`);
    }
    if ("enabled" in m) {
      if (typeof m.enabled === "boolean") one.enabled = m.enabled;
      else rejected.push(`monitors.${id}.enabled`);
    }
    for (const k of Object.keys(m)) if (k !== "view" && k !== "enabled") rejected.push(`monitors.${id}.${k}`);
    if (Object.keys(one).length) out[id] = one;
  }
  return Object.keys(out).length ? out : null;
}

// -- flat state: one key per control -------------------------------------------
// "glow_style", "all_monitors_enabled", "monitors.<id>.view", ...

export function flattenState(settingsMsg, monitorsMsg) {
  const flat = {};
  if (settingsMsg) {
    for (const k of SETTING_KEYS) if (k in settingsMsg && k !== "all_monitors_enabled") flat[k] = settingsMsg[k];
  }
  if (monitorsMsg && Array.isArray(monitorsMsg.monitors)) {
    flat.all_monitors_enabled = monitorsMsg.all_enabled !== false;
    for (const m of monitorsMsg.monitors) {
      if (!m || !isMonitorId(m.id)) continue;
      flat[`monitors.${m.id}.view`] = m.view;
      flat[`monitors.${m.id}.enabled`] = m.enabled !== false;
    }
  }
  return flat;
}

export function flattenPatch(patch) {
  const flat = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (k !== "monitors") {
      flat[k] = v;
      continue;
    }
    for (const [id, m] of Object.entries(v || {})) {
      for (const [mk, mv] of Object.entries(m || {})) flat[`monitors.${id}.${mk}`] = mv;
    }
  }
  return flat;
}

export function sameValue(a, b) {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 1e-6;
  return a === b;
}

// Edits sent but not yet echoed back by the backend. The page shows the
// pending value (so a slider being dragged doesn't jump back) until the
// backend's `settings` / `monitors` message agrees (confirmed: show the
// "saved" tick) or `timeoutMs` passes (failed: show the backend's value).
export class PendingEdits {
  constructor({ timeoutMs = 3000 } = {}) {
    this.timeoutMs = timeoutMs;
    this.items = new Map(); // flat key -> {value, at}
  }

  add(patch, now) {
    for (const [k, v] of Object.entries(flattenPatch(patch))) this.items.set(k, { value: v, at: now });
  }

  get size() {
    return this.items.size;
  }

  // serverFlat: flattenState(...) of the latest messages.
  // Returns { confirmed: [keys], failed: [keys] } and forgets both.
  reconcile(serverFlat, now) {
    const confirmed = [];
    const failed = [];
    for (const [k, p] of this.items) {
      if (k in serverFlat && sameValue(serverFlat[k], p.value)) {
        confirmed.push(k);
        this.items.delete(k);
      } else if (now - p.at >= this.timeoutMs) {
        failed.push(k);
        this.items.delete(k);
      }
    }
    return { confirmed, failed };
  }

  // What the page should show: the backend's values with pending edits on top.
  effective(serverFlat) {
    const out = { ...serverFlat };
    for (const [k, p] of this.items) out[k] = p.value;
    return out;
  }
}

// -- monitor diagram -------------------------------------------------------------

// Fit the monitors (physical pixels) into a box of width x height CSS px,
// keeping proportions and centring the result. gap: px taken off each side
// of every monitor so neighbours don't touch.
// Returns { scale, rects: [{id, left, top, width, height}] } in box px.
export function diagramLayout(monitors, width, height, { padding = 12, gap = 3 } = {}) {
  const list = (monitors || []).filter((m) => m && [m.x, m.y, m.width, m.height].every(Number.isFinite) && m.width > 0 && m.height > 0);
  if (!list.length || width <= 0 || height <= 0) return { scale: 0, rects: [] };
  const minX = Math.min(...list.map((m) => m.x));
  const minY = Math.min(...list.map((m) => m.y));
  const maxX = Math.max(...list.map((m) => m.x + m.width));
  const maxY = Math.max(...list.map((m) => m.y + m.height));
  const spanW = maxX - minX;
  const spanH = maxY - minY;
  const availW = Math.max(1, width - 2 * padding);
  const availH = Math.max(1, height - 2 * padding);
  const scale = Math.min(availW / spanW, availH / spanH);
  const offX = (width - spanW * scale) / 2;
  const offY = (height - spanH * scale) / 2;
  const rects = list.map((m) => {
    const w = m.width * scale;
    const h = m.height * scale;
    const g = Math.min(gap, w / 4, h / 4);
    return {
      id: m.id,
      left: round2(offX + (m.x - minX) * scale + g),
      top: round2(offY + (m.y - minY) * scale + g),
      width: round2(w - 2 * g),
      height: round2(h - 2 * g),
    };
  });
  return { scale, rects };
}

const round2 = (x) => Math.round(x * 100) / 100;

// Monitors left to right, then top to bottom (same numbering as the tray).
export function sortMonitors(monitors) {
  return (monitors || []).slice().sort((a, b) => a.x - b.x || a.y - b.y);
}

// -- labels ----------------------------------------------------------------------

export function viewLabel(view) {
  if (view === "off") return "Off";
  const c = VIEW_CHOICES.find((v) => v.value === view);
  return c ? c.label : String(view ?? "–");
}

export function formatOffset(ms) {
  const n = Math.round(Number(ms) || 0);
  if (n === 0) return "0 ms";
  return `${n > 0 ? "+" : "−"}${Math.abs(n)} ms`;
}

export const percent = (x) => `${Math.round((Number(x) || 0) * 100)}%`;

// "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App" -> "Apple Music".
export function prettySourceApp(id) {
  if (!id) return null;
  const s = String(id);
  if (/applemusic|^com\.apple\.music$/i.test(s)) return "Apple Music";
  if (/spotify/i.test(s)) return "Spotify";
  if (/zunemusic|groove/i.test(s)) return "Media Player";
  // "Publisher.AppName_hash!App" or "C:\...\app.exe" -> "AppName" / "app"
  let name = s.split("!")[0].split(/[\\/]/).pop();
  name = name.replace(/_[a-z0-9]{10,}$/i, "").replace(/\.exe$/i, "");
  if (name.includes(".")) name = name.split(".").pop();
  return name || s;
}

const LYRICS_LABELS = {
  loading: "looking up lyrics",
  synced: "synced lyrics",
  plain: "plain lyrics (not synced)",
  instrumental: "instrumental",
  not_found: "no lyrics found",
};
export const lyricsLabel = (s) => LYRICS_LABELS[s] || (s ? String(s) : "–");

// Parts of the status line at the bottom of the window.
export function statusParts({ status = null, track = null, connected = false } = {}) {
  const title = status ? status.track_title : track && track.title;
  const artist = status ? status.track_artist : track && track.artist;
  const app = prettySourceApp(status ? status.source_app : track && track.source_app);
  return {
    backend: connected ? "connected" : "reconnecting…",
    connected: Boolean(connected),
    source: app || "no player",
    track: title ? (artist ? `${title} — ${artist}` : title) : "Nothing playing",
    lyrics: title && status ? lyricsLabel(status.lyrics_status) : "–",
  };
}

// The accent colour: the track's colour if it is a plain #rrggbb.
export function accentColor(track, fallback = "#8a8aff") {
  const c = track && track.color;
  return typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? c : fallback;
}

// The monitor's on/off switch: on when it is enabled and has a view.
export const monitorOn = (enabled, view) => Boolean(enabled) && view !== "off";

// The patch for turning one monitor on or off. Turning on a monitor whose
// view is "off" also gives it a view (the last one it had, else kinetic).
export function monitorSwitchPatch(id, on, view, lastView = null) {
  const m = { enabled: on };
  if (on && view === "off") m.view = lastView && lastView !== "off" ? lastView : "kinetic";
  return { monitors: { [id]: m } };
}

// Picking a view also turns the monitor on.
export const monitorViewPatch = (id, view) => ({ monitors: { [id]: { view, enabled: true } } });

// Settings > General, the updates rows, from the main process's `updates`
// message ({ state, text }: lib/updates.js). No message yet: "checking"
// is never shown; the button waits.
export function updatesView(msg) {
  const state = msg && msg.state ? msg.state : null;
  const text = msg && msg.text ? msg.text : null;
  if (!state || !text) {
    return { version: "", line: "", actionLabel: null, canCheck: false, busy: false, showAutoInstall: true };
  }
  return {
    version: state.current ? `version ${state.current}` : "",
    line: text.line || "",
    actionLabel: text.actionLabel || null,
    canCheck: Boolean(text.canCheck),
    busy: state.status === "checking" || state.status === "downloading",
    // Hidden only for a Mac copy that can't replace itself (mode "notify": the disk image, a read-only folder; see lib/updates.js); a development copy shows it greyed out.
    showAutoInstall: state.mode !== "notify",
  };
}
