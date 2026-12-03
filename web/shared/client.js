// Afterglow WebSocket client (message format v1).
// Keeps the latest track / playback / lyrics / settings in memory, reconnects
// automatically, and answers "where are we in the song right now?".
//
//   import { AfterglowClient } from "./client.js";
//   const ag = new AfterglowClient();          // ws://127.0.0.1:8765/ws
//   ag.on("lyrics", () => ...);                // also: track, playback, settings, status, message
//   ag.positionMs()        // live playback position
//   ag.lyricsPositionMs()  // live position + lyrics_offset_ms (use this for lyric lookup)

export const DEFAULT_URL = "ws://127.0.0.1:8765/ws";

export class AfterglowClient {
  constructor({ url = DEFAULT_URL, reconnectMinMs = 500, reconnectMaxMs = 5000 } = {}) {
    this.url = url;
    this.reconnectMinMs = reconnectMinMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.track = null;      // Track object or null
    this.playback = null;   // {track_id, playing, position_ms, sampled_at_ms}
    this.lyrics = null;     // {track_id, status, lines, plain}
    this.settings = { lyrics_offset_ms: 0 };
    this.monitors = null;
    this.connected = false;
    this._handlers = {};
    this._ws = null;
    this._retry = reconnectMinMs;
    this._timer = null;
    this._closed = false;
    this.connect();
  }

  on(event, fn) {
    (this._handlers[event] ||= new Set()).add(fn);
    return () => this._handlers[event].delete(fn);
  }

  _emit(event, data) {
    for (const fn of this._handlers[event] || []) {
      try { fn(data, this); } catch (e) { console.error(e); }
    }
  }

  connect() {
    if (this._closed) return;
    clearTimeout(this._timer);
    let ws;
    try { ws = new WebSocket(this.url); } catch (e) { return this._scheduleReconnect(); }
    this._ws = ws;
    ws.onopen = () => {
      this._retry = this.reconnectMinMs;
      this.connected = true;
      this._emit("status", { connected: true });
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this._handle(msg);
    };
    ws.onclose = () => {
      if (this._ws !== ws) return;
      this.connected = false;
      this._emit("status", { connected: false });
      this._scheduleReconnect();
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  _scheduleReconnect() {
    if (this._closed) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.connect(), this._retry);
    this._retry = Math.min(this._retry * 2, this.reconnectMaxMs);
  }

  close() {
    this._closed = true;
    clearTimeout(this._timer);
    if (this._ws) this._ws.close();
  }

  _handle(msg) {
    // Unknown types / fields are ignored: format v1 only ever adds.
    switch (msg.type) {
      case "track": this.track = msg.track; break;
      case "playback": this.playback = msg; break;
      case "lyrics": this.lyrics = msg; break;
      case "settings": this.settings = { ...this.settings, ...msg }; break;
      case "monitors": this.monitors = msg; break;
    }
    this._emit(msg.type, msg);
    this._emit("message", msg);
  }

  // Live playback position in ms (null if nothing has been received).
  positionMs(now = Date.now()) {
    const p = this.playback;
    if (!p) return null;
    return p.playing ? p.position_ms + (now - p.sampled_at_ms) : p.position_ms;
  }

  get lyricsOffsetMs() { return this.settings.lyrics_offset_ms || 0; }

  // Position to look lyrics up with: live position + lyrics_offset_ms.
  lyricsPositionMs(now = Date.now()) {
    const p = this.positionMs(now);
    return p === null ? null : p + this.lyricsOffsetMs;
  }

  // Synced lines, only if they belong to the track currently playing.
  get syncedLines() {
    const l = this.lyrics;
    if (!l || l.status !== "synced") return [];
    if (this.track && l.track_id !== this.track.id) return [];
    return l.lines || [];
  }
}
