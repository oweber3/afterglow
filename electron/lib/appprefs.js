'use strict';
// The desktop app's own preferences. Stored in config.json (the same file
// as every other setting) under one key the backend doesn't use:
//
//   "desktop_app": {
//     "start_full_screen": false,   // "Start in full screen when Afterglow opens"
//     "close_quits": false,         // closing the home window quits (else: hides to the tray)
//     "keep_home_open": false,      // the home window stays open when the lyrics go full screen
//     "lock_screen_lyrics": false,  // macOS experimental lock-screen lyrics
//     "desktop_lyrics": false,      // Windows desktop mode: the looks behind the desktop icons (lib/desktop.js)
//     "intro_seen": true,           // "How it works" was shown once (open on the first run only)
//     "setup_done": true,           // the first-time setup was finished (or skipped)
//     "close_notice_shown": true,   // the one-time "still running in the tray" notice was shown
//     "auto_update": true,          // "Install updates automatically" (Windows and Mac; default on, lib/updates.js)
//     "last_seen_version": "0.4.0", // the newest version whose "What's new" was seen (lib/whatsnew.js)
//     "favourite_views": ["glass"], // the looks starred in the home window (lib/favourites.js)
//     "floating_lyrics": { ... }    // the floating lyrics window (lib/floating.js lists its fields)
//   }
//
// The backend keeps keys it doesn't know when it saves config.json, and the
// app edits only this key (atomically, like the hotkeys). The backend's
// `settings` message doesn't carry these: the settings window gets them from
// the main process, like "Launch at Windows startup".
//
// With the mock feed config.json is never touched: the preferences go to a
// small JSON file in the temp folder (AFTERGLOW_APP_STATE names another file).

const fs = require('node:fs');
const { parseConfigText, editConfigFile, describeAppDataError } = require('./config');
const { sanitizeFloating } = require('./floating');
const { sanitizeFavourites } = require('./favourites');

const SECTION = 'desktop_app';
const KEYS = ['start_full_screen', 'close_quits', 'intro_seen', 'close_notice_shown', 'setup_done', 'auto_update', 'keep_home_open', 'lock_screen_lyrics', 'desktop_lyrics'];
// Keys holding a version string (X.Y.Z or X.Y.Z-pre); null when never set.
const VERSION_KEYS = ['last_seen_version'];
const isVersion = (v) => typeof v === 'string' && v.length <= 64 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v);
// Keys holding an object, each with the function that makes any value a full, valid one.
const OBJECT_KEYS = { floating_lyrics: sanitizeFloating };
// Keys holding a list, each with the function that keeps the valid entries.
const LIST_KEYS = { favourite_views: sanitizeFavourites };

// startFullScreenDefault: what "Start in full screen" is when it was never
// set. A fresh install: false (the home window first). A development copy
// started with `npm start` against the real backend: true, so the owner's
// workflow is unchanged (straight to the lyric screens) until the switch is
// changed once in Settings.
function defaultPrefs({ startFullScreenDefault = false } = {}) {
  return {
    start_full_screen: Boolean(startFullScreenDefault), close_quits: false, intro_seen: false, close_notice_shown: false, setup_done: false, auto_update: true, keep_home_open: false,
    lock_screen_lyrics: false,
    desktop_lyrics: false,
    last_seen_version: null,
    favourite_views: [],
    floating_lyrics: sanitizeFloating(null),
  };
}

// The preferences from a parsed config object (bad values: the default).
function readPrefs(data, defaults = defaultPrefs()) {
  const sec = data && typeof data === 'object' && data[SECTION] && typeof data[SECTION] === 'object' && !Array.isArray(data[SECTION])
    ? data[SECTION]
    : {};
  const out = { ...defaults };
  for (const k of KEYS) if (typeof sec[k] === 'boolean') out[k] = sec[k];
  for (const k of VERSION_KEYS) if (isVersion(sec[k])) out[k] = sec[k];
  for (const [k, clean] of Object.entries(OBJECT_KEYS)) out[k] = clean(k in sec ? sec[k] : out[k]);
  for (const [k, clean] of Object.entries(LIST_KEYS)) out[k] = clean(k in sec ? sec[k] : out[k]);
  return out;
}

// Only known keys with boolean values (object keys: made valid, whole; list keys:
// their valid entries only); null if nothing is left.
function sanitizePrefsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const out = {};
  for (const k of KEYS) if (typeof patch[k] === 'boolean') out[k] = patch[k];
  for (const k of VERSION_KEYS) if (isVersion(patch[k])) out[k] = patch[k];
  for (const [k, clean] of Object.entries(OBJECT_KEYS)) {
    if (patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k])) out[k] = clean(patch[k]);
  }
  for (const [k, clean] of Object.entries(LIST_KEYS)) {
    if (Array.isArray(patch[k])) out[k] = clean(patch[k]);
  }
  return Object.keys(out).length ? out : null;
}

// Apply a patch to a config object (in place), keeping everything else.
function applyPrefsPatch(data, patch) {
  const cur = data[SECTION] && typeof data[SECTION] === 'object' && !Array.isArray(data[SECTION]) ? data[SECTION] : {};
  data[SECTION] = { ...cur, ...patch };
  return data;
}

// Reads once at start, keeps the values in memory, writes changes through.
// path: config.json (real backend) or the mock's state file.
class PrefsStore {
  constructor({ path, defaults = defaultPrefs(), log = () => {}, onSaveError = null }) {
    this.path = path;
    this.defaults = defaults;
    this.log = log;
    this.onSaveError = onSaveError;
    this.prefs = { ...defaults };
    this.writes = Promise.resolve();
    this.lastSaveError = null;
  }

  load() {
    let data = null;
    try {
      data = parseConfigText(fs.readFileSync(this.path, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') this.log(`app preferences: could not read ${this.path} (${err.message}); using defaults`);
    }
    this.prefs = readPrefs(data, this.defaults);
    return this.get();
  }

  get() {
    return { ...this.prefs };
  }

  // Changes the value at once; saving happens in the background (serialized).
  // Resolves to true if saved.
  set(patch) {
    const clean = sanitizePrefsPatch(patch);
    if (!clean) return Promise.resolve(false);
    this.prefs = { ...this.prefs, ...clean };
    const run = this.writes.then(() => editConfigFile(this.path, (data) => applyPrefsPatch(data, clean)));
    this.writes = run.catch(() => {});
    return run.then(() => {
      this.lastSaveError = null;
      return true;
    }, (err) => {
      this.lastSaveError = err;
      const msg = describeAppDataError(this.path, err);
      this.log(`app preferences not saved: ${msg}`);
      if (this.onSaveError) {
        try { this.onSaveError(msg, err); } catch { /* ignore */ }
      }
      return false;
    });
  }
}

module.exports = { SECTION, KEYS, VERSION_KEYS, OBJECT_KEYS, LIST_KEYS, defaultPrefs, readPrefs, sanitizePrefsPatch, applyPrefsPatch, PrefsStore };
