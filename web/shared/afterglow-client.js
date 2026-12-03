// Afterglow WebSocket client, shared by every view.
// Keeps the latest state from the server and computes the live position.
//
//   const ag = new AfterglowClient();
//   ag.addEventListener("track", () => ...);   // also: playback, lyrics,
//   ag.position();                              // settings, monitors, debug,
//                                               // connection
export class AfterglowClient extends EventTarget {
  constructor({ url, topics = [] } = {}) {
    super();
    this.url = url || `ws://${location.host}/ws`;
    this.topics = topics;
    this.connected = false;
    this.track = null;
    this.playback = null;
    this.lyrics = null;
    this.settings = { lyrics_offset_ms: 0 };
    this.monitors = null;
    this._retryMs = 500;
    this._connect();
  }

  // Live playback position in ms, interpolated from the last playback message.
  position(now = Date.now()) {
    const p = this.playback;
    if (!p) return 0;
    let pos = p.position_ms + (p.playing ? now - p.sampled_at_ms : 0);
    const dur = this.track && this.track.duration_ms;
    if (dur) pos = Math.min(pos, dur);
    return Math.max(0, pos);
  }

  // Position to use for lyric timing (includes the shared [ / ] offset).
  lyricPosition(now = Date.now()) {
    return this.position(now) + (this.settings.lyrics_offset_ms || 0);
  }

  setLyricsOffset(ms) {
    this._send({ v: 1, type: "set_offset", lyrics_offset_ms: Math.round(ms) });
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  _connect() {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this._retryMs = 500;
      if (this.topics.length) this._send({ v: 1, type: "subscribe", topics: this.topics });
      this.dispatchEvent(new Event("connection"));
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      switch (msg.type) {
        case "track": this.track = msg.track; break;
        case "playback": this.playback = msg; break;
        case "lyrics": this.lyrics = msg; break;
        case "settings": this.settings = msg; break;
        case "monitors": this.monitors = msg; break;
        case "debug": break;
        default: return; // unknown types are ignored (forward compatible)
      }
      this.dispatchEvent(new CustomEvent(msg.type, { detail: msg }));
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      if (was) this.dispatchEvent(new Event("connection"));
      setTimeout(() => this._connect(), this._retryMs);
      this._retryMs = Math.min(this._retryMs * 2, 5000);
    };
    ws.onerror = () => ws.close();
  }
}
