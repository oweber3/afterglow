'use strict';
// WebSocket feed client for the main process. Reconnects on its own.
// Emits 'open', 'close', 'message' (every message) and '<type>' per message type.

const { EventEmitter } = require('node:events');

class FeedClient extends EventEmitter {
  constructor(url, { WebSocketImpl = globalThis.WebSocket, minDelayMs = 500, maxDelayMs = 5000 } = {}) {
    super();
    this.url = url;
    this.WebSocketImpl = WebSocketImpl;
    this.minDelayMs = minDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.delay = minDelayMs;
    this.ws = null;
    this.timer = null;
    this.stopped = true;
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // already closed
      }
      this.ws = null;
    }
  }

  get connected() {
    return Boolean(this.ws && this.ws.readyState === 1);
  }

  // Send a message object. Returns false if not connected (it is not queued).
  send(msg) {
    if (!this.connected) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  connect() {
    if (this.stopped) return;
    let ws;
    try {
      ws = new this.WebSocketImpl(this.url);
    } catch {
      this.retry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.delay = this.minDelayMs;
      this.emit('open');
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
      this.emit('message', msg);
      this.emit(msg.type, msg);
    };
    ws.onerror = () => {}; // 'close' follows
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.emit('close');
      this.retry();
    };
  }

  retry() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, this.maxDelayMs);
  }
}

module.exports = { FeedClient };
