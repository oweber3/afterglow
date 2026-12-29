'use strict';
// What's new: reading the bundled notes, when they show after an update, and the
// version the app remembers (lib/whatsnew.js, lib/appprefs.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wn = require('../lib/whatsnew');
const { readPrefs, sanitizePrefsPatch, defaultPrefs, PrefsStore } = require('../lib/appprefs');

const v = (version, extra = {}) => ({ version, date: '2026-12-03', highlights: [`New in ${version}`], more: 3, ...extra });
const NOTES = [v('0.6.0'), v('0.5.1'), v('0.5.0'), v('0.4.0'), v('0.3.1')];
const versions = (d) => d.versions.map((x) => x.version);

test('notes: parsed, cleaned and sorted newest first', () => {
  const text = JSON.stringify({
    versions: [
      v('0.3.0'),
      v('0.10.0', { more: -4 }),
      v('0.4.0', { date: 'yesterday', highlights: ['  Trimmed  ', 42, '', null, 'x'.repeat(1000)], more: '30' }),
      { version: 'nope', highlights: ['bad'] },
      { version: '0.5.0', highlights: [], more: 9 }, // nothing to say
      { version: '0.6.0', new: ['the old format'] },
      v('0.3.0'), // twice
      null,
    ],
  });
  const notes = wn.parseNotes(text);
  assert.deepEqual(notes.map((n) => n.version), ['0.10.0', '0.4.0', '0.3.0']);
  assert.equal(notes[0].more, 0);
  const four = notes[1];
  assert.equal(four.date, null);
  assert.deepEqual(four.highlights.slice(0, 1), ['Trimmed']);
  assert.equal(four.highlights.length, 2);
  assert.equal(four.highlights[1].length, 300);
  assert.equal(four.more, 0);
  assert.deepEqual(notes[2], v('0.3.0'));
  // a long list is cut short
  assert.equal(wn.parseNotes(JSON.stringify({ versions: [v('1.0.0', { highlights: Array(50).fill('a') })] }))[0].highlights.length, 12);
});

test('release page: only for a plain X.Y.Z, built from the version alone', () => {
  assert.equal(wn.releaseUrl('0.5.0'), 'https://github.com/oweber3/afterglow/releases/tag/v0.5.0');
  for (const bad of ['0.5.1-dev.3', 'v0.5.0', '0.5', '0.5.0/../../evil', '0.5.0?x=1', ' 0.5.0', '1.2.3\n', '', null, undefined, 5, { version: '0.5.0' }, '1234567.0.0']) {
    assert.equal(wn.releaseUrl(bad), null, String(bad));
  }
  const { ACTIONS } = require('../home');
  assert.ok(ACTIONS.includes('openRelease'));
  // main.js opens it only through releaseUrl
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const fn = main.slice(main.indexOf('openRelease: (arg)'), main.indexOf('openRelease: (arg)') + 300);
  assert.match(fn, /whatsnew\.releaseUrl\(/);
  assert.match(fn, /if \(url\) return shell\.openExternal\(url\)/);
});

test('notes: a missing, empty or corrupt file means no notes', () => {
  assert.deepEqual(wn.parseNotes(''), []);
  assert.deepEqual(wn.parseNotes('{not json'), []);
  assert.deepEqual(wn.parseNotes('null'), []);
  assert.deepEqual(wn.parseNotes('{"versions": "x"}'), []);
  assert.deepEqual(wn.parseNotes('[1,2]'), []);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-wn-'));
  try {
    const logs = [];
    assert.deepEqual(wn.loadNotes(path.join(dir, 'missing.json'), (m) => logs.push(m)), []);
    assert.deepEqual(logs, []); // missing is normal (a development copy)
    fs.writeFileSync(path.join(dir, 'bad.json'), '\u0000garbage');
    assert.deepEqual(wn.loadNotes(path.join(dir, 'bad.json')), []);
    fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify({ versions: [v('0.4.0')] }));
    assert.deepEqual(wn.loadNotes(path.join(dir, 'ok.json')).map((n) => n.version), ['0.4.0']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(path.basename(wn.FILE), 'whatsnew.json');
  assert.equal(path.dirname(wn.FILE), path.join(__dirname, '..'));
});

test('lock screen mode instructions appear only when the wallpaper control is available', () => {
  const note = 'Introducing Lock Screen Mode. Click Start lock screen mode in Home, then lock your Mac.';
  const data = JSON.stringify({ versions: [
    v('1.1.0', { lockScreenModeHighlight: note }),
    v('1.0.0', { highlights: [], lockScreenModeHighlight: note }),
  ] });
  assert.deepEqual(wn.parseNotes(data), [v('1.1.0')]);
  assert.deepEqual(wn.parseNotes(data, { lockScreenMode: true }).map((entry) => entry.highlights), [
    [note, 'New in 1.1.0'], [note],
  ]);
});

test('fresh install: nothing shows, the version is recorded', () => {
  const d = wn.startupDecision({ current: '0.6.0', lastSeen: null, setupDone: false, notes: NOTES });
  assert.deepEqual(d, { versions: [], record: '0.6.0' });
});

test('update: every version since the one last seen, newest first; saved once seen', () => {
  const d = wn.startupDecision({ current: '0.6.0', lastSeen: '0.4.0', setupDone: true, notes: NOTES });
  assert.deepEqual(versions(d), ['0.6.0', '0.5.1', '0.5.0']);
  assert.equal(d.record, null); // saved when the dialog closes
  // one version up
  assert.deepEqual(versions(wn.startupDecision({ current: '0.5.1', lastSeen: '0.5.0', setupDone: true, notes: NOTES })), ['0.5.1']);
});

test('skipped versions: everything in between, and nothing newer than this app', () => {
  const d = wn.startupDecision({ current: '0.5.1', lastSeen: '0.3.1', setupDone: true, notes: NOTES });
  assert.deepEqual(versions(d), ['0.5.1', '0.5.0', '0.4.0']);
  // a last-seen version not in the notes at all still works
  assert.deepEqual(versions(wn.startupDecision({ current: '0.5.0', lastSeen: '0.4.5', setupDone: true, notes: NOTES })), ['0.5.0']);
});

test('same version, or a downgrade: nothing shows; a downgrade is recorded', () => {
  assert.deepEqual(wn.startupDecision({ current: '0.5.0', lastSeen: '0.5.0', setupDone: true, notes: NOTES }), { versions: [], record: null });
  assert.deepEqual(wn.startupDecision({ current: '0.4.0', lastSeen: '0.6.0', setupDone: true, notes: NOTES }), { versions: [], record: '0.4.0' });
});

test('updated from a version before What\'s new existed: only this version', () => {
  for (const lastSeen of [null, undefined, '', 'garbage', 42, { v: 1 }]) {
    const d = wn.startupDecision({ current: '0.5.0', lastSeen, setupDone: true, notes: NOTES });
    assert.deepEqual(versions(d), ['0.5.0'], String(lastSeen));
  }
});

test('missing or corrupt notes: nothing shows, but the version is recorded', () => {
  assert.deepEqual(wn.startupDecision({ current: '0.6.0', lastSeen: '0.4.0', setupDone: true, notes: [] }), { versions: [], record: '0.6.0' });
  assert.deepEqual(wn.startupDecision({ current: '0.6.0', lastSeen: '0.4.0', setupDone: true, notes: wn.parseNotes('oops') }), { versions: [], record: '0.6.0' });
});

test('development copies and Afterglow Dev: never by themselves; forced: everything', () => {
  assert.deepEqual(wn.startupDecision({ current: '0.6.0', lastSeen: '0.4.0', setupDone: true, dev: true, notes: NOTES }), { versions: [], record: null });
  assert.deepEqual(wn.startupDecision({ current: '0.6.1-dev.4', lastSeen: '0.6.0', setupDone: true, dev: true, notes: NOTES }), { versions: [], record: null });
  const forced = wn.startupDecision({ current: '0.1.0', lastSeen: '0.6.0', setupDone: true, dev: true, force: true, notes: NOTES });
  assert.deepEqual(versions(forced), NOTES.map((n) => n.version));
  assert.equal(forced.record, null);
  // an unreadable app version: nothing at all
  assert.deepEqual(wn.startupDecision({ current: 'x', lastSeen: '0.4.0', setupDone: true, notes: NOTES }), { versions: [], record: null });
});

test('the window\'s state: an update is saved once its dialog closes, the history is not', () => {
  assert.equal(wn.updateState([], 1), null);
  const up = wn.updateState([v('0.6.0')], 1);
  assert.deepEqual(up, { id: 1, mode: 'update', versions: [v('0.6.0')], record: true });
  // closed: saved
  assert.deepEqual(wn.closedState(up, 1), { state: null, save: true });
  // a stale id (a newer request is showing): nothing changes
  assert.deepEqual(wn.closedState(up, 0), { state: up, save: false });
  assert.deepEqual(wn.closedState(null, 1), { state: null, save: false });
  // the history asked for: not saved...
  const hist = wn.historyState(null, NOTES, 2);
  assert.deepEqual(hist, { id: 2, mode: 'history', versions: NOTES, record: false });
  assert.deepEqual(wn.closedState(hist, 2), { state: null, save: false });
  // ...unless it replaced an update's notes not seen yet (it shows them too)
  const over = wn.historyState(up, NOTES, 3);
  assert.equal(over.record, true);
  assert.deepEqual(wn.closedState(over, 3), { state: null, save: true });
});

test('prefs: last_seen_version is kept as a version string, anything else ignored', () => {
  assert.equal(defaultPrefs().last_seen_version, null);
  assert.equal(readPrefs({ desktop_app: { last_seen_version: '0.4.0' } }).last_seen_version, '0.4.0');
  assert.equal(readPrefs({ desktop_app: { last_seen_version: '0.4.1-dev.3' } }).last_seen_version, '0.4.1-dev.3');
  for (const bad of [4, true, '', 'v0.4.0', '0.4', '<b>0.4.0</b>', '0.4.0 ', 'x'.repeat(100), null, {}]) {
    assert.equal(readPrefs({ desktop_app: { last_seen_version: bad } }).last_seen_version, null, String(bad));
    assert.equal(sanitizePrefsPatch({ last_seen_version: bad }), null, String(bad));
  }
  assert.deepEqual(sanitizePrefsPatch({ last_seen_version: '0.5.0' }), { last_seen_version: '0.5.0' });
});

test('prefs: saved in desktop_app, keeping every other key', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-wn-'));
  const file = path.join(dir, 'config.json');
  try {
    fs.writeFileSync(file, JSON.stringify({ port: 9001, desktop_app: { setup_done: true } }));
    const store = new PrefsStore({ path: file });
    store.load();
    assert.equal(await store.set({ last_seen_version: '0.5.0' }), true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.port, 9001);
    assert.deepEqual(saved.desktop_app, { setup_done: true, last_seen_version: '0.5.0' });
    const again = new PrefsStore({ path: file });
    assert.equal(again.load().last_seen_version, '0.5.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the home page may ask for the history and say it was seen', () => {
  const { ACTIONS } = require('../home');
  assert.ok(ACTIONS.includes('whatsNew'));
  assert.ok(ACTIONS.includes('whatsNewSeen'));
});
