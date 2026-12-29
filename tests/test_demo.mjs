import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { isDemo, isEmbed, createClient, cleanSettings, demoPosition, demoAudio, DemoClient, BEAT_MS, pauseParam, START_AT_MS } from "../web/shared/demo.js";
import { DEMO_LINES, DEMO_DURATION_MS, DEMO_TRACK, demoLyrics, wordTimes } from "../web/shared/demosong.js";
import { AfterglowClient } from "../web/shared/client.js";
import { currentLine, wordTimings } from "../web/shared/timing.js";

const root = new URL("../", import.meta.url);

test("isDemo: ?demo=1 (any value but 0)", () => {
  assert.equal(isDemo("?demo=1"), true);
  assert.equal(isDemo("?fps=20&demo=yes"), true);
  assert.equal(isDemo("?demo=0"), false);
  assert.equal(isDemo(""), false);
  assert.equal(isDemo("?ws=ws://127.0.0.1:1/ws"), false);
});

test("createClient: the real client outside demo mode (never connects in Node: no WebSocket)", () => {
  const c = createClient({ autoConnect: false });
  assert.ok(c instanceof AfterglowClient);
  assert.ok(!(c instanceof DemoClient));
});

test("demo song: original made-up lines, in order, inside the song, a gap and a named place", () => {
  let last = -1;
  for (const [start, text] of DEMO_LINES) {
    assert.ok(start > last && start < DEMO_DURATION_MS);
    assert.equal(typeof text, "string");
    last = start;
  }
  assert.ok(!DEMO_LINES.some(([, t]) => t === ""), "no gap: Lens would show its title card");
  assert.ok(DEMO_LINES.some(([, t]) => /Lisbon/.test(t)), "a place for Bubbles' place card");
  assert.match(DEMO_TRACK.art_url, /^\/shared\/data\/demo-art\.svg$/);
  assert.ok(readFileSync(new URL("web/shared/data/demo-art.svg", root), "utf8").startsWith("<svg"));
  assert.equal(DEMO_TRACK.palette.length, 3);
});

test("demoLyrics: a word-synced lyrics message the views' timing code reads", () => {
  const msg = demoLyrics();
  assert.equal(msg.status, "synced");
  assert.equal(msg.word_synced, true);
  assert.equal(msg.lines.length, DEMO_LINES.length);
  for (const [i, line] of msg.lines.entries()) {
    const next = msg.lines[i + 1];
    assert.equal(line.end_ms, next ? next.start_ms : DEMO_DURATION_MS);
    if (!line.text) { assert.equal(line.words, undefined); continue; }
    assert.ok(line.sung_end_ms > line.start_ms && line.sung_end_ms <= line.end_ms);
    assert.deepEqual(line.words.map((w) => w.text), line.text.split(" "));
    assert.equal(line.words[0].start_ms, line.start_ms);
    assert.equal(line.words.at(-1).end_ms, line.sung_end_ms);
    for (const w of line.words) assert.ok(w.end_ms >= w.start_ms);
    assert.equal(wordTimings(line).length, line.words.length, "timing.js takes the words as given");
  }
  assert.equal(currentLine(msg.lines, 15000).index, 3);
  assert.equal(msg.lines.at(-1).end_ms, DEMO_DURATION_MS);
  assert.deepEqual(wordTimes("", 0, 100), []);
  assert.deepEqual(wordTimes("a bb", 0, 70).map((w) => [w.start_ms, w.end_ms]), [[0, 30], [30, 70]]);
});

test("cleanSettings: plain values with snake_case keys only, no monitors", () => {
  assert.deepEqual(cleanSettings({ lyrics_font: "serif", lyrics_text_scale: 1.2, reduced_motion: true }),
    { lyrics_font: "serif", lyrics_text_scale: 1.2, reduced_motion: true });
  assert.deepEqual(cleanSettings({ monitors: { a: 1 }, "Bad-Key": 1, x: {}, y: NaN, z: "a".repeat(65), ok: "a" }), { ok: "a" });
  assert.deepEqual(cleanSettings({ type: "audio", v: 2, lyrics_font: "serif" }), { lyrics_font: "serif" }, "cannot turn into another message");
  assert.equal(cleanSettings(null), null);
  assert.equal(cleanSettings([1]), null);
  assert.equal(cleanSettings({ __proto__: 1 }), null);
});

test("demoPosition loops over the song; demoAudio beats once per BEAT_MS", () => {
  assert.equal(demoPosition(1000, 1000), 0);
  assert.equal(demoPosition(0, DEMO_DURATION_MS + 5), 5);
  assert.equal(demoPosition(10, 0), DEMO_DURATION_MS - 10);
  const a = demoAudio(10, -1);
  assert.equal(a.beat, true);
  assert.equal(demoAudio(20, a.index).beat, false);
  assert.equal(demoAudio(BEAT_MS + 1, a.index).beat, true);
  assert.ok(a.level >= 0 && a.level <= 1);
});

test("DemoClient: plays the demo song like the backend would, sends nothing, loops, pauses", async () => {
  let now = 1_000_000;
  const c = new DemoClient({ now: () => now, autoStart: false, listen: false, settings: { lyrics_font: "serif", monitors: {} } });
  const seen = [];
  c.on("message", (m) => seen.push(m.type));
  let connected = null;
  c.on("status", (s) => { connected = s.connected; });
  c.start();
  assert.equal(connected, true);
  assert.deepEqual(seen.slice(0, 5), ["settings", "track", "lyrics", "status", "playback"]);
  assert.equal(c.track.id, DEMO_TRACK.id);
  assert.equal(c.settings.lyrics_font, "serif");
  assert.equal(c.settings.monitors, undefined);
  assert.equal(c.syncedLines.length, DEMO_LINES.length);
  assert.equal(c.positionMs(now), START_AT_MS, "starts just before the first line, no silent intro");
  assert.equal(START_AT_MS, DEMO_LINES[0][0]);
  now += 15000 - START_AT_MS;
  assert.equal(c.positionMs(now), 15000);
  assert.equal(currentLine(c.syncedLines, c.livePositionMs(now)).index, 3);
  assert.equal(c.setSettings({ glow_enabled: false }), false, "never sent anywhere");
  assert.equal(c.control("play_pause"), false);
  c.pause();
  assert.equal(c.playback.playing, false);
  assert.equal(c.playback.reason, "pause");
  now += 5000;
  assert.equal(c.positionMs(now), 15000);
  c.resume();
  assert.equal(c.playback.playing, true);
  now += 1000;
  assert.equal(Math.round(c.positionMs(now)), 16000);
  c.handleParentMessage({ type: "afterglow-demo", settings: { accent_color: "#22d3ee" } }, undefined);
  assert.equal(c.settings.accent_color, "#22d3ee");
  c.handleParentMessage({ type: "something-else", settings: { accent_color: "#000000" } }, undefined);
  assert.equal(c.settings.accent_color, "#22d3ee");
  c.close();
});

test("DemoClient: at the end of the song it goes back to the start as a seek", async () => {
  let now = 0;
  const c = new DemoClient({ now: () => now, autoStart: false, listen: false });
  c.start();
  now = DEMO_DURATION_MS - 20 - START_AT_MS;
  c._scheduleLoop();
  now = DEMO_DURATION_MS + 60 - START_AT_MS;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(c.playback.reason, "seek");
  assert.equal(c.playback.position_ms, START_AT_MS, "back to the first line");
  c.close();
});

test("embedded demo suspension stops frames and the clock, then resumes both", () => {
  let now = 5000;
  const c = new DemoClient({ now: () => now, autoStart: false, listen: false });
  c.start();
  const parent = {};
  const nativeFrames = new Map();
  let nextFrame = 0;
  const classes = new Set();
  globalThis.window = {
    parent,
    requestAnimationFrame(callback) {
      nativeFrames.set(++nextFrame, callback);
      return nextFrame;
    },
    cancelAnimationFrame(id) { nativeFrames.delete(id); },
  };
  globalThis.document = {
    documentElement: { classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } },
  };
  const setSuspended = (suspended, source = parent) => c.handleParentMessage({ type: "afterglow-demo", suspended }, source);
  try {
    setSuspended(true, {});
    assert.equal(c.paused, false);
    setSuspended(true);
    const position = c.demoPositionMs();
    now += 1000;
    assert.equal(c.demoPositionMs(), position);
    assert.equal(c._audioTimer, null);
    assert.ok(classes.has("ag-suspended"));

    const drawn = [];
    window.requestAnimationFrame((t) => drawn.push(t));
    const cancelled = window.requestAnimationFrame(() => assert.fail("cancelled frame ran"));
    assert.equal(nativeFrames.size, 0);
    setSuspended(false);
    window.cancelAnimationFrame(cancelled);
    assert.equal(nativeFrames.size, 1);
    setSuspended(true);
    assert.equal(nativeFrames.size, 0);
    setSuspended(false);
    for (const callback of nativeFrames.values()) callback(20);
    assert.deepEqual(drawn, [20]);
    assert.equal(c.paused, false);
    assert.ok(!classes.has("ag-suspended"));
    assert.equal(c.demoPositionMs(), position);
  } finally {
    c.close();
    delete globalThis.window;
    delete globalThis.document;
  }
});

test("every view gets its client from demo.js (one line), so ?demo=1 works in all of them", () => {
  for (const v of readdirSync(new URL("web/views/", root))) {
    const src = readFileSync(new URL(`web/views/${v}/${v}.js`, root), "utf8");
    assert.match(src, /import \{ createClient \} from "\.\.\/\.\.\/shared\/demo\.js";/, v);
    // Bubbles asks to draw the lock screen glow in its own frames (wallpaper-glow.js).
    assert.match(src, v === "bubbles" ? /const ag = createClient\(\{ wallpaperGlow: "manual" \}\);/ : /const ag = createClient\(\);/, v);
    assert.ok(!src.includes("new AfterglowClient("), v);
  }
});

test("pauseParam: ?pause=<ms> holds the song there (a still picture), inside the song", () => {
  assert.equal(pauseParam("?demo=1&pause=17600"), 17600);
  assert.equal(pauseParam("?pause=99999999"), null);
  assert.equal(pauseParam("?pause=999999"), DEMO_DURATION_MS - 1);
  assert.equal(pauseParam("?pause=-5"), null);
  assert.equal(pauseParam("?pause=abc"), null);
  assert.equal(pauseParam(""), null);
});

test("DemoClient held (a still): playing at rate 0, position fixed, no clock or beat running", () => {
  let now = 5000;
  const c = new DemoClient({ now: () => now, autoStart: false, listen: false });
  c._holdAt = 17600;
  c.start();
  assert.equal(c.playback.playing, true, "the views draw it as playing (no pause icon)");
  assert.equal(c.playback.rate, 0);
  now += 10000;
  assert.equal(c.positionMs(now), 17600);
  assert.equal(c._audioTimer, null);
  assert.equal(c._loopTimer, null);
  c.close();
});

test("cleanSettings keeps every setting the settings window's previews send", async () => {
  const { previewSettings, DEFAULTS } = await import("../electron/settings/renderer/model.mjs");
  const sent = previewSettings({ ...DEFAULTS });
  assert.ok(Object.keys(sent).length > 64, "more settings than the old cap");
  assert.deepEqual(cleanSettings(sent), sent, "every view option reaches the preview");
});

test("cleanSettings keeps the views' own lyric sizes, plain numbers only", () => {
  assert.deepEqual(cleanSettings({ lyrics_text_scale_views: { bubbles: 1.2, neon: "x", "Bad Key": 1, album: Infinity } }),
    { lyrics_text_scale_views: { bubbles: 1.2 } });
  assert.equal(cleanSettings({ lyrics_text_scale_views: [1] }), null);
  assert.equal(cleanSettings({ lyrics_text_scale_views: null }), null);
});

test("?embed=1 marks the home window's live preview of the real song", () => {
  assert.equal(isEmbed("?embed=1"), true);
  assert.equal(isEmbed("?embed=0"), false);
  assert.equal(isEmbed(""), false);
});

test("an embedded preview says it is settled once its song's lyrics are known, not while loading", async () => {
  const { previewSettled, tellWhenSettled } = await import("../web/shared/demo.js");
  const client = new AfterglowClient({ autoConnect: false });
  let told = 0;
  tellWhenSettled(client, () => told++);
  const track = { id: "t1", title: "Paper Lanterns", artist: "The Tidepools", duration_ms: 180000 };
  client._handle({ v: 1, type: "track", track });
  assert.equal(previewSettled(client), false, "a song with no lyrics message yet");
  client._handle({ v: 1, type: "lyrics", track_id: "t1", status: "loading" });
  assert.equal(told, 0, "still loading");
  client._handle({ v: 1, type: "lyrics", track_id: "old", status: "synced", lines: [] });
  assert.equal(told, 0, "the last song's lyrics");
  client._handle({ v: 1, type: "lyrics", track_id: "t1", status: "plain", plain: "Made-up words here" });
  assert.equal(told, 1);
  client._handle({ v: 1, type: "track", track: null });
  assert.equal(told, 1, "told once");
  const idle = new AfterglowClient({ autoConnect: false });
  assert.equal(previewSettled(idle), true, "nothing playing is settled");
  for (const status of ["synced", "instrumental", "not_found"]) {
    idle.track = track;
    idle.lyrics = { track_id: "t1", status };
    assert.equal(previewSettled(idle), true, status);
  }
});
