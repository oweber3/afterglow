// Home window: the connection card's texts for each state, the button and hints.
import test from "node:test";
import assert from "node:assert/strict";
import {
  connectionView, playerName, screensHint, primaryLabel, closeNote, trackLine, artUrl, isAppleMusic, howHints, trayPlace,
  SETUP_STEPS, setupStep, setupMusicCopy, setupScreensLead, setupViewOptions, setupTips,
} from "../home/renderer/model.mjs";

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
  assert.match(v.detail, /press play/i);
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

test("button label, screens hint, close note, track line, art url", () => {
  assert.equal(primaryLabel(false), "Start full screen");
  assert.equal(primaryLabel(true), "Stop full screen");
  const screens = [{ active: true }, { active: true }, { active: false }];
  assert.match(screensHint({ screens }), /covers 2 screens/);
  assert.match(screensHint({ screens, fullScreen: true }), /Showing lyrics on 2 screens/);
  assert.match(screensHint({ screens: [{ active: true }] }), /1 screen with/);
  assert.match(screensHint({ screens: [{ active: false }] }), /switched off/);
  assert.match(screensHint({ screens, notice: "no-screens" }), /switched off/);
  assert.match(screensHint({ screens: [] }), /Looking for your monitors/);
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

test("setup: steps stay within 1..4", () => {
  assert.equal(SETUP_STEPS, 4);
  assert.equal(setupStep(1, 1), 2);
  assert.equal(setupStep(4, 1), 4);
  assert.equal(setupStep(1, -1), 1);
  assert.equal(setupStep(3, -1), 2);
  assert.equal(setupStep(undefined), 1);
});

test("setup: the music step's button says whether a song was found", () => {
  assert.equal(setupMusicCopy("playing").next, "Next");
  assert.equal(setupMusicCopy("paused").next, "Next");
  assert.equal(setupMusicCopy("nothing").next, "I'll do this later");
  assert.equal(setupMusicCopy("starting").next, "I'll do this later");
  assert.match(setupMusicCopy("idle").lead, /Apple Music/);
});

test("setup: screens step wording and choices", () => {
  assert.match(setupScreensLead([]), /Looking/);
  assert.match(setupScreensLead([{ id: "a" }]), /your screen/);
  assert.match(setupScreensLead([{ id: "a" }, { id: "b" }]), /Each monitor/);
  const opts = setupViewOptions().map((o) => o.value);
  assert.ok(opts.includes("kinetic") && opts.includes("bubbles"));
  assert.equal(opts.at(-1), "off");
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
});
