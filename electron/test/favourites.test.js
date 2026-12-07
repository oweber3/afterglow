'use strict';
// The looks starred in the home window's gallery: what counts as a favourite,
// how it is added and taken away, and that it comes back after a restart.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const favourites = require('../lib/favourites');
const { PrefsStore, defaultPrefs, readPrefs, sanitizePrefsPatch } = require('../lib/appprefs');
const { VIEWS } = require('../lib/views');
const { ACTIONS } = require('../home');

const ROOT = path.join(__dirname, '..');

test('a favourite is a known look: "off" and made-up names are not', () => {
  assert.deepEqual(favourites.FAVOURITE_VIEWS, VIEWS.filter((v) => v !== 'off'));
  assert.equal(favourites.isFavouriteView('glass'), true);
  assert.equal(favourites.isFavouriteView('album_art'), true);
  assert.equal(favourites.isFavouriteView('off'), false, 'Off is a switch, not a look');
  assert.equal(favourites.isFavouriteView('floating'), false, 'the floating window is not a look');
  assert.equal(favourites.isFavouriteView('Glass'), false);
  assert.equal(favourites.isFavouriteView(''), false);
  assert.equal(favourites.isFavouriteView(null), false);
  assert.equal(favourites.isFavouriteView(7), false);
});

test('sanitizeFavourites: known ids only, no repeats, in the order they were starred', () => {
  assert.deepEqual(favourites.sanitizeFavourites(['glass', 'nope', 'liquid', 'glass', 'off', 3, null]), ['glass', 'liquid']);
  assert.deepEqual(favourites.sanitizeFavourites([]), []);
  for (const bad of [null, undefined, 'glass', 42, { glass: true }]) {
    assert.deepEqual(favourites.sanitizeFavourites(bad), [], JSON.stringify(bad) || String(bad));
  }
  assert.deepEqual(favourites.sanitizeFavourites([...VIEWS]), VIEWS.filter((v) => v !== 'off'));
});

test('withFavourite: starring adds, unstarring takes away, and neither touches the rest', () => {
  assert.deepEqual(favourites.withFavourite([], 'glass', true), ['glass']);
  assert.deepEqual(favourites.withFavourite(['aura'], 'glass', true), ['aura', 'glass']);
  assert.deepEqual(favourites.withFavourite(['aura', 'glass'], 'glass', true), ['aura', 'glass'], 'starred twice: once');
  assert.deepEqual(favourites.withFavourite(['aura', 'glass', 'liquid'], 'glass', false), ['aura', 'liquid']);
  assert.deepEqual(favourites.withFavourite(['aura'], 'glass', false), ['aura'], 'not starred: nothing to take away');
  assert.deepEqual(favourites.withFavourite(['off', 'junk'], 'glass', true), ['glass'], 'the rubbish goes with it');
  assert.deepEqual(favourites.withFavourite(['glass'], 'nope', true), ['glass'], 'an unknown look changes nothing');
  assert.deepEqual(favourites.withFavourite(['glass'], 'off', false), ['glass']);
  const list = ['aura'];
  const next = favourites.withFavourite(list, 'glass', true);
  assert.notEqual(next, list, 'a new list: the store keeps its own copy');
  assert.deepEqual(list, ['aura']);
});

test('sameFavourites: order counts', () => {
  assert.equal(favourites.sameFavourites([], []), true);
  assert.equal(favourites.sameFavourites(['a', 'b'], ['a', 'b']), true);
  assert.equal(favourites.sameFavourites(['a', 'b'], ['b', 'a']), false);
  assert.equal(favourites.sameFavourites(['a'], ['a', 'b']), false);
});

test('favouriteChange: the page\'s { view, on }, or null', () => {
  assert.deepEqual(favourites.favouriteChange({ view: 'glass', on: true }), { view: 'glass', on: true });
  assert.deepEqual(favourites.favouriteChange({ view: 'glass', on: false, extra: 1 }), { view: 'glass', on: false });
  for (const bad of [
    null, undefined, 'glass', 42, [],
    { view: 'glass' },
    { view: 'glass', on: 'true' },
    { view: 'glass', on: 1 },
    { view: 'off', on: true },
    { view: 'nope', on: true },
    { view: 3, on: true },
    { on: true },
  ]) {
    assert.equal(favourites.favouriteChange(bad), null, JSON.stringify(bad) || String(bad));
  }
});

test('applyFavourite: stars and unstars through the app\'s preferences', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-favourites-'));
  try {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ port: 8765, monitors: { A: { view: 'neon' } } }));
    const prefs = new PrefsStore({ path: file });
    prefs.load();

    const added = favourites.applyFavourite(prefs, { view: 'glass', on: true });
    assert.deepEqual(added.favourites, ['glass']);
    assert.equal(added.changed, true);
    assert.equal(await added.saving, true);
    assert.deepEqual(prefs.get().favourite_views, ['glass']);

    assert.equal(await favourites.applyFavourite(prefs, { view: 'liquid', on: true }).saving, true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(saved, { port: 8765, monitors: { A: { view: 'neon' } }, desktop_app: { favourite_views: ['glass', 'liquid'] } },
      'with the rest of config.json untouched');
    assert.deepEqual(new PrefsStore({ path: file }).load().favourite_views, ['glass', 'liquid'], 'back on the next start');

    const again = favourites.applyFavourite(prefs, { view: 'glass', on: true });
    assert.equal(again.changed, false, 'already starred: nothing to save');
    assert.equal(again.saving, null);

    const removed = favourites.applyFavourite(prefs, { view: 'glass', on: false });
    assert.deepEqual(removed.favourites, ['liquid']);
    assert.equal(await removed.saving, true);

    assert.equal(favourites.applyFavourite(prefs, { view: 'off', on: true }), null);
    assert.equal(favourites.applyFavourite(prefs, { view: 'nope', on: true }), null);
    assert.equal(favourites.applyFavourite(null, { view: 'glass', on: true }), null);
    assert.deepEqual(prefs.get().favourite_views, ['liquid'], 'a bad argument changes nothing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('preferences: a default empty list, and only known ids are read back', () => {
  assert.deepEqual(defaultPrefs().favourite_views, []);
  assert.deepEqual(readPrefs({ desktop_app: { favourite_views: ['glass', 'nope', 'glass'] } }).favourite_views, ['glass']);
  assert.deepEqual(readPrefs({ desktop_app: { favourite_views: 'glass' } }).favourite_views, []);
  assert.deepEqual(readPrefs({ desktop_app: { favourite_views: [] } }).favourite_views, []);
  assert.deepEqual(sanitizePrefsPatch({ favourite_views: ['liquid', 'nope'] }), { favourite_views: ['liquid'] });
  assert.deepEqual(sanitizePrefsPatch({ favourite_views: [] }), { favourite_views: [] }, 'a cleared list is saved too');
  assert.deepEqual(sanitizePrefsPatch({ favourite_views: 'glass' }), null, 'not a list: ignored');
  assert.deepEqual(sanitizePrefsPatch({ favourite_views: ['nope'] }), { favourite_views: [] });
});

test('main.js: the action is allowed, handled, and the list goes out with the app state', () => {
  assert.ok(ACTIONS.includes('setFavourite'));
  assert.ok(ACTIONS.includes('openPlayer'));
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /if \(action === 'setFavourite'\) return actions\.setFavourite\(arg\);/);
  assert.match(main, /favourites: \[\.\.\.p\.favourite_views\]/);
  assert.match(main, /canOpenPlayer: player\.canOpenPlayer\(process\.platform\)/);
  assert.match(main, /openPlayer: \(\) => player\.openPlayer\(\{ shell, childProcess, log \}\)/);

  const preload = fs.readFileSync(path.join(ROOT, 'home', 'preload.js'), 'utf8');
  assert.ok(preload.includes("'setFavourite'"), 'the preload comment lists the action');
  assert.ok(preload.includes("'openPlayer'"));
});

test('the home window hands the page\'s star and Open Apple Music clicks to main', () => {
  // The real home/index.js, with a fake ipcMain standing in for Electron's.
  const ipcMain = new EventEmitter();
  const homePath = require.resolve('../home');
  const unit = { exports: {} };
  const localRequire = require('node:module').createRequire(homePath);
  vm.runInNewContext(fs.readFileSync(homePath, 'utf8'), {
    require: (name) => (name === 'electron' ? { ipcMain } : localRequire(name)),
    module: unit, __dirname: path.dirname(homePath),
  });
  const seen = [];
  const feed = Object.assign(new EventEmitter(), { connected: true });
  const home = new unit.exports.HomeWindow({ feed, onAction: (action, arg) => seen.push([action, arg]) });
  home.start();
  const sender = {};
  home.win = { isDestroyed: () => false, webContents: sender, destroy() {} };
  ipcMain.emit('home:action', { sender }, { action: 'setFavourite', arg: { view: 'glass', on: true } });
  ipcMain.emit('home:action', { sender }, { action: 'openPlayer', arg: null });
  ipcMain.emit('home:action', { sender }, { action: 'unknownAction', arg: null });
  assert.deepEqual(seen, [['setFavourite', { view: 'glass', on: true }], ['openPlayer', null]], 'only the allowed actions');
  home.stop();
});
