'use strict';
// System audio for the backend on a Mac (README "Audio from the desktop app").
//
// macOS gives the Python backend no loopback of what the speakers play, so
// the app captures it (electron/audio/: a hidden window with getDisplayMedia
// and Electron's `audio: 'loopback'`, a Core Audio tap on macOS 14.2+) and
// sends the samples to the backend's `/audio-in` WebSocket. The backend runs
// its usual level/beat analysis on them and sends the same `audio` messages as
// on Windows.
//
// This class is the plumbing between the two, without Electron (tested in
// test/audiofeed.test.js):
//   backend -> app  {"type": "audio_capture", "on": true|false}  start/stop the capture
//   app -> backend  binary frames: float32 little-endian mono at 48 kHz
//   app -> backend  {"type": "audio_capture_state", "state": "capturing"|"stopped"|"denied"|"failed"}
//
// `capture` is { start(), stop() }; it reports back through feed.samples(buf)
// and feed.state(name). The backend asks for audio only while a song is
// loaded and a view is connected, so the capture (and macOS's "recording"
// indicator) is off the rest of the time.

const { FeedClient } = require('./feed');

const SAMPLE_RATE = 48000;
const RETRY_FAILED_MS = 3000; // a capture that broke while wanted is tried again after this
const MAX_BUFFERED_BYTES = 64 * 1024; // ~0.33 s of audio waiting to be sent: drop instead of queueing

class AudioFeed {
  constructor({ url, capture, log = () => {}, WebSocketImpl, retryMs = RETRY_FAILED_MS,
    maxBufferedBytes = MAX_BUFFERED_BYTES, ClientImpl = FeedClient } = {}) {
    this.capture = capture;
    this.log = log;
    this.retryMs = retryMs;
    this.maxBufferedBytes = maxBufferedBytes;
    this.client = new ClientImpl(url, WebSocketImpl ? { WebSocketImpl } : undefined);
    this.wanted = false; // the backend asked for audio
    this.capturing = false; // capture.start() called and not stopped since
    this.lastState = 'stopped';
    this.sent = 0; // samples sent
    this.dropped = 0; // samples dropped (not connected, or the socket backed up)
    this.retryTimer = null;
    this.client.on('audio_capture', (msg) => this.setWanted(Boolean(msg.on)));
    this.client.on('open', () => this.log('audio feed connected'));
    this.client.on('close', () => this.setWanted(false));
  }

  start() {
    this.client.start();
  }

  stop() {
    this.setWanted(false);
    this.client.stop();
  }

  setWanted(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (on) {
      this.log('system audio capture: start');
      this.startCapture();
    } else if (this.capturing) {
      this.log('system audio capture: stop');
      this.capturing = false;
      this.capture.stop();
    }
  }

  startCapture() {
    this.capturing = true;
    try {
      this.capture.start();
    } catch (err) {
      this.log('system audio capture failed to start:', err.message);
      this.state('failed');
    }
  }

  // From the capture: one block of samples (ArrayBuffer or typed array of float32).
  samples(buf) {
    const bytes = buf.byteLength || 0;
    const n = bytes / 4;
    const ws = this.client.ws;
    if (!this.wanted || !this.client.connected || !ws) {
      this.dropped += n;
      return false;
    }
    if ((ws.bufferedAmount || 0) > this.maxBufferedBytes) {
      this.dropped += n;
      return false;
    }
    try {
      ws.send(buf);
    } catch {
      this.dropped += n;
      return false;
    }
    this.sent += n;
    return true;
  }

  // From the capture: "capturing" | "stopped" | "denied" | "failed".
  state(name) {
    if (name !== this.lastState) {
      if (name === 'denied') {
        this.log('system audio capture: macOS gave no audio. Allow Afterglow under System Settings > ' +
          'Privacy & Security > Screen & System Audio Recording (System Audio Recording Only). ' +
          'In a development copy started from a terminal, the permission belongs to the terminal app; ' +
          'see electron/README.md "Mac".');
      } else if (name === 'failed') {
        this.log('system audio capture: failed');
      } else if (name === 'capturing') {
        this.log('system audio capture: running');
      }
    }
    this.lastState = name;
    this.client.send({ v: 1, type: 'audio_capture_state', state: name });
    if (name === 'failed' && this.wanted && !this.retryTimer) {
      this.capturing = false;
      this.capture.stop();
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.wanted && !this.capturing) this.startCapture();
      }, this.retryMs);
    }
  }
}

module.exports = { AudioFeed, SAMPLE_RATE, RETRY_FAILED_MS, MAX_BUFFERED_BYTES };
