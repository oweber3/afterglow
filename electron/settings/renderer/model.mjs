// Settings window: pure logic (no DOM, no Electron). Used by the page
// (settings.mjs), by the main process (to check what the page sends) and by
// the unit tests.
import { VIEW_OPTION_SPECS } from "./viewoptions.mjs";
import { LIGHTS_DEFAULTS, LIGHTS_SOURCES, LIGHTS_SPEEDS, LIGHTS_BEATS, LIGHTS_BRIGHTNESS, LIGHTS_MAX_TARGETS } from "./lights.mjs";

export const VIEW_CHOICES = [
  { value: "kinetic", label: "Kinetic" },
  { value: "bubbles", label: "Bubbles" },
  { value: "constellation", label: "Constellation" },
  { value: "album_art", label: "Album" },
  { value: "ribbon", label: "Ribbon" },
  { value: "neon", label: "Neon" },
  { value: "cascade", label: "Cascade" },
  { value: "lens", label: "Lens" },
  { value: "aura", label: "Aura" },
  { value: "glass", label: "Glass" },
  { value: "notifications", label: "Notifications" },
  { value: "liquid", label: "Liquid" },
  { value: "map", label: "Map" },
  { value: "eclipse", label: "Eclipse" },
  { value: "vinyl", label: "Vinyl" },
];
// Every view the backend accepts (the picker offers all but "off").
export const VIEWS = [...VIEW_CHOICES.map((v) => v.value), "off"];

// The views as the settings page shows them (carousel and "All views"), grouped in families, with
// what each one really does. folder: its page, web/views/<folder>/.
export const FAMILIES = [
  { id: "words", label: "Word by word" },
  { id: "lines", label: "Line by line" },
  { id: "song", label: "Around the song" },
];
export const VIEW_INFO = [
  { value: "kinetic", folder: "kinetic", label: "Kinetic", family: "words",
    description: "One big word at a time springs in. The words before it shrink and drift up; some get a small icon." },
  { value: "lens", folder: "lens", label: "Lens", family: "words",
    description: "The line's words sit on a turning 3D wheel that rolls to each word as it's sung; each word lights up and stays lit." },
  { value: "cascade", folder: "cascade", label: "Cascade", family: "words",
    description: "Big bold words drop into stacked rows and settle as they're sung." },
  { value: "neon", folder: "neon", label: "Neon", family: "lines",
    description: "Each line is an unlit neon sign on a brick wall. Its words light up as they're sung." },
  { value: "ribbon", folder: "ribbon", label: "Ribbon", family: "lines",
    description: "The letters ride a curving ribbon. Each word fills in and glows as it's sung." },
  { value: "constellation", folder: "constellation", label: "Constellation", family: "lines",
    description: "Each sung word becomes a star, joined to the last one until the line is a constellation." },
  { value: "aura", folder: "aura", label: "Aura", family: "lines",
    description: "Soft color fields from the album art drift and breathe behind calm lyrics; the sung word glows." },
  { value: "glass", folder: "glass", label: "Glass", family: "lines",
    description: "The lyrics sit on a glass card that drifts and tilts in 3D, with the song on top; each word lights as it's sung." },
  { value: "notifications", folder: "notifications", label: "Notifications", family: "lines",
    description: "Lyrics arrive as a stack of notifications, with words appearing as they are sung." },
  { value: "liquid", folder: "liquid", label: "Liquid", family: "words",
    description: "Words flow into one another and the line melts away after it is sung." },
  { value: "map", folder: "map", label: "Map", family: "song",
    description: "The song as a walk across a night-time city: each line is one leg, and the dot moves on as it's sung." },
  { value: "eclipse", folder: "eclipse", label: "Eclipse", family: "song",
    description: "Album-colored space with an eclipse that can cross between your screens." },
  { value: "vinyl", folder: "vinyl", label: "Vinyl", family: "song",
    description: "A record player on a desk in the evening: the album stands beside it, and finished ones go on the pile." },
  { value: "bubbles", folder: "bubbles", label: "Bubbles", family: "song",
    description: "Lines arrive as chat bubbles under a song or clock header, with a map card when a lyric names a place." },
  { value: "album_art", folder: "album", label: "Album", family: "song",
    description: "The album cover with the song's controls, and a lyrics panel beside it." },
];
export const viewInfo = (view) => VIEW_INFO.find((v) => v.value === view) || null;
export const familyLabel = (id) => (FAMILIES.find((f) => f.id === id) || { label: "" }).label;

// The page of a view running the demo song (web/shared/demo.js), on the backend's own origin
// (http on this computer only; anything else gives null). fps: the view's frame cap; clear: a
// see-through page, for a preview drawn open on the settings page.
// still: a picture, not a film: the song held at a moment where the view shows a full line.
export const STILL_AT_MS = 17600;
export function previewUrl(origin, view, { fps = 60, clear = false, still = false } = {}) {
  const info = viewInfo(view);
  if (!info || typeof origin !== "string") return null;
  let u;
  try { u = new URL(origin); } catch { return null; }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return null;
  const q = new URLSearchParams({ demo: "1", fps: String(Math.max(1, Math.round(fps))) });
  if (info.folder === "album") q.set("lyrics", "1"); // show its lyrics panel in the preview
  if (clear) q.set("clear", "1");
  if (still) {
    q.set("fps", "4"); // enough to settle; nothing moves
    q.set("still", "1");
    q.set("pause", String(STILL_AT_MS));
  }
  return `${u.origin}/views/${info.folder}/?${q}`;
}

// A still picture kept on disk between visits (settings/previewcache.js builds the same name):
// one per view, kind (see-through or not) and size. Its key says what it was made from; the
// backend's origin is left out, so a new port doesn't throw the pictures away.
export const previewCacheName = (view, width, height, clear = false) => `${view}-${clear ? "clear" : "still"}-${width}x${height}`;
export const previewCacheKey = (view, width, height, clear, settingsJson) => JSON.stringify([view, width, height, Boolean(clear), settingsJson]);

// The kept picture to show at once for a slot of `size` ({ width, height } of its capture, or
// null before layout): the one of that exact size, else the closest in shape of the same view
// and kind (shown until a fresh one is made). cache: Map name -> { key, src }.
export function pickCachedPreview(cache, view, clear, size) {
  if (!cache || !view) return null;
  if (size) {
    const exact = cache.get(previewCacheName(view, size.width, size.height, clear));
    if (exact) return exact;
  }
  const prefix = `${view}-${clear ? "clear" : "still"}-`;
  const want = size ? size.width / size.height : 16 / 9;
  let best = null, bestScore = Infinity;
  for (const [name, entry] of cache) {
    if (!name.startsWith(prefix)) continue;
    const m = /^(\d+)x(\d+)$/.exec(name.slice(prefix.length));
    if (!m) continue;
    const w = Number(m[1]), h = Number(m[2]);
    const score = Math.abs(Math.log((w / h) / want)) + (size ? Math.abs(Math.log(w / size.width)) / 4 : 0);
    if (score < bestScore) { best = entry; bestScore = score; }
  }
  return best;
}

// The settings a preview shows: the look settings (flat state), without monitors, the offset (the
// demo song keeps its own time) or the glow (drawn by the page around the preview).
const PREVIEW_SKIP = new Set(["lyrics_offset_ms", "all_monitors_enabled"]);
export function previewSettings(eff) {
  const out = {};
  for (const k of Object.keys(RULES)) {
    if (PREVIEW_SKIP.has(k) || k.startsWith("glow_")) continue;
    const v = (eff || {})[k];
    if (typeof v === "boolean" || typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) out[k] = v;
  }
  // each view's lyric size (flat: lyrics_text_scale_views.<folder>), as the views read it
  const sizes = {};
  for (const info of VIEW_INFO) {
    const v = (eff || {})[`${TEXT_SCALE_VIEWS_KEY}.${info.folder}`];
    if (typeof v === "number" && Number.isFinite(v)) sizes[info.folder] = v;
  }
  out[TEXT_SCALE_VIEWS_KEY] = sizes;
  return out;
}

// "Display 2": the number the tray and the diagram use (left to right).
export const displayName = (index) => `Display ${index + 1}`;

// The Monitors row: every monitor in its real shape (its width:height), side by side left to
// right, all at one scale so a bigger screen looks bigger, as tall as maxH at most and together
// no wider than width. Returns [{id, width, height}] in CSS px (rounded).
export function monitorRow(monitors, width, maxH, { gap = 24, minH = 48 } = {}) {
  const list = sortMonitors(monitors || []).filter((m) => m && Number.isFinite(m.width) && Number.isFinite(m.height) && m.width > 0 && m.height > 0);
  if (!list.length || !(width > 0) || !(maxH > 0)) return [];
  const tallest = Math.max(...list.map((m) => m.height));
  const sumW = list.reduce((a, m) => a + m.width, 0);
  const room = Math.max(1, width - gap * (list.length - 1));
  let scale = Math.min(maxH / tallest, room / sumW);
  const shortest = Math.min(...list.map((m) => m.height));
  if (shortest * scale < minH) scale = Math.min(room / sumW, minH / shortest); // stay readable, never wider than the room
  return list.map((m) => ({ id: m.id, width: Math.round(m.width * scale), height: Math.round(m.height * scale) }));
}

export const GLOW_STYLES = ["orbit", "pulse", "drift", "ambient"];

// The slider's range; the backend itself accepts ±10000.
export const OFFSET_SLIDER = { min: -2000, max: 2000, step: 50 };
export const OFFSET_LIMIT_MS = 10000;
// The slider's step attribute. "any" keeps a stored value the 50 ms steps do not land on (4020,
// from the quick panel or an earlier version) exact: the thumb sits where the seconds say,
// instead of snapping to 4000 while the text reads 4.02 and the next press writing 3.95. The
// keys still move it in OFFSET_SLIDER.step (offsetStep); a drag sends where it lands.
export const OFFSET_SLIDER_STEP_ATTR = "any";

// The slider's range for one stored value: ±2 s, or the whole ±10 s the backend keeps when it
// holds a bigger value (the quick panel or an earlier version can leave one). The thumb then
// sits at the value the text shows, with room either side, so the first move nudges from there
// and never sends a clamped number.
export function offsetSliderRange(ms) {
  const n = Math.round(Number(ms) || 0);
  const roomy = Math.abs(n) > OFFSET_SLIDER.max;
  return {
    min: roomy ? -OFFSET_LIMIT_MS : OFFSET_SLIDER.min,
    max: roomy ? OFFSET_LIMIT_MS : OFFSET_SLIDER.max,
    step: OFFSET_SLIDER_STEP_ATTR,
  };
}

// One key press on the timing slider: OFFSET_SLIDER.step from the value on show. A stored value
// between steps moves to the nearest step in the direction pressed first (4020: Left 4000,
// Right 4050), so the first press never jumps past what the text says. null when there is
// nothing to move to (already at that end of the range).
export function offsetStep(value, delta, { min, max, step } = OFFSET_SLIDER) {
  const n = Math.round(Number(value) || 0);
  if (!Number.isFinite(delta) || delta === 0 || !(step > 0)) return null;
  const down = delta < 0;
  const onStep = Math.abs(n % step) < 1e-6;
  const moved = onStep
    ? n + (down ? -step : step)
    : (down ? Math.floor(n / step) : Math.ceil(n / step)) * step;
  const next = Math.max(min, Math.min(max, moved));
  return next === n ? null : next;
}

// The whole milliseconds a slider landed on. Its step is "any", so a pointer between the 50 ms
// steps gives a fraction (4017.6): the page keeps the number its text names, in whole ms, and so
// does the backend.
export function offsetMs(value) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? n : 0;
}

export const DEFAULTS = Object.freeze({
  lyrics_offset_ms: 0,
  lyrics_kpoe: true,
  lyrics_netease: true,
  reduced_motion: false,
  glow_enabled: true,
  glow_style: "orbit",
  glow_border_px: 6,
  glow_brightness: 1,
  glow_beat_sensitivity: 0.7,
  all_monitors_enabled: true,
  motion_artwork: true, // unofficial Apple Music motion artwork; on by default (a saved false stays false)
  motion_backgrounds: true, // play it behind the views too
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
  glass_background: "black",
  album_background: "color", // the Album view shows album colours unless told otherwise
  lyrics_font: "view", // each lyric view's own font
  lyrics_align: "view", // each lyric view's own layout
  lyrics_full_line: false, // the whole line in gray until each word is sung
  accent_color: "album", // "album" follows the album; or a fixed "#rrggbb"
  controlbar_hide: "normal", // the hover player bar: how long it stays
  controlbar_position: "bottom",
  controlbar_size: "normal",
  render_quality: "auto", // how much the views draw (web/shared/quality.js)
  ...LIGHTS_DEFAULTS,
  // each lyric view's own look options (album_layout, lens_tilt, ...): viewoptions.mjs
  ...Object.fromEntries(Object.entries(VIEW_OPTION_SPECS).map(([key, spec]) => [key, spec.default])),
});

// Lyric text size: a factor (the slider shows it as a percentage).
export const TEXT_SCALE = { min: 0.75, max: 1.5, step: 0.05 };
// The lyric size of each view: lyrics_text_scale_views = { [folder]: size } (folder: VIEW_INFO's,
// e.g. "album", "bubbles"). The page keeps it flat, one key per view
// ("lyrics_text_scale_views.bubbles"), like the monitors; a view without one uses lyrics_text_scale.
export const TEXT_SCALE_VIEWS_KEY = "lyrics_text_scale_views";
export const textScaleKey = (folder) => `${TEXT_SCALE_VIEWS_KEY}.${folder}`;
const isScale = (v) => typeof v === "number" && Number.isFinite(v) && v >= TEXT_SCALE.min && v <= TEXT_SCALE.max;
// A view's lyric size as the page shows it (eff: the flat state).
export function viewTextScale(eff, folder) {
  const own = (eff || {})[textScaleKey(folder)];
  if (isScale(own)) return own;
  return isScale((eff || {}).lyrics_text_scale) ? eff.lyrics_text_scale : 1;
}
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
export const BUBBLES_BACKGROUNDS = ["black", "art", "color", "pools", "cover"];
// What a view shows behind its lyrics: black, the blurred album art, soft album colours,
// bright drifting colour pools, or the album art itself ("cover", sharp; every view but Album,
// whose own cover sits in front).
export const BACKGROUNDS = ["black", "art", "color", "pools", "cover"];
export const ALBUM_BACKGROUNDS = ["black", "art", "color", "pools"];
export const backgroundsFor = (view) => (view === "album" ? ALBUM_BACKGROUNDS : BACKGROUNDS);
// The views with a `<view>_background` setting (Bubbles has bubbles_background above).
export const BACKGROUND_VIEWS = ["kinetic", "constellation", "ribbon", "neon", "cascade", "lens", "glass", "album"];
// Font styles of the Bubbles clock and song header (same list as web/shared/fonts.js).
export const FONT_STYLES = ["system", "rounded", "clean", "thin", "serif", "condensed", "heros"];
// The lyric font of every lyric view ("view" = each view's own) and the line alignment.
export const LYRICS_FONTS = ["view", ...FONT_STYLES];
export const LYRICS_ALIGNS = ["view", "left", "center"];
// The hover player bar (web/shared/controlbar.js): how long it stays after the mouse stops, where it sits, its size.
export const CONTROLBAR_HIDES = ["fast", "normal", "slow", "never"];
export const CONTROLBAR_POSITIONS = ["bottom", "top"];
export const CONTROLBAR_SIZES = ["normal", "compact"];
// Render quality (web/shared/quality.js): auto picks balanced on battery or when the computer
// is hot, full while it is plugged in and cool.
export const RENDER_QUALITIES = ["auto", "full", "balanced"];
// The lyric views that ignore lyrics_align (their layout is their design).
export const ALIGN_FIXED_VIEWS = ["kinetic", "bubbles", "constellation", "lens", "glass", "notifications", "liquid", "map", "eclipse", "vinyl", "album_art"];

// The Alignment row: off (with a note) when every screen showing lyrics shows a view that keeps
// its own layout, so the choice would change nothing anyone sees. eff: the flat state.
export const ALIGN_NOTE = "Bubbles, Kinetic, Constellation, Lens, Glass, Notifications, Liquid, Map, Eclipse, Vinyl and Album always keep their own";
export function alignRow(eff) {
  const shown = [];
  for (const [k, v] of Object.entries(eff || {})) {
    const m = /^monitors\.(.+)\.view$/.exec(k);
    if (!m || v === "off" || eff[`monitors.${m[1]}.enabled`] === false) continue;
    shown.push(v);
  }
  if (eff && eff.all_monitors_enabled !== false && shown.length && shown.every((v) => ALIGN_FIXED_VIEWS.includes(v))) {
    return { disabled: true, note: "Your screens show Bubbles, Kinetic, Constellation, Lens, Glass, Notifications, Liquid, Map, Eclipse, Vinyl or Album, which keep their own layout" };
  }
  return { disabled: false, note: ALIGN_NOTE };
}

// -- each view's own options ---------------------------------------------------------------
// Which options each view has is one shared list, web/shared/data/viewoptions.json, read by the
// in-screen quick panel too. The settings page fetches it from the backend and builds its groups
// with viewGroupsFrom(); OPTION_ROWS says how each key looks here. Every row sends
// `{ [key]: value }`: a "choice" row one of its option values, a "switch" row true/false.
export const BACKGROUND_OPTIONS = [["black", "Black"], ["cover", "Album art"], ["art", "Blurred album art"], ["color", "Album colors"], ["pools", "Color pools"]];
// A view's background choices, as the page lists them (Album has no "cover").
export const backgroundOptionsFor = (view) => BACKGROUND_OPTIONS.filter(([v]) => backgroundsFor(view).includes(v));
export const FONT_OPTIONS = [["system", "System"], ["rounded", "Rounded"], ["clean", "Clean"], ["thin", "Thin"], ["serif", "Serif"], ["condensed", "Condensed"], ["heros", "Helvetica-like"]];
export const HEADER_OPTIONS = [["song", "Song"], ["clock", "Clock"], ["both", "Both"], ["none", "None"]];
export const OPTION_ROWS = Object.freeze({
  ...Object.fromEntries(["bubbles", ...BACKGROUND_VIEWS].map((v) => [`${v}_background`, { type: "choice", label: "Background", options: backgroundOptionsFor(v) }])),
  motion_artwork: { type: "switch", label: "Motion artwork (unofficial)" },
  motion_backgrounds: { type: "switch", label: "Play live album art in backgrounds" },
  lyrics_kpoe: {
    type: "switch",
    label: "Apple Music word timing (unofficial)",
    help: "Smoother word-by-word lyrics for more songs, from a community server. Falls back if it's down.",
  },
  lyrics_netease: {
    type: "switch",
    label: "NetEase word timing (unofficial)",
    help: "Word-by-word lyrics from NetEase Cloud Music for songs other sources only have line by line. Falls back if it's down.",
  },
  lyrics_full_line: {
    type: "switch",
    label: "Show full line",
    help: "See the whole line in gray before it's sung, in every look with this switch",
  },
  bubbles_header: { type: "choice", label: "Header", options: HEADER_OPTIONS },
  bubbles_clock_font: { type: "choice", font: true, label: "Clock font", options: FONT_OPTIONS },
  bubbles_song_font: { type: "choice", font: true, label: "Song font", options: FONT_OPTIONS },
  bubbles_place_card: { type: "switch", label: "Place card" },
  bubbles_map_moments: { type: "switch", label: "Journey and mood maps" },
  ...Object.fromEntries(Object.entries(VIEW_OPTION_SPECS).map(([key, spec]) => [key, specRow(spec)])),
});

// A view's own look option (viewoptions.mjs) as a row: a switch, a choice, or a colour (its
// named values, e.g. "Accent", then the accent colour's picker and swatches).
function specRow(spec) {
  const row = { type: spec.kind === "toggle" ? "switch" : spec.kind, label: spec.label };
  if (spec.help) row.help = spec.help;
  if (spec.kind !== "toggle") row.options = spec.values.map(([value, label]) => [value, label]);
  return row;
}
// The lyric options for all screens a view can follow (Appearance), as the page names them. The
// lyric size is each view's own (a slider in its panel here), so it is not one of them.
export const LYRIC_OPTION_NAMES = { lyrics_font: "font", lyrics_align: "alignment", accent_color: "accent color" };

const cleanText = (v, max = 160) => (typeof v === "string" && v.length <= max ? v : "");

// The groups for the page from the shared list (the parsed JSON): one per view, in VIEW_INFO's
// order, each { view (the monitors' view value), folder, label, rows, follows }. Unknown views,
// unknown keys and bad fields are left out, so a broken list shows less, never something wrong.
export function viewGroupsFrom(data) {
  const views = data && typeof data === "object" && data.views && typeof data.views === "object" ? data.views : {};
  const out = [];
  for (const info of VIEW_INFO) {
    const v = Object.hasOwn(views, info.folder) ? views[info.folder] : null;
    if (!v || typeof v !== "object") continue;
    const rows = [];
    for (const o of Array.isArray(v.own) ? v.own : []) {
      if (!o || typeof o.key !== "string") continue;
      const key = o.key === "background" ? `${info.folder}_background` : o.key;
      const base = Object.hasOwn(OPTION_ROWS, key) ? OPTION_ROWS[key] : null;
      if (!base || rows.some((r) => r.key === key)) continue;
      const row = { key, ...base, label: cleanText(o.label, 60) || base.label, help: cleanText(o.help) || base.help || "" };
      const group = cleanText(o.group, 40);
      if (group) row.group = group;
      else if (o.pin === true) row.pin = true; // one of the view's main options, up front (the quick panel's Look)
      if (typeof o.needs === "string" && OPTION_ROWS[o.needs] && OPTION_ROWS[o.needs].type === "switch") row.needs = o.needs;
      rows.push(row);
    }
    const lyrics = Array.isArray(v.lyrics) ? v.lyrics : [];
    const follows = lyrics.filter((k) => Object.hasOwn(LYRIC_OPTION_NAMES, k));
    // textScale: the view has a lyric size of its own (a slider at the top of its panel)
    out.push({ view: info.value, folder: info.folder, label: info.label, rows, follows, textScale: lyrics.includes("lyrics_text_scale") });
  }
  return out;
}

// How a view panel row is drawn: "switch", "color" (named choices, then the accent colour's
// picker and swatches), "chips" (a segmented pill: up to four short options, so it never runs
// past the window) or "select" (fonts, and anything longer).
export const CHIPS_MAX = 4;
export const CHIPS_MAX_CHARS = 36;
export function rowControl(row) {
  if (!row) return "select";
  if (row.type === "switch" || row.type === "color") return row.type;
  const opts = Array.isArray(row.options) ? row.options : [];
  const chars = opts.reduce((n, [, label]) => n + String(label).length, 0);
  return row.font || opts.length > CHIPS_MAX || chars > CHIPS_MAX_CHARS ? "select" : "chips";
}

// The rows of a view panel in sections: the rows without a group first (untitled), then one
// section per group, in the order the groups first appear. [{ title, rows }]
export function rowSections(rows) {
  const out = [{ title: "", rows: [] }];
  for (const row of rows || []) {
    const title = row.group || "";
    let s = out.find((x) => x.title === title);
    if (!s) out.push((s = { title, rows: [] }));
    s.rows.push(row);
  }
  return out.filter((s) => s.rows.length);
}

// "Also follows Appearance: text size, font and accent colour" ("" for none).
export function followsLabel(keys) {
  const names = (keys || []).filter((k) => Object.hasOwn(LYRIC_OPTION_NAMES, k)).map((k) => LYRIC_OPTION_NAMES[k]);
  if (!names.length) return "Doesn't use the lyric options on Appearance";
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Also follows Appearance: ${list}`;
}

// One line under a view group's name: its current choices, e.g. "Album art background · Clock header".
export function groupSummary(group, eff) {
  const parts = [];
  for (const row of group.rows) {
    const v = (eff || {})[row.key];
    if (row.needs || row.group) continue; // the summary names the main choices only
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

// The Looks page has nothing to show on when there is no screen: its own empty state then.
export const hasScreens = (monitors) => Array.isArray(monitors) && monitors.length > 0;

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
  motion_backgrounds: bool,
  lyrics_kpoe: bool,
  lyrics_netease: bool,
  lyrics_full_line: bool,
  bubbles_header: (v) => (BUBBLES_HEADERS.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_background: (v) => (BUBBLES_BACKGROUNDS.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_place_card: bool,
  bubbles_map_moments: bool,
  bubbles_clock_font: (v) => (FONT_STYLES.includes(v) ? { ok: true, value: v } : BAD),
  bubbles_song_font: (v) => (FONT_STYLES.includes(v) ? { ok: true, value: v } : BAD),
  ...Object.fromEntries(BACKGROUND_VIEWS.map((view) => [`${view}_background`, (v) => (backgroundsFor(view).includes(v) ? { ok: true, value: v } : BAD)])),
  lyrics_font: (v) => (LYRICS_FONTS.includes(v) ? { ok: true, value: v } : BAD),
  lyrics_align: (v) => (LYRICS_ALIGNS.includes(v) ? { ok: true, value: v } : BAD),
  controlbar_hide: (v) => (CONTROLBAR_HIDES.includes(v) ? { ok: true, value: v } : BAD),
  controlbar_position: (v) => (CONTROLBAR_POSITIONS.includes(v) ? { ok: true, value: v } : BAD),
  controlbar_size: (v) => (CONTROLBAR_SIZES.includes(v) ? { ok: true, value: v } : BAD),
  render_quality: (v) => (RENDER_QUALITIES.includes(v) ? { ok: true, value: v } : BAD),
  lyrics_text_scale: (v) => (isScale(v) ? { ok: true, value: v } : BAD),
  // a patch: { [folder]: size } sets a view's size, { [folder]: null } removes it (same as the backend)
  lyrics_text_scale_views: (v) => (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length
    && Object.entries(v).every(([k, s]) => VIEW_INFO.some((i) => i.folder === k) && (s === null || isScale(s)))
    ? { ok: true, value: { ...v } } : BAD),
  accent_color: (v) => (v === ACCENT_ALBUM || isHexColor(v) ? { ok: true, value: v } : BAD),
  // Lights (lights.mjs): same rules as the backend
  lights_enabled: bool,
  lights_source: (v) => (LIGHTS_SOURCES.includes(v) ? { ok: true, value: v } : BAD),
  lights_color: (v) => (isHexColor(v) ? { ok: true, value: v } : BAD),
  lights_brightness: (v) => (isNum(v) && v >= LIGHTS_BRIGHTNESS.min && v <= LIGHTS_BRIGHTNESS.max ? { ok: true, value: v } : BAD),
  lights_speed: (v) => (LIGHTS_SPEEDS.includes(v) ? { ok: true, value: v } : BAD),
  lights_dim_on_pause: bool,
  lights_beat: (v) => (LIGHTS_BEATS.includes(v) ? { ok: true, value: v } : BAD),
  lights_targets: (v) => (Array.isArray(v) && v.length <= LIGHTS_MAX_TARGETS && v.every((id) => typeof id === "string" && id.length > 0 && id.length <= 128) ? { ok: true, value: [...v] } : BAD),
  ...Object.fromEntries(Object.entries(VIEW_OPTION_SPECS).map(([key, spec]) => [key, specRule(spec)])),
};
// Same rules as the backend (afterglow/viewoptions.py): a choice one of its values, a switch
// true/false, a colour one of its values or a lowercase "#rrggbb".
function specRule(spec) {
  if (spec.kind === "toggle") return bool;
  const allowed = spec.values.map(([value]) => value);
  return (v) => (allowed.includes(v) || (spec.kind === "color" && isHexColor(v)) ? { ok: true, value: v } : BAD);
}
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

// The options a look may change: its own (the shared list's, named after its folder:
// "kinetic_colour", "bubbles_background", ...), leaving out the retired ones, and the lyric
// options every view follows (the size as its own entry of lyrics_text_scale_views).
const RETIRED_OPTIONS = new Set(Object.entries(VIEW_OPTION_SPECS).filter(([, spec]) => spec.retired === true).map(([key]) => key));
// Album's list also carries these two motion switches (they belong to no view's folder; Settings
// shows them in Album's panel, so its options are what may set them).
const MOTION_OPTIONS = ["motion_artwork", "motion_backgrounds"];
// The looks with the shared "Show full line" switch (the shared list names it in each of them): the
// ones that otherwise hide, or barely mark, the words still to come.
export const FULL_LINE_VIEWS = ["bubbles", "constellation", "ribbon", "neon", "cascade", "notifications", "liquid", "eclipse"];
const FOLLOWED_OPTIONS = [...Object.keys(LYRIC_OPTION_NAMES), TEXT_SCALE_VIEWS_KEY];
export function viewOptionKeys(view) {
  const info = viewInfo(view);
  if (!info) return [];
  const own = Object.keys(OPTION_ROWS).filter((key) => key.startsWith(`${info.folder}_`) && !RETIRED_OPTIONS.has(key));
  return [...own, ...(info.folder === "album" ? MOTION_OPTIONS : []),
    ...(FULL_LINE_VIEWS.includes(info.folder) ? ["lyrics_full_line"] : []), ...FOLLOWED_OPTIONS];
}

// Check one look's option change (the home window's Customise popover sends it, so it is not
// trusted): keys of another look's options, and anything unknown, are dropped, and the rest is
// checked as any other setting (RULES). Returns the settings to save, or null if nothing is left.
export function viewOptionPatch(view, patch) {
  const info = viewInfo(view);
  if (!info || !patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const allowed = new Set(viewOptionKeys(view));
  const checked = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key)) continue;
    if (key !== TEXT_SCALE_VIEWS_KEY) {
      checked[key] = value;
      continue;
    }
    // Only this look's own size: {"kinetic": 1.2} (null puts it back to the shared one).
    if (value && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, info.folder)) {
      checked[key] = { [info.folder]: value[info.folder] };
    }
  }
  const { settings } = sanitizePatch(checked);
  return settings;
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
    for (const k of SETTING_KEYS) if (k in settingsMsg && k !== "all_monitors_enabled" && k !== TEXT_SCALE_VIEWS_KEY) flat[k] = settingsMsg[k];
    const sizes = settingsMsg[TEXT_SCALE_VIEWS_KEY];
    if (sizes && typeof sizes === "object") {
      for (const info of VIEW_INFO) if (isScale(sizes[info.folder])) flat[textScaleKey(info.folder)] = sizes[info.folder];
    }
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
    if (k === TEXT_SCALE_VIEWS_KEY) {
      for (const [folder, size] of Object.entries(v || {})) flat[textScaleKey(folder)] = size;
      continue;
    }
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
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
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
      // a view's lyric size set to null is confirmed by the backend leaving it out
      const dropped = p.value === null && k.startsWith(`${TEXT_SCALE_VIEWS_KEY}.`) && !(k in serverFlat);
      if (dropped || (k in serverFlat && sameValue(serverFlat[k], p.value))) {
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

// The lyrics timing in seconds: two decimals, and a third when the value needs one (2001 ms reads
// 2.001 s, 2000 ms 2.00 s, 4 ms 0.004 s), so every whole millisecond reads as its own value and a
// small non-zero one never shows as signed zero ("+0.00 s"). A value with nothing in the third
// decimal keeps the short form: the slider's 50 ms steps read "+0.25 s", not "+0.250 s".
export function formatOffset(ms) {
  const n = Math.round(Number(ms) || 0);
  if (n === 0) return "0.00 s";
  const abs = Math.abs(n);
  const decimals = abs % 10 === 0 ? 2 : 3;
  return `${n > 0 ? "+" : "−"}${(abs / 1000).toFixed(decimals)} s`;
}

// The timing slider as it reads on screen and to a screen reader: one label, the seconds, in both
// places. The slider's own number is milliseconds (4020), which is neither what the seconds beside
// it say nor what anyone should hear, so the value announced is the label the page shows.
export function paintOffsetLabel(input, output, ms) {
  const label = formatOffset(ms);
  input.setAttribute("aria-valuetext", label);
  output.textContent = label;
  return label;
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

// Esc in the Settings window. The page owns Escape while ready and responsive; the window
// closes only when nothing was open: a dropdown it closed (menuOpen), or another handler that
// already used the key (defaultPrevented). A key the system is using (an IME cancelling a
// composition) and an auto-repeat of one held down are never a fresh Esc: nothing to close, and
// the window stays open.
export function escapeHandled({ menuOpen = false, defaultPrevented = false, repeat = false, composing = false } = {}) {
  if (repeat || composing) return true;
  return Boolean(menuOpen || defaultPrevented);
}

// A fresh, unmodified Esc: the only press the page and the main process act on. A held-down key
// only repeats (the first press did what Esc does), an IME cancels its composition with Esc (the
// key arrives with isComposing set or keyCode 229), and a modified Esc belongs to whoever asked
// for it.
export function freshEscape(e) {
  if (!e || e.key !== "Escape" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  return !(e.repeat === true || e.isComposing === true || e.keyCode === 229);
}

// Page-owned Escape handler: closes an open dropdown/popover first, otherwise asks main to
// close the window. Repeats, IME composition keys, and modified Escape are ignored.
export function handleEscapeKey(e, { isOpen, close, requestClose }) {
  if (!freshEscape(e)) return false;
  const menuOpen = Boolean(isOpen());
  if (menuOpen && !e.defaultPrevented) close();
  if (!escapeHandled({ menuOpen, defaultPrevented: Boolean(e.defaultPrevented) })) {
    requestClose();
    return true;
  }
  return false;
}
