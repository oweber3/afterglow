'use strict';
// System audio capture for the backend on a Mac: entry point for the main process.
//
//   const audio = require('./audio');
//   audio.start({ url: 'ws://127.0.0.1:<port>/audio-in', log });  // after the backend is up
//   audio.stop();                                                 // idempotent
//
// lib/audiofeed.js talks to the backend; this file owns the capture itself: a
// hidden window (renderer/) that calls getDisplayMedia, which the handler below
// answers with Electron's `audio: 'loopback'` (on macOS 14.2+ a Core Audio
// tap of everything the Mac plays; the music keeps playing normally). The
// window exists only while the backend wants audio, and closing it releases
// the tap.
//
// Permission: macOS asks once ("System Audio Recording"), naming the app
// that is responsible for the process: Afterglow in the installed app (its
// Info.plist needs NSAudioCaptureUsageDescription), Electron in a development
// copy started by lib/maclaunch.js. Without it the audio track arrives already
// ended and the page reports "denied".

const path = require('node:path');
const { AudioFeed } = require('../lib/audiofeed');

const PARTITION = 'afterglow-audio'; // in memory, separate from the views' session

class CaptureWindow {
  constructor({ onSamples, onState, log = () => {} }) {
    this.onSamples = onSamples;
    this.onState = onState;
    this.log = log;
    this.win = null;
    this.handlersSet = false;
    this.offs = [];
  }

  setup() {
    if (this.handlersSet) return;
    this.handlersSet = true;
    const { session, ipcMain } = require('electron');
    const ses = session.fromPartition(PARTITION);
    const ours = (wc) => Boolean(wc && this.win && !this.win.isDestroyed() && wc === this.win.webContents);
    ses.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'display-capture' && ours(wc)));
    ses.setPermissionCheckHandler((wc, perm) => perm === 'display-capture' && ours(wc));
    ses.setDisplayMediaRequestHandler((request, cb) => {
      if (!this.win || this.win.isDestroyed()) { // only our capture window uses this session
        cb(null);
        return;
      }
      // Video is required by getDisplayMedia; this window's own (blank) frame
      // needs no Screen Recording permission, and the page stops it at once.
      cb({ video: request.frame, audio: 'loopback' });
    });
    const on = (channel, fn) => {
      const handler = (ev, arg) => {
        if (ours(ev.sender)) fn(arg);
      };
      ipcMain.on(channel, handler);
      this.offs.push(() => ipcMain.removeListener(channel, handler));
    };
    on('audio:samples', (buf) => this.onSamples(buf));
    on('audio:state', (name) => this.onState(name));
    on('audio:log', (text) => this.log(`audio capture: ${text}`));
  }

  start() {
    if (this.win && !this.win.isDestroyed()) return;
    const { BrowserWindow, session } = require('electron');
    this.setup();
    const win = new BrowserWindow({
      show: false,
      width: 64,
      height: 64,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        session: session.fromPartition(PARTITION),
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false, // a hidden window must keep running
        autoplayPolicy: 'no-user-gesture-required', // the AudioContext starts without a click
        spellcheck: false,
      },
    });
    this.win = win;
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (ev) => ev.preventDefault());
    wc.on('render-process-gone', (_ev, details) => {
      if (this.win !== win) return;
      this.log(`audio capture: page process gone (${details.reason})`);
      // Destroy the crashed window here: once this.win is cleared, stop()
      // (the feed's retry) can no longer reach it, and it would stay hidden forever.
      if (!win.isDestroyed()) win.destroy();
      this.win = null;
      this.onState('failed');
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch((err) => {
      if (this.win !== win) return;
      this.log(`audio capture: page failed to load (${err.message})`);
      this.onState('failed');
    });
  }

  stop() {
    const win = this.win;
    this.win = null;
    if (win && !win.isDestroyed()) win.destroy(); // ends the stream: the tap is released
    this.onState('stopped');
  }

  dispose() {
    this.stop();
    for (const off of this.offs.splice(0)) off();
  }
}

let current = null;

function start({ url, log = (...a) => console.log('[afterglow]', ...a) }) {
  if (current) return current;
  let feed = null;
  const capture = new CaptureWindow({
    log,
    onSamples: (buf) => feed && feed.samples(buf),
    onState: (name) => feed && feed.state(name),
  });
  feed = new AudioFeed({ url, capture, log });
  feed.start();
  current = { feed, capture };
  return current;
}

function stop() {
  const c = current;
  if (!c) return;
  current = null;
  c.feed.stop();
  c.capture.dispose();
}

module.exports = { start, stop, CaptureWindow };
