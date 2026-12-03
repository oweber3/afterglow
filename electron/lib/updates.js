'use strict';
// Updates from this repo's GitHub releases (no Electron here, so it can be
// tested; main.js wires it up).
//
//   Windows (installed app): electron-updater. Checks a little after start and
//     every few hours, downloads in the background ("Install updates
//     automatically", on by default) and installs when Afterglow quits, or at
//     once with "Restart now". With the setting off it only says a new version
//     exists, and downloads when asked.
//   Mac: the app is only ad-hoc signed, so it can't replace itself (Squirrel.Mac
//     needs a Developer ID signature). It checks the same way and offers the
//     release page.
//   Development copies (`npm start`), the mock feed, Linux: never check.
//
// Errors stay quiet (logged only); just a check the user asked for says
// "Couldn't check for updates".

const { EventEmitter } = require('node:events');

const REPO = Object.freeze({ owner: 'oweber3', repo: 'afterglow' });
const RELEASES_URL = `https://github.com/${REPO.owner}/${REPO.repo}/releases/latest`;
const LATEST_API_URL = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}/releases/latest`;
const FIRST_CHECK_MS = 30 * 1000; // after start: not while the backend and windows are starting
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 30 * 1000;

// 'install' (Windows: download and install), 'notify' (Mac: say so, open the
// release page) or 'off'.
function updateMode({ platform, packaged, mock = false }) {
  if (!packaged || mock) return 'off';
  if (platform === 'win32') return 'install';
  if (platform === 'darwin') return 'notify';
  return 'off';
}

// "v1.2.3" -> [1, 2, 3, pre]; null if it isn't a version.
function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v || '').trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null } : null;
}

// True if `latest` is a newer version than `current` (a pre-release is older
// than the same version without one; anything unparsable is never newer).
function isNewer(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i];
  if (a.pre === b.pre) return false;
  if (a.pre === null) return true; // 1.2.0 after 1.2.0-beta
  if (b.pre === null) return false;
  return a.pre > b.pre;
}

// GitHub's "latest release" (REST API) -> { version, url } or null.
function parseLatestRelease(json) {
  if (!json || typeof json !== 'object' || json.draft || json.prerelease) return null;
  const v = parseVersion(json.tag_name);
  if (!v) return null;
  const url = typeof json.html_url === 'string' && json.html_url.startsWith('https://github.com/') ? json.html_url : RELEASES_URL;
  return { version: String(json.tag_name).replace(/^v/, ''), url };
}

// Engine for the Mac: asks GitHub for the latest release. fetchFn: Electron's
// net.fetch (or any fetch). openUrl(url): shell.openExternal.
function releasePageEngine({ fetchFn, currentVersion, openUrl }) {
  return {
    async check() {
      const res = await fetchFn(LATEST_API_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Afterglow-updater' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), // a stalled connection must not leave "Checking…" up
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 403 || res.status === 429 ? ' (rate limited)' : ''}`);
      const latest = parseLatestRelease(await res.json());
      if (!latest) throw new Error('no usable release on GitHub');
      return { available: isNewer(latest.version, currentVersion), version: latest.version, url: latest.url };
    },
    openPage(url) {
      return openUrl(url || RELEASES_URL);
    },
  };
}

// Engine for Windows: electron-updater's autoUpdater (GitHub provider, from
// resources/app-update.yml, written by electron-builder). The updater only
// downloads or installs when Updater says so. prerelease: Afterglow Dev, whose
// versions are X.Y.Z-dev.N and which reads dev.yml from the dev-build prerelease
// (generic provider; packaging/dev-config.mjs).
function electronUpdaterEngine({ autoUpdater, log = () => {}, prerelease = false }) {
  const say = (level) => (m) => log(`updater ${level}: ${m instanceof Error ? m.message : m}`);
  autoUpdater.logger = { info: say('info'), warn: say('warn'), error: say('error'), debug() {} };
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = prerelease === true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true; // the release has the full installer only
  // Without a listener an 'error' event would throw. The logger above has
  // already written it down; check() and download() reject on their own.
  autoUpdater.on('error', () => {});
  return {
    async check() {
      const r = await autoUpdater.checkForUpdates();
      if (!r || !r.updateInfo) return { available: false, version: null };
      return { available: r.isUpdateAvailable === true, version: r.updateInfo.version || null };
    },
    async download(onProgress = () => {}) {
      const progress = (p) => onProgress(p && Number.isFinite(p.percent) ? p.percent : null);
      autoUpdater.on('download-progress', progress);
      try {
        await autoUpdater.downloadUpdate();
      } finally {
        autoUpdater.removeListener('download-progress', progress);
      }
    },
    setInstallOnQuit(on) {
      autoUpdater.autoInstallOnAppQuit = Boolean(on);
    },
    install() {
      // Silent (no installer window), then start Afterglow again.
      autoUpdater.quitAndInstall(true, true);
    },
    openPage() {},
  };
}

// status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error'
// error: null | 'check' | 'download' (only after something the user asked for)
function initialState({ mode, currentVersion, autoInstall }) {
  return {
    mode, current: currentVersion, autoInstall: Boolean(autoInstall),
    status: 'idle', version: null, url: null, progress: null, error: null,
    installOnQuit: Boolean(autoInstall), // Windows: a downloaded version installs when Afterglow quits
  };
}

// The checks, downloads and what to tell the user. Emits 'change' (state).
class Updater extends EventEmitter {
  constructor({ mode, currentVersion, engine = null, autoInstall = true, log = () => {}, timers = { setTimeout, clearTimeout } }) {
    super();
    this.engine = mode === 'off' ? null : engine;
    this.log = log;
    this.timers = timers;
    this.timer = null;
    this.checking = null; // the check under way
    this.manualPending = false; // the user is waiting for it
    this.beforeManual = 'idle'; // the status before "Checking…"
    this.downloading = null; // the download under way
    this.userDownload = false; // the user asked for this download (setting off)
    this.state = initialState({ mode: this.engine ? mode : 'off', currentVersion, autoInstall });
  }

  getState() {
    return { ...this.state };
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('change', this.getState());
  }

  // Background checks: one a little after start, then every few hours.
  start() {
    if (this.state.mode === 'off') {
      this.log('updates: off (development copy, mock feed or unsupported system)');
      return;
    }
    this.schedule(FIRST_CHECK_MS);
  }

  schedule(ms) {
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.check().finally(() => this.schedule(CHECK_EVERY_MS));
    }, ms);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  // manual: "Check for updates" (Settings, tray). Resolves when done; never rejects.
  check({ manual = false } = {}) {
    if (this.state.mode === 'off') return Promise.resolve(this.getState());
    const s = this.state.status;
    if (s === 'downloading' || s === 'ready') {
      // Nothing new to learn; say again what is happening.
      if (manual) this.set({ error: null });
      return Promise.resolve(this.getState());
    }
    // Only a check the user asked for shows "Checking…" (and, if it fails, an error).
    if (manual) {
      this.manualPending = true;
      if (s !== 'checking') this.beforeManual = s;
      this.set({ status: 'checking', error: null });
    }
    if (this.checking) return this.checking;
    this.checking = (async () => {
      try {
        const r = await this.engine.check();
        if (this.state.status === 'downloading' || this.state.status === 'ready') {
          // The user clicked "Download update" while this check ran: that wins.
        } else if (r && r.available && r.version) {
          this.log(`updates: version ${r.version} is available (this is ${this.state.current})`);
          this.set({ status: 'available', version: r.version, url: r.url || null, error: null });
          // Not awaited: the check is done; the download reports on its own.
          if (this.state.mode === 'install' && this.state.autoInstall) this.download();
        } else {
          this.log(`updates: up to date (${this.state.current})`);
          this.set({ status: 'up-to-date', version: null, url: null, error: null });
        }
      } catch (err) {
        // Offline, rate limited, no release files yet: logged; a background
        // check leaves everything as it was.
        this.log(`updates: check failed: ${err && err.message ? err.message : err}`);
        // A version already found stays offered (its button too).
        if (this.manualPending) this.set({ status: this.beforeManual === 'available' ? 'available' : 'error', error: 'check' });
      } finally {
        this.checking = null;
        this.manualPending = false;
      }
      return this.getState();
    })();
    return this.checking;
  }

  // Windows: fetch the new version (in the background). byUser: "Download update".
  // Resolves when it is done (never rejects); this.downloading meanwhile.
  download({ byUser = false } = {}) {
    if (this.downloading) return this.downloading;
    if (this.state.mode !== 'install' || this.state.status !== 'available') return Promise.resolve(this.getState());
    if (byUser) this.userDownload = true;
    this.downloading = this.runDownload(byUser).finally(() => { this.downloading = null; });
    return this.downloading;
  }

  // Install on quit: wanted when the setting is on or the user asked for this download.
  wantInstallOnQuit() {
    return this.state.autoInstall || this.userDownload;
  }

  async runDownload(byUser) {
    // electron-updater sets up its install-on-quit only if the flag is on when
    // the download finishes (it reads the flag again at quit), so keep it on
    // until then and apply the setting afterwards.
    this.engine.setInstallOnQuit(true);
    this.set({ status: 'downloading', progress: 0, error: null });
    try {
      await this.engine.download((pct) => {
        const p = pct === null ? null : Math.max(0, Math.min(100, Math.round(pct)));
        if (p !== null && p !== this.state.progress && this.state.status === 'downloading') this.set({ progress: p });
      });
      const onQuit = this.wantInstallOnQuit();
      this.engine.setInstallOnQuit(onQuit);
      this.log(`updates: version ${this.state.version} downloaded${onQuit ? '; it installs when Afterglow quits' : ''}`);
      this.set({ status: 'ready', progress: 100, error: null, installOnQuit: onQuit });
    } catch (err) {
      this.log(`updates: download failed: ${err && err.message ? err.message : err}`);
      // Back to "available": the next check (or the button) tries again.
      this.set({ status: 'available', progress: null, error: byUser ? 'download' : null });
    }
    return this.getState();
  }

  // "Restart now" (Windows) or "Open download page" (Mac).
  act() {
    const { mode, status, url } = this.state;
    if (mode === 'install' && status === 'ready') {
      this.log(`updates: restarting to install version ${this.state.version}`);
      this.engine.install();
      return 'install';
    }
    if (mode === 'install' && status === 'available') {
      this.download({ byUser: true });
      return 'download';
    }
    if (mode === 'notify' && status === 'available') {
      Promise.resolve(this.engine.openPage(url)).catch((err) => this.log(`updates: could not open the release page: ${err.message}`));
      return 'open';
    }
    return null;
  }

  // The "Install updates automatically" setting changed.
  setAutoInstall(on) {
    const auto = Boolean(on);
    if (auto === this.state.autoInstall) return;
    this.set({ autoInstall: auto });
    if (this.state.mode !== 'install') return;
    // While downloading the flag stays on (see runDownload); it is applied when done.
    if (this.state.status !== 'downloading') {
      this.engine.setInstallOnQuit(this.wantInstallOnQuit());
      this.set({ installOnQuit: this.wantInstallOnQuit() });
    }
    if (auto && this.state.status === 'available') this.download();
  }
}

// What the windows and the tray say. Returns
//   { line, action, actionLabel, banner, tray }
//   line: Settings > General, under the version (may be '')
//   action: null | 'install' | 'download' | 'open' (the button next to it)
//   banner: the home window's note, or null
//   tray: the tray menu item for it, or null
function updateText(state) {
  const s = state || {};
  const v = s.version;
  const mac = s.mode === 'notify';
  const out = { line: '', action: null, actionLabel: null, banner: null, tray: null, canCheck: s.mode !== 'off' };
  switch (s.mode === 'off' ? 'off' : s.status) {
    case 'off':
      out.line = 'Updates are off in a development copy.';
      break;
    case 'checking':
      out.line = 'Checking for updates…';
      break;
    case 'up-to-date':
      out.line = 'Afterglow is up to date.';
      break;
    case 'available':
      if (mac) {
        out.line = s.error === 'check' ? `Couldn't check for updates just now. Version ${v} is available.` : `Version ${v} is available. Download it from the release page.`;
        Object.assign(out, { action: 'open', actionLabel: 'Open download page', banner: `Afterglow ${v} is available.`, tray: `Download Afterglow ${v}…` });
      } else {
        out.line = s.error === 'download' ? `Couldn't download version ${v}. Check your internet connection and try again.` : `Version ${v} is available.`;
        if (s.error === 'check') out.line = `Couldn't check for updates just now. Version ${v} is available.`;
        Object.assign(out, { action: 'download', actionLabel: 'Download update', banner: `Afterglow ${v} is available.`, tray: `Download Afterglow ${v}` });
      }
      break;
    case 'downloading':
      out.line = `Downloading version ${v}…${Number.isFinite(s.progress) && s.progress > 0 ? ` ${s.progress}%` : ''}`;
      break;
    case 'ready':
      out.line = s.installOnQuit === false ? `Version ${v} is ready. Click Restart now to install it.` : `Version ${v} is ready. It installs when Afterglow quits.`;
      Object.assign(out, { action: 'install', actionLabel: 'Restart now', banner: `Afterglow ${v} is ready to install.`, tray: `Restart to update to ${v}` });
      break;
    case 'error':
      out.line = "Couldn't check for updates. Check your internet connection and try again.";
      break;
    default:
      out.line = 'Afterglow looks for new versions every few hours.';
  }
  return out;
}

module.exports = {
  REPO, RELEASES_URL, LATEST_API_URL, FIRST_CHECK_MS, CHECK_EVERY_MS, CHECK_TIMEOUT_MS,
  updateMode, parseVersion, isNewer, parseLatestRelease, releasePageEngine, electronUpdaterEngine,
  Updater, updateText,
};
