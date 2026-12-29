// Demo mode: a view opened with ?demo=1 plays a built-in made-up song (demosong.js) from a fake
// client instead of the backend's feed, looping, with no music playing and nothing sent anywhere.
// The settings window uses it for its live previews.
//
//   import { createClient } from "../../shared/demo.js";
//   const ag = createClient();   // an AfterglowClient, or a DemoClient with ?demo=1
//
// A page that embeds a demo view (an iframe) can talk to it with postMessage:
//   { type: "afterglow-demo", settings: {...} }   the look settings to show (lyrics_font, ...)
//   { type: "afterglow-demo", paused: true|false } stop or restart the song (and the beat)
//   { type: "afterglow-demo", suspended: true|false } also stop or restart the view's motion
// URL: ?demo=1, plus &clear=1 for a see-through page (see hidePlayerChrome) and &pause=<ms> to
// hold the song at that point (a still picture of the view; with &still=1 the views skip their motion).
// Only the embedding page (window.parent) is listened to. Nothing goes the other way except
// { type: "afterglow-demo-ready" } once the view's client exists, so the parent can send settings.
// An ?embed=1 view (the real song) tells its parent { type: "afterglow-preview-settled" } once it
// knows the song's lyrics (or that nothing is playing), so Home can keep it hidden until then
// rather than flash "Loading lyrics…" while the app starts.

import { AfterglowClient } from "./client.js";
import { displayLines } from "./timing.js";
import { attachWallpaperGlow, isWallpaper } from "./wallpaper-glow.js";
import { DEMO_TRACK, DEMO_DURATION_MS, DEMO_LINES, demoLyrics } from "./demosong.js";

export const DEMO_MESSAGE = "afterglow-demo";
export const START_AT_MS = DEMO_LINES[0][0]; // the first line: never a moment without words
export const BEAT_MS = 535; // about 112 beats a minute
const AUDIO_MS = 66; // 15 audio frames a second: plenty for a preview
const MAX_KEYS = 512; // far above the settings count (about 110 with every view's look options), still bounded

// ?demo=1 (any value but "0").
export function isDemo(search = typeof location !== "undefined" ? location.search : "") {
  try {
    const v = new URLSearchParams(search || "").get("demo");
    return v !== null && v !== "0";
  } catch {
    return false;
  }
}

// The client a view should use: a DemoClient in demo mode, else the real AfterglowClient.
// ?embed=1 (the home window's live preview of the real song): the real client, without the
// player bar and other controls, like a demo.
export function isEmbed(search = typeof location !== "undefined" ? location.search : "") {
  try {
    return new URLSearchParams(search || "").get("embed") === "1";
  } catch {
    return false;
  }
}

export const PREVIEW_SETTLED = "afterglow-preview-settled";

// True once the client has heard from the backend and has something other than "loading" to
// show: the current song's lyrics (any status but loading), or no song at all.
export function previewSettled(client) {
  const { track, lyrics } = client;
  if (!track) return true;
  return !!lyrics && lyrics.track_id === track.id && lyrics.status !== "loading";
}

// Calls `done` once, the first time the client settles (previewSettled) after a backend message.
export function tellWhenSettled(client, done) {
  let told = false;
  client.on("message", () => {
    if (told || !previewSettled(client)) return;
    told = true;
    done();
  });
}

// Keep the client and its events faithful to v1. Only the display timeline groups voices.
class LookClient extends AfterglowClient {
  get syncedLines() { return displayLines(super.syncedLines); }
}

// ?wallpaper=1 (Mac lock screen mode): the client also carries the glow (wallpaper-glow.js) as
// `client.wallpaperGlow`. It draws on its own frame loop, or with { wallpaperGlow: "manual" } only
// when the look calls client.wallpaperGlow.draw() in its own frame.
export function createClient({ wallpaperGlow, ...options } = {}) {
  if (isDemo()) return new DemoClient(options);
  // The lock screen is a picture with nothing to click: no player bar there either.
  if ((isEmbed() || isWallpaper()) && typeof document !== "undefined") hidePlayerChrome(document);
  const client = new LookClient(options);
  if (isEmbed() && typeof window !== "undefined" && window.parent && window.parent !== window) {
    tellWhenSettled(client, () => {
      try { window.parent.postMessage({ type: PREVIEW_SETTLED }, "*"); } catch { /* ignore */ }
    });
  }
  if (isWallpaper() && typeof document !== "undefined") {
    client.wallpaperGlow = attachWallpaperGlow(client, { ownLoop: wallpaperGlow !== "manual" });
  }
  return client;
}

// Settings from the embedding page, cleaned: plain values only (string, finite number, boolean),
// snake_case keys, no `monitors`, `type` or `v`, and no more than MAX_KEYS keys. The one object
// kept is `lyrics_text_scale_views` (view name to a number), the views' own lyric sizes. The views check each value
// themselves (prefs.js), as they do for the backend's.
export function cleanSettings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (n >= MAX_KEYS) break;
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(k) || k === "monitors" || k === "type" || k === "v") continue;
    if (k === "lyrics_text_scale_views") {
      const sizes = scaleViews(v);
      if (sizes) { out[k] = sizes; n++; }
      continue;
    }
    const ok = typeof v === "boolean" || (typeof v === "string" && v.length <= 64) || (typeof v === "number" && Number.isFinite(v));
    if (!ok) continue;
    out[k] = v;
    n++;
  }
  return n ? out : null;
}

function scaleViews(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = {};
  for (const [view, n] of Object.entries(v).slice(0, 32)) {
    if (/^[a-z][a-z0-9_]{0,31}$/.test(view) && typeof n === "number" && Number.isFinite(n)) out[view] = n;
  }
  return out;
}

// ?pause=<ms>: where to hold the song (inside it), else null.
export function pauseParam(search) {
  try {
    const raw = new URLSearchParams(search || "").get("pause");
    if (raw === null || !/^\d{1,6}$/.test(raw)) return null;
    return Math.min(Number(raw), DEMO_DURATION_MS - 1);
  } catch {
    return null;
  }
}

// Where the song is at `now`, given when it (re)started: loops over the song's length.
export function demoPosition(startedAt, now, duration = DEMO_DURATION_MS) {
  const d = Math.max(1, duration);
  const p = (now - startedAt) % d;
  return p < 0 ? p + d : p;
}

// The audio frame at song position `pos`: a soft level and a beat every BEAT_MS.
export function demoAudio(pos, lastBeatIndex) {
  const index = Math.floor(pos / BEAT_MS);
  const since = pos - index * BEAT_MS;
  const level = Math.max(0, Math.min(1, 0.32 + 0.4 * Math.exp(-since / 180) + 0.08 * Math.sin(pos / 1300)));
  return { level: Math.round(level * 1000) / 1000, beat: index !== lastBeatIndex, index };
}

// A preview has nothing to control: no player bar, no quick panel, no cursor. With &clear=1 the
// page itself is see-through, so a preview can melt into the page around it (a view's own
// background layers, e.g. album art, still show).
const CHROME_CSS = ".ag-cb, .ag-qp { display: none !important; } html.ag-demo, html.ag-demo * { cursor: none !important; }"
  + " html.ag-clear, html.ag-clear body { background: transparent !important; }"
  + " html.ag-suspended *, html.ag-suspended *::before, html.ag-suspended *::after { animation-play-state: paused !important; }";
function hidePlayerChrome(doc) {
  doc.documentElement.classList.add("ag-demo");
  try {
    if (new URLSearchParams(doc.location.search).get("clear") === "1") doc.documentElement.classList.add("ag-clear");
  } catch { /* no location */ }
  if (doc.getElementById("ag-demo-css")) return;
  const style = doc.createElement("style");
  style.id = "ag-demo-css";
  style.textContent = CHROME_CSS;
  (doc.head || doc.documentElement).append(style);
}

// A still has drawn itself by then: stop everything that moves (CSS animations and the view's
// animation-frame loop), so a page of still pictures costs nothing while it is shown.
export const FREEZE_AFTER_MS = 2500;
function freezePage(doc, win) {
  const style = doc.createElement("style");
  style.textContent = "*, *::before, *::after { animation-play-state: paused !important; transition: none !important; }";
  (doc.head || doc.documentElement).append(style);
  try { for (const a of doc.getAnimations()) a.pause(); } catch { /* older engine */ }
  win.requestAnimationFrame = () => 0; // the loop asks for its next frame and never gets it
  for (const v of doc.querySelectorAll("video")) { try { v.pause(); } catch { /* ignore */ } }
}

// Keep one pending callback per stopped loop and resume it on the next real refresh.
// Install this only when a running embedded preview first loses focus.
function suspendFrames(win) {
  const request = win.requestAnimationFrame.bind(win);
  const cancel = win.cancelAnimationFrame.bind(win);
  let suspended = false;
  let nextId = 0;
  const waiting = new Map();
  const schedule = (id, entry) => {
    entry.nativeId = request((now) => {
      waiting.delete(id);
      entry.callback(now);
    });
  };
  win.requestAnimationFrame = (callback) => {
    const id = --nextId;
    const entry = { callback, nativeId: null };
    waiting.set(id, entry);
    if (!suspended) schedule(id, entry);
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    if (id >= 0) cancel(id);
    const entry = waiting.get(id);
    if (entry?.nativeId != null) cancel(entry.nativeId);
    waiting.delete(id);
  };
  return (pause) => {
    if (pause === suspended) return;
    suspended = pause;
    for (const [id, entry] of waiting) {
      if (pause) {
        cancel(entry.nativeId);
        entry.nativeId = null;
      } else schedule(id, entry);
    }
  };
}

export class DemoClient extends LookClient {
  // now: the clock (tests pass a fake one). autoStart: start on the next task, after the view
  // has attached its handlers (the real client's first messages also come later).
  // listen: follow postMessage from the embedding page.
  constructor({ now = () => Date.now(), autoStart = true, listen = true, settings = null } = {}) {
    super({ autoConnect: false, guardPosition: true });
    this.demo = true;
    this._now = now;
    this._startedAt = now();
    this._pausedAt = null;
    this._loopTimer = null;
    this._audioTimer = null;
    this._beat = -1;
    this._initialSettings = cleanSettings(settings) || {};
    this._holdAt = pauseParam(typeof location !== "undefined" ? location.search : "");
    this._lyricsMsg = { v: 1, type: "lyrics", ...demoLyrics() };
    if (listen && typeof window !== "undefined" && window.parent && window.parent !== window) {
      this._onWindowMessage = (e) => this.handleParentMessage(e.data, e.source);
      window.addEventListener("message", this._onWindowMessage);
    }
    if (typeof document !== "undefined") hidePlayerChrome(document);
    if (autoStart) setTimeout(() => this.start(), 0);
  }

  // Never opens a socket and never sends: the demo changes nothing outside the page.
  connect() {}
  _send() { return false; }

  // From the embedding page only.
  handleParentMessage(data, source) {
    if (typeof window !== "undefined" && source !== window.parent) return;
    if (!data || typeof data !== "object" || data.type !== DEMO_MESSAGE) return;
    const s = cleanSettings(data.settings);
    if (s) this._handle({ v: 1, type: "settings", ...s });
    if (typeof data.suspended === "boolean" && this._holdAt === null) this.suspend(data.suspended);
    else if (data.paused === true) this.pause();
    else if (data.paused === false) this.resume();
  }

  suspend(paused) {
    if (typeof window !== "undefined" && typeof document !== "undefined") {
      if (paused) this._suspendFrames ??= suspendFrames(window);
      this._suspendFrames?.(paused);
      document.documentElement.classList.toggle("ag-suspended", paused);
    }
    if (paused) this.pause();
    else this.resume();
  }

  start() {
    if (this._closed) return;
    this.connected = true;
    this._emit("status", { connected: true });
    this._handle({ v: 1, type: "settings", lyrics_offset_ms: 0, ...this._initialSettings });
    this._handle({ v: 1, type: "track", track: { ...DEMO_TRACK, palette: [...DEMO_TRACK.palette] } });
    this._handle(this._lyricsMsg);
    this._handle({
      v: 1, type: "status", source_app: DEMO_TRACK.source_app, track_title: DEMO_TRACK.title,
      track_artist: DEMO_TRACK.artist, lyrics_status: "synced", lyrics_source: "demo",
    });
    // start on the first line, so a preview shows words at once (no silent intro)
    this._startedAt = this._now() - START_AT_MS;
    if (this._holdAt !== null) {
      this._pausedAt = this._holdAt; // a still: no clock, no beat
      this._sendPlayback("");
      if (typeof document !== "undefined") this._freezeTimer = setTimeout(() => freezePage(document, window), FREEZE_AFTER_MS);
    } else {
      this._sendPlayback("");
      this._scheduleLoop();
      this._startAudio();
    }
    if (typeof window !== "undefined" && window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: "afterglow-demo-ready" }, "*"); } catch { /* ignore */ }
    }
  }

  get paused() { return this._pausedAt !== null; }

  // Song position (no offset, no lead), looping.
  demoPositionMs(now = this._now()) {
    if (this._pausedAt !== null) return this._pausedAt;
    return demoPosition(this._startedAt, now);
  }

  pause() {
    if (this._pausedAt !== null || this._closed) return;
    this._pausedAt = this.demoPositionMs();
    clearTimeout(this._loopTimer);
    clearInterval(this._audioTimer);
    this._audioTimer = null;
    this._sendPlayback("pause");
  }

  resume() {
    if (this._pausedAt === null || this._closed) return;
    this._startedAt = this._now() - this._pausedAt;
    this._pausedAt = null;
    this._sendPlayback("play");
    this._scheduleLoop();
    this._startAudio();
  }

  close() {
    clearTimeout(this._freezeTimer);
    clearTimeout(this._loopTimer);
    clearInterval(this._audioTimer);
    if (this._onWindowMessage) window.removeEventListener("message", this._onWindowMessage);
    super.close();
  }

  _sendPlayback(reason) {
    const now = this._now();
    const held = this._holdAt !== null && this._pausedAt === this._holdAt; // a still: "playing", standing still
    const playing = this._pausedAt === null || held;
    this._handle({
      v: 1, type: "playback", track_id: DEMO_TRACK.id, playing,
      position_ms: Math.round(this.demoPositionMs(now)), sampled_at_ms: now,
      controls: { play_pause: false, next: false, previous: false, seek: false, shuffle: false, repeat: false },
      shuffle: null, repeat: null, rate: playing && !held ? 1 : 0, reason,
    });
  }

  // At the end of the song: back to the start, as a seek (the views restart cleanly).
  _scheduleLoop() {
    clearTimeout(this._loopTimer);
    if (this._closed || this._pausedAt !== null) return;
    const left = DEMO_DURATION_MS - this.demoPositionMs();
    this._loopTimer = setTimeout(() => {
      this._startedAt = this._now() - START_AT_MS; // back to the first line, not the silent start
      this._sendPlayback("seek");
      this._scheduleLoop();
    }, Math.max(50, left));
  }

  _startAudio() {
    clearInterval(this._audioTimer);
    this._audioTimer = setInterval(() => {
      const a = demoAudio(this.demoPositionMs(), this._beat);
      this._beat = a.index;
      this._handle({ v: 1, type: "audio", level: a.level, beat: a.beat });
    }, AUDIO_MS);
  }
}
