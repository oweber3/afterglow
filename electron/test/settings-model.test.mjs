// Settings window: the page's pure logic (validation, pending edits, diagram maths, labels).
import test from "node:test";
import assert from "node:assert/strict";
import {
  sanitizePatch, flattenState, flattenPatch, PendingEdits, diagramLayout, sortMonitors, viewLabel,
  formatOffset, percent, prettySourceApp, statusParts, accentColor, monitorOn, monitorSwitchPatch,
  monitorViewPatch, VIEW_CHOICES, VIEWS, SETTING_KEYS, isMonitorId, DEFAULTS, GLOW_PRESETS, glowPresetOf,
  FULL_LINE_VIEWS,
} from "../settings/renderer/model.mjs";
import { VIEW_OPTION_SPECS } from "../settings/renderer/viewoptions.mjs";
import fixtures from "./fixtures.js";

const { MONITORS, monitorsMsg } = fixtures;
const settingsMsg = (o = {}) => ({
  v: 1, type: "settings", lyrics_offset_ms: 0, reduced_motion: false, glow_enabled: true,
  glow_style: "orbit", glow_border_px: 6, glow_brightness: 1, glow_beat_sensitivity: 0.7, ...o,
});

test("view picker offers every view in the spec's order", () => {
  assert.deepEqual(VIEW_CHOICES.map((v) => v.label), ["Kinetic", "Bubbles", "Constellation", "Album", "Ribbon", "Neon", "Cascade", "Lens", "Aura", "Glass", "Notifications", "Liquid", "Map", "Eclipse", "Vinyl"]);
  assert.deepEqual(VIEWS, ["kinetic", "bubbles", "constellation", "album_art", "ribbon", "neon", "cascade", "lens", "aura", "glass", "notifications", "liquid", "map", "eclipse", "vinyl", "off"]);
});

test("sanitizePatch keeps valid values and rejects bad ones, key by key", () => {
  const r = sanitizePatch({
    glow_style: "pulse", glow_border_px: 9, glow_brightness: 0.35, glow_beat_sensitivity: -0.1,
    reduced_motion: "yes", glow_enabled: false, lyrics_offset_ms: 12345.6, all_monitors_enabled: true, bogus: 1,
  });
  assert.deepEqual(r.settings, {
    glow_style: "pulse", glow_brightness: 0.35, glow_enabled: false, lyrics_offset_ms: 10000, all_monitors_enabled: true,
  });
  assert.deepEqual(r.rejected.sort(), ["bogus", "glow_beat_sensitivity", "glow_border_px", "reduced_motion"]);
});

test("sanitizePatch: offset rounding/clamping, border must be a whole number 4..8", () => {
  assert.equal(sanitizePatch({ lyrics_offset_ms: -250.4 }).settings.lyrics_offset_ms, -250);
  assert.equal(sanitizePatch({ lyrics_offset_ms: -99999 }).settings.lyrics_offset_ms, -10000);
  assert.equal(sanitizePatch({ lyrics_offset_ms: NaN }).settings, null);
  assert.equal(sanitizePatch({ glow_border_px: 4 }).settings.glow_border_px, 4);
  assert.equal(sanitizePatch({ glow_border_px: 8 }).settings.glow_border_px, 8);
  assert.equal(sanitizePatch({ glow_border_px: 5.5 }).settings, null);
  assert.equal(sanitizePatch({ glow_border_px: "6" }).settings, null);
  assert.equal(sanitizePatch({ glow_brightness: 0 }).settings.glow_brightness, 0);
  assert.equal(sanitizePatch({ glow_brightness: true }).settings, null);
  assert.equal(sanitizePatch({ glow_style: "ORBIT" }).settings, null);
  assert.deepEqual(sanitizePatch({ glow_style: "drift" }).settings, { glow_style: "drift" });
  assert.equal(sanitizePatch({ glow_style: "DRIFT" }).settings, null);
  assert.deepEqual(sanitizePatch({ glow_style: "ambient" }).settings, { glow_style: "ambient" });
  assert.equal(sanitizePatch({ glow_style: "AMBIENT" }).settings, null);
});

test("sanitizePatch: monitors", () => {
  const r = sanitizePatch({
    monitors: {
      "AUS2489-401af5": { view: "neon", enabled: true },
      "ACR1202-2e552a": { view: "nope", enabled: "no", extra: 1 },
      "../evil": { view: "neon" },
      "GSM5CE4-863495": { view: "off" },
    },
  });
  assert.deepEqual(r.settings, { monitors: { "AUS2489-401af5": { view: "neon", enabled: true }, "GSM5CE4-863495": { view: "off" } } });
  assert.ok(r.rejected.includes("monitors.ACR1202-2e552a.view"));
  assert.ok(r.rejected.includes("monitors.ACR1202-2e552a.enabled"));
  assert.ok(r.rejected.includes("monitors.ACR1202-2e552a.extra"));
  assert.ok(r.rejected.includes("monitors.../evil"));
  assert.deepEqual(sanitizePatch({ monitors: [] }).rejected, ["monitors"]);
  assert.deepEqual(sanitizePatch(null), { settings: null, rejected: ["settings"] });
  assert.deepEqual(sanitizePatch([1]), { settings: null, rejected: ["settings"] });
  assert.equal(isMonitorId("__proto__"), false);
  assert.equal(isMonitorId("display-12345"), true);
});

test("every settings key in the README is handled", () => {
  assert.deepEqual(SETTING_KEYS.sort(), [
    "accent_color", "all_monitors_enabled", "bubbles_background", "bubbles_clock_font", "bubbles_header",
    "bubbles_place_card", "bubbles_map_moments", "bubbles_song_font", "glow_beat_sensitivity", "glow_border_px", "glow_brightness", "glow_enabled", "glow_style", "lyrics_offset_ms",
    "lyrics_text_scale", "lyrics_text_scale_views", "motion_artwork", "motion_backgrounds", "reduced_motion",
    "album_background", "cascade_background", "constellation_background", "kinetic_background",
    "neon_background", "ribbon_background", "lyrics_font", "lyrics_align", "lyrics_kpoe", "lyrics_netease", "lyrics_full_line", "lens_background", "glass_background",
    "controlbar_hide", "controlbar_position", "controlbar_size", "render_quality",
    "lights_enabled", "lights_source", "lights_color", "lights_brightness", "lights_speed", "lights_dim_on_pause", "lights_targets", "lights_beat",
    ...Object.keys(VIEW_OPTION_SPECS),
  ].sort());
});

test("player bar options: the values, the defaults and the rules", async () => {
  const { CONTROLBAR_HIDES, CONTROLBAR_POSITIONS, CONTROLBAR_SIZES } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(CONTROLBAR_HIDES, ["fast", "normal", "slow", "never"]);
  assert.deepEqual(CONTROLBAR_POSITIONS, ["bottom", "top"]);
  assert.deepEqual(CONTROLBAR_SIZES, ["normal", "compact"]);
  assert.deepEqual([DEFAULTS.controlbar_hide, DEFAULTS.controlbar_position, DEFAULTS.controlbar_size], ["normal", "bottom", "normal"]);
  for (const [key, values] of [["controlbar_hide", CONTROLBAR_HIDES], ["controlbar_position", CONTROLBAR_POSITIONS], ["controlbar_size", CONTROLBAR_SIZES]]) {
    for (const v of values) assert.deepEqual(sanitizePatch({ [key]: v }).settings, { [key]: v });
    for (const bad of ["Fast", "huge", "", null, 1, true, ["top"]]) assert.deepEqual(sanitizePatch({ [key]: bad }).rejected, [key]);
  }
  const flat = flattenState({ controlbar_size: "compact", controlbar_hide: "never" }, null);
  assert.deepEqual(flat, { controlbar_size: "compact", controlbar_hide: "never" });
});

test("lyric font and alignment: the values, the defaults, and the Alignment row", async () => {
  const { LYRICS_FONTS, LYRICS_ALIGNS, FONT_STYLES, alignRow, ALIGN_NOTE } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(LYRICS_FONTS, ["view", ...FONT_STYLES]);
  assert.deepEqual(LYRICS_ALIGNS, ["view", "left", "center"]);
  assert.equal(DEFAULTS.lyrics_font, "view");
  assert.equal(DEFAULTS.lyrics_align, "view");
  for (const f of LYRICS_FONTS) assert.deepEqual(sanitizePatch({ lyrics_font: f }).settings, { lyrics_font: f });
  for (const a of LYRICS_ALIGNS) assert.deepEqual(sanitizePatch({ lyrics_align: a }).settings, { lyrics_align: a });
  for (const bad of ["Serif", "comic", "", null, 1, true]) assert.deepEqual(sanitizePatch({ lyrics_font: bad }).rejected, ["lyrics_font"]);
  for (const bad of ["right", "centre", "", null, 0]) assert.deepEqual(sanitizePatch({ lyrics_align: bad }).rejected, ["lyrics_align"]);
  // the row is on unless every screen showing lyrics shows Kinetic or Constellation
  const flat = (views, extra = {}) => ({ all_monitors_enabled: true, ...extra,
    ...Object.fromEntries(views.flatMap(([id, v, on = true]) => [[`monitors.${id}.view`, v], [`monitors.${id}.enabled`, on]])) });
  assert.deepEqual(alignRow({}), { disabled: false, note: ALIGN_NOTE });
  assert.equal(alignRow(flat([["a", "kinetic"], ["b", "neon"]])).disabled, false);
  assert.equal(alignRow(flat([["a", "kinetic"], ["b", "constellation"]])).disabled, true);
  assert.equal(alignRow(flat([["a", "kinetic"], ["b", "neon", false]])).disabled, true);
  assert.equal(alignRow(flat([["a", "kinetic"], ["b", "off"]])).disabled, true);
  assert.equal(alignRow(flat([["a", "off"]])).disabled, false);
  assert.equal(alignRow(flat([["a", "kinetic"]], { all_monitors_enabled: false })).disabled, false);
  const fixedNote = alignRow(flat([["a", "kinetic"]])).note;
  assert.match(fixedNote, /Bubbles, Kinetic, Constellation, Lens, Glass, Notifications, Liquid, Map, Eclipse, Vinyl or Album/);
  // the disabled note names every view ALIGN_NOTE names
  for (const name of ALIGN_NOTE.replace(/ always keep their own$/, "").split(/, | and /)) {
    assert.ok(fixedNote.includes(name), `the disabled note names ${name}`);
  }
  assert.equal(alignRow(flat([["a", "bubbles"]])).disabled, true, "Bubbles keeps its own chat layout");
});

test("view backgrounds: black, art or color for every view; Album defaults to colours", async () => {
  const { DEFAULTS, BACKGROUND_VIEWS } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(BACKGROUND_VIEWS, ["kinetic", "constellation", "ribbon", "neon", "cascade", "lens", "glass", "album"]);
  for (const view of BACKGROUND_VIEWS) {
    const key = `${view}_background`;
    const want = { album: "color", ribbon: "cover", cascade: "cover", lens: "art" }[view] || "black";
    assert.equal(DEFAULTS[key], want);
    for (const b of ["black", "art", "color"]) assert.deepEqual(sanitizePatch({ [key]: b }).settings, { [key]: b });
    for (const bad of ["Art", "white", "", null, 1, true]) assert.deepEqual(sanitizePatch({ [key]: bad }).rejected, [key]);
  }
  assert.deepEqual(sanitizePatch({ bubbles_background: "color" }).settings, { bubbles_background: "color" });
});

test("view backgrounds: the sharp album art (cover) for every view but Album; labels", async () => {
  const { BACKGROUND_VIEWS, OPTION_ROWS, backgroundsFor } = await import("../settings/renderer/model.mjs");
  for (const view of BACKGROUND_VIEWS) {
    const key = `${view}_background`;
    const r = sanitizePatch({ [key]: "cover" });
    if (view === "album") assert.deepEqual(r.rejected, [key]);
    else assert.deepEqual(r.settings, { [key]: "cover" });
    assert.deepEqual(OPTION_ROWS[key].options.map(([v]) => v).sort(), [...backgroundsFor(view)].sort());
  }
  assert.deepEqual(sanitizePatch({ bubbles_background: "cover" }).settings, { bubbles_background: "cover" });
  const labels = Object.fromEntries(OPTION_ROWS.kinetic_background.options);
  assert.deepEqual(labels, { black: "Black", cover: "Album art", art: "Blurred album art", color: "Album colors", pools: "Color pools" });
  assert.equal(Object.fromEntries(OPTION_ROWS.album_background.options).art, "Blurred album art");
  assert.ok(!OPTION_ROWS.album_background.options.some(([v]) => v === "cover"));
});

test("bubbles options: the four headers and four backgrounds only; saved like the others", async () => {
  const { DEFAULTS } = await import("../settings/renderer/model.mjs");
  assert.equal(DEFAULTS.bubbles_header, "song");
  assert.equal(DEFAULTS.bubbles_background, "cover");
  for (const h of ["song", "clock", "both", "none"]) assert.deepEqual(sanitizePatch({ bubbles_header: h }).settings, { bubbles_header: h });
  for (const b of ["black", "art", "color"]) assert.deepEqual(sanitizePatch({ bubbles_background: b }).settings, { bubbles_background: b });
  const r = sanitizePatch({ bubbles_header: "Song", bubbles_background: "white" });
  assert.equal(r.settings, null);
  assert.deepEqual(r.rejected.sort(), ["bubbles_background", "bubbles_header"]);
  // pending edit -> confirmed by the backend's settings message ("Saved")
  const p = new PendingEdits({ timeoutMs: 3000 });
  p.add({ bubbles_header: "clock" }, 0);
  assert.deepEqual(p.reconcile(flattenState(settingsMsg({ bubbles_header: "song" }), null), 100), { confirmed: [], failed: [] });
  assert.deepEqual(p.reconcile(flattenState(settingsMsg({ bubbles_header: "clock" }), null), 200),
    { confirmed: ["bubbles_header"], failed: [] });
});

test("bubbles font styles: six styles only; clock rounded and song system by default", async () => {
  const { DEFAULTS, FONT_STYLES } = await import("../settings/renderer/model.mjs");
  assert.equal(DEFAULTS.bubbles_clock_font, "rounded");
  assert.equal(DEFAULTS.bubbles_song_font, "system");
  assert.deepEqual(FONT_STYLES, ["system", "rounded", "clean", "thin", "serif", "condensed", "heros"]);
  for (const key of ["bubbles_clock_font", "bubbles_song_font"]) {
    for (const f of FONT_STYLES) assert.deepEqual(sanitizePatch({ [key]: f }).settings, { [key]: f });
    assert.deepEqual(sanitizePatch({ [key]: "Comic" }).rejected, [key]);
  }
});

test("motion artwork switches: bools only, on by default (a saved false stays false)", async () => {
  const { DEFAULTS } = await import("../settings/renderer/model.mjs");
  assert.equal(DEFAULTS.motion_artwork, true);
  assert.equal(DEFAULTS.motion_backgrounds, true);
  for (const key of ["motion_artwork", "motion_backgrounds"]) {
    assert.deepEqual(sanitizePatch({ [key]: true }).settings, { [key]: true });
    assert.deepEqual(sanitizePatch({ [key]: false }).settings, { [key]: false });
    assert.deepEqual(sanitizePatch({ [key]: "true" }), { settings: null, rejected: [key] });
    assert.deepEqual(sanitizePatch({ [key]: 1 }), { settings: null, rejected: [key] });
    assert.equal(flattenState(settingsMsg({ [key]: false }), null)[key], false);
    assert.equal(flattenState(settingsMsg({ [key]: true }), null)[key], true);
  }
});

test("play live album art in backgrounds: a row under Motion artwork in the Album panel, greyed out while that is off", async () => {
  const { OPTION_ROWS, DEFAULTS } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(OPTION_ROWS.motion_backgrounds, { type: "switch", label: "Play live album art in backgrounds" });
  const rows = VIEW_GROUPS.find((g) => g.view === "album_art").rows;
  const i = rows.findIndex((r) => r.key === "motion_artwork");
  assert.equal(rows[i + 1].key, "motion_backgrounds", "right under the Motion artwork switch");
  assert.equal(rows[i + 1].label, "Play live album art in backgrounds");
  assert.equal(rows[i + 1].needs, "motion_artwork", "greyed out while Motion artwork is off");
  assert.equal(OPTION_ROWS[rows[i + 1].needs].type, "switch", "the model honours needs only on a switch");
  assert.equal(DEFAULTS[rows[i + 1].needs], true, "so the panel is not greyed before the first settings message");
});

test("lyrics_kpoe switch: bool only, on by default, and row exists as a switch", async () => {
  const { DEFAULTS, OPTION_ROWS } = await import("../settings/renderer/model.mjs");
  assert.equal(DEFAULTS.lyrics_kpoe, true);
  assert.equal(OPTION_ROWS.lyrics_kpoe.type, "switch");
  assert.equal(OPTION_ROWS.lyrics_kpoe.label, "Apple Music word timing (unofficial)");
  assert.ok(OPTION_ROWS.lyrics_kpoe.help);
  assert.deepEqual(sanitizePatch({ lyrics_kpoe: true }).settings, { lyrics_kpoe: true });
  assert.deepEqual(sanitizePatch({ lyrics_kpoe: false }).settings, { lyrics_kpoe: false });
  assert.deepEqual(sanitizePatch({ lyrics_kpoe: "true" }), { settings: null, rejected: ["lyrics_kpoe"] });
  assert.deepEqual(sanitizePatch({ lyrics_kpoe: 1 }), { settings: null, rejected: ["lyrics_kpoe"] });
  assert.equal(flattenState(settingsMsg({ lyrics_kpoe: true }), null).lyrics_kpoe, true);
  assert.equal(flattenState(settingsMsg({ lyrics_kpoe: false }), null).lyrics_kpoe, false);
});

test("lyrics_netease switch: bool only, on by default, and row exists as a switch", async () => {
  const { DEFAULTS, OPTION_ROWS } = await import("../settings/renderer/model.mjs");
  assert.equal(DEFAULTS.lyrics_netease, true);
  assert.equal(OPTION_ROWS.lyrics_netease.type, "switch");
  assert.equal(OPTION_ROWS.lyrics_netease.label, "NetEase word timing (unofficial)");
  assert.ok(OPTION_ROWS.lyrics_netease.help);
  assert.deepEqual(sanitizePatch({ lyrics_netease: true }).settings, { lyrics_netease: true });
  assert.deepEqual(sanitizePatch({ lyrics_netease: false }).settings, { lyrics_netease: false });
  assert.deepEqual(sanitizePatch({ lyrics_netease: "true" }), { settings: null, rejected: ["lyrics_netease"] });
  assert.deepEqual(sanitizePatch({ lyrics_netease: 1 }), { settings: null, rejected: ["lyrics_netease"] });
  assert.equal(flattenState(settingsMsg({ lyrics_netease: true }), null).lyrics_netease, true);
  assert.equal(flattenState(settingsMsg({ lyrics_netease: false }), null).lyrics_netease, false);
});

test("flattenState and flattenPatch use the same keys", () => {
  const flat = flattenState(settingsMsg({ glow_style: "pulse" }), monitorsMsg({ all_enabled: false }));
  assert.equal(flat.glow_style, "pulse");
  assert.equal(flat.all_monitors_enabled, false);
  assert.equal(flat["monitors.AUS2489-401af5.view"], "bubbles");
  assert.equal(flat["monitors.AUS2489-401af5.enabled"], true);
  assert.deepEqual(flattenPatch({ glow_border_px: 5, monitors: { X: { view: "neon", enabled: false } } }),
    { glow_border_px: 5, "monitors.X.view": "neon", "monitors.X.enabled": false });
  assert.deepEqual(flattenState(null, null), {});
});

test("PendingEdits: shows the pending value, confirms on echo, fails after the timeout", () => {
  const p = new PendingEdits({ timeoutMs: 3000 });
  const server = flattenState(settingsMsg(), monitorsMsg());
  p.add({ glow_brightness: 0.35, monitors: { "AUS2489-401af5": { view: "neon" } } }, 1000);
  assert.equal(p.effective(server).glow_brightness, 0.35);
  assert.equal(p.effective(server)["monitors.AUS2489-401af5.view"], "neon");

  // An older echo doesn't confirm (and isn't shown).
  assert.deepEqual(p.reconcile(server, 1500), { confirmed: [], failed: [] });
  assert.equal(p.effective(server).glow_brightness, 0.35);

  // Brightness echoed (float noise tolerated); the view never is.
  const echoed = flattenState(settingsMsg({ glow_brightness: 0.35000000001 }), monitorsMsg());
  assert.deepEqual(p.reconcile(echoed, 2000), { confirmed: ["glow_brightness"], failed: [] });
  assert.deepEqual(p.reconcile(echoed, 4000), { confirmed: [], failed: ["monitors.AUS2489-401af5.view"] });
  assert.equal(p.size, 0);
  assert.equal(p.effective(echoed)["monitors.AUS2489-401af5.view"], "bubbles");
});

test("PendingEdits: a newer edit of the same key replaces the older one (dragging a slider)", () => {
  const p = new PendingEdits();
  p.add({ lyrics_offset_ms: 50 }, 0);
  p.add({ lyrics_offset_ms: 100 }, 100);
  const echo50 = flattenState(settingsMsg({ lyrics_offset_ms: 50 }), null);
  assert.deepEqual(p.reconcile(echo50, 200).confirmed, []);
  assert.equal(p.effective(echo50).lyrics_offset_ms, 100);
  assert.deepEqual(p.reconcile(flattenState(settingsMsg({ lyrics_offset_ms: 100 }), null), 300).confirmed, ["lyrics_offset_ms"]);
});

test("diagramLayout: the mock's three monitors, to scale and centred", () => {
  const { scale, rects } = diagramLayout(MONITORS, 400, 200, { padding: 10, gap: 0 });
  // Span: x -2560..3640 (6200 wide), y 0..2012 (2012 tall). Width limits: 380/6200.
  assert.ok(Math.abs(scale - 380 / 6200) < 1e-9);
  const byId = Object.fromEntries(rects.map((r) => [r.id, r]));
  const lg = byId["GSM5CE4-863495"];
  const main = byId["ACR1202-2e552a"];
  const portrait = byId["AUS2489-401af5"];
  assert.equal(lg.left, 10); // leftmost touches the padding
  // Same size for the two 2560x1440 screens, side by side.
  assert.equal(lg.width, main.width);
  assert.ok(Math.abs(main.left - (lg.left + lg.width)) < 0.02);
  // Portrait monitor taller than wide, 92 px lower.
  assert.ok(portrait.height > portrait.width);
  assert.ok(Math.abs(portrait.top - main.top - 92 * scale) < 0.02);
  // Vertically centred.
  const top = Math.min(...rects.map((r) => r.top));
  const bottom = Math.max(...rects.map((r) => r.top + r.height));
  assert.ok(Math.abs(top - (200 - bottom)) < 0.05);
  // Aspect ratios kept.
  assert.ok(Math.abs(main.width / main.height - 2560 / 1440) < 0.01);
});

test("diagramLayout: gap insets each monitor; empty and bad input", () => {
  const one = [{ id: "a", x: 0, y: 0, width: 1920, height: 1080 }];
  const { rects } = diagramLayout(one, 200, 200, { padding: 0, gap: 3 });
  assert.equal(rects[0].left, 3);
  assert.equal(rects[0].width, 194);
  assert.deepEqual(diagramLayout([], 100, 100), { scale: 0, rects: [] });
  assert.deepEqual(diagramLayout([{ id: "x", x: 0, y: 0, width: 0, height: 10 }], 100, 100).rects, []);
  assert.deepEqual(diagramLayout(one, 0, 100).rects, []);
});

test("sortMonitors: left to right, like the tray numbers", () => {
  assert.deepEqual(sortMonitors(MONITORS).map((m) => m.name), ["LG ULTRAGEAR", "XV275U F5", "VG249Q3A"]);
});

test("monitor switch and view picker patches", () => {
  assert.equal(monitorOn(true, "neon"), true);
  assert.equal(monitorOn(true, "off"), false);
  assert.equal(monitorOn(false, "neon"), false);
  assert.deepEqual(monitorSwitchPatch("M", false, "neon"), { monitors: { M: { enabled: false } } });
  assert.deepEqual(monitorSwitchPatch("M", true, "neon"), { monitors: { M: { enabled: true } } });
  assert.deepEqual(monitorSwitchPatch("M", true, "off", "ribbon"), { monitors: { M: { enabled: true, view: "ribbon" } } });
  assert.deepEqual(monitorSwitchPatch("M", true, "off"), { monitors: { M: { enabled: true, view: "kinetic" } } });
  assert.deepEqual(monitorViewPatch("M", "neon"), { monitors: { M: { view: "neon", enabled: true } } });
  // Every patch the page builds passes the main process's check unchanged.
  for (const patch of [monitorSwitchPatch("M", true, "off"), monitorViewPatch("M", "album_art"), { lyrics_offset_ms: -2000 }]) {
    assert.deepEqual(sanitizePatch(patch), { settings: patch, rejected: [] });
  }
});

test("labels", () => {
  assert.equal(viewLabel("album_art"), "Album");
  assert.equal(viewLabel("off"), "Off");
  assert.equal(formatOffset(0), "0.00 s");
  assert.equal(formatOffset(250), "+0.25 s");
  assert.equal(formatOffset(-1500), "−1.50 s");
  assert.equal(percent(0.35), "35%");
  assert.equal(prettySourceApp("AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"), "Apple Music");
  assert.equal(prettySourceApp("com.apple.Music"), "Apple Music");  // macOS
  assert.equal(prettySourceApp("Spotify.exe"), "Spotify");
  assert.equal(prettySourceApp("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"), "Media Player");
  assert.equal(prettySourceApp("Contoso.CoolPlayer_abcdefghij1234!App"), "CoolPlayer");
  assert.equal(prettySourceApp("C:\\Program Files\\Foo\\foobar2000.exe"), "foobar2000");
  assert.equal(prettySourceApp("Mock Feed"), "Mock Feed");
  assert.equal(prettySourceApp(null), null);
});

test("statusParts: source app, track, lyrics, backend state", () => {
  const status = { type: "status", source_app: "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App", track_title: "Paper Moons",
    track_artist: "The Made Up Band", lyrics_status: "synced", audio: "on", version: "0.1.0", connected: true };
  assert.deepEqual(statusParts({ status, connected: true }), {
    backend: "connected", connected: true, source: "Apple Music", track: "Paper Moons — The Made Up Band", lyrics: "synced lyrics",
  });
  const idle = statusParts({ status: { ...status, source_app: null, track_title: null, track_artist: null, lyrics_status: "not_found" }, connected: false });
  assert.equal(idle.backend, "reconnecting…");
  assert.equal(idle.track, "Nothing playing");
  assert.equal(idle.source, "no player");
  assert.equal(idle.lyrics, "–");
  // Before the first status message, fall back to the track message.
  assert.equal(statusParts({ track: { title: "T", artist: "A", source_app: "Spotify" }, connected: true }).track, "T — A");
});

test("accentColor: the track colour when it is a plain hex colour", () => {
  assert.equal(accentColor({ color: "#e0457b" }), "#e0457b");
  assert.equal(accentColor({ color: "red; background:url(x)" }), "#8a8aff");
  assert.equal(accentColor(null), "#8a8aff");
});

test("look options: defaults are neutral; text scale 0.75..1.5, accent 'album' or lower-case #rrggbb, place card a bool", () => {
  assert.equal(DEFAULTS.lyrics_text_scale, 1);
  assert.equal(DEFAULTS.accent_color, "album");
  assert.equal(DEFAULTS.bubbles_place_card, true);
  for (const v of [0.75, 1, 1.05, 1.5]) assert.deepEqual(sanitizePatch({ lyrics_text_scale: v }).settings, { lyrics_text_scale: v });
  for (const v of [0.7, 1.55, 0, "1", null, NaN, true]) assert.equal(sanitizePatch({ lyrics_text_scale: v }).settings, null, String(v));
  for (const v of ["album", "#000000", "#ff8800"]) assert.deepEqual(sanitizePatch({ accent_color: v }).settings, { accent_color: v });
  for (const v of ["Album", "#FF8800", "#fff", "ff8800", "#ff88000", "#gg0000", "red", "", null, 5]) {
    assert.equal(sanitizePatch({ accent_color: v }).settings, null, String(v));
  }
  assert.deepEqual(sanitizePatch({ bubbles_place_card: false }).settings, { bubbles_place_card: false });
  assert.deepEqual(sanitizePatch({ bubbles_place_card: "no" }), { settings: null, rejected: ["bubbles_place_card"] });
  assert.equal(DEFAULTS.bubbles_map_moments, true);
  assert.deepEqual(sanitizePatch({ bubbles_map_moments: false }).settings, { bubbles_map_moments: false });
  assert.deepEqual(sanitizePatch({ bubbles_map_moments: 0 }), { settings: null, rejected: ["bubbles_map_moments"] });
  // echoed back by the backend -> confirmed
  const p = new PendingEdits({ timeoutMs: 3000 });
  p.add({ lyrics_text_scale: 1.2, accent_color: "#ff8800" }, 0);
  assert.deepEqual(p.reconcile(flattenState(settingsMsg({ lyrics_text_scale: 1.2, accent_color: "#ff8800" }), null), 100),
    { confirmed: ["lyrics_text_scale", "accent_color"], failed: [] });
});

test("glow presets: all inside the allowed ranges, normal is the default, current preset found or null", () => {
  assert.deepEqual(Object.keys(GLOW_PRESETS), ["calm", "normal", "lively"]);
  for (const p of Object.values(GLOW_PRESETS)) assert.equal(sanitizePatch({ ...p }).rejected.length, 0);
  assert.deepEqual({ ...GLOW_PRESETS.normal }, {
    glow_brightness: DEFAULTS.glow_brightness, glow_beat_sensitivity: DEFAULTS.glow_beat_sensitivity, glow_border_px: DEFAULTS.glow_border_px,
  });
  assert.equal(glowPresetOf(DEFAULTS), "normal");
  assert.equal(glowPresetOf({ ...DEFAULTS, ...GLOW_PRESETS.calm }), "calm");
  assert.equal(glowPresetOf({ ...DEFAULTS, ...GLOW_PRESETS.lively }), "lively");
  assert.equal(glowPresetOf({ ...DEFAULTS, glow_brightness: 0.8 }), null);
  assert.equal(glowPresetOf({}), null);
  assert.deepEqual(sanitizePatch({ ...GLOW_PRESETS.calm }).settings, { ...GLOW_PRESETS.calm });
});

// -- each view's own options: the shared list (web/shared/data/viewoptions.json) -------------
import fs from "node:fs";
import {
  viewGroupsFrom, followsLabel, groupSummary, screensShowing, BACKGROUND_VIEWS, onScreensLabel, OPTION_ROWS,
  VIEW_INFO, FAMILIES, viewInfo, previewUrl, previewSettings, monitorRow, displayName, STILL_AT_MS,
} from "../settings/renderer/model.mjs";

const SHARED = JSON.parse(fs.readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
const VIEW_GROUPS = viewGroupsFrom(SHARED);

test("the views' look options: the copy matches the shared list", () => {
  assert.deepEqual(VIEW_OPTION_SPECS, SHARED.options,
    "electron/settings/renderer/viewoptions.mjs is out of date: run node electron/settings/renderer/viewoptions.mjs --write");
});

test("the views' look options: defaults, rows and rules for every key", () => {
  assert.equal(Object.keys(VIEW_OPTION_SPECS).length, 117);
  for (const [key, spec] of Object.entries(VIEW_OPTION_SPECS)) {
    assert.equal(DEFAULTS[key], spec.default, key);
    assert.ok(SETTING_KEYS.includes(key), key);
    const row = OPTION_ROWS[key];
    assert.equal(row.label, spec.label, key);
    assert.equal(row.type, spec.kind === "toggle" ? "switch" : spec.kind, key);
    if (spec.kind === "toggle") {
      for (const v of [true, false]) assert.deepEqual(sanitizePatch({ [key]: v }).settings, { [key]: v }, key);
      for (const bad of ["true", 1, null]) assert.deepEqual(sanitizePatch({ [key]: bad }).rejected, [key], key);
    } else {
      assert.deepEqual(row.options, spec.values, key);
      for (const [v] of spec.values) assert.deepEqual(sanitizePatch({ [key]: v }).settings, { [key]: v }, key);
      for (const bad of ["nope", "", 3, true, null]) assert.deepEqual(sanitizePatch({ [key]: bad }).rejected, [key], `${key}=${bad}`);
    }
  }
  // a colour: its named values or a lowercase #rrggbb, like the accent colour
  assert.deepEqual(sanitizePatch({ lens_highlight: "#22d3ee" }).settings, { lens_highlight: "#22d3ee" });
  assert.deepEqual(sanitizePatch({ lens_highlight: "#22D3EE" }).rejected, ["lens_highlight"]);
  assert.deepEqual(sanitizePatch({ album_glow: "#22d3ee" }).rejected, ["album_glow"], "only colour options take a colour");
  // previews carry them, so the settings page's previews show the chosen look
  assert.equal(previewSettings({ ...DEFAULTS, album_layout: "card" }).album_layout, "card");
});

test("rowControl: switches, colours, chips that fit, a menu for the rest", async () => {
  const { rowControl, CHIPS_MAX } = await import("../settings/renderer/model.mjs");
  assert.equal(rowControl(OPTION_ROWS.neon_wash), "switch");
  assert.equal(rowControl(OPTION_ROWS.lens_highlight), "color");
  assert.equal(rowControl(OPTION_ROWS.kinetic_glow), "chips");
  assert.equal(rowControl(OPTION_ROWS.cascade_card_position), "chips", "four short choices fit");
  assert.equal(rowControl(OPTION_ROWS.album_colors), "select", "six choices");
  assert.equal(rowControl(OPTION_ROWS.bubbles_clock_font), "select", "fonts");
  assert.equal(rowControl({ type: "choice", options: [["a", "x".repeat(20)], ["b", "y".repeat(20)]] }), "select", "long labels");
  assert.equal(rowControl(null), "select");
  // nothing drawn as chips is wider than the window allows
  for (const row of Object.values(OPTION_ROWS)) {
    if (rowControl(row) !== "chips") continue;
    assert.ok(row.options.length <= CHIPS_MAX);
  }
});

test("rowSections: ungrouped rows first, then one section per group", async () => {
  const { rowSections } = await import("../settings/renderer/model.mjs");
  const rows = (view) => VIEW_GROUPS.find((g) => g.view === view).rows;
  // as the quick panel: the background and the pinned options first, then the groups behind its More options
  assert.deepEqual(rowSections(rows("album_art")).map((s) => [s.title, s.rows.length]), [["", 4], ["Layout", 3], ["Song details", 3], ["Lyric lines", 1], ["Motion artwork", 2]]);
  assert.deepEqual(rowSections(rows("aura")).map((s) => [s.title, s.rows.length]), [["", 3], ["Colors", 1], ["Song card", 1]]);
  assert.deepEqual(rowSections(rows("lens")).map((s) => [s.title, s.rows.length]), [["", 4], ["Song card", 1]]);
  assert.deepEqual(rowSections(rows("glass")).map((s) => [s.title, s.rows.length]), [["", 4], ["Lyric card", 2], ["Song card", 1]]);
  assert.deepEqual(rowSections(rows("bubbles")).map((s) => [s.title, s.rows.length]),
    [["", 5], ["Header and song card", 4], ["Place card", 2], ["Chat details", 4]]);
  assert.deepEqual(rows("bubbles").filter((r) => r.pin).map((r) => r.key), ["bubbles_header", "bubbles_theme", "bubbles_bounce", "lyrics_full_line"]);
  assert.deepEqual(rowSections([{ key: "a", group: "G" }, { key: "b" }, { key: "c", group: "G" }]).map((s) => [s.title, s.rows.map((r) => r.key)]),
    [["", ["b"]], ["G", ["a", "c"]]]);
  assert.deepEqual(rowSections(null), []);
});

test("onScreensLabel: one, two, three screens; none", () => {
  assert.equal(onScreensLabel([2]), "On screen 2");
  assert.equal(onScreensLabel([1, 3]), "On screen 1 and 3");
  assert.equal(onScreensLabel([1, 2, 3]), "On screen 1, 2 and 3");
  assert.equal(onScreensLabel([]), "");
  assert.equal(onScreensLabel(null), "");
});

test("each view's options: one group per view, each with its own options and nothing else (from the shared list)", () => {
  assert.deepEqual(VIEW_GROUPS.map((g) => g.view), VIEW_INFO.map((v) => v.value));
  assert.deepEqual(VIEW_GROUPS.map((g) => g.view).sort(), VIEW_CHOICES.map((c) => c.value).sort(), "every view in the picker");
  // "Show full line" is one setting that several looks share, so it is checked on its own
  const withFullLine = VIEW_GROUPS.filter((g) => g.rows.some((r) => r.key === "lyrics_full_line"));
  assert.deepEqual(withFullLine.map((g) => g.folder).sort(), [...FULL_LINE_VIEWS].sort());
  assert.equal(DEFAULTS.lyrics_full_line, false);
  const keys = VIEW_GROUPS.flatMap((g) => g.rows.map((r) => r.key)).filter((k) => k !== "lyrics_full_line");
  assert.equal(new Set(keys).size, keys.length, "no option twice");
  // a retired option (no view reads it) stays on the wire but has no row
  const live = Object.keys(VIEW_OPTION_SPECS).filter((k) => !VIEW_OPTION_SPECS[k].retired);
  const oldKaraoke = Object.keys(VIEW_OPTION_SPECS).filter((key) => key.endsWith("_karaoke"));
  assert.deepEqual(Object.keys(VIEW_OPTION_SPECS).filter((k) => VIEW_OPTION_SPECS[k].retired).sort(), ["album_progress", "album_controls", "album_lyrics_size", "bubbles_shape", "bubbles_tail", "bubbles_column", "bubbles_history", "bubbles_ripples", "bubbles_typing", "cascade_size", "cascade_spacing", "constellation_label_size", "constellation_link_brightness", "constellation_drift", "neon_card_frame", "neon_wash", "ribbon_trail", "ribbon_idle", ...oldKaraoke].sort());
  const want = [...BACKGROUND_VIEWS.map((v) => `${v}_background`), "bubbles_background", "bubbles_header",
    "bubbles_clock_font", "bubbles_song_font", "bubbles_place_card", "bubbles_map_moments", "motion_artwork", "motion_backgrounds",
    ...live];
  assert.deepEqual([...keys].sort(), want.sort());
  const of = (view) => VIEW_GROUPS.find((g) => g.view === view).rows.map((r) => r.key);
  assert.deepEqual(of("album_art").slice(0, 4), ["album_background", "album_layout", "album_colors", "album_glow"]);
  assert.deepEqual(of("bubbles").slice(0, 6), ["bubbles_background", "bubbles_header", "bubbles_theme", "bubbles_bounce", "lyrics_full_line", "bubbles_clock_font"]);
  for (const g of VIEW_GROUPS) {
    const prefix = g.view === "album_art" ? "album" : g.view;
    const own = live.filter((k) => k.startsWith(`${prefix}_`));
    assert.deepEqual(g.rows.filter((r) => own.includes(r.key)).map((r) => r.key).sort(), own.sort(), `${g.label}: every look option`);
    for (const r of g.rows) if (own.includes(r.key)) assert.ok(r.group || r.pin, `${r.key}: pinned up front or under a heading`);
    const main = { eclipse: 1, notifications: 2, vinyl: 0 }[g.view] ?? 3; // Vinyl has none, Eclipse one; Notifications its background and the top
    assert.equal(g.rows.filter((r) => r.pin && r.key !== "lyrics_full_line").length, main, `${g.label}: main options up front`);
  }
  const mm = VIEW_GROUPS.find((g) => g.view === "bubbles").rows.find((r) => r.key === "bubbles_map_moments");
  assert.equal(mm.needs, "bubbles_place_card", "journey and mood maps depend on the place card");
  assert.equal(mm.label, "Journey and mood maps");
  for (const g of VIEW_GROUPS) {
    if (!["aura", "eclipse", "vinyl"].includes(g.view)) assert.equal(g.rows[0].label, "Background", `${g.label}: background first`);
  }
  assert.deepEqual(of("map"), ["map_background", "map_fills_display", "map_tilted"]);
  assert.deepEqual(VIEW_GROUPS.find((g) => g.view === "map").follows, []);
  assert.deepEqual(of("eclipse"), ["eclipse_flow", "lyrics_full_line"], "its one look option and the shared switch");
  assert.deepEqual(VIEW_GROUPS.find((g) => g.view === "eclipse").follows, ["lyrics_font", "accent_color"]);
  assert.deepEqual(VIEW_GROUPS.find((g) => g.view === "album_art").follows, []);
  assert.deepEqual(VIEW_GROUPS.find((g) => g.view === "neon").follows, ["lyrics_font", "lyrics_align", "accent_color"]);
  for (const g of VIEW_GROUPS) assert.equal(g.textScale, true, `${g.label}: a lyric size of its own`);
});

test("viewGroupsFrom: a broken or hostile list shows less, never something wrong", () => {
  assert.deepEqual(viewGroupsFrom(null), []);
  assert.deepEqual(viewGroupsFrom({ views: [] }), []);
  const g = viewGroupsFrom({ views: {
    kinetic: { own: [{ key: "background", help: 7 }, { key: "glow_enabled" }, { key: "__proto__" }, null, { key: "background" }], lyrics: ["lyrics_font", "glow_style"] },
    nope: { own: [{ key: "background" }] },
    bubbles: { own: [{ key: "bubbles_map_moments", needs: "bubbles_header", label: "x".repeat(200) }] },
  } });
  assert.deepEqual(g.map((x) => x.view), ["kinetic", "bubbles"]);
  assert.deepEqual(g[0].rows.map((r) => [r.key, r.help]), [["kinetic_background", ""]]);
  assert.deepEqual(g[0].follows, ["lyrics_font"]);
  assert.equal(g[1].rows[0].needs, undefined, "needs only a switch");
  assert.equal(g[1].rows[0].label, "Journey and mood maps", "an over-long label falls back to the built-in one");
});

test("followsLabel", () => {
  assert.equal(followsLabel(["lyrics_text_scale", "lyrics_font", "accent_color"]), "Also follows Appearance: font and accent color",
    "the lyric size is the view's own, not on Appearance");
  assert.equal(followsLabel(["lyrics_font"]), "Also follows Appearance: font");
  assert.equal(followsLabel([]), "Doesn't use the lyric options on Appearance");
});

test("every row sends values the backend accepts (same keys and values as before)", () => {
  for (const g of VIEW_GROUPS) {
    for (const r of g.rows) {
      assert.ok(SETTING_KEYS.includes(r.key), r.key);
      assert.ok(r.label && !/\.$/.test(r.help || ""), `${r.key}: a label, help without a full stop`);
      const values = r.type === "switch" ? [true, false] : r.options.map(([v]) => v);
      for (const v of values) assert.deepEqual(sanitizePatch({ [r.key]: v }).settings, { [r.key]: v }, `${r.key}=${v}`);
    }
  }
  for (const key of Object.keys(OPTION_ROWS)) assert.ok(SETTING_KEYS.includes(key), key);
});

test("groupSummary: the current background, Bubbles header and switches that are on", () => {
  const bubbles = VIEW_GROUPS.find((g) => g.view === "bubbles");
  assert.equal(groupSummary(bubbles, DEFAULTS), "Album art background · Song header");
  assert.equal(groupSummary(bubbles, { ...DEFAULTS, bubbles_header: "none" }), "Album art background · No header");
  const album = VIEW_GROUPS.find((g) => g.view === "album_art");
  assert.equal(groupSummary(album, DEFAULTS), "Album colors background", "the grouped switches are not the main choices");
  assert.equal(groupSummary(album, null), "");
});

test("the views as the page shows them: every real view once, in a family, with a one-line description", () => {
  assert.deepEqual(VIEW_INFO.map((v) => v.value).sort(), VIEW_CHOICES.map((c) => c.value).sort());
  for (const v of VIEW_INFO) {
    assert.ok(FAMILIES.some((f) => f.id === v.family), v.value);
    assert.ok(v.description.length > 20 && v.description.length < 120, v.value);
    assert.ok(fs.existsSync(new URL(`../../web/views/${v.folder}/index.html`, import.meta.url)), v.folder);
    assert.ok(!/3D wall|wall that drifts/i.test(v.description), "no copy from another app");
  }
  assert.equal(viewInfo("album_art").folder, "album");
  assert.equal(viewInfo("off"), null);
});

test("previewUrl: the view's page with the demo song, on this computer only", () => {
  assert.equal(previewUrl("http://127.0.0.1:8945", "kinetic"), "http://127.0.0.1:8945/views/kinetic/?demo=1&fps=60");
  assert.equal(previewUrl("http://127.0.0.1:8945", "album_art", { fps: 24 }), "http://127.0.0.1:8945/views/album/?demo=1&fps=24&lyrics=1");
  assert.equal(previewUrl("http://127.0.0.1:8945", "neon", { clear: true }), "http://127.0.0.1:8945/views/neon/?demo=1&fps=60&clear=1");
  const still = new URL(previewUrl("http://127.0.0.1:8945", "lens", { still: true }));
  assert.equal(still.searchParams.get("still"), "1");
  assert.equal(still.searchParams.get("pause"), String(STILL_AT_MS));
  assert.equal(still.searchParams.get("fps"), "4");
  for (const bad of ["https://127.0.0.1:8945", "http://example.com", "file:///C:/", null, "nope"]) assert.equal(previewUrl(bad, "kinetic"), null, String(bad));
  assert.equal(previewUrl("http://127.0.0.1:8945", "off"), null);
  assert.equal(previewUrl("http://127.0.0.1:8945", "../../x"), null);
});

test("previewSettings: the look settings only (no monitors, offset or glow)", () => {
  const p = previewSettings({ ...DEFAULTS, "monitors.A.view": "neon", lyrics_offset_ms: 500, lyrics_font: "serif" });
  assert.equal(p.lyrics_font, "serif");
  assert.equal(p.bubbles_map_moments, true);
  for (const k of Object.keys(p)) assert.ok(!k.startsWith("glow_") && !k.includes(".") && k !== "lyrics_offset_ms" && k !== "all_monitors_enabled", k);
});

test("monitorRow: real shapes side by side at one scale, left to right, inside the width", () => {
  const mons = [
    { id: "B", x: 2560, y: 0, width: 1080, height: 1920 },
    { id: "A", x: 0, y: 0, width: 2560, height: 1440 },
    { id: "C", x: -3440, y: 0, width: 3440, height: 1440 },
  ];
  const r = monitorRow(mons, 900, 160, { gap: 24 });
  assert.deepEqual(r.map((x) => x.id), ["C", "A", "B"]);
  const b = r.find((x) => x.id === "B");
  assert.equal(b.height, 160, "the tallest fills the height");
  assert.ok(Math.abs(b.width / b.height - 1080 / 1920) < 0.02, "portrait keeps its shape");
  const a = r.find((x) => x.id === "A");
  assert.ok(Math.abs(a.width / a.height - 16 / 9) < 0.02);
  assert.ok(r.reduce((s, x) => s + x.width, 0) + 48 <= 900);
  const narrow = monitorRow(mons, 300, 160, { gap: 24 });
  assert.ok(narrow.reduce((s, x) => s + x.width, 0) + 48 <= 300, "never wider than the room");
  assert.deepEqual(monitorRow([], 900, 160), []);
  assert.deepEqual(monitorRow([{ id: "x", width: 0, height: 10 }], 900, 160), []);
  assert.equal(displayName(0), "Display 1");
});

test("screensShowing: the screen numbers showing a look, by diagram order; none when all are off", () => {
  const mons = [{ id: "B", x: 2560, y: 0 }, { id: "A", x: 0, y: 0 }, { id: "C", x: 5120, y: 0 }];
  const eff = {
    all_monitors_enabled: true,
    "monitors.A.view": "bubbles", "monitors.A.enabled": true,
    "monitors.B.view": "bubbles", "monitors.B.enabled": false,
    "monitors.C.view": "bubbles", "monitors.C.enabled": true,
  };
  assert.deepEqual(screensShowing("bubbles", mons, eff), [1, 3]);
  assert.deepEqual(screensShowing("neon", mons, eff), []);
  assert.deepEqual(screensShowing("bubbles", mons, { ...eff, all_monitors_enabled: false }), []);
  assert.deepEqual(screensShowing("bubbles", null, eff), []);
});

test("settings page: Screens, Appearance, Glow, Lights, General; the lyric options for all screens are on Appearance", () => {
  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  const pages = [...html.matchAll(/<section class="page[^"]*" data-page="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(pages, ["screens", "appearance", "glow", "lights", "general"]);
  const tabs = [...html.matchAll(/role="tab" id="tab-(\w+)" data-page="(\w+)" aria-controls="page-(\w+)"/g)];
  assert.deepEqual(tabs.map((m) => m[2]), pages, "the tab bar lists the pages in order");
  for (const m of tabs) assert.ok(m[1] === m[2] && m[2] === m[3]);
  const page = (name) => html.slice(html.indexOf(`data-page="${name}" aria-labelledby`), html.indexOf("</section>", html.indexOf(`data-page="${name}" aria-labelledby`)));
  for (const id of ["lyrics-font-select", "lyrics-align", "accent-mode", "accent-color", "offset", "offset-reset", "pv-appearance"]) assert.ok(page("appearance").includes(`id="${id}"`), id);
  for (const id of ["hero-screen", "rail", "hero-note", "view-panel", "vp-rows"]) assert.ok(page("screens").includes(`id="${id}"`), id);
  // which look goes on which screen is chosen on the home window, not here
  for (const id of ["all-monitors", "mons", "hero-use", "vp-use"]) assert.ok(!html.includes(`id="${id}"`), id);
  for (const id of ["glow-on", "glow-style", "glow-preset", "glow-border", "glow-brightness", "glow-beat", "pv-glow"]) assert.ok(page("glow").includes(`id="${id}"`), id);
  for (const id of ["lights-search", "lights-bridges", "lights-manual-form", "lights-cancel", "lights-forget", "lights-targets", "lights-enabled", "lights-source", "lights-color", "lights-brightness", "lights-beat", "lights-speed", "lights-dim"]) assert.ok(page("lights").includes(`id="${id}"`), id);
  for (const id of ["reduced-motion", "startup", "start-full-screen", "close-quits", "keep-home-open", "update-check", "auto-update"]) assert.ok(page("general").includes(`id="${id}"`), id);
  // each view's options are built from the shared list, never written out a second time
  for (const key of ["kinetic_background", "bubbles_header", "motion_artwork", "motion-artwork", "bubbles-place-card"]) assert.ok(!html.includes(`id="${key}"`), key);
  assert.ok(!html.includes("look.css"), "its own stylesheet (the home window's restyle is separate)");
});

test("the Appearance page has the player bar's options, wired to the model's values", async () => {
  const { CONTROLBAR_HIDES, CONTROLBAR_POSITIONS, CONTROLBAR_SIZES } = await import("../settings/renderer/model.mjs");
  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  const start = html.indexOf('data-page="appearance" aria-labelledby');
  const appearance = html.slice(start, html.indexOf("</section>", start));
  for (const [name, values] of [["hide", CONTROLBAR_HIDES], ["position", CONTROLBAR_POSITIONS], ["size", CONTROLBAR_SIZES]]) {
    assert.ok(appearance.includes(`id="controlbar-${name}"`), `controlbar-${name}`);
    const radios = [...appearance.matchAll(new RegExp(`name="controlbar-${name}" value="([a-z]+)"`, "g"))].map((m) => m[1]);
    assert.deepEqual(radios, values, `${name}: one choice per allowed value, in order`);
  }
  assert.ok(js.includes('send({ [`controlbar_${name}`]: e.target.value })'), "a click sends the setting");
  assert.ok(js.includes("eff[`controlbar_${name}`]"), "the page shows the effective value");
});

test("Alignment row: greyed when the screens show only views that ignore it (Album too)", async () => {
  const { alignRow, ALIGN_FIXED_VIEWS, ALIGN_NOTE, VIEW_INFO } = await import("../settings/renderer/model.mjs");
  const list = JSON.parse(fs.readFileSync(new URL("../../web/shared/data/viewoptions.json", import.meta.url), "utf8"));
  // the views whose lyric options (web/shared/data/viewoptions.json) leave out lyrics_align
  const ignoring = VIEW_INFO.filter((v) => list.views[v.folder] && !list.views[v.folder].lyrics.includes("lyrics_align")).map((v) => v.value);
  assert.deepEqual([...ALIGN_FIXED_VIEWS].sort(), ignoring.sort());
  const flat = (views) => ({ all_monitors_enabled: true,
    ...Object.fromEntries(views.flatMap(([id, v]) => [[`monitors.${id}.view`, v], [`monitors.${id}.enabled`, true]])) });
  assert.equal(alignRow(flat([["a", "album_art"]])).disabled, true, "Album only");
  assert.equal(alignRow(flat([["a", "album_art"], ["b", "lens"]])).disabled, true);
  assert.equal(alignRow(flat([["a", "album_art"], ["b", "aura"]])).disabled, false);
  assert.match(ALIGN_NOTE, /Album/);
});

test("lyric size per view: the rule, the flat state, the preview and the fallback", async () => {
  const { viewTextScale, textScaleKey, flattenPatch, TEXT_SCALE_VIEWS_KEY } = await import("../settings/renderer/model.mjs");
  assert.equal(TEXT_SCALE_VIEWS_KEY, "lyrics_text_scale_views");
  assert.deepEqual(sanitizePatch({ lyrics_text_scale_views: { bubbles: 1.15 } }).settings, { lyrics_text_scale_views: { bubbles: 1.15 } });
  assert.deepEqual(sanitizePatch({ lyrics_text_scale_views: { album: 0.75, glass: 1.5, neon: null } }).settings,
    { lyrics_text_scale_views: { album: 0.75, glass: 1.5, neon: null } });
  for (const bad of [{}, [], null, 1.2, { bubbles: 1.6 }, { bubbles: "1" }, { album_art: 1 }, { floating: 1 }, { bubbles: 1, nope: 1 }]) {
    assert.deepEqual(sanitizePatch({ lyrics_text_scale_views: bad }).rejected, ["lyrics_text_scale_views"], JSON.stringify(bad));
  }
  // flat like the monitors: one key per view
  const flat = flattenState({ lyrics_text_scale: 1.2, lyrics_text_scale_views: { bubbles: 1.15, neon: 9, nope: 1 } }, null);
  assert.deepEqual(flat, { lyrics_text_scale: 1.2, [textScaleKey("bubbles")]: 1.15 });
  assert.deepEqual(flattenPatch({ lyrics_text_scale_views: { album: 0.9 } }), { "lyrics_text_scale_views.album": 0.9 });
  assert.equal(viewTextScale(flat, "bubbles"), 1.15);
  assert.equal(viewTextScale(flat, "ribbon"), 1.2, "no size of its own: the size for every view");
  assert.equal(viewTextScale({}, "ribbon"), 1);
  // a pending edit shows at once and is confirmed by the echo
  const p = new PendingEdits({ timeoutMs: 3000 });
  p.add({ lyrics_text_scale_views: { ribbon: 0.8 } }, 0);
  assert.equal(viewTextScale(p.effective(flat), "ribbon"), 0.8);
  assert.deepEqual(p.reconcile(flattenState({ lyrics_text_scale_views: { ribbon: 0.8 } }, null), 10), { confirmed: ["lyrics_text_scale_views.ribbon"], failed: [] });
  // the preview gets the sizes back as the views read them
  assert.deepEqual(previewSettings({ ...flat, "monitors.a.view": "neon" }).lyrics_text_scale_views, { bubbles: 1.15 });
  // the page: no global Text size on Appearance any more, a Lyric size in each view's panel
  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  assert.ok(!html.includes('id="text-scale"'));
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /buildSizeRow/);
  assert.ok(!/send\(\{ lyrics_text_scale: /.test(js), "the page no longer sets the size for every view");
});

test("lyric size Reset: the view's own size goes (null), confirmed when the backend leaves it out", async () => {
  const { viewTextScale, flattenPatch } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(sanitizePatch({ lyrics_text_scale_views: { neon: null } }).settings, { lyrics_text_scale_views: { neon: null } });
  assert.deepEqual(flattenPatch({ lyrics_text_scale_views: { neon: null } }), { "lyrics_text_scale_views.neon": null });
  const p = new PendingEdits({ timeoutMs: 3000 });
  p.add({ lyrics_text_scale_views: { neon: null } }, 0);
  const before = flattenState({ lyrics_text_scale: 1.2, lyrics_text_scale_views: { neon: 0.8 } }, null);
  assert.equal(viewTextScale(p.effective(before), "neon"), 1.2, "shows the size for every view at once");
  assert.deepEqual(p.reconcile(before, 10), { confirmed: [], failed: [] }, "not yet: the old size is still there");
  const after = flattenState({ lyrics_text_scale: 1.2, lyrics_text_scale_views: {} }, null);
  assert.deepEqual(p.reconcile(after, 20), { confirmed: ["lyrics_text_scale_views.neon"], failed: [] });
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /\[TEXT_SCALE_VIEWS_KEY\]: \{ \[group\.folder\]: null \}/, "Reset sends null, not 100%");
});

test("render quality: the values, the default, the rules, and the General page's choice", async () => {
  const { RENDER_QUALITIES } = await import("../settings/renderer/model.mjs");
  const shared = await import("../../web/shared/quality.js");
  assert.deepEqual(RENDER_QUALITIES, ["auto", "full", "balanced"]);
  assert.deepEqual(RENDER_QUALITIES, shared.RENDER_QUALITIES, "same values as the views' helper");
  assert.equal(DEFAULTS.render_quality, "auto");
  for (const v of RENDER_QUALITIES) assert.deepEqual(sanitizePatch({ render_quality: v }).settings, { render_quality: v });
  for (const bad of ["Auto", "low", "", null, 1, true, ["full"]]) assert.deepEqual(sanitizePatch({ render_quality: bad }).rejected, ["render_quality"]);
  assert.deepEqual(flattenState({ render_quality: "balanced" }, null), { render_quality: "balanced" });

  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  const start = html.indexOf('data-page="general" aria-labelledby');
  const general = html.slice(start, html.indexOf("</section>", start));
  assert.ok(general.includes('id="render-quality"'));
  assert.ok(general.includes(">Quality<"), "shown as Quality");
  const radios = [...general.matchAll(/name="render-quality" value="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(radios, RENDER_QUALITIES, "one choice per allowed value, in order");
  assert.ok(js.includes("send({ render_quality: e.target.value })"), "a click sends the setting");
  assert.ok(js.includes("r.value === eff.render_quality"), "the page shows the effective value");
  assert.ok(
    general.includes("Auto picks it on battery or when the computer is hot"),
    "Auto is described as following the power and the heat, not the screen",
  );
});

// -- Lyrics timing (AG40): the slider fits a stored value, and the value is read in seconds -----

test("Lyrics timing: a stored value outside the slider's range widens the range, so no move writes a clamped value", async () => {
  const { offsetSliderRange, OFFSET_SLIDER, OFFSET_LIMIT_MS, OFFSET_SLIDER_STEP_ATTR } = await import("../settings/renderer/model.mjs");
  assert.deepEqual(OFFSET_SLIDER, { min: -2000, max: 2000, step: 50 }, "±2 s unless a stored value needs more");
  // The slider's own step is "any": a stored value between the 50 ms steps keeps its thumb and
  // its reading (4.02 s), instead of snapping to 4.00 under text that says otherwise.
  assert.equal(OFFSET_SLIDER_STEP_ATTR, "any");
  for (const ms of [0, 50, 250, -1500, 2000, -2000]) {
    assert.deepEqual(offsetSliderRange(ms), { ...OFFSET_SLIDER, step: "any" }, `a value inside the range leaves it alone: ${ms}`);
  }
  // The backend keeps ±10 s: a value it saved opens the slider up to that whole range, so the
  // thumb sits at the value the text shows and there is room to nudge it either way.
  const roomy = { min: -OFFSET_LIMIT_MS, max: OFFSET_LIMIT_MS, step: "any" };
  assert.deepEqual(offsetSliderRange(5000), roomy);
  assert.deepEqual(offsetSliderRange(-7500), roomy);
  assert.deepEqual(offsetSliderRange(OFFSET_LIMIT_MS), roomy);
  assert.deepEqual(offsetSliderRange(-2001), roomy, "just past the default opens it");
  for (const ms of [-10000, -3700, -2001, 0, 2001, 4095, 10000]) {
    const r = offsetSliderRange(ms);
    assert.ok(r.min <= ms && ms <= r.max, `${ms} fits in ${r.min}..${r.max}`);
    assert.equal(r.step, OFFSET_SLIDER_STEP_ATTR, "the value is kept whole, not on a 50 ms step");
  }
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /offsetSliderRange\(ms\)/, "the page sets the slider's range from the stored value, in whole ms");
});

// AG40: 4020 ms read "+4.02 s" with a thumb at 4.00, and one Left press wrote 3.95. The keys
// now move from the value on show, in 50 ms steps.
test("Lyrics timing: the keys move from the exact stored value in 50 ms steps", async () => {
  const { offsetStep, offsetSliderRange, OFFSET_SLIDER } = await import("../settings/renderer/model.mjs");
  // 4020 ms: the slider holds it whole (4000..10000 range, no step), so the thumb is at 4.02.
  assert.equal(offsetSliderRange(4020).step, "any");
  const roomy = { min: -10000, max: 10000, step: 50 };
  assert.equal(offsetStep(4020, -50, roomy), 4000, "the first Left lands on the step below the stored value");
  assert.equal(offsetStep(4020, 50, roomy), 4050, "the first Right lands on the step above it");
  assert.equal(offsetStep(4000, -50, roomy), 3950, "a value already on a step moves one step");
  assert.equal(offsetStep(3950, 50, roomy), 4000);
  assert.equal(offsetStep(-4020, -50, roomy), -4050, "the same below zero");
  assert.equal(offsetStep(-4020, 50, roomy), -4000);
  assert.equal(offsetStep(-4000, 50, roomy), -3950);
  // The ends of the range leave nothing to move to.
  assert.equal(offsetStep(2000, 50, OFFSET_SLIDER), null, "no move past +2 s");
  assert.equal(offsetStep(-2000, -50, OFFSET_SLIDER), null, "no move past −2 s");
  assert.equal(offsetStep(2000, -50, OFFSET_SLIDER), 1950, "and back in again");
  assert.equal(offsetStep(1990, 50, OFFSET_SLIDER), 2000, "a near miss lands on the range's end");
  assert.equal(offsetStep(undefined, -50, OFFSET_SLIDER), -50, "no value reads as 0");
  assert.equal(offsetStep(4000, 0, OFFSET_SLIDER), null, "no direction, no move");

  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  assert.match(html, /<input type="range" id="offset" min="-2000" max="2000" step="any"/,
    "the timing slider keeps a value between the steps exact");
  assert.doesNotMatch(html, /id="offset"[^>]*step="50"/, "no 50 ms step to snap 4.02 to 4.00");
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /offset\.addEventListener\("keydown"/, "the page moves the slider with the keys itself");
  assert.match(js, /offsetStep\(Number\(offset\.value\), step, range\)/, "each press steps from the value on show");
  assert.match(js, /sendThrottled\("offset", \{ lyrics_offset_ms: next \}, true\)/, "and saves the value it moved to");
});

test("Lyrics timing is shown in seconds", async () => {
  const { formatOffset } = await import("../settings/renderer/model.mjs");
  assert.equal(formatOffset(0), "0.00 s");
  assert.equal(formatOffset(0.4), "0.00 s");
  assert.equal(formatOffset(-0.4), "0.00 s");
  assert.equal(formatOffset(1), "+0.001 s", "small non-zero values never show as signed zero");
  assert.equal(formatOffset(-1), "−0.001 s");
  assert.equal(formatOffset(4), "+0.004 s");
  assert.equal(formatOffset(-4), "−0.004 s");
  assert.equal(formatOffset(9), "+0.009 s");
  assert.equal(formatOffset(-9), "−0.009 s");
  assert.equal(formatOffset(10), "+0.01 s");
  assert.equal(formatOffset(-10), "−0.01 s");
  assert.equal(formatOffset(50), "+0.05 s", "every 50 ms step reads as a different value");
  assert.equal(formatOffset(250), "+0.25 s");
  assert.equal(formatOffset(2000), "+2.00 s");
  assert.equal(formatOffset(2001), "+2.001 s", "a millisecond past 2 s is not 2.00 s again");
  assert.equal(formatOffset(-2001), "−2.001 s");
  assert.equal(formatOffset(2010), "+2.01 s", "a zero in the third decimal keeps the short form");
  assert.equal(formatOffset(4020), "+4.02 s");
  assert.equal(formatOffset(-1500), "−1.50 s");
  assert.equal(formatOffset(10000), "+10.00 s");
  assert.equal(formatOffset(undefined), "0.00 s");
  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  assert.match(html, />Lyrics timing</, "the row is called Lyrics timing");
  assert.doesNotMatch(html, /Lyrics offset/, "not Lyrics offset");
  assert.match(html, /<output id="offset-value" for="offset">0\.00 s</, "the value reads in seconds before the first snapshot");
});

// AG40: the slider's number is milliseconds, and that is what a screen reader read out ("4020")
// while the text beside it said "+4.02 s". The value announced is now the label on screen, kept
// up to date by the same function on every render, and a pointer's fraction is rounded away.
test("Lyrics timing: a screen reader hears the seconds the page shows", async () => {
  const { paintOffsetLabel, offsetMs, formatOffset } = await import("../settings/renderer/model.mjs");
  const input = { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); } };
  const output = { textContent: "" };
  for (const ms of [4020, 2001, 2000, 0, 4, -4, -1500, 50, 10000]) {
    const label = paintOffsetLabel(input, output, ms);
    assert.equal(label, formatOffset(ms), `${ms} ms reads as ${formatOffset(ms)}`);
    assert.equal(input.attrs["aria-valuetext"], label, "and that is what is announced");
    assert.equal(output.textContent, label, "the text beside the slider says the same thing");
  }
  paintOffsetLabel(input, output, 4);
  assert.equal(input.attrs["aria-valuetext"], "+0.004 s", "small non-zero values announce 3 decimals");
  assert.equal(output.textContent, "+0.004 s");
  paintOffsetLabel(input, output, 2001);
  assert.equal(input.attrs["aria-valuetext"], "+2.001 s", "and a millisecond past 2 s is announced too");
  assert.equal(output.textContent, "+2.001 s");
  paintOffsetLabel(input, output, 2000);
  assert.equal(input.attrs["aria-valuetext"], "+2.00 s", "while 2 s itself keeps two decimals");
  paintOffsetLabel(input, output, 10000);
  assert.equal(input.attrs["aria-valuetext"], "+10.00 s", "every change keeps both in step");
  // A pointer between the 50 ms steps lands on a fraction: whole milliseconds are what is shown,
  // saved and announced.
  assert.equal(offsetMs(4017.6), 4018);
  assert.equal(offsetMs(-4017.4), -4017);
  assert.equal(offsetMs("4020"), 4020);
  assert.equal(offsetMs(undefined), 0, "no value reads as no offset");
  assert.equal(offsetMs(""), 0);
  assert.equal(offsetMs(NaN), 0);
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /paintOffsetLabel\(off, \$\("offset-value"\), ms\)/,
    "the page paints both from the one label");
  assert.match(js, /lyrics_offset_ms: offsetMs\(offset\.value\)/,
    "and a drag or a click sends whole milliseconds");
});

// -- Esc, and no screens ------------------------------------------------------------------

test("Esc: the page owns the key, closes an open dropdown first, and asks main to close only when nothing is open", async () => {
  const { escapeHandled, freshEscape, handleEscapeKey } = await import("../settings/renderer/model.mjs");
  assert.equal(escapeHandled({ menuOpen: true }), true, "a dropdown is open: the page closes it");
  assert.equal(escapeHandled({ defaultPrevented: true }), true, "another handler already used the key");
  assert.equal(escapeHandled({ menuOpen: false, defaultPrevented: false }), false, "nothing open: the window closes");
  assert.equal(escapeHandled({}), false);
  assert.equal(escapeHandled(), false);

  // Dropdown open (not yet prevented): handleEscapeKey closes it and does NOT request window close.
  let closedMenu = 0;
  let requestedClose = 0;
  assert.equal(handleEscapeKey(
    { key: "Escape", defaultPrevented: false },
    { isOpen: () => true, close: () => { closedMenu += 1; }, requestClose: () => { requestedClose += 1; } },
  ), false);
  assert.equal(closedMenu, 1);
  assert.equal(requestedClose, 0);

  // Dropdown already closed by select.mjs (defaultPrevented: true): does not close twice or close window.
  assert.equal(handleEscapeKey(
    { key: "Escape", defaultPrevented: true },
    { isOpen: () => false, close: () => { closedMenu += 1; }, requestClose: () => { requestedClose += 1; } },
  ), false);
  assert.equal(closedMenu, 1);
  assert.equal(requestedClose, 0);

  // Nothing open: requests close promptly.
  assert.equal(handleEscapeKey(
    { key: "Escape", defaultPrevented: false },
    { isOpen: () => false, close: () => { closedMenu += 1; }, requestClose: () => { requestedClose += 1; } },
  ), true);
  assert.equal(requestedClose, 1);

  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /handleEscapeKey\(/, "the page delegates Esc to handleEscapeKey");
  assert.match(js, /bridge\.escape\(\)/, "and asks main to close via the bridge with no sequence number");
  assert.doesNotMatch(js, /escapePress|escape_press/, "no sequence-number protocol on the page");

  // The page answers every fresh Esc it saw, so main keeps the window open for it: the dropdown
  // path closes the list in select.mjs (defaultPrevented), not through handleEscapeKey's close.
  assert.equal(freshEscape({ key: "Escape" }), true, "a plain Esc is the one press both sides act on");
  assert.equal(freshEscape({ key: "Escape", repeat: true }), false, "a held-down key is not");
  assert.equal(freshEscape({ key: "Escape", isComposing: true }), false, "an IME's Esc is not");
  assert.equal(freshEscape({ key: "Escape", keyCode: 229 }), false);
  assert.equal(freshEscape({ key: "Escape", shiftKey: true }), false, "a modified Esc is not");
  assert.equal(freshEscape({ key: "Enter" }), false);
  assert.equal(freshEscape(null), false);
  assert.match(js, /const fresh = freshEscape\(e\);/, "the page checks the press it answers");
  assert.match(js, /if \(fresh\) bridge\.escapeHandled\(\);/, "and answers it, whichever handler used it");
});

// AG23: a held-down Esc closes the dropdown, and the repeats that follow must not close Settings;
// an Esc an IME uses to cancel a composition is not the window's either.
test("Esc: a held-down key, an IME's key, and modified Esc never close the window", async () => {
  const { escapeHandled, handleEscapeKey } = await import("../settings/renderer/model.mjs");
  assert.equal(escapeHandled({ repeat: true }), true, "a repeat: the first press did what Esc does");
  assert.equal(escapeHandled({ repeat: true, menuOpen: false }), true);
  assert.equal(escapeHandled({ menuOpen: true, repeat: true }), true);
  assert.equal(escapeHandled({ composing: true }), true, "the IME is using the key");
  assert.equal(escapeHandled({ composing: true, menuOpen: true }), true);

  let closedMenu = 0;
  let requestedClose = 0;
  const hooks = { isOpen: () => true, close: () => { closedMenu += 1; }, requestClose: () => { requestedClose += 1; } };
  for (const e of [
    { key: "Escape", repeat: true },
    { key: "Escape", isComposing: true },
    { key: "Escape", keyCode: 229 },
    { key: "Escape", altKey: true },
    { key: "Escape", ctrlKey: true },
    { key: "Escape", metaKey: true },
    { key: "Escape", shiftKey: true },
    { key: "Enter" },
  ]) {
    assert.equal(handleEscapeKey(e, hooks), false);
    assert.equal(handleEscapeKey(e, { ...hooks, isOpen: () => false }), false);
  }
  assert.equal(closedMenu, 0, "neither closes a dropdown");
  assert.equal(requestedClose, 0, "nor requests closing the window");

  const select = fs.readFileSync(new URL("../settings/renderer/select.mjs", import.meta.url), "utf8");
  assert.equal((select.match(/closesMenu\(e\) &&|closesMenu\(e\)\)/g) || []).length, 2,
    "both of the list's Esc handlers use the one check");
  assert.match(select, /export function closesMenu\(e\) \{/,
    "which leaves a repeat and an IME's Esc to the control they belong to");
  assert.match(select, /e\.preventDefault\(\);\s*close\(\{ focus: true \}\);\s*\}\s*\}\);/,
    "the Esc that closes a dropdown prevents default so the page leaves the window open");
  assert.match(select, /isOpen: \(\) => !menuEl\.hidden && !menuEl\.inert/,
    "a list fading out is closed: the next Esc is the page's, and closes the window");
});

test("Looks with no screens: a dedicated empty state, not a carousel over nothing", async () => {
  const { hasScreens } = await import("../settings/renderer/model.mjs");
  assert.equal(hasScreens([]), false);
  assert.equal(hasScreens(null), false);
  assert.equal(hasScreens(undefined), false);
  assert.equal(hasScreens(monitorsMsg().monitors), true);
  const html = fs.readFileSync(new URL("../settings/renderer/index.html", import.meta.url), "utf8");
  assert.match(html, /id="hero-empty"[^>]*hidden/, "the empty state is there, hidden until it is needed");
  assert.match(html, /No screens found/);
  const js = fs.readFileSync(new URL("../settings/renderer/settings.mjs", import.meta.url), "utf8");
  assert.match(js, /hasScreens\(mons\)/, "the page asks the model whether there is a screen");
  assert.match(js, /classList\.toggle\("empty", none\)/, "the carousel's screen and caption give way");
  for (const id of ["rail", "view-panel"]) {
    assert.ok(js.includes(`$("${id}").hidden = none`), `the ${id} is hidden while there is no screen`);
  }
  assert.match(js, /\$\("hero-empty"\)\.hidden = !none/, "the empty state shows");
  assert.match(js, /\$\("hero-prev"\)\.disabled = none/, "and the arrows have nothing to point at");
});
