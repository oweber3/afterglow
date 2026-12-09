'use strict';
// "What's new": the notes bundled with the build (whatsnew.json, written by
// packaging/whatsnew.mjs from the release's commit messages) and when to show
// them. No Electron here.
//
// After an update the home window shows the versions between the one the user
// last saw (`last_seen_version` in lib/appprefs.js) and this one, newest first;
// the version is saved once they have seen it. A fresh install (setup not done)
// only records its version. Development copies and Afterglow Dev never show it
// by themselves (AFTERGLOW_WHATS_NEW=1 forces it). "What's new" in the home
// window and the tray shows the whole history at any time.

const fs = require('node:fs');
const path = require('node:path');
const { parseVersion, isNewer } = require('./updates');

const FILE = path.join(__dirname, '..', 'whatsnew.json');
const MAX_VERSIONS = 200;
const MAX_ITEMS = 12;
const MAX_TEXT = 300;
const MAX_MORE = 100000;
const RELEASES_URL = 'https://github.com/oweber3/afterglow/releases/tag/v';

// One version's entry, made safe (strings only, bounded); null if unusable.
// { version, date, highlights: [lines], more: changes not listed }
function cleanVersion(v, { lockScreenMode = false } = {}) {
  if (!v || typeof v !== 'object' || typeof v.version !== 'string' || !parseVersion(v.version)) return null;
  const items = Array.isArray(v.highlights) ? v.highlights : [];
  const intro = lockScreenMode && typeof v.lockScreenModeHighlight === 'string' ? v.lockScreenModeHighlight : '';
  const highlights = [intro, ...items].filter((t) => typeof t === 'string' && t.trim()).slice(0, MAX_ITEMS).map((t) => t.trim().slice(0, MAX_TEXT));
  if (!highlights.length) return null;
  return {
    version: v.version.trim(),
    date: typeof v.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.date) ? v.date : null,
    highlights,
    more: Number.isInteger(v.more) && v.more > 0 ? Math.min(v.more, MAX_MORE) : 0,
  };
}

// The GitHub release page with every change of `version`, or null. Built only from a
// plain release number (X.Y.Z): a dev build's X.Y.Z-dev.N has no release page, and
// nothing else (no text from the notes file or the page) ever goes into the URL.
function releaseUrl(version) {
  if (typeof version !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) return null;
  return `${RELEASES_URL}${version}`;
}

// The file's text -> [{ version, date, highlights, more }], newest first.
// Missing, corrupt or odd: [] (the app then just has nothing to show).
function parseNotes(text, options) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = data && Array.isArray(data.versions) ? data.versions : [];
  const out = [];
  const seen = new Set();
  for (const v of list.slice(0, MAX_VERSIONS)) {
    const c = cleanVersion(v, options);
    if (c && !seen.has(c.version)) {
      seen.add(c.version);
      out.push(c);
    }
  }
  return out.sort((a, b) => (isNewer(a.version, b.version) ? -1 : isNewer(b.version, a.version) ? 1 : 0));
}

function loadNotes(file = FILE, log = () => {}, options) {
  try {
    return parseNotes(fs.readFileSync(file, 'utf8'), options);
  } catch (err) {
    if (err.code !== 'ENOENT') log(`what's new: could not read ${file} (${err.message})`);
    return [];
  }
}

// The versions after `from` up to and including `to`, newest first.
function notesBetween(notes, from, to) {
  return notes.filter((n) => !isNewer(n.version, to) && (!from || isNewer(n.version, from)));
}

// At startup. current: this app's version; lastSeen: the saved one (anything);
// setupDone: the first-time setup was finished before; dev: a development copy
// or Afterglow Dev; force: AFTERGLOW_WHATS_NEW=1.
// -> { versions: [...] to show (empty: show nothing), record: version to save now or null }.
//    The versions shown are saved by the caller once the user has seen them.
function startupDecision({ current, lastSeen, setupDone, dev = false, force = false, notes = [] }) {
  if (force) return { versions: notes.slice(), record: null };
  if (!parseVersion(current) || dev) return { versions: [], record: null };
  if (!setupDone) return { versions: [], record: lastSeen === current ? null : current }; // a fresh install
  const seen = typeof lastSeen === 'string' && parseVersion(lastSeen) ? lastSeen : null;
  if (seen === current) return { versions: [], record: null };
  if (seen && !isNewer(current, seen)) return { versions: [], record: current }; // a downgrade (or the same, spelt differently)
  // Updated (or updated from a version before this existed: only this version's notes).
  const versions = seen ? notesBetween(notes, seen, current) : notes.filter((n) => n.version === current);
  return { versions, record: versions.length ? null : current };
}

// What the home window is asked to show: null | { id, mode, versions, record }.
// record: closing it saves this version as seen (an update's notes, still unseen).
function updateState(versions, id) {
  return versions && versions.length ? { id, mode: 'update', versions, record: true } : null;
}
// "What's new" from the window or the tray: the whole history. An update's notes
// not seen yet count as seen once this closes (it shows them too).
function historyState(prev, notes, id) {
  return { id, mode: 'history', versions: notes, record: Boolean(prev && prev.record) };
}
// The page closed dialog `id` -> { state, save } (save: record the version as seen).
// An old id (a newer request is already showing) changes nothing.
function closedState(state, id) {
  if (!state || state.id !== id) return { state, save: false };
  return { state: null, save: Boolean(state.record) };
}

module.exports = {
  FILE, RELEASES_URL, releaseUrl, parseNotes, loadNotes, notesBetween, startupDecision, cleanVersion, updateState, historyState, closedState,
};
