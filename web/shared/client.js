// Afterglow WebSocket client (message format v1). ES module, no dependencies.
// Keeps the latest track / playback / lyrics / settings / audio / monitors
// messages, reconnects with backoff, and answers "where are we in the song?".
//
//   import { AfterglowClient } from "../../shared/client.js";
//   const ag = new AfterglowClient();
//   ag.onLyrics = (msg, ag) => ...;          // onTrack onPlayback onLyrics onSettings
//   ag.on("audio", (msg) => ...);            //   onAudio onMonitors onStatus onBackendStatus
//   ag.control("play_pause");                // control("seek", ms), setSettings({...})
//   const pos = ag.livePositionMs();         // use this for lyric lookup (song position + built-in lead + user offset)
//   ag.setOffset(ag.lyricsOffsetMs - 50);    // shared across all screens
//
// Event payloads are the full v1 message ({v, type, ...}); the latest message
// of each type is also kept on the client: ag.track (the Track object or
// null), ag.playback, ag.lyrics, ag.settings, ag.audio, ag.monitors (messages).
// The server's own `status` message is kept as ag.backendStatus and emitted as
// "backendStatus" / onBackendStatus only; the "status" event is the connection
// event {connected} and never carries a server message.
// Unknown message types and unknown fields are ignored.

export const FALLBACK_URL = "ws://127.0.0.1:8765/ws";
export const DEFAULT_URL = FALLBACK_URL; // kept for older imports
export const MAX_OFFSET_MS = 10000;

const EVENTS = ["track", "playback", "lyrics", "settings", "audio", "monitors", "status", "backendStatus"];

// Hosts a ?ws= override may point at: this computer only.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// A ?ws= value we follow: ws:// or wss:// on a loopback host. Anything else
// (another computer, a website, another scheme) returns null, so a link can't
// point a view at an outside server.
export function loopbackWsUrl(raw) {
  try {
    const u = new URL(raw);
    if ((u.protocol === "ws:" || u.protocol === "wss:") && LOOPBACK_HOSTS.has(u.hostname)) return raw;
  } catch { /* not a URL */ }
  return null;
}

// Where to connect. ?ws=<url> wins when it is a loopback ws:// or wss:// URL
// (ignored otherwise). When the page is served over http(s) use the page's
// own host (ws:// or wss://), otherwise 127.0.0.1:8765. Safe in Node (no
// window/location): pass `loc` ({protocol, host, search}) to simulate a page.
export function resolveUrl(loc = typeof location !== "undefined" ? location : null) {
  if (loc) {
    try {
      const q = new URLSearchParams(loc.search || "").get("ws");
      const ok = q ? loopbackWsUrl(q) : null;
      if (ok) return ok;
    } catch { /* ignore */ }
    if (loc.protocol === "http:" || loc.protocol === "https:") {
      return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws`;
    }
  }
  return FALLBACK_URL;
}

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

// Built-in lyrics lead, in ms (positive = lyrics shown earlier), applied on
// top of the user's lyrics_offset_ms, so an offset of 0 is right for most
// setups. Measured end to end (tests/latency, tools/lyric_source_offsets.py,
// the backend's recordings; README "Timing"): without it a new line showed
// about 90 ms after it was heard on a typical 60 Hz screen with wired audio
// and the words inside a line about 30 ms after. People notice lyrics that
// come late far sooner than lyrics that come early, so this aims slightly
// early: line starts near 0, words 40-75 ms ahead. The same for both lyric
// sources (LRCLIB and AMLL differ by about 30 ms on average) and every view.
export const LYRICS_LEAD_MS = 80;

// The built-in lead for a lyrics message: LYRICS_LEAD_MS for synced lyrics,
// 0 for anything else (nothing is timed).
export function builtInLeadMs(lyrics) {
  return lyrics && lyrics.status === "synced" ? LYRICS_LEAD_MS : 0;
}

export class AfterglowClient {
  // options: url, topics (e.g. ["debug"]), reconnectMinMs, reconnectMaxMs,
  //          autoConnect (default true), guardPosition (default true: the lyric
  //          position never moves backward without a real seek), WebSocketImpl,
  //          wallClock / monoClock (ms; default Date.now / performance.now, for tests)
  constructor({
    url,
    topics = [],
    reconnectMinMs = 500,
    reconnectMaxMs = 5000,
    autoConnect = true,
    guardPosition = true,
    WebSocketImpl,
    wallClock,
    monoClock,
  } = {}) {
    this._wall = wallClock || (() => Date.now());
    const perf = typeof performance !== "undefined" && performance && typeof performance.now === "function";
    this._mono = monoClock || (perf ? () => performance.now() : () => Date.now());
    this._anchor = null; // {wall, mono}: the wall clock at the last playback message, and performance.now() then
    this.guardPosition = !!guardPosition;
    this.guardStats = { holds: 0, lastHoldMs: 0 };
    this._g = null;          // position guard state
    this._hasReason = false; // backend sends playback.reason
    this.url = url || resolveUrl();
    this.topics = topics;
    this.reconnectMinMs = reconnectMinMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this._WS = WebSocketImpl || (typeof WebSocket !== "undefined" ? WebSocket : null);

    this.track = null;      // Track object or null (nothing playing)
    this.playback = null;   // {track_id, playing, position_ms, sampled_at_ms, rate, reason, ...}
    this.karaoke = null;
    this.lyrics = null;     // {track_id, status, lines, plain}
    this.settings = { lyrics_offset_ms: 0 };
    this.audio = null;      // {level, beat}
    this.monitors = null;   // {all_enabled, monitors: [...]}
    this.backendStatus = null; // the server's `status` message
    this.connected = false;

    this.onTrack = null;
    this.onPlayback = null;
    this.onLyrics = null;
    this.onSettings = null;
    this.onAudio = null;
    this.onMonitors = null;
    this.onStatus = null;   // {connected: bool} (connection only)
    this.onBackendStatus = null; // the server's `status` message

    this._listeners = {};
    this._ws = null;
    this._retry = reconnectMinMs;
    this._timer = null;
    this._closed = false;
    if (autoConnect) this.connect();
  }

  // Subscribe to "track" | "playback" | "lyrics" | "settings" | "audio" |
  // "monitors" | "status" (connection) | "backendStatus" | "message" (every message). Returns an unsubscribe fn.
  on(event, fn) {
    (this._listeners[event] ||= new Set()).add(fn);
    return () => this._listeners[event].delete(fn);
  }

  _emit(event, data) {
    const direct = EVENTS.includes(event) ? this["on" + event[0].toUpperCase() + event.slice(1)] : null;
    const fns = [];
    if (typeof direct === "function") fns.push(direct);
    if (this._listeners[event]) fns.push(...this._listeners[event]);
    for (const fn of fns) {
      try { fn(data, this); } catch (e) { console.error(e); }
    }
  }

  connect() {
    if (this._closed || !this._WS) return;
    clearTimeout(this._timer);
    let ws;
    try { ws = new this._WS(this.url); } catch { return this._scheduleReconnect(); }
    this._ws = ws;
    ws.onopen = () => {
      if (this._ws !== ws) return;
      this._retry = this.reconnectMinMs;
      this.connected = true;
      if (this.topics.length) this.subscribe(this.topics);
      this._emit("status", { connected: true });
    };
    ws.onmessage = (ev) => {
      if (this._ws !== ws) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg && typeof msg === "object") this._handle(msg);
    };
    ws.onclose = () => {
      if (this._ws !== ws) return;
      this._ws = null;
      const was = this.connected;
      this.connected = false;
      this.karaoke = null;
      if (was) this._emit("status", { connected: false });
      this._scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch { /* ignore */ } };
  }

  _scheduleReconnect() {
    if (this._closed) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.connect(), this._retry);
    this._retry = Math.min(this._retry * 2, this.reconnectMaxMs); // exponential backoff
  }

  close() {
    this._closed = true;
    clearTimeout(this._timer);
    const ws = this._ws;
    this._ws = null;
    this.karaoke = null;
    if (ws) { try { ws.close(); } catch { /* ignore */ } }
    if (this.connected) {
      this.connected = false;
      this._emit("status", { connected: false });
    }
  }

  _handle(msg) {
    switch (msg.type) {
      case "track": this.track = msg.track || null; break;
      case "playback": this._notePlayback(msg); this._anchorClock(); this.playback = msg; break;
      case "karaoke": this.karaoke = msg; break;
      case "lyrics": this.lyrics = msg; break;
      case "settings": this.settings = { ...this.settings, ...msg }; break;
      case "audio": this.audio = msg; break;
      case "monitors": this.monitors = msg; break;
      case "status": this.backendStatus = msg; break;
      default: break; // unknown types: still offered to "message" listeners
    }
    // The server's "status" must not reach "status" listeners (connection events).
    if (msg.type === "status") this._emit("backendStatus", msg);
    else if (typeof msg.type === "string") this._emit(msg.type, msg);
    this._emit("message", msg);
  }

  _send(obj) {
    const ws = this._ws;
    if (!ws || ws.readyState !== 1) return false;
    ws.send(JSON.stringify({ v: 1, ...obj }));
    return true;
  }

  // Ask for opt-in streams, e.g. ["debug"].
  subscribe(topics) {
    return this._send({ type: "subscribe", topics });
  }

  // Set the shared lyrics offset (ms, clamped to +-10000) for every screen.
  // Positive shows lyrics earlier. The new value is applied locally at once and
  // confirmed by the server's settings message. Returns the offset now in
  // effect: the new one when it was sent, the unchanged current one when the
  // socket was not open (so a view's "Lyrics offset +150 ms" says what is on).
  setOffset(ms) {
    const value = Math.round(clamp(Number(ms) || 0, -MAX_OFFSET_MS, MAX_OFFSET_MS));
    if (!this._send({ type: "set_offset", lyrics_offset_ms: value })) return this.lyricsOffsetMs;
    this.settings = { ...this.settings, lyrics_offset_ms: value };
    this._g = null;
    return value;
  }

  // Control the player: "play_pause" | "next" | "previous" | "seek" (with
  // positionMs) | "shuffle" | "repeat" | "volume" (with the level, 0..1, as the
  // second argument). Returns false when not sent.
  control(action, positionMs) {
    if (typeof action !== "string" || !action) return false;
    const msg = { type: "control", action };
    if (action === "seek") {
      const n = Number(positionMs);
      if (!Number.isFinite(n)) return false;
      msg.position_ms = Math.max(0, Math.round(n));
    } else if (action === "volume") {
      const n = Number(positionMs);
      if (positionMs === null || positionMs === undefined || !Number.isFinite(n)) return false;
      msg.level = Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000;
    }
    return this._send(msg);
  }

  // Change any subset of the backend settings, e.g. {glow_enabled: false} or
  // {monitors: {<id>: {view: "neon"}}}. The result comes back as settings/monitors.
  setSettings(partial) {
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) return false;
    return this._send({ type: "set_settings", settings: partial });
  }

  setKaraoke(enabled) {
    return this.karaoke?.available === true && this._send({ type: "set_karaoke", enabled: !!enabled });
  }

  setSingerLevel(level) {
    if (level === null || level === undefined || typeof level === "boolean") return false;
    if (typeof level === "string" && !level.trim()) return false;
    const n = Number(level);
    if (!Number.isFinite(n)) return false;
    return this.karaoke?.available === true && this._send({ type: "set_karaoke", singer_level: Math.round(clamp(n, 0, 100)) });
  }

  get lyricsOffsetMs() { return this.settings.lyrics_offset_ms || 0; }

  get songOffsetMs() {
    return this.track?.song_key ? this.settings.song_offsets_ms?.[this.track.song_key] || 0 : 0;
  }

  nudgeSongTiming(delta) {
    const key = this.track?.song_key;
    if (!key) return;
    const ms = delta === null ? 0 : Math.max(-5000, Math.min(5000, this.songOffsetMs + delta));
    if (ms === this.songOffsetMs || !this.setSettings({ song_offsets_ms: { [key]: ms } })) return;
    const offsets = { ...this.settings.song_offsets_ms, [key]: ms };
    if (!ms) delete offsets[key];
    this.settings = { ...this.settings, song_offsets_ms: offsets };
    this._emit("settings", this.settings);
  }

  // Built-in lead for the lyrics now shown (LYRICS_LEAD_MS for synced lyrics
  // of the current track, else 0).
  get builtInLeadMs() {
    return this.syncedLines.length ? builtInLeadMs(this.lyrics) : 0;
  }

  // Everything added to the song position for lyric timing: the built-in
  // lead plus the global and per-song offsets. Positive shows lyrics earlier.
  get lyricsShiftMs() { return this.builtInLeadMs + this.lyricsOffsetMs + this.songOffsetMs; }

  // The wall clock (Date.now() terms, like sampled_at_ms) for interpolating
  // the position: read at each playback message and carried on with
  // performance.now() in between, so a jump of the PC's clock (time sync, a
  // manual change) can't move the lyrics; the backend re-anchors views on the
  // new clock with a fresh message.
  nowMs() {
    const a = this._anchor;
    return a ? a.wall + (this._mono() - a.mono) : this._wall();
  }

  _anchorClock() {
    // Date.now() on arrival (not the message's own time: a message delivered
    // late to a busy page must still be read on the current clock).
    this._anchor = { wall: this._wall(), mono: this._mono() };
  }

  // Live playback position in ms: interpolated while playing (at the
  // message's `rate`, 1 when absent), clamped to [0, duration] when the
  // duration is known. No lyrics offset. 0 before the first playback message.
  // `now`: a wall-clock time (Date.now() terms); default nowMs().
  positionMs(now = this.nowMs()) {
    const p = this.playback;
    if (!p) return 0;
    const rate = typeof p.rate === "number" && Number.isFinite(p.rate) ? p.rate : 1;
    let pos = p.playing ? p.position_ms + (now - p.sampled_at_ms) * rate : p.position_ms;
    const dur = this.track && this.track.duration_ms;
    if (dur) pos = Math.min(pos, dur);
    return Math.max(pos, 0);
  }

  get presentationDelayMs() {
    const k = this.karaoke;
    return k?.state === "on" && this.playback?.playing && k.track_id === this.playback.track_id
      && Number.isFinite(k.delay_ms) ? k.delay_ms : 0;
  }

  // Position at the speakers. The player bar and seek actions use positionMs().
  audiblePositionMs(now = this.nowMs()) { return this.positionMs(now - this.presentationDelayMs); }

  _notePlayback(msg) {
    if ("reason" in msg) this._hasReason = true;
    const g = this._g;
    if (!g) return;
    if (msg.reason === "seek") this._g = null;                    // follow at once
    else if (msg.reason === "play" || msg.reason === "pause"
      || (this.playback && !!this.playback.playing !== !!msg.playing)) g.holdStart = null; // play/pause: restart timer only
  }

  // Position to look lyrics up with: positionMs() + lyricsShiftMs (the
  // built-in lead and both offsets). The guard resets on a seek, track change,
  // or timing adjustment.
  livePositionMs(now = this.nowMs()) {
    const offset = this.lyricsShiftMs;
    const delay = this.presentationDelayMs;
    const raw = this.audiblePositionMs(now) + offset;
    if (!this.guardPosition || !this.playback) return raw;
    const tid = this.playback.track_id ?? (this.track && this.track.id) ?? null;
    let g = this._g;
    const reset = () => { this._g = { tid, offset, delay, high: raw, holdStart: null, now }; return raw; };
    if (!g || g.tid !== tid || g.offset !== offset || g.delay !== delay) return reset();
    if (now < g.now) return raw;                                   // out-of-order query time: not a live clock
    g.now = now;
    if (raw >= g.high) { g.high = raw; g.holdStart = null; return raw; }
    const behind = g.high - raw;
    if (!this.playback.playing) return reset();                    // paused: a seek
    if (!this._hasReason && behind > 1500) return reset();         // no reason field: big jump is a seek
    if (this.positionMs(now) <= 1500 && behind > 1500) return reset();             // restarted from near 0 (repeat)
    if (g.holdStart === null) g.holdStart = now;
    if (now - g.holdStart > 2500) return reset();                  // never hide a real change forever
    this.guardStats.holds++;
    this.guardStats.lastHoldMs = behind;
    return g.high;
  }

  lyricsPositionMs(now = this.nowMs()) { return this.livePositionMs(now); }

  // Synced lines, only if they belong to the track currently shown.
  get syncedLines() {
    const l = this.lyrics;
    if (!l || l.status !== "synced") return [];
    if (this.track && l.track_id !== this.track.id) return [];
    return l.lines || [];
  }
}
