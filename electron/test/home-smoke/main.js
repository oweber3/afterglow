'use strict';
// Opens the real Home page in a hidden window with a stand-in for main.js (preload.js here),
// sends it one app state (argv: platform, lock screen on 0|1), and prints what the page threw
// as one JSON line, along with the results of exercising the controls. Used by
// test/home-page-load.test.js.
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const [platform = 'win32', lockActive = '0'] = process.argv.slice(-2);
const errors = [];
const actions = [];

// Runs in the real renderer at the smallest supported window size.
async function checkHome() {
  const $ = (id) => document.getElementById(id);
  const app = (patch) => window.sendHomeMessage({ type: 'app', ...patch });
  const key = (element, key) => element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const result = {};
  const toggle = document.querySelector('.screen-switch');
  result.canEnable = Boolean(toggle?.getClientRects().length && !toggle.disabled);
  if (result.canEnable) {
    toggle.focus();
    toggle.click();
  }
  const screen = { id: 'm1', number: 1, primary: true, active: true, x: 0, y: 0, view: 'kinetic' };
  app({ screens: [screen] });
  result.enabledFocus = document.activeElement === $('primary');

  const versions = Array.from({ length: 12 }, (_, i) => ({ version: `1.${12 - i}.0`, highlights: ['New looks'] }));
  app({ whatsNew: { id: 'history', mode: 'history', versions } });
  const notes = $('whatsnew-body');
  const done = $('whatsnew-done');
  const doneTop = done.getBoundingClientRect().top;
  notes.scrollTop = notes.scrollHeight;
  result.notesFit = $('whatsnew').open && notes.scrollTop > 0 && doneTop === done.getBoundingClientRect().top &&
    done.getBoundingClientRect().bottom <= innerHeight && document.activeElement === done;
  done.click();
  app({ whatsNew: null });

  app({ screens: [{ ...screen, view: 'ribbon' }], favourites: ['ribbon', 'aura'] });
  $('favourites-filter').click();
  result.filteredCount = $('look-count').textContent;
  $('favourites-filter').click();
  const gallery = $('look-grid');
  const selected = gallery.querySelector('[aria-checked=true]');
  const selectionVisible = () => {
    const rect = gallery.querySelector('[aria-checked=true]').getBoundingClientRect();
    const bounds = gallery.getBoundingClientRect();
    return rect.top >= bounds.top && rect.bottom <= bounds.bottom + 1;
  };
  result.selectionVisible = selectionVisible();
  selected.focus();
  key(selected, 'Home');
  result.homeFocus = document.activeElement.getAttribute('aria-label');
  app({ screens: [{ ...screen, view: 'future-look' }] });
  result.unknownFallback = $('preview-wait').getClientRects().length > 0 &&
    !$('preview-wait-text').closest('[aria-hidden=true]') && $('look-customise').disabled;
  app({ screens: [] });
  result.empty = gallery.hidden && $('look-prev').disabled && $('look-next').disabled &&
    $('primary').getAttribute('aria-disabled') === 'true' && $('primary').getAttribute('aria-pressed') === 'false';
  app({ fullScreen: true });
  result.canStop = $('primary').getAttribute('aria-disabled') === 'false' && $('primary').getAttribute('aria-pressed') === 'true';
  // Initially the chosen tile fits. More screens and notices then shrink the gallery
  // without changing the selection.
  app({ fullScreen: false, screens: [{ ...screen, view: 'constellation' }] });

  window.sendHomeMessage({ type: 'settings', reduced_motion: true });
  const track = { id: 'one', song_key: 'one', title: 'Night Flight', duration_ms: 240000 };
  const status = { type: 'status', track_title: track.title, playing: true };
  window.sendHomeMessage({ type: 'track', track });
  window.sendHomeMessage({ ...status, audio: 'unavailable', audio_reason: 'Allow system audio recording to follow the beat.' });
  window.sendHomeMessage({ type: 'playback', track_id: track.id, position_ms: 40000, playing: true,
    controls: { seek: true, play_pause: true, previous: true, next: true } });
  app({
    screens: [1, 2, 3, 4].map((number) => ({ ...screen, number, id: 'm' + number,
      x: number * 1600, primary: number === 1, view: 'constellation' })),
    desktop: { on: true }, floating: { open: true }, update: { text: 'Update ready', button: 'Restart now' },
  });
  const dockTop = $('home-footer').getBoundingClientRect().top;
  result.actionsClear = ['floating-btn', 'desktop-btn'].every((id) => {
    const button = $(id).getBoundingClientRect();
    return button.height > 0 && button.bottom < dockTop;
  });
  result.galleryRow = gallery.clientHeight >= gallery.querySelector('.look-tile').offsetHeight;
  const afterLayout = () => new Promise((resolve) => {
    // Run the next change outside ResizeObserver's delivery loop.
    const observer = new ResizeObserver(() => { observer.disconnect(); setTimeout(resolve, 0); });
    observer.observe(gallery);
  });
  await afterLayout();
  result.selectionAfterResize = selectionVisible();
  gallery.scrollTop = gallery.scrollHeight;
  await afterLayout();
  app({ update: null, screens: [{ ...screen, view: 'constellation' }] });
  await afterLayout();
  result.stillBrowsing = gallery.scrollTop > 0 && !selectionVisible();
  $('timing-trigger').click();
  const timingTop = () => $('timing-earlier').getBoundingClientRect().top;
  const before = timingTop();
  window.sendHomeMessage({ type: 'settings', reduced_motion: true, song_offsets_ms: { one: 100 } });
  result.stableTiming = before > 0 && before === timingTop() && !$('timing-reset').disabled;
  const next = $('ctrl-next');
  next.focus();
  window.sendHomeMessage({ type: 'track', track: { ...track, id: 'two', song_key: 'two' } });
  result.timingClosed = !$('song-timing').matches(':popover-open');
  next.click(); // blocked until the new track reports its capabilities
  await afterLayout();
  result.skipPending = next.getAttribute('aria-disabled') === 'true' && document.activeElement === next;
  window.sendHomeMessage({ type: 'playback', track_id: 'two', controls: { next: true } });
  result.skipReady = document.activeElement === next && next.getAttribute('aria-disabled') !== 'true' &&
    $('ctrl-prev').hidden && $('ctrl-play').hidden;
  next.click();
  window.sendHomeMessage({ type: 'connection', connected: false });
  result.controlsCleared = $('controls').hidden;
  window.sendHomeMessage({ type: 'connection', connected: true });
  window.sendHomeMessage({ type: 'settings', reduced_motion: true });
  window.sendHomeMessage(status);
  result.staleTiming = !$('timing-trigger').hidden;

  app({ setup: true, screens: [{ ...screen, view: 'kinetic' }], update: null, setupPrefs: { closeQuits: false } });
  for (let i = 0; i < 2; i++) document.querySelector('#setup-right .main').click();
  const looks = $('setup-looks');
  const first = looks.querySelector('[aria-checked=true]');
  first.focus();
  key(first, 'ArrowDown');
  result.setupFocus = document.activeElement.dataset.view;
  result.setupSelection = looks.querySelector('[aria-checked=true]')?.dataset.view;
  result.setupStops = [...looks.children].filter((el) => el.tabIndex === 0).length;
  window.sendHomeMessage({ type: 'connection', connected: false });
  result.setupWaiting = Boolean(document.querySelector('.setup-stage [role=status]')?.innerText.trim());
  app({ httpOrigin: 'http://127.0.0.1:18874' });
  // Drive the same visibility events as minimizing and restoring the window.
  const visibility = (hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const preview = () => $('setup-preview').querySelector('iframe');
  visibility(false);
  window.sendHomeMessage({ type: 'connection', connected: true });
  window.sendHomeMessage({ type: 'settings', reduced_motion: false });
  const moving = preview()?.src;
  window.sendHomeMessage({ type: 'settings', reduced_motion: true });
  const systemReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  result.motionApplied = Boolean(moving && preview()?.src.includes('motion=reduced') &&
    (systemReduced || preview().src !== moving));
  visibility(true);
  result.suspended = !preview();
  visibility(false);
  result.resumed = Boolean(preview()?.src.includes('/neon/'));
  delete document.hidden;
  for (let i = 0; i < 2; i++) document.querySelector('#setup-right .main').click();
  result.setupFits = document.querySelector('[data-setup=start]').getBoundingClientRect().right <= innerWidth;
  return result;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, frame: false,
    ...(platform === 'win32' ? { width: 560, height: 520 } : { width: 1200, height: 900 }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false,
      additionalArguments: [`--home-smoke=${JSON.stringify({ platform, lockActive: lockActive === '1' })}`] },
  });
  // Check the iframe's lifetime without reaching any real local service.
  win.webContents.session.webRequest.onBeforeRequest({ urls: ['http://127.0.0.1/*'] },
    (_details, done) => done({ cancel: true }));
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message);
  });
  win.webContents.on('preload-error', (_event, _path, error) => errors.push(`preload: ${error.message}`));
  ipcMain.on('smoke:error', (_event, message) => errors.push(message));
  ipcMain.on('smoke:action', (_event, action) => actions.push(action));
  await win.loadFile(path.join(__dirname, '..', '..', 'home', 'renderer', 'index.html'));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const title = await win.webContents.executeJavaScript('document.getElementById("look-title")?.textContent || ""');
  const controls = platform === 'win32' ? await win.webContents.executeJavaScript(`(${checkHome})()`) : null;
  process.stdout.write(`${JSON.stringify({ errors, actions, title, controls })}\n`);
  app.exit(0);
}).catch((error) => {
  process.stdout.write(`${JSON.stringify({ errors: [`harness: ${error.message}`], actions, title: '' })}\n`);
  app.exit(0);
});
