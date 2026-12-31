// Home window: the connection card's texts for each state, the button and hints.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  connectionView, playerName, primaryLabel, closeNote, trackLine, artUrl, isAppleMusic, howHints, trayPlace,
  audioNotice,
  HOME_LOOKS, lookFor, screenLook, toggledScreenView, nextLook, galleryLooks, homeRoomMode, screenTitle,
  setupSteps, setupStep, setupTracePath, setupBar, setupMusicCopy, setupPrefRows, setupScreensLead, setupViewOptions, setupLook, setupTips,
  uiAccent, onColour, BRAND_ACCENT, livePosition, formatTime, tileSize,
  visibleControls, playPauseMeta, seekMsFromFraction, progressFraction, barPositionMs,
  shouldClearPendingSeek, keyboardSeekMs, isKeyboardSeekKey, stepKeyboardSeek, finishKeyboardSeek,
  PENDING_SEEK_MS, PENDING_SEEK_SETTLE_MS, KEYBOARD_SEEK_STEP_MS, KEYBOARD_SEEK_END_MARGIN_MS,
} from "../home/renderer/model.mjs";
import { PREVIEW_VIEWS, previewShape } from "../home/renderer/previews.mjs";
import { VIEWS, VIEW_CHOICES } from "../settings/renderer/model.mjs";

const APPLE = "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App";
const status = (over = {}) => ({
  v: 1, type: "status", source_app: APPLE, track_title: "Paper Lanterns", track_artist: "Made Up Band",
  lyrics_status: "synced", audio: "on", version: "x", connected: true, playing: true,
  apple_music_open: true, apple_music_installed: true, ...over,
});
const view = (over) => connectionView({ backend: "running", connected: true, ...over });

test("playing in Apple Music shows the track", () => {
  const v = view({ status: status() });
  assert.equal(v.kind, "playing");
  assert.equal(v.tone, "ok");
  assert.equal(v.title, "Playing in Apple Music");
  assert.equal(v.showTrack, true);
});

test("Apple Music paused", () => {
  const v = view({ status: status({ playing: false }) });
  assert.equal(v.kind, "paused");
  assert.match(v.title, /Paused in Apple Music/);
  assert.equal(v.detail, "", "the paused state needs no explaining");
  assert.equal(v.showTrack, true);
});

test("an older backend without `playing` counts as playing", () => {
  const s = status();
  delete s.playing;
  assert.equal(view({ status: s }).kind, "playing");
});

test("another player is used instead: named in plain words", () => {
  const v = view({ status: status({ source_app: "Spotify.exe", apple_music_open: false }) });
  assert.equal(v.kind, "other");
  assert.equal(v.tone, "warn");
  assert.equal(v.title, "Following Spotify instead of Apple Music");
  assert.match(v.detail, /Apple Music whenever it's open/);
  const notInstalled = view({ status: status({ source_app: "MSEdge", apple_music_open: false, apple_music_installed: false }) });
  assert.equal(notInstalled.title, "Following Microsoft Edge instead of Apple Music");
  assert.match(notInstalled.detail, /doesn't seem to be installed/);
});

test("nothing playing: open Apple Music and play a song", () => {
  const none = status({ source_app: null, track_title: null, track_artist: null, playing: false, apple_music_open: false });
  const v = view({ status: none });
  assert.equal(v.kind, "nothing");
  assert.equal(v.title, "Nothing is playing");
  assert.equal(v.detail, "Open Apple Music and play a song.");
  assert.equal(v.showTrack, false);
  // Unknown install / open state (older backend): the same plain advice.
  assert.equal(view({ status: { ...none, apple_music_open: null, apple_music_installed: null } }).kind, "nothing");
});

test("Apple Music open with nothing loaded, and not installed", () => {
  const none = status({ source_app: null, track_title: null, track_artist: null, playing: false });
  assert.equal(view({ status: { ...none, apple_music_open: true } }).kind, "idle");
  const ni = view({ status: { ...none, apple_music_open: false, apple_music_installed: false } });
  assert.equal(ni.kind, "not-installed");
  assert.match(ni.detail, /Microsoft Store/);
});

test("backend not running, starting, restarting, failed, checking", () => {
  assert.equal(connectionView({ backend: "starting", connected: false }).kind, "starting");
  const d = connectionView({ backend: "running", connected: false, status: status() });
  assert.equal(d.kind, "disconnected");
  assert.equal(d.showTrack, false);
  assert.equal(connectionView({ backend: "restarting", connected: false }).kind, "restarting");
  assert.equal(connectionView({ backend: "restarting", connected: true, status: status() }).kind, "restarting");
  const f = connectionView({ backend: "failed", connected: false });
  assert.equal(f.kind, "failed");
  assert.equal(f.tone, "bad");
  assert.equal(view({ status: null }).kind, "checking");
  // A connection-only status event from the shared client (no track fields) is not a backend status.
  assert.equal(view({ status: { type: "status", connected: true } }).kind, "checking");
});

test("the mock feed is treated like Apple Music (for development)", () => {
  const v = view({ status: status({ source_app: "Mock Feed" }) });
  assert.equal(v.kind, "playing");
  assert.equal(v.title, "Playing (mock feed)");
});

test("playerName", () => {
  assert.equal(playerName(APPLE), "Apple Music");
  assert.equal(playerName("Spotify.exe"), "Spotify");
  assert.equal(playerName("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"), "Spotify");
  assert.equal(playerName("Chrome"), "Google Chrome");
  assert.equal(playerName("308046B0AF4A39CB"), "308046B0AF4A39CB");
  assert.equal(playerName("Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"), "Windows Media Player");
  assert.equal(playerName("C:\\Program Files\\Foo\\foobar2000.exe"), "foobar2000");
  assert.equal(playerName(null), null);
  assert.ok(isAppleMusic(APPLE) && !isAppleMusic("Spotify.exe"));
  assert.ok(isAppleMusic("com.apple.Music"));  // macOS
  assert.ok(!isAppleMusic("com.apple.Safari"));
});

test("primary label follows the offered screen numbers and lyric state", () => {
  const screens = [1, 2, 3].map((number) => ({ number, active: true }));
  const off = { ...screens[1], active: false };
  assert.equal(primaryLabel(false), "Looking for screens…");
  assert.equal(primaryLabel(false, [off]), "Turn on a screen first");
  assert.equal(primaryLabel(true, [off]), "Stop lyrics");
  assert.equal(primaryLabel(true, []), "Stop lyrics");
  assert.equal(primaryLabel(false, screens.slice(0, 1)), "Show lyrics");
  assert.equal(primaryLabel(true, screens.slice(0, 1)), "Stop lyrics");
  assert.equal(primaryLabel(false, screens.slice(0, 2)), "Show lyrics on both screens");
  assert.equal(primaryLabel(false, screens), "Show lyrics on all 3 screens");
  assert.equal(primaryLabel(false, [screens[0], screens[1], { ...screens[2], active: false }]), "Show lyrics on screens 1 and 2");
  assert.equal(primaryLabel(true, [screens[2], off, screens[0]]), "Stop lyrics on screens 1 and 3");
  assert.equal(primaryLabel(false, [off, screens[2]]), "Show lyrics on screen 3");
});

test("screen switches remember the last look and fall back to the selected look", () => {
  assert.equal(toggledScreenView({ active: true, view: "neon" }, "glass"), "off");
  assert.equal(toggledScreenView({ active: false, view: "off" }, "glass", "neon"), "neon");
  assert.equal(toggledScreenView({ active: false, view: "off" }, "glass"), "glass");
  assert.equal(toggledScreenView({ active: false, view: "aura" }, "glass"), "aura");
  assert.equal(toggledScreenView({ active: false, view: "aura" }, "glass", "neon"), "neon");
  assert.equal(screenLook({ active: true, view: "aura" }, "neon"), "aura");
  assert.equal(screenLook({ view: "off" }, "ribbon"), "ribbon");
  assert.equal(screenLook({ view: "off" }, "off", "off"), "kinetic", "with nothing to show: Kinetic");
  // a look Home can't draw still counts: the screen keeps its own look's name
  assert.equal(screenLook({ view: "prism" }, "off", "floating"), "prism");
  assert.equal(screenLook({ active: true, view: "prism" }, "neon"), "prism");
});

test("the gallery has every look the backend accepts, once, by name", () => {
  const src = readFileSync(new URL("../../afterglow/protocol.py", import.meta.url), "utf8");
  const tuple = src.match(/^VIEWS = \(([^)]*)\)/m);
  assert.ok(tuple, "VIEWS tuple in afterglow/protocol.py");
  const backend = [...tuple[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).filter((view) => view !== "off");

  const views = HOME_LOOKS.map(({ view }) => view);
  assert.deepEqual([...views].sort(), [...backend].sort(), "Home offers every look the backend has");
  assert.deepEqual([...views].sort(), VIEW_CHOICES.map(({ value }) => value).sort(), "from the settings page's one list");
  assert.equal(new Set(views).size, views.length, "each look once");
  const names = HOME_LOOKS.map(({ name }) => name);
  assert.deepEqual(names, [...names].sort(), "in the approved order, by name");

  for (const look of HOME_LOOKS) {
    assert.ok(look.name && look.description.length > 10, `${look.view} has its own words`);
    for (const colour of [look.colour, look.ember, look.violet]) assert.match(colour, /^#[0-9a-f]{6}$/i, look.view);
  }
  const { view, name } = HOME_LOOKS.find((look) => look.view === "notifications");
  assert.equal(view, "notifications");
  assert.equal(name, "Notifications");
  assert.equal(HOME_LOOKS.length, 15);
});

test("a look Home doesn't know keeps its own name, never another look's", () => {
  assert.equal(lookFor("notifications").name, "Notifications");
  assert.equal(lookFor("notifications").unknown, undefined, "a look Home has is its own");
  assert.equal(lookFor("glsss").name, "glsss");
  assert.equal(lookFor("glsss").unknown, true);
  assert.equal(lookFor("glsss").description, "");
  assert.equal(lookFor("glsss").colour, BRAND_ACCENT);
  assert.equal(lookFor(null).name, "Unknown look");
  for (const look of HOME_LOOKS) assert.notEqual(lookFor("glsss").name, look.name);
  // and its drawing is the plain mark, not another look's picture
  assert.equal(previewShape("glsss"), "unknown");
  assert.equal(previewShape("notifications"), "notifications", "its own stack, not Bubbles' chat");
  for (const look of HOME_LOOKS) assert.notEqual(previewShape(look.view), "unknown", look.view);
});

test("gallery navigation wraps in the approved order", () => {
  assert.equal(HOME_LOOKS.length, 15);
  for (const look of HOME_LOOKS) {
    assert.ok(PREVIEW_VIEWS.includes(look.view), look.view);
    assert.ok(VIEWS.includes(look.view), look.view);
  }
  assert.equal(nextLook("vinyl", 1), "album_art");
  assert.equal(nextLook("album_art", -1), "vinyl");
  assert.equal(nextLook("constellation", 1), "eclipse");
  assert.equal(nextLook("eclipse", -1), "constellation");
  assert.equal(nextLook("eclipse", 1), "glass");
  assert.equal(nextLook("glass", -1), "eclipse");
  assert.equal(nextLook("off", 1), "album_art");
  assert.equal(nextLook("neon", 1), "notifications");
  assert.equal(nextLook("notifications", -1), "neon");
  assert.equal(nextLook("notifications", 1), "ribbon");
  assert.equal(nextLook("ribbon", 1), "vinyl");
});

test("favourites use gallery order and navigation stays within the visible looks", () => {
  const starred = ["ribbon", "floating", "ribbon", "glass"];
  const visible = galleryLooks(starred, true);
  assert.deepEqual(visible.map(({ view }) => view), ["glass", "ribbon"]);
  assert.equal(nextLook("kinetic", 1, visible), "glass");
  assert.equal(nextLook("kinetic", -1, visible), "ribbon");
  assert.equal(nextLook("ribbon", 1, visible), "glass");
  assert.equal(nextLook("glass", -1, galleryLooks([], true)), null);
  assert.equal(galleryLooks(starred, false), HOME_LOOKS);
});

test("screen title uses the display label and falls back to the screen number", () => {
  assert.equal(screenTitle({ displayName: "  Dell U2720Q ", number: 2 }), "Dell U2720Q");
  assert.equal(screenTitle({ displayName: "", number: 1 }), "Screen 1");
});

test("room keeps the afterglow when the track goes away and lights up on playback", () => {
  assert.equal(homeRoomMode("idle", false, false), "idle");
  assert.equal(homeRoomMode("idle", true, true), "playing");
  assert.equal(homeRoomMode("playing", true, false), "paused");
  assert.equal(homeRoomMode("paused", false, false), "ended");
  assert.equal(homeRoomMode("ended", false, false), "ended");
  assert.equal(homeRoomMode("ended", true, true), "playing");
});

test("close note, track line, art url", () => {
  assert.match(closeNote({}), /keeps Afterglow running in the tray/);
  assert.match(closeNote({ closeQuits: true }), /quits/);
  assert.match(closeNote({ platform: "darwin" }), /menu bar/);
  assert.doesNotMatch(closeNote({ platform: "darwin" }), /taskbar/);
  assert.deepEqual(trackLine(status(), null), { title: "Paper Lanterns", artist: "Made Up Band" });
  assert.deepEqual(trackLine(null, { title: "A", artist: "B" }), { title: "A", artist: "B" });
  assert.equal(artUrl({ art_url: "/art/abc.jpg" }, "http://127.0.0.1:8912"), "http://127.0.0.1:8912/art/abc.jpg");
  assert.equal(artUrl({ art_url: null }, "http://127.0.0.1:8912"), null);
  assert.equal(artUrl({ art_url: "/art/abc.jpg" }, null), null);
  assert.equal(artUrl(null, "http://x"), null);
});

test("macOS refusing Music control: the card says how to allow it (AG03)", () => {
  const denied = view({ status: status({ track_title: null, track_artist: null, playing: false,
    apple_music_open: true, apple_music_permission: "denied" }) });
  assert.equal(denied.kind, "no-music-permission");
  assert.equal(denied.tone, "warn");
  assert.equal(denied.showTrack, false);
  assert.match(denied.title, /can't see what's playing/);
  assert.match(denied.detail, /System Settings > Privacy & Security > Automation/);
  // An allowed read, or an older backend without the field: the usual card.
  assert.equal(view({ status: status({ apple_music_permission: null }) }).kind, "playing");
  assert.equal(view({ status: status() }).kind, "playing");
});

test("system audio that can't be recorded: the backend's explanation (AG20)", () => {
  const reason = "macOS hasn't allowed Afterglow to record system audio, so the glow can't follow the beat.";
  assert.equal(audioNotice(status({ audio: "unavailable", audio_reason: reason })), reason);
  assert.equal(audioNotice(status({ audio: "unavailable", audio_reason: null })), "");
  assert.equal(audioNotice(status({ audio: "on", audio_reason: reason })), "", "nothing to say while it works");
  assert.equal(audioNotice(null), "");
  assert.equal(audioNotice(status({ audio: "unavailable", audio_reason: "   " })), "");
});

test("Mac wording: menu bar instead of the tray, no Windows or Microsoft Store", () => {
  const mac = howHints("darwin");
  assert.match(mac.keys, /⌃/);
  assert.match(mac.tray, /menu bar/);
  assert.doesNotMatch(mac.keys + mac.tray, /Windows|taskbar/);
  assert.match(howHints("win32").keys, /Windows/);
  assert.equal(trayPlace("darwin").short, "menu bar icon");
  const status = { type: "status", track_title: null, apple_music_open: false, apple_music_installed: false };
  const v = connectionView({ connected: true, status, platform: "darwin" });
  assert.equal(v.kind, "not-installed");
  assert.doesNotMatch(v.detail, /Microsoft Store/);
  assert.match(connectionView({ connected: true, status }).detail, /Microsoft Store/);
  const playing = { type: "status", track_title: "T", source_app: "com.apple.Music", playing: true };
  assert.equal(connectionView({ connected: true, status: playing, platform: "darwin" }).kind, "playing");
});

// -- first-time setup ------------------------------------------------------------------

test("setup: five steps with preferences, four without", () => {
  assert.deepEqual(setupSteps({ startFullScreen: false }), ["welcome", "music", "screens", "prefs", "around"]);
  assert.deepEqual(setupSteps(undefined), ["welcome", "music", "screens", "around"]);
  assert.deepEqual(setupSteps(null), ["welcome", "music", "screens", "around"]);
  assert.deepEqual(setupSteps(true), ["welcome", "music", "screens", "around"], "only an object counts");
  assert.deepEqual(setupSteps("x"), ["welcome", "music", "screens", "around"]);
});

test("setup: steps stay within 1..count", () => {
  assert.equal(setupStep(1, 1, 5), 2);
  assert.equal(setupStep(5, 1, 5), 5);
  assert.equal(setupStep(5, 0, 4), 4, "a step past the end (fewer steps now) is clamped");
  assert.equal(setupStep(1, -1, 5), 1);
  assert.equal(setupStep(3, -1, 5), 2);
  assert.equal(setupStep(undefined, 0, 5), 1);
});

test("setup: the bar offers Skip first, Back after, and both finishes at the end", () => {
  const first = setupBar(1, 5);
  assert.equal(first.left.action, "skip");
  assert.deepEqual(first.right.map((r) => r.action), ["next"]);
  assert.equal(first.right[0].label, "Get started");
  const mid = setupBar(3, 5);
  assert.equal(mid.left.action, "back");
  assert.deepEqual(mid.right.map((r) => r.action), ["next"]);
  const last = setupBar(5, 5);
  assert.equal(last.left.action, "back");
  assert.deepEqual(last.right.map((r) => r.action), ["done", "start"]);
  assert.equal(last.right.filter((r) => r.main).length, 1, "one main button");
  assert.deepEqual(setupBar(4, 4).right.map((r) => r.action), ["done", "start"], "four steps: the 4th is the last");
  assert.deepEqual(setupBar(4, 5).right.map((r) => r.action), ["next"], "five steps: the 4th is not");
});

test("setup: the music step explains, with no live status, and a permissions note on a Mac", () => {
  const win = setupMusicCopy("win32");
  assert.match(win.lead, /Apple Music/);
  assert.equal(win.rows.length, 3);
  assert.equal(win.note, "");
  assert.match(setupMusicCopy("darwin").note, /control Music/);
  assert.match(setupMusicCopy("darwin").note, /system audio/);
});

test("setup: preference rows follow what the app can change", () => {
  const all = setupPrefRows({ openAtLogin: { supported: true, on: false }, startFullScreen: true, closeQuits: false, autoUpdate: true });
  assert.deepEqual(all.map((r) => r.key), ["openAtLogin", "startFullScreen", "keepRunning", "autoUpdate"]);
  assert.deepEqual(all.map((r) => r.on), [false, true, true, true], "keep running is the opposite of close_quits");
  const noLogin = setupPrefRows({ openAtLogin: { supported: false, on: false }, startFullScreen: false, closeQuits: true, autoUpdate: false });
  assert.deepEqual(noLogin.map((r) => r.key), ["startFullScreen", "keepRunning", "autoUpdate"]);
  assert.equal(noLogin.find((r) => r.key === "keepRunning").on, false);
  assert.deepEqual(setupPrefRows(undefined), []);
  assert.deepEqual(setupPrefRows({ openAtLogin: { on: true } }), [], "login row only when supported");
  assert.match(setupPrefRows({ closeQuits: false }, "darwin")[0].text, /menu bar/);
  assert.match(setupPrefRows({ closeQuits: false }, "win32")[0].text, /tray/);
  assert.match(setupPrefRows({ autoUpdate: true }, "win32")[0].text, /next time Afterglow starts/);
  assert.match(setupPrefRows({ autoUpdate: true }, "darwin")[0].text, /the next time Afterglow starts/);
});

test("setup: screens step wording and choices", () => {
  assert.match(setupScreensLead([]), /Looking/);
  assert.match(setupScreensLead([]), /screens/);
  assert.match(setupScreensLead([{ id: "a" }]), /your screen/);
  assert.match(setupScreensLead([{ id: "a" }, { id: "b" }]), /all your screens/);
  const opts = setupViewOptions().map((o) => o.value);
  assert.equal(opts[opts.indexOf("liquid") + 1], "map");
  assert.equal(opts[opts.indexOf("map") + 1], "eclipse");
  assert.ok(opts.includes("kinetic") && opts.includes("bubbles"));
  assert.ok(!opts.includes("off"), "one look for every screen: no Off");
  assert.equal(setupLook([]), "kinetic");
  assert.equal(setupLook([{ active: false, view: "aura" }, { active: true, view: "neon" }]), "neon");
  assert.equal(setupLook([{ active: true, view: "nope" }]), "kinetic");
});

test("setup: tips use the platform's keys and names", () => {
  const win = setupTips("win32");
  const mac = setupTips("darwin");
  assert.ok(win.some((t) => t.keys === "Ctrl+Alt+F"));
  assert.ok(mac.some((t) => t.keys === "⌃⌥F"));
  assert.ok(win.some((t) => t.keys === "Tray"));
  assert.ok(mac.some((t) => t.keys === "Menu bar"));
  assert.ok(win.some((t) => /Settings/.test(t.text)), "mentions the Settings button");
  assert.ok(win.some((t) => t.keys === "Bubbles"), "mentions the clickable bubbles header");
  for (const t of [...win, ...mac]) {
    const real = !["Move the mouse", "Bubbles", "Tray", "Menu bar"].includes(t.keys);
    assert.equal(t.key !== false, real, `${t.keys}: shown as a key only if it is one`);
  }
});

// -- colour, progress, screen pictures ---------------------------------------------------

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("accent: the album's colour, readable on the window, with readable button text", () => {
  assert.equal(uiAccent(null).accent, BRAND_ACCENT);
  assert.equal(uiAccent({ color: "nope" }).accent, BRAND_ACCENT);
  for (const color of ["#e0457b", "#1a0f40", "#ffffe0", "#00ff00", "#0000ff", "#777777", "#3b2a1c"]) {
    const { accent, onAccent } = uiAccent({ color, palette: [color, "#000000", "#ffffff"] });
    assert.match(accent, /^#[0-9a-f]{6}$/);
    assert.ok(contrast(accent, "#141015") >= 4.5, `${color} -> ${accent} reads on the window`);
    assert.ok(contrast(accent, onAccent) >= 4.5, `${color} -> ${accent} / ${onAccent} button text reads`);
  }
  // A colour keeps its hue: a pink album gives a pink accent.
  const pink = uiAccent({ color: "#e0457b" }).accent;
  assert.ok(parseInt(pink.slice(1, 3), 16) > parseInt(pink.slice(5, 7), 16));
  assert.equal(onColour("#ffffff"), "#16100c");
  assert.equal(onColour("#000000"), "#ffffff");
});

test("live position and time format", () => {
  const track = { id: "t1", duration_ms: 200000 };
  const pb = { track_id: "t1", playing: true, position_ms: 60000, sampled_at_ms: 1000, rate: 1 };
  assert.equal(livePosition(pb, track, 3000), 62000);
  assert.equal(livePosition({ ...pb, rate: 0.9 }, track, 11000), 69000);
  assert.equal(livePosition({ ...pb, playing: false }, track, 99999), 60000);
  assert.equal(livePosition({ ...pb, position_ms: 199000 }, track, 1e9), 200000, "kept within the song");
  assert.equal(livePosition({ ...pb, track_id: "other" }, track, 3000), null, "another song's position");
  assert.equal(livePosition(null, track), null);
  assert.equal(formatTime(83412), "1:23");
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(3723000), "1:02:03");
  assert.equal(formatTime(NaN), "0:00");
});

test("screen pictures keep the monitor's shape, within limits", () => {
  assert.deepEqual(tileSize({ width: 1920, height: 1080 }, 96), { width: 171, height: 96 });
  assert.deepEqual(tileSize({ width: 1080, height: 1920 }, 96), { width: 54, height: 96 });
  assert.equal(tileSize({ width: 5120, height: 1440 }, 96).width, 230, "ultrawide capped");
  assert.equal(tileSize({}, 96).width, 171, "unknown: 16:9");
});

test("every view the backend accepts has a drawing", () => {
  for (const v of VIEWS) assert.ok(PREVIEW_VIEWS.includes(v), v);
});

// -- player controls and seeking -----------------------------------------------------------

test("visibleControls follows playback.controls strictly and requires a track", () => {
  const allOn = { previous: true, play_pause: true, next: true, seek: true };
  assert.deepEqual(visibleControls(allOn, false), { previous: false, play_pause: false, next: false, seek: false });
  assert.deepEqual(visibleControls(null, true), { previous: false, play_pause: false, next: false, seek: false });
  assert.deepEqual(visibleControls(undefined, true), { previous: false, play_pause: false, next: false, seek: false });
  assert.deepEqual(visibleControls({ play_pause: true, next: false, previous: "yes", seek: 1 }, true), {
    previous: false, play_pause: true, next: false, seek: false,
  });
  assert.deepEqual(visibleControls(allOn, true), allOn);
});

test("playPauseMeta switches icon and accessible label by playing state", () => {
  assert.deepEqual(playPauseMeta(false), { icon: "play", label: "Play" });
  assert.deepEqual(playPauseMeta(true), { icon: "pause", label: "Pause" });
});

test("seekMsFromFraction and progressFraction clamp within [0, duration]", () => {
  assert.equal(seekMsFromFraction(0, 200000), 0);
  assert.equal(seekMsFromFraction(0.5, 200000), 100000);
  assert.equal(seekMsFromFraction(1, 200000), 200000);
  assert.equal(seekMsFromFraction(-0.2, 200000), 0);
  assert.equal(seekMsFromFraction(1.4, 200000), 200000);
  assert.equal(seekMsFromFraction(0.5, 0), null);
  assert.equal(seekMsFromFraction(0.5, null), null);
  assert.equal(seekMsFromFraction(Number.NaN, 200000), null);

  assert.equal(progressFraction(0, 100000), 0);
  assert.equal(progressFraction(50000, 100000), 0.5);
  assert.equal(progressFraction(150000, 100000), 1);
  assert.equal(progressFraction(-500, 100000), 0);
  assert.equal(progressFraction(50000, 0), 0);
  assert.equal(progressFraction(50000, null), 0);
});

test("barPositionMs and shouldClearPendingSeek prevent snapping back during seek", () => {
  assert.equal(barPositionMs(10000, 100000, 0.75, { ms: 20000, at: 1000, playing: false }, 1100), 75000);
  assert.equal(barPositionMs(10000, 100000, null, { ms: 40000, at: 1000, playing: true }, 1250), 40250);
  assert.equal(barPositionMs(10000, 100000, null, { ms: 40000, at: 1000, playing: false }, 1250), 40000);
  assert.equal(barPositionMs(-500, 100000), 0);
  assert.equal(barPositionMs(120000, 100000), 100000);

  const pending = { ms: 40000, at: 1000, playing: true };
  assert.equal(shouldClearPendingSeek(pending, 10000, 1000 + PENDING_SEEK_SETTLE_MS + 50), false, "old position still held");
  assert.equal(shouldClearPendingSeek(pending, 40100, 1000 + PENDING_SEEK_SETTLE_MS), false, "still within settle window");
  assert.equal(shouldClearPendingSeek(pending, 40100, 1000 + PENDING_SEEK_SETTLE_MS + 1), true, "player caught up");
  assert.equal(shouldClearPendingSeek(pending, 10000, 1000 + PENDING_SEEK_MS + 1), true, "timeout expires hold");
  assert.equal(shouldClearPendingSeek(null, 40000, 2000), false);
});

test("keyboardSeekMs steps 5 s left/right, supports Home/End, and clamps within track", () => {
  assert.equal(KEYBOARD_SEEK_STEP_MS, 5000);
  assert.equal(KEYBOARD_SEEK_END_MARGIN_MS, 1000);
  assert.equal(isKeyboardSeekKey("ArrowLeft"), true);
  assert.equal(isKeyboardSeekKey("ArrowRight"), true);
  assert.equal(isKeyboardSeekKey("Home"), true);
  assert.equal(isKeyboardSeekKey("End"), true);
  assert.equal(isKeyboardSeekKey("ArrowUp"), false);
  assert.equal(keyboardSeekMs(30000, 100000, "ArrowRight"), 35000);
  assert.equal(keyboardSeekMs(30000, 100000, "ArrowLeft"), 25000);
  assert.equal(keyboardSeekMs(2000, 100000, "ArrowLeft"), 0);
  assert.equal(keyboardSeekMs(98000, 100000, "ArrowRight"), 100000);
  assert.equal(keyboardSeekMs(30000, 100000, "Home"), 0);
  assert.equal(keyboardSeekMs(30000, 100000, "End"), 99000);
  assert.equal(keyboardSeekMs(0, 500, "End"), 0, "short tracks clamp End to 0");
  assert.equal(keyboardSeekMs(30000, 100000, "ArrowUp"), null);
  assert.equal(keyboardSeekMs(30000, 0, "ArrowRight"), null);
  assert.equal(keyboardSeekMs(30000, 0, "Home"), null);
  assert.equal(keyboardSeekMs(30000, null, "End"), null);
  assert.equal(keyboardSeekMs(30000, null, "ArrowLeft"), null);
});

test("held pendingSeek stays fixed at scrubbed position and does not auto-clear", () => {
  const held = { ms: 40000, at: 1000, playing: true, held: true };
  assert.equal(barPositionMs(10000, 100000, null, held, 2500), 40000);
  assert.equal(shouldClearPendingSeek(held, 40000, 2500), false);
  assert.equal(shouldClearPendingSeek(held, 10000, 1000 + PENDING_SEEK_MS + 5000), false);
});

test("stepKeyboardSeek and finishKeyboardSeek defer repeats until keyup", () => {
  // Single tap: sends immediately on keydown, nothing extra on keyup.
  const tap = stepKeyboardSeek(null, {
    key: "ArrowRight", repeat: false, currentPosMs: 30000, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(tap, { ms: 35000, send: true, hold: { ms: 35000, trackId: "t1", dirty: false } });
  assert.equal(finishKeyboardSeek(tap.hold, "t1"), null);

  // Held repeats: only move hold.ms without sending, then finishKeyboardSeek returns final ms.
  const r1 = stepKeyboardSeek(tap.hold, {
    key: "ArrowRight", repeat: true, currentPosMs: 35200, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(r1, { ms: 40000, send: false, hold: { ms: 40000, trackId: "t1", dirty: true } });
  const r2 = stepKeyboardSeek(r1.hold, {
    key: "ArrowRight", repeat: true, currentPosMs: 35300, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(r2, { ms: 45000, send: false, hold: { ms: 45000, trackId: "t1", dirty: true } });
  assert.equal(finishKeyboardSeek(r2.hold, "t1"), 45000);

  // Track changed mid-hold: finishKeyboardSeek refuses stale track seek.
  assert.equal(finishKeyboardSeek(r2.hold, "t2"), null);

  // Holding Home/End does not trigger a duplicate seek on keyup when position did not move.
  const homeTap = stepKeyboardSeek(null, {
    key: "Home", repeat: false, currentPosMs: 30000, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(homeTap, { ms: 0, send: true, hold: { ms: 0, trackId: "t1", dirty: false } });
  const homeRepeat = stepKeyboardSeek(homeTap.hold, {
    key: "Home", repeat: true, currentPosMs: 0, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(homeRepeat, { ms: 0, send: false, hold: { ms: 0, trackId: "t1", dirty: false } });
  assert.equal(finishKeyboardSeek(homeRepeat.hold, "t1"), null);

  // Repeat starting without prior non-repeat keydown still marks dirty and commits on keyup.
  const coldRepeat = stepKeyboardSeek(null, {
    key: "ArrowLeft", repeat: true, currentPosMs: 20000, durationMs: 100000, trackId: "t1",
  });
  assert.deepEqual(coldRepeat, { ms: 15000, send: false, hold: { ms: 15000, trackId: "t1", dirty: true } });
  assert.equal(finishKeyboardSeek(coldRepeat.hold, "t1"), 15000);
});

test("setupTracePath draws one full lap of the window at its real size, from the top centre", () => {
  const d = setupTracePath(1200, 880);
  assert.match(d, /^M600 1\.5H1190.5Q1198.5 1\.5 1198.5 9\.5V870.5/);
  assert.match(d, /H9\.5Q1\.5 878\.5 1\.5 870\.5V9\.5Q1\.5 1\.5 9\.5 1\.5Z$/);
  // tiny or missing sizes still give a valid path (the corner radius shrinks to fit)
  assert.match(setupTracePath(10, 6), /^M5 1\.5H/);
  assert.doesNotMatch(setupTracePath(undefined, null), /NaN|-/);
});
