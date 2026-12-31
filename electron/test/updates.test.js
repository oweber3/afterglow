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
  assert.equal(updateMode({ platform: 'darwin', packaged: true }), 'install', 'a Mac copy installs too (main.js turns it into notify where it cannot)');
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
  assert.match(t.line, /1\.2\.0 is ready\. It installs the next time Afterglow starts/);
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
  assert.equal(engine.installOnQuit, true, 'the user asked for it: it installs next time');
});

test('turning the setting on downloads a waiting version; off stops the next-launch install', async () => {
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
  // Afterglow Dev's builds (semver pre-release order).
  assert.equal(isNewer('0.2.1-dev.10', '0.2.1-dev.9'), true, 'run numbers as numbers');
  assert.equal(isNewer('0.2.1-dev.9', '0.2.1-dev.10'), false);
  assert.equal(isNewer('0.2.1-dev.100', '0.2.1-dev.99'), true);
  assert.equal(isNewer('0.2.1-dev.7', '0.2.1-dev.7'), false);
  assert.equal(isNewer('0.3.1-dev.8', '0.2.1-dev.70'), true, 'a build after the next release');
  assert.equal(isNewer('1.0.0-beta', '1.0.0-1'), true, 'words after numbers');
  assert.equal(isNewer('1.0.0-dev.1.1', '1.0.0-dev.1'), true, 'more parts');
  assert.equal(isNewer('1.0.0-dev.1', '1.0.0-dev.1.1'), false);
  assert.equal(updates.channelOfVersion('0.2.1-dev.5'), 'dev');
  assert.equal(updates.channelOfVersion('0.2.1'), 'stable');
  assert.equal(updates.channelOfVersion('0.2.1-beta.1'), 'stable');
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
  assert.equal(au.autoInstallOnAppQuit, false, 'Windows never installs on quit');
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
  e.setInstallOnQuit(true);
  assert.equal(au.autoInstallOnAppQuit, false, 'autoInstallOnAppQuit stays off even when armed for next launch');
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

test('the setting turned off mid-download: a partial download is never armed', async () => {
  const engine = fakeEngine({ check: { available: true, version: '2.0.0' } });
  const flags = [];
  engine.setInstallOnQuit = (on) => { engine.installOnQuit = on; flags.push(on); };
  let finish;
  engine.download = () => { engine.calls.push('download'); return new Promise((r) => { finish = r; }); };
  const u = new Updater({ mode: 'install', currentVersion: '1.0.0', engine, timers: fakeTimers() });
  await u.check();
  u.setAutoInstall(false);
  assert.deepEqual(flags, [], 'no marker while downloading');
  finish();
  await u.downloading;
  assert.equal(engine.installOnQuit, false, 'then the setting applies');
  assert.equal(u.getState().installOnQuit, false);
  assert.equal(updateText(u.getState()).line, 'Version 2.0.0 is ready. Click Restart now to install it.', 'no promise of installation');
  u.setAutoInstall(true);
  assert.equal(engine.installOnQuit, true);
  assert.match(updateText(u.getState()).line, /installs the next time Afterglow starts/);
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

// -- Mac: installing updates itself (macUpdateEngine, macSwapScript) -----------------------

const fs = require('node:fs');
const os = require('node:os');
const { createHash } = require('node:crypto');
const {
  MAC_MANIFEST, MAC_ZIPS, MAC_REASONS, releaseAssetUrl, parseMacManifest, macBundlePath, macInstallBlocker,
  shQuote, macSwapScript, parseDesignatedRequirement, isStableRequirement, macUpdateEngine,
} = updates;

const sha512 = (buf) => createHash('sha512').update(buf).digest('base64');
const SHA = sha512(Buffer.from('x'));
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `afterglow-${name}-`));

test('Mac manifest: only this repo\'s fixed file names, a real size and SHA-512, the release\'s own version', () => {
  const good = { version: '1.4.0', files: [{ arch: 'arm64', name: 'Afterglow-Mac.zip', size: 10, sha512: SHA }, { arch: 'x64', name: 'Afterglow-Mac-Intel.zip', size: 11, sha512: SHA }] };
  assert.deepEqual(parseMacManifest(good, '1.4.0'), good);
  assert.equal(parseMacManifest(good, '1.5.0'), null, 'a manifest of another version');
  const bad = (f) => parseMacManifest({ version: '1.4.0', files: [{ arch: 'arm64', name: 'Afterglow-Mac.zip', size: 10, sha512: SHA, ...f }] }, '1.4.0');
  assert.equal(bad({ name: '../../evil.zip' }), null);
  assert.equal(bad({ name: 'Afterglow-Mac-Intel.zip' }), null, 'the name must match the CPU');
  assert.equal(bad({ arch: 'ppc' }), null);
  assert.equal(bad({ arch: '__proto__' }), null);
  assert.equal(bad({ size: 0 }), null);
  assert.equal(bad({ size: 1.5 }), null);
  assert.equal(bad({ size: 3 * 1024 ** 3 }), null);
  assert.equal(bad({ sha512: 'abc' }), null);
  assert.equal(parseMacManifest(null, '1.4.0'), null);
  assert.equal(parseMacManifest({ version: 'x', files: [] }, null), null);
  assert.equal(releaseAssetUrl('1.4.0', MAC_MANIFEST), 'https://github.com/oweber3/afterglow/releases/download/v1.4.0/latest-mac.json');
  assert.deepEqual(MAC_ZIPS, { arm64: 'Afterglow-Mac.zip', x64: 'Afterglow-Mac-Intel.zip' });
});

test('Mac: where the app runs decides whether it can replace itself', () => {
  assert.equal(macBundlePath('/Applications/Afterglow.app/Contents/MacOS/Afterglow'), '/Applications/Afterglow.app');
  assert.equal(macBundlePath('/Users/me/Apps/My Afterglow.app/Contents/MacOS/Afterglow'), '/Users/me/Apps/My Afterglow.app');
  assert.equal(macBundlePath('/usr/local/bin/electron'), null);
  const writable = (set) => (p) => set.includes(p);
  assert.equal(macInstallBlocker({ bundle: '/Applications/Afterglow.app', canWrite: writable(['/Applications', '/Applications/Afterglow.app']) }), null);
  assert.equal(macInstallBlocker({ bundle: '/Applications/Afterglow.app', canWrite: writable(['/Applications/Afterglow.app']) }), 'readOnly', 'a standard user, admin-owned Applications');
  assert.equal(macInstallBlocker({ bundle: '/Volumes/Afterglow 1.4.0/Afterglow.app', canWrite: () => false }), 'diskImage');
  assert.equal(macInstallBlocker({ bundle: '/private/var/folders/x/AppTranslocation/ABC/d/Afterglow.app', canWrite: () => true }), 'translocated');
  assert.equal(macInstallBlocker({ bundle: null, canWrite: () => true }), 'readOnly');
  for (const k of ['diskImage', 'translocated', 'readOnly', 'noFiles', 'signature', 'blocked', 'failed']) assert.ok(MAC_REASONS[k], k);
});

test('Mac, a copy that can\'t replace itself: the download page, with the reason', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.3.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.3.0' } });
  const u = new Updater({ mode: 'notify', reason: 'diskImage', currentVersion: '1.2.0', engine, timers: fakeTimers() });
  await u.check();
  const t = updateText(u.getState());
  assert.equal(t.action, 'open');
  assert.equal(t.line, `Version 1.3.0 is available. ${MAC_REASONS.diskImage}`);
  assert.deepEqual(engine.calls, ['check'], 'never downloads');
  // A Windows copy never carries a reason.
  assert.equal(new Updater({ mode: 'install', reason: 'diskImage', currentVersion: '1', engine: fakeEngine(), timers: fakeTimers() }).getState().manual, null);
});

test('Mac, a version it can\'t install (no Mac files, signed differently): the download page, no download', async () => {
  const engine = fakeEngine({ check: { available: true, version: '1.3.0', url: 'u', manual: 'noFiles' } });
  const u = new Updater({ mode: 'install', currentVersion: '1.2.0', engine, timers: fakeTimers() });
  await u.check();
  await tick();
  assert.equal(u.getState().manual, 'noFiles');
  assert.deepEqual(engine.calls, ['check']);
  assert.equal(updateText(u.getState()).actionLabel, 'Open download page');
  assert.equal(u.act(), 'open');
  await tick();
  assert.deepEqual(engine.calls, ['check', 'open u']);

  // Found out while downloading (the signature): stops offering the download.
  const e2 = fakeEngine({ check: { available: true, version: '1.3.0', url: 'u' } });
  e2.downloadResult = Object.assign(new Error('signed differently'), { manual: 'signature' });
  const u2 = new Updater({ mode: 'install', currentVersion: '1.2.0', engine: e2, timers: fakeTimers() });
  await u2.check();
  await u2.downloading;
  assert.equal(u2.getState().status, 'available');
  assert.equal(u2.getState().manual, 'signature');
  assert.equal(u2.getState().error, null);
  assert.match(updateText(u2.getState()).line, /signed differently/);
  await u2.download({ byUser: true });
  assert.deepEqual(e2.calls, ['check', 'download'], 'not downloaded again');
  // A later check that finds it installable again clears it.
  e2.checkResult = { available: false, version: null };
  await u2.check();
  assert.equal(u2.getState().manual, null);
});

test('designated requirement: a certificate-signed copy demands the same certificate; ad-hoc can\'t', () => {
  const out = 'Executable=/Applications/Afterglow.app/Contents/MacOS/Afterglow\ndesignated => identifier "com.afterglow.desktop" and certificate root = H"0123abcd"\n';
  const req = parseDesignatedRequirement(out);
  assert.equal(req, 'identifier "com.afterglow.desktop" and certificate root = H"0123abcd"');
  assert.equal(isStableRequirement(req), true);
  assert.equal(isStableRequirement(parseDesignatedRequirement('designated => cdhash H"99aa"')), false);
  assert.equal(parseDesignatedRequirement('nothing'), null);
  assert.equal(isStableRequirement(null), false);
});

// A fake Mac: GitHub (fetch), the macOS tools (run) and the detached script (spawn).
function fakeMac({ latest = '1.4.0', zip = Buffer.from('pretend this is a zipped Afterglow.app'), manifest, ownReq = 'designated => cdhash H"aa"', newVersion, newId = 'com.afterglow.desktop', codesignOk = true, requirementOk = true, arch = 'arm64', published, now } = {}) {
  const workDir = tmp('mac-update');
  const m = {
    workDir, asked: [], ran: [], spawned: [], quits: 0, opened: [],
    manifest: manifest !== undefined ? manifest : { version: latest, files: [{ arch: 'arm64', name: 'Afterglow-Mac.zip', size: zip.length, sha512: sha512(zip) }] },
    zip,
  };
  m.fetchFn = async (url, opts) => {
    m.asked.push(url);
    assert.ok(opts.signal instanceof AbortSignal, `${url} has a time limit`);
    if (url === LATEST_API_URL) return Response.json({ tag_name: `v${latest}`, html_url: `https://github.com/oweber3/afterglow/releases/tag/v${latest}`, ...(published ? { published_at: published } : {}) });
    if (url === releaseAssetUrl(latest, MAC_MANIFEST)) return m.manifest === null ? new Response('Not Found', { status: 404 }) : Response.json(m.manifest);
    if (url === releaseAssetUrl(latest, 'Afterglow-Mac.zip')) return new Response(m.zip);
    return new Response('Not Found', { status: 404 });
  };
  m.run = async (cmd, args) => {
    m.ran.push([path.posix.basename(cmd), ...args]);
    if (cmd === '/usr/bin/ditto') {
      fs.mkdirSync(path.join(args[3], 'Afterglow.app', 'Contents'), { recursive: true });
      return { stdout: '', stderr: '' };
    }
    if (cmd === '/usr/bin/plutil') {
      const own = /^[\\/]Applications[\\/]/.test(args[5]); // this copy's Info.plist
      if (args[1] === 'CFBundleIdentifier') return { stdout: own ? 'com.afterglow.desktop\n' : `${newId}\n`, stderr: '' };
      return { stdout: `${newVersion || latest}\n`, stderr: '' };
    }
    if (cmd === '/usr/bin/codesign') {
      if (args[0] === '-d') return { stdout: '', stderr: `Executable=/x\n${ownReq}\n` };
      if (args.some((a) => a.startsWith('-R='))) { if (!requirementOk) throw new Error('codesign failed: does not satisfy'); }
      else if (!codesignOk) throw new Error('codesign failed: invalid signature');
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${cmd}`);
  };
  m.restart = () => macUpdateEngine({
    fetchFn: m.fetchFn, currentVersion: '1.3.0', openUrl: (u) => m.opened.push(u), arch, bundle: '/Applications/Afterglow.app',
    workDir, run: m.run, spawn: (cmd, args) => m.spawned.push([cmd, ...args]), quit: () => { m.quits += 1; }, pid: 4242, ...(now ? { now } : {}),
    shPath: (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/'),
  });
  m.engine = m.restart();
  m.done = () => fs.rmSync(workDir, { recursive: true, force: true });
  return m;
}

test('Mac engine: finds the version, downloads it, checks the SHA-512 and signature, unpacks it, installs on "Restart now"', async () => {
  const m = fakeMac();
  try {
    const r = await m.engine.check();
    assert.deepEqual(r, { available: true, version: '1.4.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.4.0' });
    assert.deepEqual(m.asked, [LATEST_API_URL, releaseAssetUrl('1.4.0', MAC_MANIFEST)]);
    const progress = [];
    await m.engine.download((p) => progress.push(p));
    assert.equal(progress.at(-1), 100);
    assert.deepEqual(m.ran.map((r) => r.slice(0, 3)), [
      ['ditto', '-x', '-k'],
      ['plutil', '-extract', 'CFBundleIdentifier'], ['plutil', '-extract', 'CFBundleIdentifier'], ['plutil', '-extract', 'CFBundleShortVersionString'],
      ['codesign', '--verify', '--deep'],
      ['codesign', '-d', '-r-'],
    ], 'ad-hoc copy: no certificate check');
    assert.ok(fs.existsSync(path.join(m.workDir, '1.4.0', 'update.zip')), 'the zip is kept for verification next launch');
    assert.ok(fs.existsSync(path.join(m.workDir, '1.4.0', 'app', 'Afterglow.app')));

    await m.engine.install();
    await tick();
    assert.equal(m.quits, 1);
    assert.deepEqual(m.spawned, [['/bin/sh', path.join(m.workDir, 'install.sh')]]);
    const script = fs.readFileSync(path.join(m.workDir, 'install.sh'), 'utf8');
    assert.match(script, /^PID=4242$/m);
    assert.match(script, /^APP='\/Applications\/Afterglow\.app'$/m);
    assert.match(script, /^RELAUNCH=1$/m);
    m.engine.beforeQuit?.();
    await m.engine.install();
    assert.equal(m.spawned.length, 1, 'started once');
  } finally {
    m.done();
  }
});

test('Mac engine: a damaged or wrong-sized download is refused before anything is unpacked', async () => {
  for (const [what, patch, msg] of [
    ['hash', (m) => { m.manifest.files[0].sha512 = sha512(Buffer.from('other')); }, /SHA-512 does not match/],
    ['short', (m) => { m.manifest.files[0].size += 5; }, /incomplete/],
    ['long', (m) => { m.manifest.files[0].size -= 5; }, /bigger than/],
  ]) {
    const m = fakeMac();
    try {
      patch(m);
      await m.engine.check();
      await assert.rejects(m.engine.download(), msg, what);
      assert.deepEqual(m.ran, [], `${what}: nothing unpacked or run`);
      assert.ok(!fs.existsSync(path.join(m.workDir, '1.4.0')), `${what}: the download is removed`);
      await m.engine.install();
      assert.deepEqual(m.spawned, [], `${what}: nothing to install`);
    } finally {
      m.done();
    }
  }
});

test('Mac engine: the unpacked app must be Afterglow, this version, intact, and signed like this copy', async () => {
  const certReq = 'designated => identifier "com.afterglow.desktop" and certificate root = H"0123"';
  const cases = [
    [{ newId: 'com.evil.app' }, 'signature'],
    [{ codesignOk: false }, 'signature'],
    [{ ownReq: certReq, requirementOk: false }, 'signature'],
    [{ newVersion: '1.3.9' }, null],
  ];
  for (const [opts, manual] of cases) {
    const m = fakeMac(opts);
    try {
      await m.engine.check();
      const err = await m.engine.download().then(() => null, (e) => e);
      assert.ok(err, JSON.stringify(opts));
      assert.equal(err.manual || null, manual, JSON.stringify(opts));
      assert.ok(!fs.existsSync(path.join(m.workDir, '1.4.0')));
    } finally {
      m.done();
    }
  }
  const m = fakeMac({ ownReq: certReq });
  try {
    await m.engine.check();
    await m.engine.download();
    assert.ok(m.ran.some((r) => r[0] === 'codesign' && r.includes(`-R=${certReq.slice('designated => '.length)}`)), 'checked against this copy\'s requirement');
  } finally {
    m.done();
  }
});

test('Mac engine: releases it can\'t install by itself offer the download page', async () => {
  let m = fakeMac({ manifest: null });
  try {
    await assert.rejects(m.engine.check(), /latest-mac\.json is not in release 1\.4\.0/, 'being replaced by attach-intel: a quiet retry, not the download page');
  } finally { m.done(); }
  m = fakeMac({ arch: 'x64' });
  try { assert.equal((await m.engine.check()).manual, 'noFiles', 'no Intel build in this release (and no publish date)'); } finally { m.done(); }
  // The Intel build is attached after publishing: an Intel Mac waits for it a few hours, then offers the page.
  const published = '2026-12-03T10:00:00Z';
  const at = (h) => () => Date.parse(published) + h * 3600 * 1000;
  m = fakeMac({ arch: 'x64', published, now: at(1) });
  try {
    assert.deepEqual(await m.engine.check(), { available: false, version: '1.4.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.4.0' });
    await assert.rejects(m.engine.download(), /nothing to download/);
  } finally { m.done(); }
  m = fakeMac({ arch: 'x64', published, now: at(4) });
  try { assert.equal((await m.engine.check()).manual, 'noFiles', 'the Intel build failed'); } finally { m.done(); }
  m = fakeMac({ published, now: at(1) });
  try { assert.equal((await m.engine.check()).available, true, 'Apple Silicon never waits'); } finally { m.done(); }
  m = fakeMac({ manifest: { version: '1.4.0', files: [{ arch: 'arm64', name: 'x.zip', size: 1, sha512: SHA }] } });
  try { assert.equal((await m.engine.check()).manual, 'noFiles', 'an unusable manifest'); } finally { m.done(); }
  m = fakeMac();
  try {
    fs.writeFileSync(path.join(m.workDir, 'failed'), '1.4.0 blocked\n');
    assert.equal((await m.engine.check()).manual, 'blocked', 'the script could not swap it last time');
    fs.writeFileSync(path.join(m.workDir, 'failed'), '1.3.5 failed\n');
    assert.equal((await m.engine.check()).manual, undefined, 'an older failure does not count');
  } finally { m.done(); }
  m = fakeMac({ latest: '1.3.0' });
  try {
    assert.deepEqual(await m.engine.check(), { available: false, version: '1.3.0', url: 'https://github.com/oweber3/afterglow/releases/tag/v1.3.0' });
    assert.deepEqual(m.asked, [LATEST_API_URL], 'up to date: nothing else fetched');
  } finally { m.done(); }
});

test('Mac engine: installing at the next launch follows the setting; cleanup keeps the log', async () => {
  const m = fakeMac();
  try {
    await m.engine.check();
    await m.engine.download();
    m.engine.setInstallOnQuit(false);
    m.engine.beforeQuit?.();
    assert.deepEqual(m.spawned, []);
    m.engine.setInstallOnQuit(true);
    m.engine.beforeQuit?.();
    assert.deepEqual(m.spawned, [], 'quit never installs');
    await m.engine.cleanup();
    assert.equal(await m.restart().installPending(), true);
    assert.equal(m.spawned.length, 1);
    assert.equal(m.quits, 0, 'main quits before starting the backend');
    assert.match(fs.readFileSync(path.join(m.workDir, 'install.sh'), 'utf8'), /^RELAUNCH=1$/m);
    assert.equal(await m.restart().installPending(), false, 'never repeat a failed launch');

    fs.writeFileSync(path.join(m.workDir, 'update.log'), 'log');
    fs.writeFileSync(path.join(m.workDir, 'failed'), '1.4.0 failed');
    await m.engine.cleanup();
    assert.ok(fs.existsSync(path.join(m.workDir, '1.4.0')), 'a fresh install script may still be waiting: nothing removed');
    await m.engine.cleanup({ now: Date.now() + 11 * 60 * 1000 });
    assert.deepEqual(fs.readdirSync(m.workDir).sort(), ['failed', 'update.log']);
  } finally {
    m.done();
  }
});

test('Mac engine through the Updater: downloads in the background, then "Restart now"', async () => {
  const m = fakeMac();
  try {
    const u = new Updater({ mode: 'install', currentVersion: '1.3.0', engine: m.engine, timers: fakeTimers() });
    await u.check();
    await u.downloading;
    assert.equal(u.getState().status, 'ready');
    const t = updateText(u.getState());
    assert.equal(t.actionLabel, 'Restart now');
    assert.equal(t.banner, 'Afterglow 1.4.0 is ready to install.');
    assert.equal(u.act(), 'install');
    await tick();
    assert.equal(m.quits, 1);
    u.stop();
    assert.equal(m.spawned.length, 1);
  } finally {
    m.done();
  }
});

test('swap script: refuses odd input; quotes any path', () => {
  const ok = { pid: 1, app: '/Applications/Afterglow.app', newApp: '/tmp/x/Afterglow.app', workDir: '/tmp/x', version: '1.4.0', relaunch: true };
  assert.throws(() => macSwapScript({ ...ok, pid: 0 }));
  assert.throws(() => macSwapScript({ ...ok, app: 'Applications/Afterglow.app' }));
  assert.throws(() => macSwapScript({ ...ok, app: '/Applications' }));
  assert.throws(() => macSwapScript({ ...ok, version: '1.4.0; rm -rf ~' }));
  assert.equal(shQuote("it's $HOME `x`"), "'it'\\''s $HOME `x`'");
  const s = macSwapScript({ ...ok, app: "/Users/o'b/$x/A.app" });
  assert.match(s, /^APP='\/Users\/o'\\''b\/\$x\/A\.app'$/m);
});

// Runs the swap script for real with /bin/sh (macOS and Linux; Git's sh on
// Windows), with stand-ins for codesign, xattr and open.
function findSh() {
  if (process.platform !== 'win32') return { sh: '/bin/sh', p: (x) => x };
  const sh = 'C:\\Program Files\\Git\\usr\\bin\\sh.exe';
  if (!fs.existsSync(sh)) return null;
  return { sh, p: (x) => x.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/') };
}

function swapRun({ codesign = 0, open = 0, relaunch = true, requirement = null, strandedOld = false, appName = 'Afterglow.app', version = '1.4.0' } = {}) {
  const found = findSh();
  const { execFileSync } = require('node:child_process');
  const root = tmp('swap');
  const apps = path.join(root, 'Apps Folder');
  const work = path.join(root, "work 'dir'");
  const app = path.join(apps, appName);
  const newApp = path.join(work, version, 'app', appName);
  for (const [dir, label] of [[app, 'old'], [newApp, 'new']]) {
    fs.mkdirSync(path.join(dir, 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Contents', 'which'), label);
  }
  const stub = (name, code) => {
    const f = path.join(root, name);
    fs.writeFileSync(f, `#!/bin/sh\necho "${name} $*" >> "${found.p(path.join(root, 'calls'))}"\nexit ${code}\n`, { mode: 0o755 });
    return found.p(f);
  };
  const tools = { codesign: stub('codesign', codesign), xattr: stub('xattr', 0), open: stub('open', open) };
  const script = path.join(work, 'install.sh');
  // A process that has already exited: the script does not wait.
  const gone = require('node:child_process').spawnSync(process.execPath, ['-e', '']).pid;
  if (strandedOld) fs.renameSync(app, path.join(apps, `.${appName}.old`));
  fs.writeFileSync(script, macSwapScript({ pid: gone, app: found.p(app), newApp: found.p(newApp), workDir: found.p(work), version, relaunch, requirement, tools }));
  let code = 0;
  try { execFileSync(found.sh, [found.p(script)], { stdio: 'ignore' }); } catch (e) { code = e.status; }
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null);
  return {
    code, root,
    installed: read(path.join(app, 'Contents', 'which')),
    leftovers: fs.readdirSync(apps).filter((n) => n !== appName),
    failed: read(path.join(work, 'failed')),
    calls: (read(path.join(root, 'calls')) || '').split('\n').filter(Boolean).map((l) => l.split(' ')[0]),
    callLines: (read(path.join(root, 'calls')) || '').split('\n').filter(Boolean),
    log: read(path.join(work, 'update.log')) || '',
    scriptLeft: fs.existsSync(script),
  };
}

const shSkip = findSh() ? false : 'no /bin/sh here';

test('swap script, for real: swaps the app, clears quarantine, relaunches, tidies up', { skip: shSkip }, () => {
  const r = swapRun();
  try {
    assert.equal(r.code, 0, r.log);
    assert.equal(r.installed, 'new');
    assert.deepEqual(r.leftovers, [], 'no .old or .new copies left in the folder');
    assert.equal(r.failed, null);
    assert.deepEqual(r.calls, ['xattr', 'codesign', 'open'], 'checked in place, after quarantine is cleared');
    assert.match(r.log, /installed 1\.4\.0/);
    assert.equal(r.scriptLeft, false, 'the script removes itself');
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('swap script, for real: a bad signature leaves the old copy and notes the failure', { skip: shSkip }, () => {
  const r = swapRun({ codesign: 1 });
  try {
    assert.notEqual(r.code, 0);
    assert.equal(r.installed, 'old');
    assert.deepEqual(r.leftovers, []);
    assert.equal(r.failed, '1.4.0 signature');
    assert.deepEqual(r.calls, ['xattr', 'codesign', 'open'], 'the old copy is started again');
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('swap script, for real: a new copy that won\'t open is replaced by the old one', { skip: shSkip }, () => {
  const r = swapRun({ open: 1 });
  try {
    assert.equal(r.installed, 'old');
    assert.deepEqual(r.leftovers, []);
    assert.equal(r.failed, '1.4.0 failed');
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('swap script, for real: installing on quit does not start the app', { skip: shSkip }, () => {
  const r = swapRun({ relaunch: false });
  try {
    assert.equal(r.code, 0, r.log);
    assert.equal(r.installed, 'new');
    assert.deepEqual(r.calls, ['xattr', 'codesign']);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('main.js: the Mac updater is wired, and a ready update never installs on quit', () => {
  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /updates\.macInstallBlocker\(\{ bundle \}\)/);
  assert.match(main, /updates\.macUpdateEngine\(\{/);
  assert.match(main, /arch: process\.arch/);
  assert.match(main, /reason, log \}\)/, 'the reason reaches the Updater');
  const shutdown = main.slice(main.indexOf('async function shutdown()'));
  assert.doesNotMatch(shutdown, /updater\.beforeQuit\(/);
});

// -- AG02: Windows downloaded updates install on NEXT LAUNCH, not on quit ----------

// electron-updater's answer to checkForUpdates() for a release that publishes
// `fileName` with that SHA-512 (what latest.yml carries).
function releaseCheck(fileName, sha, version = '1.5.0') {
  return { isUpdateAvailable: true, updateInfo: { version, files: [{ url: fileName, sha512: sha, size: 1 }] } };
}

test('AG02: Windows downloads verify and install on next launch before the backend starts; Restart now still works', async () => {
  const cacheDir = tmp('win-pending');
  const pendingDir = path.join(cacheDir, 'pending');
  const exeName = 'Afterglow-Setup-1.5.0.exe';
  const exePath = path.join(pendingDir, exeName);
  const exeBytes = Buffer.from('MZ-fake-installer-payload');
  const exeSha = sha512(exeBytes);
  const spawned = [];

  function makeFakeAu(checked = null) {
    const au = fakeAutoUpdater();
    au.checkResult = checked;
    au.downloadedUpdateHelper = { cacheDir };
    au.downloadUpdate = async () => {
      au.calls.push('download');
      fs.mkdirSync(pendingDir, { recursive: true });
      fs.writeFileSync(exePath, exeBytes);
      fs.writeFileSync(path.join(pendingDir, 'update-info.json'), JSON.stringify({
        fileName: exeName,
        sha512: exeSha,
        isAdminRightsRequired: false,
      }));
      au.downloadedUpdateHelper = {
        cacheDir,
        file: exePath,
        versionInfo: { version: '1.5.0' },
        downloadedFileInfo: { fileName: exeName, sha512: exeSha, isAdminRightsRequired: false },
      };
      au.emit('update-downloaded', { version: '1.5.0', downloadedFile: exePath, sha512: exeSha });
      return [exePath];
    };
    return au;
  }

  try {
    const au1 = makeFakeAu();
    au1.checkResult = { isUpdateAvailable: true, updateInfo: { version: '1.5.0' } };
    const eng1 = electronUpdaterEngine({
      autoUpdater: au1,
      cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
    });
    const u1 = new Updater({ mode: 'install', currentVersion: '1.4.0', engine: eng1, timers: fakeTimers() });
    await u1.check();
    await u1.downloading;

    assert.equal(au1.autoInstallOnAppQuit, false, 'autoInstallOnAppQuit is never enabled');
    assert.equal(u1.getState().status, 'ready');
    assert.match(updateText(u1.getState()).line, /It installs the next time Afterglow starts/);
    const marker = path.join(cacheDir, updates.PENDING_INSTALL_FILE);
    assert.ok(fs.existsSync(marker), 'pending marker written for next launch');

    // Turning autoInstall off disarms next-launch install, while Restart now stays available.
    const disarmed = u1.setAutoInstall(false);
    await disarmed;
    assert.equal(fs.existsSync(marker), false);
    assert.match(updateText(u1.getState()).line, /Click Restart now to install it/);
    assert.equal(updateText(u1.getState()).action, 'install');

    // Turning autoInstall back on re-arms next-launch install.
    await u1.setAutoInstall(true);
    assert.ok(fs.existsSync(marker));

    // Next launch on 1.4.0: the pending update installs, once the release's own
    // metadata (fetched now) says the same SHA-512 as the file on disk.
    const eng2 = electronUpdaterEngine({
      autoUpdater: makeFakeAu(releaseCheck(exeName, exeSha)),
      cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
      verifySignature: async () => null,
    });
    const u2 = new Updater({ mode: 'install', currentVersion: '1.4.0', engine: eng2, timers: fakeTimers() });
    assert.equal(await u2.installPending(), true);
    assert.equal(spawned.length, 1);
    const [copy, flags] = spawned[0];
    assert.notEqual(path.dirname(copy), pendingDir);
    assert.deepEqual(fs.readFileSync(copy), exeBytes);
    assert.deepEqual(flags, ['--updated', '/S', '--force-run']);
    assert.equal(JSON.parse(fs.readFileSync(marker)).attempts, 1, 'spawn is not proof of a successful install');

    // Launch on 1.5.0 (even if marker/cache remained): does not reinstall, cleans pending/.
    fs.writeFileSync(marker, JSON.stringify({ version: '1.5.0', fileName: exeName, sha512: exeSha, channel: 'stable' }));
    const eng3 = electronUpdaterEngine({
      autoUpdater: fakeAutoUpdater(),
      cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
    });
    const u3 = new Updater({ mode: 'install', currentVersion: '1.5.0', engine: eng3, timers: fakeTimers() });
    assert.equal(await u3.installPending(), false);
    assert.equal(spawned.length, 1);
    assert.equal(fs.existsSync(pendingDir), false, 'stale pending dir cleaned after update');

    // Corrupted installer (SHA-512 mismatch) is refused and cleaned up.
    fs.mkdirSync(pendingDir, { recursive: true });
    fs.writeFileSync(exePath, Buffer.from('corrupted'));
    fs.writeFileSync(path.join(pendingDir, 'update-info.json'), JSON.stringify({ fileName: exeName, sha512: exeSha }));
    fs.writeFileSync(marker, JSON.stringify({ version: '1.6.0', fileName: exeName, sha512: exeSha, channel: 'stable' }));
    const engBadHash = electronUpdaterEngine({
      autoUpdater: fakeAutoUpdater(),
      cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
    });
    assert.equal(await engBadHash.installPending({ currentVersion: '1.5.0' }), false);
    assert.equal(spawned.length, 1);
    assert.equal(fs.existsSync(pendingDir), false);

    // Failed signature check is refused and cleaned up.
    fs.mkdirSync(pendingDir, { recursive: true });
    fs.writeFileSync(exePath, exeBytes);
    fs.writeFileSync(path.join(pendingDir, 'update-info.json'), JSON.stringify({ fileName: exeName, sha512: exeSha }));
    fs.writeFileSync(marker, JSON.stringify({ version: '1.6.0', fileName: exeName, sha512: exeSha, channel: 'stable' }));
    const engBadSig = electronUpdaterEngine({
      autoUpdater: fakeAutoUpdater(),
      cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
      verifySignature: async () => 'untrusted publisher',
    });
    assert.equal(await engBadSig.installPending({ currentVersion: '1.5.0' }), false);
    assert.equal(spawned.length, 1);
    assert.equal(fs.existsSync(pendingDir), false);

    // Path traversal fileName is refused.
    fs.mkdirSync(pendingDir, { recursive: true });
    fs.writeFileSync(marker, JSON.stringify({ version: '1.6.0', fileName: '..\\evil.exe', sha512: exeSha, channel: 'stable' }));
    assert.equal(await eng3.installPending({ currentVersion: '1.5.0' }), false);
    assert.equal(spawned.length, 1);
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const startFn = main.slice(main.indexOf('async function start()'));
  assert.ok(
    startFn.indexOf('updater.installPending()') > 0 && startFn.indexOf('updater.installPending()') < startFn.indexOf('new Backend('),
    'pending update installs before backend starts',
  );
});

// -- AG02: what runs at the next start is the file the release publishes ------------

// A Windows updater cache as the last session left it: pending/update-info.json,
// the installer, and the marker saying to run it at the next start.
function winCache(name, { version = '1.6.0', fileName = 'Afterglow-Setup-1.6.0.exe', bytes = Buffer.from('MZ-installer'), attempts = undefined } = {}) {
  const cacheDir = tmp(name);
  const pendingDir = path.join(cacheDir, 'pending');
  fs.mkdirSync(pendingDir, { recursive: true });
  fs.writeFileSync(path.join(pendingDir, fileName), bytes);
  const sha = sha512(bytes);
  fs.writeFileSync(path.join(pendingDir, 'update-info.json'), JSON.stringify({ fileName, sha512: sha }));
  const marker = path.join(cacheDir, updates.PENDING_INSTALL_FILE);
  fs.writeFileSync(marker, JSON.stringify({ version, fileName, sha512: sha, channel: 'stable', ...(attempts === undefined ? {} : { attempts }) }));
  return { cacheDir, pendingDir, fileName, bytes, sha, marker, done: () => fs.rmSync(cacheDir, { recursive: true, force: true }) };
}

// electron-updater whose download hands back the installer it "already has" in
// fileDir, reporting cacheDir as its cache (where the marker goes). The real one
// reuses pending/ the same way, after checking it against latest.yml.
function fakeDownloadingAu({ cacheDir, fileDir = cacheDir, fileName, version = '1.6.0', bytes = Buffer.from('MZ-installer') }) {
  const au = fakeAutoUpdater();
  const sha = sha512(bytes);
  au.checkResult = releaseCheck(fileName, sha, version);
  au.downloadUpdate = async () => {
    const dir = path.join(fileDir, 'pending');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, fileName);
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(path.join(dir, 'update-info.json'), JSON.stringify({ fileName, sha512: sha }));
    au.downloadedUpdateHelper = {
      cacheDir,
      file,
      versionInfo: { version },
      downloadedFileInfo: { fileName, sha512: sha, isAdminRightsRequired: false },
    };
    au.emit('update-downloaded', { version, downloadedFile: file, sha512: sha });
    return [file];
  };
  return au;
}

test('AG02: a cached installer that is not the file the release publishes is never run', async () => {
  const c = winCache('win-tampered');
  const spawned = [];
  const logs = [];
  try {
    // The marker, update-info.json and the installer all agree with each other,
    // in a folder anyone can write to. Only the release says which bytes it has,
    // and it says another file.
    const au = fakeAutoUpdater();
    au.checkResult = releaseCheck(c.fileName, sha512(Buffer.from('the real installer, elsewhere')), '1.6.0');
    const eng = electronUpdaterEngine({
      autoUpdater: au,
      cacheDir: c.cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
      // This build is unsigned: null is "not checked", never "verified".
      verifySignature: async () => null,
      log: (m) => logs.push(m),
    });
    assert.equal(await eng.installPending({ currentVersion: '1.5.0' }), false);
    assert.deepEqual(spawned, [], 'nothing was run');
    assert.ok(fs.existsSync(c.marker), 'the marker stays, so a later launch can try again');
    assert.ok(logs.some((m) => /not the file the release publishes/.test(m)), logs.join('\n'));

    // Offline (or rate limited): can't confirm it, so don't run it this launch.
    const offline = fakeAutoUpdater();
    offline.checkForUpdates = async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
    const engOffline = electronUpdaterEngine({
      autoUpdater: offline,
      cacheDir: c.cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
      log: (m) => logs.push(m),
    });
    assert.equal(await engOffline.installPending({ currentVersion: '1.5.0' }), false);
    assert.deepEqual(spawned, []);
    assert.ok(fs.existsSync(c.marker), 'still waiting for the next launch');
    assert.ok(logs.some((m) => /could not check the pending update against the release/.test(m)));

    // A release that doesn't list the file at all.
    const other = fakeAutoUpdater();
    other.checkResult = releaseCheck('Afterglow-Setup-1.9.0.exe', c.sha, '1.9.0');
    const engOther = electronUpdaterEngine({ autoUpdater: other, cacheDir: c.cacheDir, spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; } });
    assert.equal(await engOther.installPending({ currentVersion: '1.5.0' }), false);
    assert.deepEqual(spawned, []);
    assert.ok(fs.existsSync(c.marker));

    // The same cache, the same bytes, and the release now agrees: it installs.
    const ok = fakeAutoUpdater();
    ok.checkResult = releaseCheck(c.fileName, c.sha, '1.6.0');
    const engOk = electronUpdaterEngine({ autoUpdater: ok, cacheDir: c.cacheDir, spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; } });
    assert.equal(await engOk.installPending({ currentVersion: '1.5.0' }), true);
    assert.equal(spawned.length, 1);
    fs.writeFileSync(path.join(c.pendingDir, c.fileName), 'replacement');
    assert.deepEqual(fs.readFileSync(spawned[0][0]), c.bytes);
    assert.equal(await engOk.installPending({ currentVersion: '1.5.0' }), false);
    assert.equal(spawned.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(c.cacheDir, updates.FAILED_INSTALL_FILE))).version, '1.6.0');
    await engOk.installPending({ currentVersion: '1.6.0' });
    assert.equal(fs.existsSync(path.join(c.cacheDir, updates.FAILED_INSTALL_FILE)), false);
  } finally {
    c.done();
  }
});

test('AG02: an install tried once is not tried again, and Restart now is what is offered', async () => {
  const c = winCache('win-attempts', { attempts: 1 });
  const spawned = [];
  const logs = [];
  try {
    // The last launch ran the installer for 1.6.0 and Afterglow is still 1.5.
    const eng = electronUpdaterEngine({
      autoUpdater: fakeDownloadingAu({ cacheDir: c.cacheDir, fileName: c.fileName, version: '1.6.0', bytes: c.bytes }),
      cacheDir: c.cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
      log: (m) => logs.push(m),
    });
    assert.equal(await eng.installPending({ currentVersion: '1.5.0' }), false);
    assert.deepEqual(spawned, [], 'no second attempt');
    assert.equal(fs.existsSync(c.marker), false, 'the marker is dropped after the one attempt');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(c.cacheDir, updates.FAILED_INSTALL_FILE), 'utf8')), { version: '1.6.0' });
    assert.ok(logs.some((m) => /did not install on the last try/.test(m)));

    // Later in the same launch the check finds 1.6.0 again: it is downloaded
    // (from the cache) but never armed for the next start, so it can't loop.
    const engine = electronUpdaterEngine({
      autoUpdater: fakeDownloadingAu({ cacheDir: c.cacheDir, fileName: c.fileName, version: '1.6.0', bytes: c.bytes }),
      cacheDir: c.cacheDir,
      spawn: async (cmd, args) => { spawned.push([cmd, args]); return true; },
    });
    const u = new Updater({ mode: 'install', currentVersion: '1.5.0', engine, timers: fakeTimers() });
    await u.check();
    await u.downloading;
    assert.equal(u.getState().status, 'ready');
    assert.equal(u.getState().installOnQuit, false, 'not promised for the next start');
    assert.equal(updateText(u.getState()).line, 'Version 1.6.0 is ready. Click Restart now to install it.');
    assert.equal(updateText(u.getState()).action, 'install');
    assert.equal(fs.existsSync(c.marker), false, 'no marker for a version that already failed');
    assert.deepEqual(spawned, []);
  } finally {
    c.done();
  }
});

test('AG02: a pending-update marker that cannot be written is not announced as installing at the next start', async () => {
  const base = tmp('win-marker-write');
  const downloads = path.join(base, 'downloads');
  const cacheDir = path.join(base, 'cache-is-a-file');
  fs.writeFileSync(cacheDir, 'not a folder');
  const logs = [];
  try {
    const engine = electronUpdaterEngine({
      autoUpdater: fakeDownloadingAu({ cacheDir, fileDir: downloads, fileName: 'Afterglow-Setup-1.6.0.exe', version: '1.6.0' }),
      cacheDir,
      spawn: async () => true,
      log: (m) => logs.push(m),
    });
    const u = new Updater({ mode: 'install', currentVersion: '1.5.0', engine, timers: fakeTimers() });
    await u.check();
    await u.downloading;
    assert.equal(u.getState().status, 'ready');
    assert.equal(u.getState().installOnQuit, false);
    assert.equal(updateText(u.getState()).line, 'Version 1.6.0 is ready. Click Restart now to install it.');
    assert.ok(logs.some((m) => /could not record the pending update/.test(m)), logs.join('\n'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// -- Restart now: a handoff that fails must not leave the app with nothing open ------

test('a Restart now handoff that fails calls onInstallFailure (main.js starts a fresh copy)', async () => {
  const failures = [];
  let prepared = 0;
  const engine = fakeEngine({ check: { available: true, version: '1.5.0' } });
  engine.install = () => { throw new Error('quitAndInstall failed'); };
  const u = new Updater({
    mode: 'install', currentVersion: '1.4.0', engine, timers: fakeTimers(),
    beforeInstall: async () => { prepared += 1; },
    onInstallFailure: (err) => failures.push(err.message),
  });
  await u.check();
  await u.downloading;
  assert.equal(u.act(), 'install');
  await tick();
  assert.equal(prepared, 1, 'everything was stopped for the handoff first');
  assert.deepEqual(failures, ['quitAndInstall failed']);
  assert.equal(u.installing, false, 'not stuck: Restart now can be pressed again');

  // The Mac script rejects instead of throwing: the same path.
  const asyncEngine = fakeEngine({ check: { available: true, version: '1.5.0' } });
  asyncEngine.install = async () => { throw new Error('spawn EACCES'); };
  const asyncFailures = [];
  const u2 = new Updater({ mode: 'install', currentVersion: '1.4.0', engine: asyncEngine, timers: fakeTimers(), onInstallFailure: (err) => asyncFailures.push(err.message) });
  await u2.check();
  await u2.downloading;
  assert.equal(u2.act(), 'install');
  await tick();
  assert.deepEqual(asyncFailures, ['spawn EACCES']);

  // A recovery that itself throws is logged, not swallowed into a rejection.
  const logs = [];
  const u3 = new Updater({
    mode: 'install', currentVersion: '1.4.0', engine: fakeEngine({ check: { available: true, version: '1.5.0' } }), timers: fakeTimers(),
    log: (m) => logs.push(m),
    onInstallFailure: () => { throw new Error('relaunch refused'); },
  });
  u3.engine.install = () => { throw new Error('no installer'); };
  await u3.check();
  await u3.downloading;
  u3.act();
  await tick();
  assert.ok(logs.some((m) => /could not recover from the failed install: relaunch refused/.test(m)), logs.join('\n'));

  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /onInstallFailure:\s*restartAfterFailedUpdate/);
  const recover = main.slice(main.indexOf('function restartAfterFailedUpdate'), main.indexOf('async function shutdown()'));
  assert.ok(recover.includes('app.relaunch()'), 'starts a fresh copy');
  assert.ok(recover.includes('app.exit(0)'));
  assert.ok(recover.indexOf('notify(') > 0 && recover.indexOf('notify(') < recover.indexOf('app.exit(0)'), 'and says so first');
});

// -- AG10: explicit Restart now awaits backend stop (and Hue cleanup) before installing --

test('AG10: explicit Restart now awaits backend stop and Hue cleanup before handing off to installer', async () => {
  const http = require('node:http');
  const { Backend, httpAnswers } = require('../lib/backend');
  const dir = tmp('ag10-restart');
  const marker = path.join(dir, 'hue-cleanup');
  const port = await new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

  // Fake backend: serves /health and simulates Hue cleanup (120 ms) when stdin closes.
  const FAKE_BACKEND = `
    const fs = require('node:fs');
    const http = require('node:http');
    const [port, marker] = process.argv.slice(1);
    const srv = http.createServer((q, r) => (q.url === '/health' ? r.end('{"app":"afterglow"}') : r.end('ok')));
    srv.listen(Number(port), '127.0.0.1', () => console.log('ready'));
    process.stdin.resume();
    process.stdin.on('end', () => {
      setTimeout(() => {
        fs.writeFileSync(marker, 'hue-restored\\n');
        srv.close(() => process.exit(0));
      }, 120);
    });
  `;

  try {
    const backend = new Backend({
      root: process.cwd(),
      port,
      command: process.execPath,
      args: ['-e', FAKE_BACKEND, String(port), marker],
      log: () => {},
    });
    await backend.start();
    assert.equal(await httpAnswers(port), true);
    assert.equal(fs.existsSync(marker), false);

    let installResolve;
    const installDone = new Promise((r) => { installResolve = r; });
    const engine = fakeEngine({ check: { available: true, version: '1.5.0' } });
    let stateAtInstall = null;
    engine.install = async () => {
      stateAtInstall = {
        running: backend.running,
        hueRestored: fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : null,
        portOpen: await httpAnswers(port),
      };
      engine.calls.push('install');
      installResolve();
    };

    const u = new Updater({
      mode: 'install',
      currentVersion: '1.4.0',
      engine,
      timers: fakeTimers(),
      beforeInstall: () => backend.stop(3000),
    });
    await u.check();
    await u.downloading;

    assert.equal(u.act(), 'install');
    // Must not hand off to the installer while the backend is still stopping.
    assert.equal(engine.calls.includes('install'), false);

    await installDone;
    assert.deepEqual(stateAtInstall, {
      running: false,
      hueRestored: 'hue-restored\n',
      portOpen: false,
    });
    assert.equal(engine.calls.at(-1), 'install');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  assert.match(main, /beforeInstall:\s*stopForUpdate/);
  assert.match(main, /async function stopForUpdate\(\)/);
  assert.doesNotMatch(main, /updater\.beforeQuit\(\)/);
});

test('swap script, for real: a certificate-signed copy checks the same certificate before swapping', { skip: shSkip }, () => {
  const req = 'identifier "com.afterglow.desktop" and certificate root = H"0123"';
  let r = swapRun({ requirement: req });
  try {
    assert.equal(r.installed, 'new', r.log);
    assert.ok(r.callLines.some((l) => l.includes(`-R=${req}`)), r.callLines.join('\n'));
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
  r = swapRun({ requirement: req, strandedOld: true });
  try {
    assert.equal(r.installed, 'new', 'a copy an interrupted run left aside is put back, then updated');
    assert.deepEqual(r.leftovers, []);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('designated requirement: the implied form (printed as a comment) counts too', () => {
  assert.equal(parseDesignatedRequirement('Executable=/x\n# designated => identifier "com.afterglow.desktop" and certificate leaf = H"ab"\n'),
    'identifier "com.afterglow.desktop" and certificate leaf = H"ab"');
});

test('Mac engine: a version refused for its signature, or missing its zip, is not downloaded again', async () => {
  const m = fakeMac({ codesignOk: false });
  try {
    await m.engine.check();
    await assert.rejects(m.engine.download(), (e) => e.manual === 'signature');
    assert.equal(fs.readFileSync(path.join(m.workDir, 'failed'), 'utf8').trim(), '1.4.0 signature');
    assert.equal((await m.engine.check()).manual, 'signature', 'remembered across checks and restarts');
  } finally {
    m.done();
  }
  const m2 = fakeMac();
  try {
    const inner = m2.fetchFn;
    const fetchFn = async (url, opts) => (url.endsWith('/Afterglow-Mac.zip') ? new Response('Not Found', { status: 404 }) : inner(url, opts));
    const e = macUpdateEngine({ fetchFn, currentVersion: '1.3.0', openUrl: () => {}, arch: 'arm64', bundle: '/Applications/Afterglow.app', workDir: m2.workDir, run: m2.run, spawn: () => {}, quit: () => {} });
    await e.check();
    await assert.rejects(e.download(), (err) => err.manual === 'noFiles');
    assert.equal((await e.check()).manual, 'noFiles');
  } finally {
    m2.done();
  }
});

// -- Afterglow Dev on the Mac: the dev-build prerelease ------------------------------

const { DEV_DOWNLOAD_URL, DEV_PAGE_URL, MAC_DEV_MANIFEST, MAC_DEV_ZIPS } = updates;
const DEV_MANIFEST_URL = `${DEV_DOWNLOAD_URL}/${MAC_DEV_MANIFEST}`;
const DEV_ZIP_URL = `${DEV_DOWNLOAD_URL}/${MAC_DEV_ZIPS.arm64}`;

function fakeDevMac({ latest = '0.2.1-dev.12', current = '0.2.1-dev.9', zip = Buffer.from('pretend this is a zipped Afterglow Dev.app'), manifest, zipStatus = 200, arch = 'arm64' } = {}) {
  const base = tmp('mac-dev-update');
  const workDir = path.join(base, 'com.afterglow.desktop.update');
  const m = {
    base, workDir, asked: [], ran: [], spawned: [], quits: 0, opened: [], zip,
    manifest: manifest !== undefined ? manifest : { version: latest, files: [{ arch: 'arm64', name: MAC_DEV_ZIPS.arm64, size: zip.length, sha512: sha512(zip) }] },
  };
  m.fetchFn = async (url, opts) => {
    m.asked.push(url);
    assert.ok(opts.signal instanceof AbortSignal, `${url} has a time limit`);
    if (url === DEV_MANIFEST_URL) return m.manifest === null ? new Response('Not Found', { status: 404 }) : Response.json(m.manifest);
    if (url === DEV_ZIP_URL) return zipStatus === 200 ? new Response(m.zip) : new Response('Not Found', { status: zipStatus });
    return new Response('Not Found', { status: 404 });
  };
  m.run = async (cmd, args) => {
    m.ran.push([path.posix.basename(cmd), ...args]);
    if (cmd === '/usr/bin/ditto') {
      fs.mkdirSync(path.join(args[3], 'Afterglow Dev.app', 'Contents'), { recursive: true });
      return { stdout: '', stderr: '' };
    }
    if (cmd === '/usr/bin/plutil') {
      if (args[1] === 'CFBundleIdentifier') return { stdout: 'com.afterglow.desktop.dev\n', stderr: '' };
      return { stdout: `${latest}\n`, stderr: '' };
    }
    if (cmd === '/usr/bin/codesign') {
      if (args[0] === '-d') return { stdout: '', stderr: 'Executable=/x\ndesignated => identifier "com.afterglow.desktop.dev" and certificate root = H"ab12"\n' };
      return { stdout: '', stderr: '' };
    }
    throw new Error(`unexpected ${cmd}`);
  };
  m.engine = macUpdateEngine({
    fetchFn: m.fetchFn, currentVersion: current, openUrl: (u) => m.opened.push(u), arch, bundle: '/Applications/Afterglow Dev.app',
    workDir, run: m.run, spawn: (cmd, args) => m.spawned.push([cmd, ...args]), quit: () => { m.quits += 1; }, pid: 4242,
    shPath: (p) => p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, '/'),
  });
  m.done = () => fs.rmSync(base, { recursive: true, force: true });
  return m;
}

test('Mac Dev app: reads dev-mac.json on the dev-build prerelease, never the latest release', async () => {
  const m = fakeDevMac();
  try {
    const r = await m.engine.check();
    assert.deepEqual(r, { available: true, version: '0.2.1-dev.12', url: DEV_PAGE_URL });
    assert.deepEqual(m.asked, [DEV_MANIFEST_URL], 'one request, and not the releases API');
    assert.match(DEV_MANIFEST_URL, /\/releases\/download\/dev-build\/dev-mac\.json$/);
    await m.engine.download();
    assert.deepEqual(m.asked, [DEV_MANIFEST_URL, DEV_ZIP_URL]);
    assert.ok(m.ran.some((c) => c[0] === 'codesign' && c.some((a) => a.startsWith('-R=') && a.includes('com.afterglow.desktop.dev'))), 'the next build must carry the same certificate');
    // Its own folder: Afterglow's downloads and failure note are never touched.
    assert.ok(fs.existsSync(path.join(`${m.workDir}-dev`, '0.2.1-dev.12', 'app', 'Afterglow Dev.app')));
    assert.ok(!fs.existsSync(m.workDir));
    await m.engine.install();
    await tick();
    assert.equal(m.quits, 1);
    const script = fs.readFileSync(path.join(`${m.workDir}-dev`, 'install.sh'), 'utf8');
    assert.match(script, /^APP='\/Applications\/Afterglow Dev\.app'$/m);
    assert.match(script, /^VERSION='0\.2\.1-dev\.12'$/m);
    m.engine.openPage();
    assert.deepEqual(m.opened, [DEV_PAGE_URL]);
  } finally { m.done(); }
});

test('Mac Dev app: up to date, missing or odd dev-mac.json, files being replaced: all a quiet retry', async () => {
  let m = fakeDevMac({ latest: '0.2.1-dev.9' });
  try {
    assert.equal((await m.engine.check()).available, false);
    await assert.rejects(m.engine.download(), /nothing to download/);
  } finally { m.done(); }
  m = fakeDevMac({ latest: '0.2.1-dev.8' });
  try { assert.equal((await m.engine.check()).available, false, 'an older build is never "newer"'); } finally { m.done(); }
  m = fakeDevMac({ manifest: null });
  try { await assert.rejects(m.engine.check(), /dev-mac\.json is not on the dev-build prerelease/); } finally { m.done(); }
  for (const manifest of [
    { version: '0.2.2', files: [{ arch: 'arm64', name: MAC_DEV_ZIPS.arm64, size: 5, sha512: SHA }] }, // a release version
    { version: '0.2.1-dev.12', files: [{ arch: 'arm64', name: 'Afterglow-Mac.zip', size: 5, sha512: SHA }] }, // a release's zip
    { version: 'x', files: [] },
  ]) {
    m = fakeDevMac({ manifest });
    try { await assert.rejects(m.engine.check(), /not usable/); } finally { m.done(); }
  }
  // The next build replaces the zip while this one downloads: missing, or a different file.
  m = fakeDevMac({ zipStatus: 404 });
  try {
    await m.engine.check();
    await assert.rejects(m.engine.download(), /being replaced/);
    assert.ok(!fs.existsSync(path.join(`${m.workDir}-dev`, 'failed')), 'not refused for good');
    assert.equal((await m.engine.check()).manual, undefined);
  } finally { m.done(); }
  m = fakeDevMac();
  try {
    await m.engine.check();
    m.zip = Buffer.from('the next build, already uploaded');
    await assert.rejects(m.engine.download());
    assert.ok(!fs.existsSync(path.join(`${m.workDir}-dev`, 'failed')));
  } finally { m.done(); }
  // No Intel Dev build: an Intel Mac gets the page.
  m = fakeDevMac({ arch: 'x64' });
  try { assert.equal((await m.engine.check()).manual, 'noFiles'); } finally { m.done(); }
});

test('Mac Dev app that can\'t replace itself: the dev-build page, from dev-mac.json', async () => {
  const opened = [];
  const asked = [];
  const zip = Buffer.from('z');
  const engine = releasePageEngine({
    fetchFn: async (url) => { asked.push(url); return Response.json({ version: '0.2.1-dev.12', files: [{ arch: 'arm64', name: MAC_DEV_ZIPS.arm64, size: 1, sha512: sha512(zip) }] }); },
    currentVersion: '0.2.1-dev.9', openUrl: (u) => opened.push(u),
  });
  assert.deepEqual(await engine.check(), { available: true, version: '0.2.1-dev.12', url: DEV_PAGE_URL });
  assert.deepEqual(asked, [DEV_MANIFEST_URL]);
  engine.openPage();
  assert.deepEqual(opened, [DEV_PAGE_URL]);
  // Afterglow itself still asks for the latest release.
  const stable = releasePageEngine({ fetchFn: async (url) => { asked.push(url); return Response.json({ tag_name: 'v0.3.0', html_url: 'https://github.com/oweber3/afterglow/releases/tag/v0.3.0' }); }, currentVersion: '0.2.0', openUrl: () => {} });
  assert.equal((await stable.check()).version, '0.3.0');
  assert.equal(asked.at(-1), LATEST_API_URL);
});

test('swap script, for real: Afterglow Dev.app (a space in its name) and a dev version', { skip: shSkip }, () => {
  const r = swapRun({ appName: 'Afterglow Dev.app', version: '0.2.1-dev.12', strandedOld: true });
  try {
    assert.equal(r.code, 0, r.log);
    assert.equal(r.installed, 'new');
    assert.deepEqual(r.leftovers, []);
    assert.equal(r.failed, null);
    assert.match(r.log, /installed 0\.2\.1-dev\.12/);
  } finally {
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

test('AG02: Mac rejects a changed zip at the next start', async (t) => {
  const m = fakeMac();
  t.after(m.done);
  await m.engine.check();
  await m.engine.download();
  await m.engine.setInstallOnQuit(true);
  fs.writeFileSync(path.join(m.workDir, '1.4.0', 'update.zip'), 'changed');
  assert.equal(await m.restart().installPending(), false);
  assert.deepEqual(m.spawned, []);
});

for (const failure of ['missing installer', 'updater error', 'no quit', 'wallpaper still active']) {
  test('AG10: Restart now handles ' + failure, async (t) => {
    const c = winCache('restart');
    t.after(c.done);
    const au = fakeDownloadingAu(c);
    const timers = fakeTimers();
    const engine = electronUpdaterEngine({ autoUpdater: au, cacheDir: c.cacheDir, timers });
    const events = [];
    const u = new Updater({ mode: 'install', currentVersion: '1.5.0', engine, timers,
      beforeInstall: () => { events.push('stop'); return failure !== 'wallpaper still active'; },
      onInstallFailure: () => events.push('recover'),
    });
    await u.check();
    await u.downloading;
    if (failure === 'missing installer') fs.unlinkSync(au.downloadedUpdateHelper.file);
    au.quitAndInstall = () => {
      events.push('install');
      if (failure === 'updater error') queueMicrotask(() => au.emit('error', new Error('no installer')));
    };
    const listeners = au.listenerCount('error');
    u.act();
    if (failure === 'no quit') {
      await tick();
      if (events.includes('install')) timers.fire();
    }
    await tick();
    assert.deepEqual(events, failure === 'missing installer' ? []
      : failure === 'wallpaper still active' ? ['stop'] : ['stop', 'install', 'recover']);
    assert.equal(u.installing, false);
    assert.equal(au.listenerCount('error'), listeners);
    assert.equal(timers.pending.length, 0);
  });
}
