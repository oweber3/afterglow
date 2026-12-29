'use strict';
// Home's Customise popover, main-process side: what a look's option change may contain, how it
// reaches Settings' own save path, and "More options in Settings" opening on that look.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { ACTIONS } = require('../home');
const { SettingsWindow } = require('../settings');
const { lookView, VIEWS } = require('../lib/views');
const { openViewMessage } = require('../lib/settingsbridge');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const loadModel = () => import(pathToFileURL(path.join(ROOT, 'settings', 'renderer', 'model.mjs')).href);

test('a look is a view the settings window can open on, never "off"', () => {
  assert.deepEqual(VIEWS.filter((view) => lookView(view)), VIEWS.filter((view) => view !== 'off'));
  assert.equal(lookView('off'), null);
  for (const bad of [null, undefined, '', 'nonsense', 'kinetic ', 42, {}, ['kinetic'], '__proto__']) {
    assert.equal(lookView(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(openViewMessage('neon'), { type: 'open_view', view: 'neon' });
});

test('viewOptionPatch keeps a look\'s own options and drops everything else', async () => {
  const { viewOptionPatch, viewOptionKeys } = await loadModel();
  // a look's options, and the lyric options every view follows
  assert.deepEqual(viewOptionPatch('kinetic', { kinetic_colour: 'palette', kinetic_glow: 'strong' }),
    { kinetic_colour: 'palette', kinetic_glow: 'strong' });
  assert.deepEqual(viewOptionPatch('kinetic', { lyrics_font: 'serif', lyrics_align: 'center' }),
    { lyrics_font: 'serif', lyrics_align: 'center' });
  assert.deepEqual(viewOptionPatch('kinetic', { lyrics_text_scale_views: { kinetic: 1.2 } }),
    { lyrics_text_scale_views: { kinetic: 1.2 } });
  assert.ok(viewOptionKeys('album_art').includes('album_background'));
  assert.ok(viewOptionKeys('album_art').includes('album_layout'));
  // another look's options are dropped, not saved
  assert.equal(viewOptionPatch('kinetic', { bubbles_theme: 'green' }), null);
  assert.deepEqual(viewOptionPatch('kinetic', { kinetic_colour: 'palette', bubbles_theme: 'green' }),
    { kinetic_colour: 'palette' });
  // only the look's own lyric size
  assert.equal(viewOptionPatch('kinetic', { lyrics_text_scale_views: { bubbles: 1.2 } }), null);
  assert.equal(viewOptionPatch('album_art', { lyrics_text_scale_views: { album: 1.1 } })?.lyrics_text_scale_views.album, 1.1);
  // retired options of that view, and anything unknown
  assert.deepEqual(viewOptionPatch('kinetic', { kinetic_blur: true }), { kinetic_blur: true }, 'a switch of that look stays editable');
  assert.equal(viewOptionPatch('album_art', { album_progress: false }), null, 'retired options are not offered');
  assert.equal(viewOptionPatch('kinetic', { nonsense: 1, monitors: { A: { view: 'off' } } }), null);
  // values are checked like any other setting
  assert.equal(viewOptionPatch('kinetic', { kinetic_colour: 'neon' }), null);
  assert.equal(viewOptionPatch('kinetic', { lyrics_font: 'comic sans' }), null);
  assert.equal(viewOptionPatch('kinetic', { lyrics_text_scale_views: { kinetic: 9 } }), null);
  // a patch that is not an object, or not about a look
  for (const bad of [null, undefined, 'kinetic_colour', [], 42]) {
    assert.equal(viewOptionPatch('kinetic', bad), null, JSON.stringify(bad));
  }
  for (const view of ['off', 'nonsense', null, 42]) {
    assert.equal(viewOptionPatch(view, { kinetic_colour: 'palette' }), null, String(view));
  }
});

test('every option a look offers is one its change may set', async () => {
  const { viewOptionKeys, viewGroupsFrom } = await loadModel();
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, '..', 'web', 'shared', 'data', 'viewoptions.json'), 'utf8'));
  for (const group of viewGroupsFrom(schema)) {
    const keys = new Set(viewOptionKeys(group.view));
    for (const row of group.rows) assert.ok(keys.has(row.key), `${group.view}: ${row.key}`);
    for (const lyric of group.follows) assert.ok(keys.has(lyric), `${group.view}: ${lyric}`);
    if (group.textScale) assert.ok(keys.has('lyrics_text_scale_views'), group.view);
  }
});

test('a look option change goes through the settings window\'s own apply and save path', async () => {
  const model = await loadModel();
  const sent = [];
  const noted = [];
  const feed = { connected: true, send: (msg) => { sent.push(msg); return true; } };
  const win = new SettingsWindow({
    feed, controller: { noteSent: (changes) => noted.push(changes) }, windows: null, httpOrigin: 'http://127.0.0.1:1',
  });
  // model.mjs has not loaded yet: nothing to check the change with
  assert.equal(win.setViewOptions({ view: 'kinetic', patch: { kinetic_colour: 'palette' } }), false);
  win.sanitize = model.sanitizePatch;
  win.viewOptionPatch = model.viewOptionPatch;

  assert.equal(win.setViewOptions({ view: 'kinetic', patch: { kinetic_colour: 'palette', nonsense: true } }), true);
  assert.deepEqual(sent, [{ v: 1, type: 'set_settings', settings: { kinetic_colour: 'palette' } }]);
  assert.deepEqual(noted, [{ views: [] }], 'the same note as a page change (no views in it)');

  assert.equal(win.setViewOptions({ view: 'kinetic', patch: { bubbles_theme: 'green' } }), false);
  assert.equal(win.setViewOptions({ view: 'off', patch: { kinetic_colour: 'palette' } }), false);
  assert.equal(win.setViewOptions({ view: 'kinetic', patch: { kinetic_colour: 'neon' } }), false);
  for (const bad of [null, undefined, 'kinetic', [], { patch: { kinetic_colour: 'palette' } }]) {
    assert.equal(win.setViewOptions(bad), false, JSON.stringify(bad));
  }
  assert.equal(sent.length, 1, 'nothing else is sent');
});

test('openSettings with a view takes the settings page to that look', () => {
  const sent = [];
  const win = new SettingsWindow({ feed: { connected: true, send: () => true }, controller: {}, windows: null, httpOrigin: 'http://127.0.0.1:1' });
  win.win = { isDestroyed: () => false, webContents: { send: (_channel, msg) => sent.push(msg) } };
  // a new window: the look waits for its page
  win.pageReady = false;
  assert.equal(win.showView('neon'), false);
  assert.equal(win.pendingView, 'neon');
  win.pageReady = true;
  assert.equal(win.showView('neon'), true);
  assert.deepEqual(sent, [{ type: 'open_view', view: 'neon' }]);
  assert.equal(win.pendingView, null);
  // an already open window switches to another look
  assert.equal(win.showView('glass'), true);
  assert.deepEqual(sent[1], { type: 'open_view', view: 'glass' });
  for (const bad of ['off', 'nonsense', null, 42]) assert.equal(win.showView(bad), false, String(bad));
  assert.equal(sent.length, 2, 'a bad view changes nothing');
});

test('main.js forwards the checked view and the new setViewOptions action', () => {
  assert.ok(ACTIONS.includes('setViewOptions'));
  const main = read('main.js');
  assert.match(main, /if \(action === 'openSettings'\) return actions\.openSettings\(arg\);/);
  assert.match(main, /openSettings: \(arg\) => settings && !shuttingDown && settings\.open\(\{ view: lookView\(/);
  assert.match(main, /if \(action === 'setViewOptions'\) return actions\.setViewOptions\(arg\);/);
  assert.match(main, /setViewOptions: \(arg\) => settings && !shuttingDown && settings\.setViewOptions\(arg\)/);
  const preload = read('home', 'preload.js');
  assert.match(preload, /'openSettings' \(\{view\}/);
  assert.match(preload, /'setViewOptions' \(\{view, patch\}/);
});

test('the settings page shows the look it is sent, on its Looks page', () => {
  const js = read('settings', 'renderer', 'settings.mjs');
  assert.match(js, /case "open_view": openOnView\(msg\.view\); return;/);
  assert.match(js, /function openOnView\(view\) \{\s*if \(!viewInfo\(view\)\) return;\s*if \(page !== "screens"\) showPage\("screens"\);\s*pickView\(view\);/);
  assert.match(js, /const top = \$\("view-panel"\)\.getBoundingClientRect\(\)\.top/);
  assert.match(js, /app\.scrollTo\(\{ top: Math\.max\(0, Math\.round\(top - bar - 8\)\)/);
  assert.match(js, /renderViewPanel\(eff, live\);\s*scrollViewPanel\(\);/, "the panel is brought into view again once its rows arrive");
  assert.match(read('lib', 'settingsbridge.js'), /function openViewMessage\(view\)/);
});

test('the Home popover offers the look\'s controls and opens Settings on it', () => {
  const js = read('home', 'renderer', 'customise.mjs');
  assert.match(js, /bridge\.action\("setViewOptions", \{ view: look\.view, patch: control\.patch\(value\) \}\)/);
  assert.match(js, /bridge\.action\("openSettings", \{ view: look\.view \}\)/);
  const html = read('home', 'renderer', 'index.html');
  assert.match(html, /id="customise-settings" title="This look in Settings">Settings</);
  assert.match(html, /id="customise-expand" aria-expanded="false" aria-controls="customise-more-body"/);
  assert.match(html, /<div id="customise-options" class="customise-options">/);
});
