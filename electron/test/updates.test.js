'use strict';
// Updates (lib/updates.js): when to check, what is downloaded and installed,
// the messages, the engines, development copies, and the build settings
// electron-updater relies on.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const updates = require('../lib/updates');
const { updatesMessage } = require('../lib/settingsbridge');

const {
  updateMode, isNewer, parseVersion, parseLatestRelease, releasePageEngine, electronUpdaterEngine,
  Updater, updateText, FIRST_CHECK_MS, CHECK_EVERY_MS, RELEASES_URL, LATEST_API_URL,
} = updates;

const ROOT = path.join(__dirname, '..');

// Timers the test fires by hand.
function fakeTimers() {
  const t = { pending: [], setTimeout(fn, ms) { const h = { fn, ms }; t.pending.push(h); return h; }, clearTimeout(h) { t.pending = t.pending.filter((x) => x !== h); } };
  t.fire = () => {
    const h = t.pending.shift();
    assert.ok(h, 'a timer is waiting');
    h.fn();
    return h.ms;
  };
  return t;
}

// An engine whose answers the test sets. Each call is recorded.
function fakeEngine({ check = { available: false, version: null }, download = null } = {}) {
  const e = {
    calls: [],
    installOnQuit: null,
    checkResult: check,
    downloadResult: download,
    async check() {
      e.calls.push('check');
      if (e.checkResult instanceof Error) throw e.checkResult;
      return e.checkResult;
    },
    async download(onProgress) {
      e.calls.push('download');
      onProgress(10.4);
      onProgress(10.2); // same rounded value: no extra change
      onProgress(55);
      if (e.downloadResult instanceof Error) throw e.downloadResult;
    },
    setInstallOnQuit(on) { e.installOnQuit = on; },
    install() { e.calls.push('install'); },
    openPage(url) { e.calls.push(`open ${url}`); },
  };
  return e;
}

const tick = () => new Promise((r) => setImmediate(r));

// -- when updates run at all -------------------------------------------------------

test('development copies, the mock feed and Linux never check', () => {
  assert.equal(updateMode({ platform: 'win32', packaged: false }), 'off', 'npm start');
  assert.equal(updateMode({ platform: 'darwin', packaged: false }), 'off');
  assert.equal(updateMode({ platform: 'win32', packaged: true, mock: true }), 'off');
  assert.equal(updateMode({ platform: 'linux', packaged: true }), 'off');
  assert.equal(updateMode({ platform: 'win32', packaged: true }), 'install');
  assert.equal(updateMode({ platform: 'darwin', packaged: true }), 'notify', 'ad-hoc signed: say so, no install');
});

test('a development copy: no timer, no check, no engine call, and the page says why', async () => {
  const timers = fakeTimers();
  const engine = fakeEngine({ check: { available: true, version: '9.0.0' } });
  const logs = [];
  const u = new Updater({ mode: 'off', currentVersion: '0.1.0', engine, timers, log: (m) => logs.push(m) });
  u.start();
  assert.equal(timers.pending.length, 0);
  await u.check({ manual: true });
  assert.deepEqual(engine.calls, []);
  assert.equal(u.act(), null);
  u.setAutoInstall(false);
  assert.equal(u.getState().mode, 'off');
  const t = updateText(u.getState());
  assert.equal(t.canCheck, false);
  assert.match(t.line, /development copy/);
  assert.ok(logs.some((m) => /off/.test(m)));
});

test('an engine that failed to load means off', () => {
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine: null });
  assert.equal(u.getState().mode, 'off');
});

test('checks a little after start, then every few hours, even after a failed check', async () => {
  const timers = fakeTimers();
  const engine = fakeEngine({ check: new Error('offline') });
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers });
  u.start();
  assert.equal(timers.pending.length, 1);
  assert.equal(timers.pending[0].ms, FIRST_CHECK_MS);
  assert.ok(FIRST_CHECK_MS >= 10 * 1000 && FIRST_CHECK_MS <= 2 * 60 * 1000, 'not during start-up, but soon');
  assert.ok(CHECK_EVERY_MS >= 60 * 60 * 1000 && CHECK_EVERY_MS <= 12 * 60 * 60 * 1000, 'every few hours');
  timers.fire();
  await tick();
  await tick();
  assert.deepEqual(engine.calls, ['check']);
  assert.equal(timers.pending.length, 1, 'scheduled again');
  assert.equal(timers.pending[0].ms, CHECK_EVERY_MS);
  engine.checkResult = { available: false, version: '1.0.0' };
  timers.fire();
  await tick();
  await tick();
  assert.deepEqual(engine.calls, ['check', 'check']);
  assert.equal(timers.pending[0].ms, CHECK_EVERY_MS);
  u.stop();
  assert.equal(timers.pending.length, 0);
});

// -- Windows: download and install ---------------------------------------------------

test('Windows, automatic (the default): a new version downloads in the background and installs on quit', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.2.0' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.1.0', engine, timers: fakeTimers() });
  assert.equal(u.getState().autoInstall, true, 'on by default');
  const seen = [];
  u.on('change', (s) => seen.push(s.status));
  const after = await u.check();
  assert.equal(after.status, 'downloading', 'the check returns while the download runs');
  await u.downloading;
  assert.deepEqual(engine.calls, ['check', 'download']);
  assert.equal(engine.installOnQuit, true);
  const s = u.getState();
  assert.equal(s.status, 'ready');
  assert.equal(s.version, '1.2.0');
  assert.ok(!seen.includes('checking'), 'a background check shows nothing while it runs');
  assert.deepEqual(seen.filter((x, i) => x !== seen[i - 1]), ['available', 'downloading', 'ready']);

  const t = updateText(s);
  assert.equal(t.action, 'install');
  assert.equal(t.actionLabel, 'Restart now');
  assert.match(t.line, /1\.2\.0 is ready\. It installs when Afterglow quits/);
  assert.match(t.banner, /1\.2\.0 is ready/);
  assert.match(t.tray, /Restart to update to 1\.2\.0/);

  // A check while one is ready changes nothing; Restart now installs.
  await u.check({ manual: true });
  assert.deepEqual(engine.calls, ['check', 'download']);
  assert.equal(u.act(), 'install');
  assert.deepEqual(engine.calls, ['check', 'download', 'install']);
});

test('download progress is shown in whole percent, without repeats', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.2.0' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.1.0', engine, timers: fakeTimers() });
  const progress = [];
  u.on('change', (s) => { if (s.status === 'downloading') progress.push(s.progress); });
  await u.check();
  await u.downloading;
  assert.deepEqual(progress, [0, 10, 55]);
  assert.match(updateText({ ...u.getState(), status: 'downloading', progress: 55 }).line, /Downloading version 1\.2\.0… 55%/);
  assert.equal(updateText({ ...u.getState(), status: 'downloading', progress: 0 }).line, 'Downloading version 1.2.0…');
});

test('Windows, setting off: says a version is available; downloads only when asked', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, autoInstall: false, timers: fakeTimers() });
  await u.check();
  assert.deepEqual(engine.calls, ['check']);
  assert.equal(u.getState().status, 'available');
  const t = updateText(u.getState());
  assert.equal(t.action, 'download');
  assert.equal(t.actionLabel, 'Download update');
  assert.match(t.banner, /2\.0\.0 is available/);
  assert.match(t.tray, /Download Afterglow 2\.0\.0/);

  assert.equal(u.act(), 'download');
  await u.downloading;
  assert.equal(u.getState().status, 'ready');
  assert.equal(engine.installOnQuit, true, 'the user asked for it: it installs on quit');
});

test('turning the setting on downloads a waiting version; off stops install on quit', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, autoInstall: false, timers: fakeTimers() });
  await u.check();
  u.setAutoInstall(true);
  await u.downloading;
  assert.equal(u.getState().status, 'ready');
  assert.equal(engine.installOnQuit, true);
  u.setAutoInstall(false);
  assert.equal(engine.installOnQuit, false, 'downloaded automatically, then the setting went off: not on quit');
  assert.equal(u.getState().autoInstall, false);
  assert.equal(updateText(u.getState()).action, 'install', 'Restart now still works');
});

test('a failed background download is quiet and tried again at the next check', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' }, download: new Error('ECONNRESET') });
  const logs = [];
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers: fakeTimers(), log: (m) => logs.push(m) });
  await u.check();
  await u.downloading;
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().error, null, 'no error shown');
  assert.ok(logs.some((m) => /download failed: ECONNRESET/.test(m)));
  engine.downloadResult = null;
  await u.check();
  await u.downloading;
  assert.equal(u.getState().status, 'ready');
  assert.deepEqual(engine.calls, ['check', 'download', 'check', 'download']);
});

test('a failed download the user asked for says so', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' }, download: new Error('offline') });
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, autoInstall: false, timers: fakeTimers() });
  await u.check();
  await u.download({ byUser: true });
  assert.equal(u.getState().error, 'download');
  assert.match(updateText(u.getState()).line, /Couldn't download version 2\.0\.0/);
});

// -- checks and errors -----------------------------------------------------------------

test('a failed background check stays quiet (no error, state unchanged); only a manual one says so', async () => {
  const engine = fakeEngine({ check: Object.assign(new Error('HttpError: 403 rate limit exceeded'), { code: 'ERR' }) });
  const logs = [];
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers: fakeTimers(), log: (m) => logs.push(m) });
  const changes = [];
  u.on('change', (s) => changes.push(s));
  const s = await u.check();
  assert.equal(s.status, 'idle');
  assert.equal(changes.length, 0, 'nothing to show');
  assert.ok(logs.some((m) => /check failed: HttpError: 403/.test(m)), 'logged');

  const p = u.check({ manual: true });
  assert.equal(u.getState().status, 'checking', '"Checking…" while the user waits');
  assert.equal(updateText(u.getState()).line, 'Checking for updates…');
  const after = await p;
  assert.equal(after.status, 'error');
  assert.equal(updateText(after).line, "Couldn't check for updates. Check your internet connection and try again.");

  // The next background check succeeds: the error goes away.
  engine.checkResult = { available: false, version: '1.0.0' };
  assert.equal((await u.check()).status, 'up-to-date');
  assert.equal(updateText(u.getState()).line, 'Afterglow is up to date.');
});

test('a manual check that joins a background one still reports its result', async () => {
  let release;
  const engine = fakeEngine();
  engine.check = () => { engine.calls.push('check'); return new Promise((_res, rej) => { release = () => rej(new Error('offline')); }); };
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers: fakeTimers() });
  const bg = u.check();
  const manual = u.check({ manual: true });
  assert.equal(bg, manual, 'one check at a time');
  release();
  assert.equal((await manual).status, 'error');
  assert.deepEqual(engine.calls, ['check']);
});

test('up to date: a manual check says so', async () => {
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine: fakeEngine(), timers: fakeTimers() });
  const s = await u.check({ manual: true });
  assert.equal(s.status, 'up-to-date');
  assert.equal(updateText(s).action, null);
  assert.equal(updateText(s).banner, null, 'nothing on the home window');
  assert.equal(updateText(s).tray, null);
});

// -- Mac: say so and open the release page ----------------------------------------------

test('Mac: a newer release offers the download page, never downloads or installs', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.3.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.3.0' } });
  const u = new Updater({ mode: 'notify', currentVersion: '1.2.0', engine, timers: fakeTimers() });
  await u.check();
  assert.equal(u.getState().status, 'available');
  assert.deepEqual(engine.calls, ['check']);
  const t = updateText(u.getState());
  assert.equal(t.action, 'open');
  assert.equal(t.actionLabel, 'Open download page');
  assert.match(t.line, /1\.3\.0 is available/);
  assert.match(t.tray, /Download Afterglow 1\.3\.0…/);
  assert.equal(u.act(), 'open');
  await tick();
  assert.deepEqual(engine.calls, ['check', 'open https://github.com/oweber3/afterglow/releases/tag/v1.3.0']);
  assert.equal(await u.download({ byUser: true }).then((s) => s.status), 'available', 'no download on a Mac');
  u.setAutoInstall(false);
  assert.equal(engine.installOnQuit, null);
});

test('versions: newer, older, pre-releases, junk', () => {
  assert.deepEqual(parseVersion('v1.2.3').nums, [1, 2, 3]);
  assert.equal(parseVersion('1.2'), null);
  assert.equal(isNewer('1.2.4', '1.2.3'), true);
  assert.equal(isNewer('v1.10.0', '1.9.9'), true, 'numbers, not text');
  assert.equal(isNewer('1.2.3', '1.2.3'), false);
  assert.equal(isNewer('1.2.2', '1.2.3'), false);
  assert.equal(isNewer('2.0.0', '10.0.0'), false);
  assert.equal(isNewer('1.2.3', '1.2.3-beta.1'), true);
  assert.equal(isNewer('1.2.3-beta.1', '1.2.3'), false);
  assert.equal(isNewer('nope', '1.0.0'), false);
  assert.equal(isNewer('1.0.0', ''), false);
});

test('GitHub latest release: tag and page; drafts, pre-releases and odd links are ignored', () => {
  assert.deepEqual(parseLatestRelease({ tag_name: 'v1.4.0', html_url: 'https://github.com/oweber3/afterglow/releases/tag/v1.4.0' }),
    { version: '1.4.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.4.0' });
  assert.deepEqual(parseLatestRelease({ tag_name: 'v1.4.0', html_url: 'https://evil.example/x' }), { version: '1.4.0', url: RELEASES_URL });
  assert.equal(parseLatestRelease({ tag_name: 'v1.4.0', draft: true }), null);
  assert.equal(parseLatestRelease({ tag_name: 'v1.4.0', prerelease: true }), null);
  assert.equal(parseLatestRelease({ tag_name: 'latest' }), null);
  assert.equal(parseLatestRelease(null), null);
});

test('Mac engine: asks the GitHub API; errors (rate limit, offline) reject', async () => {
  const asked = [];
  const reply = (status, body) => async (url, opts) => { asked.push([url, opts]); return { ok: status === 200, status, json: async () => body }; };
  const opened = [];
  let e = releasePageEngine({ fetchFn: reply(200, { tag_name: 'v0.3.0', html_url: 'https://github.com/oweber3/afterglow/releases/tag/v0.3.0' }), currentVersion: '0.2.1', openUrl: (u) => opened.push(u) });
  assert.deepEqual(await e.check(), { available: true, version: '0.3.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v0.3.0' });
  assert.equal(asked[0][0], LATEST_API_URL);
  assert.match(asked[0][1].headers['User-Agent'], /Afterglow/);
  e.openPage(null);
  assert.deepEqual(opened, [RELEASES_URL]);

  e = releasePageEngine({ fetchFn: reply(200, { tag_name: 'v0.2.1' }), currentVersion: '0.2.1', openUrl: () => {} });
  assert.equal((await e.check()).available, false);
  e = releasePageEngine({ fetchFn: reply(403, {}), currentVersion: '0.2.1', openUrl: () => {} });
  await assert.rejects(e.check(), /403 \(rate limited\)/);
  e = releasePageEngine({ fetchFn: async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); }, currentVersion: '0.2.1', openUrl: () => {} });
  await assert.rejects(e.check(), /DISCONNECTED/);
});

// -- the electron-updater adapter ------------------------------------------------------

function fakeAutoUpdater() {
  const a = new EventEmitter();
  a.calls = [];
  a.checkResult = null;
  a.checkForUpdates = async () => { a.calls.push('check'); return a.checkResult; };
  a.downloadUpdate = async () => {
    a.calls.push('download');
    a.emit('download-progress', { percent: 42.5 });
    return ['C:\\x\\Afterglow-Setup.exe'];
  };
  a.quitAndInstall = (silent, runAfter) => a.calls.push(`install ${silent} ${runAfter}`);
  return a;
}

test('electron-updater: no automatic download, a logger, and an error listener so errors never crash', async () => {
  const au = fakeAutoUpdater();
  const logs = [];
  const e = electronUpdaterEngine({ autoUpdater: au, log: (m) => logs.push(m) });
  assert.equal(au.autoDownload, false, 'Updater decides when to download');
  assert.equal(au.autoInstallOnAppQuit, true);
  assert.equal(au.allowPrerelease, false);
  assert.equal(au.allowDowngrade, false);
  const dev = fakeAutoUpdater();
  electronUpdaterEngine({ autoUpdater: dev, prerelease: true });
  assert.equal(dev.allowPrerelease, true, 'Afterglow Dev takes its X.Y.Z-dev.N builds');
  assert.equal(dev.allowDowngrade, false);
  assert.equal(au.disableWebInstaller, true);
  assert.doesNotThrow(() => au.emit('error', new Error('net::ERR_NAME_NOT_RESOLVED')));
  au.logger.error(new Error('boom'));
  au.logger.info('Checking for update');
  assert.deepEqual(logs, ['updater error: boom', 'updater info: Checking for update']);

  assert.deepEqual(await e.check(), { available: false, version: null }, 'null result (not packaged)');
  au.checkResult = { isUpdateAvailable: true, updateInfo: { version: '1.5.0' } };
  assert.deepEqual(await e.check(), { available: true, version: '1.5.0' });
  au.checkResult = { isUpdateAvailable: false, updateInfo: { version: '1.4.0' } };
  assert.deepEqual(await e.check(), { available: false, version: '1.4.0' });

  const pct = [];
  await e.download((p) => pct.push(p));
  assert.deepEqual(pct, [42.5]);
  assert.equal(au.listenerCount('download-progress'), 0, 'progress listener removed');
  e.setInstallOnQuit(false);
  assert.equal(au.autoInstallOnAppQuit, false);
  e.install();
  assert.equal(au.calls.at(-1), 'install true true', 'silent, and Afterglow starts again');
});

// -- settings page and home window ----------------------------------------------------

test('settings page: the updates rows', async () => {
  const { updatesView } = await import(pathToFileURL(path.join(ROOT, 'settings', 'renderer', 'model.mjs')).href);
  const none = updatesView(null);
  assert.equal(none.canCheck, false);
  assert.equal(none.actionLabel, null);

  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine: fakeEngine({ check: { available: true, version: '1.1.0' } }), autoInstall: false, timers: fakeTimers() });
  let v = updatesView(updatesMessage(u, updateText));
  assert.deepEqual(v, { version: 'version 1.0.0', line: 'Afterglow looks for new versions every few hours.', actionLabel: null, canCheck: true, busy: false, showAutoInstall: true });
  await u.check();
  v = updatesView(updatesMessage(u, updateText));
  assert.equal(v.actionLabel, 'Download update');

  const mac = new Updater({ mode: 'notify', currentVersion: '1.0.0', engine: fakeEngine(), timers: fakeTimers() });
  assert.equal(updatesView(updatesMessage(mac, updateText)).showAutoInstall, false, 'a Mac cannot install by itself');
  const dev = new Updater({ mode: 'off', currentVersion: '1.0.0', engine: fakeEngine() });
  v = updatesView(updatesMessage(dev, updateText));
  assert.equal(v.canCheck, false);
  assert.match(v.line, /development copy/);
  assert.equal(updatesMessage(null, updateText), null);
});

test('home window and settings: the update action is allowed and wired', () => {
  const fs = require('node:fs');
  const { ACTIONS } = require('../home');
  assert.ok(ACTIONS.includes('update'));
  const html = fs.readFileSync(path.join(ROOT, 'settings', 'renderer', 'index.html'), 'utf8');
  for (const id of ['app-version', 'update-line', 'update-action', 'update-check', 'auto-update']) assert.ok(html.includes(`id="${id}"`), id);
  const general = html.slice(html.indexOf('data-page="general" aria-labelledby'));
  assert.ok(general.includes('id="update-check"'), 'on the General page');
  const home = fs.readFileSync(path.join(ROOT, 'home', 'renderer', 'index.html'), 'utf8');
  assert.ok(home.includes('id="update-note"') && home.includes('id="update-button"'));
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /label: 'Check for updates…'/, 'tray menu');
  assert.match(main, /require\('electron-updater'\)/);
  assert.match(main, /updateMode\(\{ platform: process\.platform, packaged: app\.isPackaged, mock: MOCK \}\)/, 'development copies are off');
});

// -- build settings electron-updater relies on --------------------------------------------

test('package.json: electron-updater ships with the app; the Windows build publishes to this repo', () => {
  const pkg = require('../package.json');
  assert.match(pkg.dependencies['electron-updater'], /^\d+\.\d+\.\d+$/, 'a runtime dependency, pinned');
  assert.ok(!(pkg.devDependencies || {})['electron-updater']);
  const b = pkg.build;
  assert.deepEqual(b.win.publish, [{ provider: 'github', owner: updates.REPO.owner, repo: updates.REPO.repo}],
    'writes app-update.yml and latest.yml (the workflow uploads them; electron-builder never does: --publish never)');
  assert.equal(b.publish, null, 'the Mac build is unchanged (it cannot install updates)');
  assert.notEqual(b.nsis.differentialPackage, false, 'the .blockmap for smaller downloads');
  assert.equal(b.nsis.oneClick, true);
  assert.equal(b.nsis.perMachine, false, 'per-user: updates install without admin rights');
});

// -- edge cases (fresh-eyes review) --------------------------------------------------

test('the setting turned off mid-download: install-on-quit stays on until the download ends, then follows the setting', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' } });
  const flags = [];
  engine.setInstallOnQuit = (on) => { engine.installOnQuit = on; flags.push(on); };
  let finish;
  engine.download = () => { engine.calls.push('download'); return new Promise((r) => { finish = r; }); };
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers: fakeTimers() });
  await u.check();
  u.setAutoInstall(false);
  assert.equal(engine.installOnQuit, true, 'electron-updater only sets up install-on-quit if the flag is on when the download ends');
  finish();
  await u.downloading;
  assert.equal(engine.installOnQuit, false, 'then the setting applies');
  assert.equal(u.getState().installOnQuit, false);
  assert.equal(updateText(u.getState()).line, 'Version 2.0.0 is ready. Click Restart now to install it.', 'no promise of an install on quit');
  u.setAutoInstall(true);
  assert.equal(engine.installOnQuit, true);
  assert.match(updateText(u.getState()).line, /installs when Afterglow quits/);
});

test('a check that ends after the user clicked "Download update" does not undo the download', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, autoInstall: false, timers: fakeTimers() });
  await u.check();
  let release;
  engine.check = () => new Promise((r) => { release = () => r({ available: true, version: '2.0.0' }); });
  const bg = u.check();
  u.act(); // Download update
  await u.downloading;
  release();
  await bg;
  assert.equal(u.getState().status, 'ready');
});

test('a failed manual check keeps offering a version already found', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.3.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.3.0' } });
  const u = new Updater({ mode: 'notify', currentVersion: '1.2.0', engine, timers: fakeTimers() });
  await u.check();
  engine.checkResult = new Error('offline');
  const s = await u.check({ manual: true });
  assert.equal(s.status, 'available');
  const t = updateText(s);
  assert.equal(t.action, 'open', 'the button stays');
  assert.match(t.line, /Couldn't check for updates just now\. Version 1\.3\.0 is available/);
});

test('Mac check has a time limit', async () => {
  let opts = null;
  const e = releasePageEngine({ fetchFn: async (_u, o) => { opts = o; return { ok: true, status: 200, json: async () => ({ tag_name: 'v1.0.0' }) }; }, currentVersion: '1.0.0', openUrl: () => {} });
  await e.check();
  assert.ok(opts.signal instanceof AbortSignal);
});

test('settings: the auto-install setting reaches the updater even if saving failed', () => {
  const src = require('node:fs').readFileSync(path.join(ROOT, 'settings', 'index.js'), 'utf8');
  assert.match(src, /\n {6}this\.onPrefsChanged\(prefs\);/, 'not only when saved');
});
