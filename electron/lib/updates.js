'use strict';
// Updates from this repo's GitHub releases (no Electron here, so it can be
// tested; main.js wires it up).
//
//   Windows (installed app): electron-updater. Checks a little after start and
//     every few hours, downloads in the background ("Install updates
//     automatically", on by default) and installs the next time Afterglow
//     starts (not on quit, so Windows shutdown can't interrupt NSIS), or at
//     once with "Restart now". With the setting off it only says a new version
//     exists, and downloads when asked.
//   Mac (in Applications or any folder it may write to): macUpdateEngine below.
//     Squirrel.Mac needs a paid Developer ID signature, so this does it itself:
//     the same checks and setting; it downloads Afterglow-Mac.zip (or -Intel)
//     named in the release's latest-mac.json, checks its size, SHA-512, bundle
//     id, version and signature (signed like this copy), unpacks it, and on
//     the next launch (or on "Restart now") a small shell script swaps the app
//     with two renames, keeping the old copy until the new one opens.
//   Mac, anywhere else (the disk image, App Translocation, a folder it can't
//     write to), or a release without the Mac update files: says so and offers
//     the release page ("Open download page").
//   Afterglow Dev (X.Y.Z-dev.N): the same, from the "dev-build" prerelease
//     (Windows: dev.yml; Mac: dev-mac.json and Afterglow-Dev-Mac.zip, Apple
//     Silicon only), never from releases.
//   Development copies (`npm start`), the mock feed, Linux: never check.
//
// Errors stay quiet (logged only); just a check the user asked for says
// "Couldn't check for updates".

const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO = Object.freeze({ owner: 'oweber3', repo: 'afterglow' });
const RELEASES_URL = `https://github.com/${REPO.owner}/${REPO.repo}/releases/latest`;
const LATEST_API_URL = `https://api.github.com/repos/${REPO.owner}/${REPO.repo}/releases/latest`;
const FIRST_CHECK_MS = 30 * 1000; // after start: not while the backend and windows are starting
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;
const CHECK_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;

// The Mac update files every release carries (release.yml, packaging/updater-files.mjs).
const MAC_MANIFEST = 'latest-mac.json';
const MAC_ZIPS = Object.freeze({ arm64: 'Afterglow-Mac.zip', x64: 'Afterglow-Mac-Intel.zip' });
// Afterglow Dev (versions X.Y.Z-dev.N, packaging/dev-config.mjs) updates from the
// "dev-build" prerelease instead, which .github/workflows/dev-build.yml replaces
// on every push to develop: its own file names (Apple Silicon only), so they
// never mix with a release's.
const DEV_TAG = 'dev-build';
const DEV_DOWNLOAD_URL = `https://github.com/${REPO.owner}/${REPO.repo}/releases/download/${DEV_TAG}`;
const DEV_PAGE_URL = `https://github.com/${REPO.owner}/${REPO.repo}/releases/tag/${DEV_TAG}`;
const MAC_DEV_MANIFEST = 'dev-mac.json';
const MAC_DEV_ZIPS = Object.freeze({ arm64: 'Afterglow-Dev-Mac.zip' });
const MAX_UPDATE_BYTES = 2 * 1024 * 1024 * 1024;
// The Intel build is added to a release after it is published (release.yml
// attach-intel). Until this long after publishing, an Intel Mac that finds no
// Intel zip in latest-mac.json waits for it; after that it offers the download page.
const INTEL_GRACE_MS = 3 * 60 * 60 * 1000;

// Why a Mac copy offers the download page instead of installing (state.manual).
const MAC_REASONS = Object.freeze({
  diskImage: 'Afterglow is running from its disk image. Drag it to Applications and open it from there to get updates by itself.',
  translocated: 'To update by itself, Afterglow has to be opened from Applications. Drag it there and open it from there.',
  readOnly: "Afterglow can't replace itself in the folder it is in.",
  noFiles: 'This version has to be downloaded by hand.',
  signature: 'This version is signed differently, so it has to be downloaded by hand.',
  blocked: "macOS didn't let Afterglow replace itself (System Settings > Privacy & Security > App Management).",
  failed: "Afterglow couldn't install it by itself.",
});

// 'install' (Windows, and a Mac copy that can replace itself: download and
// install), 'notify' (a Mac copy that can't: say so, open the release page) or
// 'off'. main.js turns a Mac 'install' into 'notify' when macInstallBlocker says so.
function updateMode({ platform, packaged, mock = false }) {
  if (!packaged || mock) return 'off';
  if (platform === 'win32' || platform === 'darwin') return 'install';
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
  // Semver: dot-separated parts in order; numbers compare as numbers (dev.10
  // after dev.9) and before words; more parts is newer when the rest is equal.
  const x = a.pre.split('.');
  const y = b.pre.split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if (x[i] === undefined) return false;
    if (y[i] === undefined) return true;
    if (x[i] === y[i]) continue;
    const nx = /^\d+$/.test(x[i]);
    const ny = /^\d+$/.test(y[i]);
    if (nx && ny) return Number(x[i]) > Number(y[i]);
    if (nx !== ny) return ny;
    return x[i] > y[i];
  }
  return false;
}

// 'dev' for Afterglow Dev's versions (X.Y.Z-dev.N), else 'stable'.
function channelOfVersion(v) {
  const p = parseVersion(v);
  return p && p.pre && /^dev\.\d+$/.test(p.pre) ? 'dev' : 'stable';
}

// GitHub's "latest release" (REST API) -> { version, url } or null.
function parseLatestRelease(json) {
  if (!json || typeof json !== 'object' || json.draft || json.prerelease) return null;
  const v = parseVersion(json.tag_name);
  if (!v) return null;
  const url = typeof json.html_url === 'string' && json.html_url.startsWith('https://github.com/') ? json.html_url : RELEASES_URL;
  const out = { version: String(json.tag_name).replace(/^v/, ''), url };
  const published = Date.parse(json.published_at);
  if (Number.isFinite(published)) out.published = published; // ms; the Mac engine uses it
  return out;
}

// Afterglow Dev's newest build: its dev-mac.json on the dev-build prerelease ->
// { available, version, url, manifest }. Missing (being replaced, or the Mac
// build failed) or unusable: an error (logged; checked again later).
async function checkDevBuild({ fetchFn, currentVersion }) {
  const res = await fetchFn(`${DEV_DOWNLOAD_URL}/${MAC_DEV_MANIFEST}`, {
    headers: { Accept: 'application/octet-stream', 'User-Agent': 'Afterglow-updater' },
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  });
  if (res.status === 404) throw new Error(`${MAC_DEV_MANIFEST} is not on the ${DEV_TAG} prerelease (yet)`);
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${MAC_DEV_MANIFEST}`);
  const m = parseMacManifest(await res.json(), null, MAC_DEV_ZIPS);
  if (!m || channelOfVersion(m.version) !== 'dev') throw new Error(`${MAC_DEV_MANIFEST} on the ${DEV_TAG} prerelease is not usable`);
  return { available: isNewer(m.version, currentVersion), version: m.version, url: DEV_PAGE_URL, manifest: m };
}

// Engine for the Mac: asks GitHub for the latest release (Afterglow Dev: the
// newest dev build). fetchFn: Electron's net.fetch (or any fetch). openUrl(url):
// shell.openExternal.
function releasePageEngine({ fetchFn, currentVersion, openUrl, channel = channelOfVersion(currentVersion) }) {
  if (channel === 'dev') {
    return {
      async check() {
        const { manifest, ...r } = await checkDevBuild({ fetchFn, currentVersion });
        return r;
      },
      openPage(url) {
        return openUrl(url || DEV_PAGE_URL);
      },
    };
  }
  return {
    async check() {
      const res = await fetchFn(LATEST_API_URL, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Afterglow-updater' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), // a stalled connection must not leave "Checking…" up
      });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 403 || res.status === 429 ? ' (rate limited)' : ''}`);
      const latest = parseLatestRelease(await res.json());
      if (!latest) throw new Error('no usable release on GitHub');
      const out = { available: isNewer(latest.version, currentVersion), version: latest.version, url: latest.url };
      if (latest.published !== undefined) out.published = latest.published;
      return out;
    },
    openPage(url) {
      return openUrl(url || RELEASES_URL);
    },
  };
}

// -- Mac: installing updates without Squirrel.Mac ------------------------------------

// A file of release v<version> (fixed names, so the URL is built, not read).
function releaseAssetUrl(version, name) {
  return `https://github.com/${REPO.owner}/${REPO.repo}/releases/download/v${version}/${encodeURIComponent(name)}`;
}

// latest-mac.json (packaging/updater-files.mjs writes it) -> { version, files } or null.
//   { "version": "1.4.0", "files": [{ "arch": "arm64", "name": "Afterglow-Mac.zip", "size": 123, "sha512": "<base64>" }] }
// zips: the names per CPU (MAC_ZIPS, or MAC_DEV_ZIPS for dev-mac.json).
function parseMacManifest(json, version, zips = MAC_ZIPS) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.files)) return null;
  if (!parseVersion(json.version) || (version && String(json.version) !== String(version))) return null;
  const files = [];
  for (const f of json.files) {
    if (!f || typeof f !== 'object') return null;
    const ok = Object.prototype.hasOwnProperty.call(zips, f.arch) && f.name === zips[f.arch]
      && Number.isSafeInteger(f.size) && f.size > 0 && f.size <= MAX_UPDATE_BYTES
      && typeof f.sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(f.sha512);
    if (!ok) return null;
    files.push({ arch: f.arch, name: f.name, size: f.size, sha512: f.sha512 });
  }
  return { version: String(json.version), files };
}

// /Applications/Afterglow.app/Contents/MacOS/Afterglow -> /Applications/Afterglow.app (null if not in a bundle).
function macBundlePath(execPath) {
  const m = /^(\/.+?\.app)\/Contents\/MacOS\/[^/]+$/.exec(String(execPath || ''));
  return m ? m[1] : null;
}

function canWritePath(p) {
  try {
    fs.accessSync(p, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// Why this copy can't replace itself (a MAC_REASONS key), or null if it can.
function macInstallBlocker({ bundle, canWrite = canWritePath }) {
  if (!bundle) return 'readOnly';
  // A downloaded app opened where it was (not moved) runs from a random,
  // read-only copy: /private/var/folders/.../AppTranslocation/<id>/d/Afterglow.app
  if (bundle.includes('/AppTranslocation/')) return 'translocated';
  const parent = path.posix.dirname(bundle);
  if (!canWrite(parent) || !canWrite(bundle)) return bundle.startsWith('/Volumes/') ? 'diskImage' : 'readOnly';
  return null;
}

// '...' for /bin/sh, whatever the text holds.
function shQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

// The script that installs a downloaded update once Afterglow has quit (run
// detached with /bin/sh, so it outlives the app). It never touches the
// installed copy until the new one has passed its signature check and sits
// next to it; the swap is two renames in the same folder; the old copy is put
// back if anything fails (and when relaunching, if the new copy won't open).
// A failure is written to <workDir>/failed ("<version> <reason>"): the app
// then offers the download page for that version instead of trying again.
// tools: the macOS programs it runs (the tests put stand-ins there).
const MAC_TOOLS = Object.freeze({ codesign: '/usr/bin/codesign', xattr: '/usr/bin/xattr', open: '/usr/bin/open' });
// requirement: the designated requirement the new copy must satisfy (this
// copy's, when it is certificate-signed), or null.
function macSwapScript({ pid, app, newApp, workDir, version, relaunch, requirement = null, tools = MAC_TOOLS }) {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('macSwapScript: pid');
  for (const [k, v] of Object.entries({ app, newApp, workDir })) {
    if (typeof v !== 'string' || !v.startsWith('/')) throw new Error(`macSwapScript: ${k} must be an absolute path`);
  }
  if (!/\.app$/.test(app) || !/\.app$/.test(newApp)) throw new Error('macSwapScript: not an app bundle');
  if (!parseVersion(version)) throw new Error('macSwapScript: version');
  return `#!/bin/sh
# Installs Afterglow ${version}. Written by Afterglow (electron/lib/updates.js),
# run once after it quits; the log is update.log next to this script.
PID=${pid}
APP=${shQuote(app)}
NEW=${shQuote(newApp)}
WORK=${shQuote(workDir)}
VERSION=${shQuote(version)}
RELAUNCH=${relaunch ? 1 : 0}
REQ=${shQuote(requirement || '')}
CODESIGN=${shQuote(tools.codesign)}
XATTR=${shQuote(tools.xattr)}
OPEN=${shQuote(tools.open)}
DIR=$(/usr/bin/dirname "$APP")
NAME=$(/usr/bin/basename "$APP")
STAGE="$DIR/.$NAME.new"
OLD="$DIR/.$NAME.old"
exec >>"$WORK/update.log" 2>&1
log() { echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') $*"; }
relaunch() { if [ "$RELAUNCH" = 1 ]; then "$OPEN" "$APP"; fi; }
fail() {
  log "not installed: $2"
  echo "$VERSION $1" > "$WORK/failed"
  /bin/rm -rf "$STAGE"
  relaunch
  exit 1
}
log "installing $VERSION into $APP"
# An earlier run stopped between its two renames: put the old copy back first.
if [ ! -e "$APP" ] && [ -d "$OLD" ]; then /bin/mv "$OLD" "$APP" && log "put back the copy an earlier update left aside"; fi
n=0
while kill -0 "$PID" 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt 1200 ]; then log "Afterglow did not quit within 2 minutes: not installed"; exit 1; fi
  /bin/sleep 0.1
done
# Opened again in the meantime: leave it running; the next quit installs.
running() { case "$(/bin/ps -axo command= 2>/dev/null)" in *"$APP/Contents/MacOS/"*) return 0 ;; esac; return 1; }
if running; then log "Afterglow was opened again: installing later"; /bin/rm -f "$0"; exit 0; fi
if [ -d "$OLD" ]; then /bin/rm -rf "$OLD" || fail failed "could not remove an old leftover copy"; fi
/bin/rm -rf "$STAGE"
/bin/mv "$NEW" "$STAGE" || fail failed "could not move the new copy next to the old one"
"$XATTR" -dr com.apple.quarantine "$STAGE" 2>/dev/null
# Checked where it will run from, just before the swap: intact, and (for a
# certificate-signed copy) signed with the same certificate.
"$CODESIGN" --verify --deep --strict "$STAGE" || fail signature "the new copy's signature does not verify"
if [ -n "$REQ" ]; then "$CODESIGN" --verify --deep --strict "-R=$REQ" "$STAGE" || fail signature "the new copy is not signed with this copy's certificate"; fi
if running; then log "Afterglow was opened again: installing later"; /bin/rm -rf "$STAGE"; /bin/rm -f "$0"; exit 0; fi
/bin/mv "$APP" "$OLD" || fail blocked "could not move the old copy aside"
if ! /bin/mv "$STAGE" "$APP"; then
  /bin/mv "$OLD" "$APP" || log "COULD NOT PUT THE OLD COPY BACK: it is $OLD (rename it to $NAME)"
  fail blocked "could not put the new copy in place"
fi
/usr/bin/touch "$APP"
if [ "$RELAUNCH" = 1 ] && ! "$OPEN" "$APP"; then
  log "the new copy did not open: putting the old one back"
  /bin/mv "$APP" "$DIR/.$NAME.bad" && /bin/mv "$OLD" "$APP"
  /bin/mv "$DIR/.$NAME.bad" "$WORK/bad-$$" 2>/dev/null
  echo "$VERSION failed" > "$WORK/failed"
  "$OPEN" "$APP"
  exit 1
fi
/bin/rm -f "$WORK/failed"
# Out of the Applications folder first (a rename), then deleted; whatever
# can't be deleted now is removed by the next start (macUpdateEngine cleanup).
/bin/mv "$OLD" "$WORK/old-$$" 2>/dev/null || true
/bin/rm -rf "$WORK/old-$$" "$OLD" "$WORK/$VERSION"
log "installed $VERSION"
/bin/rm -f "$0"
`;
}

// Runs a program, no shell: resolves { stdout, stderr }, rejects with its message.
function execRun(cmd, args, { timeout = 5 * 60 * 1000 } = {}) {
  const { execFile } = require('node:child_process');
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.posix.basename(cmd)} failed: ${String(stderr || err.message).trim()}`));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

// Starts a program that keeps running after Afterglow quits.
function spawnDetached(cmd, args) {
  const { spawn } = require('node:child_process');
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child;
}

// Spawn a detached installer and wait for the OS to confirm the process started
// (so ENOENT/EACCES can be caught before quitting Afterglow).
function spawnInstaller(cmd, args) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    let settled = false;
    try {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.once('error', (err) => {
        if (!settled) { settled = true; reject(err); }
      });
      child.once('spawn', () => {
        if (!settled) {
          settled = true;
          child.unref();
          resolve(true);
        }
      });
    } catch (err) {
      if (!settled) { settled = true; reject(err); }
    }
  });
}

function hashFileSha512(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

// `codesign -d -r- <app>` -> its designated requirement text, or null. An
// implied one (no explicit requirement, the usual case) is printed as a
// comment: "# designated => ...".
function parseDesignatedRequirement(text) {
  const m = /^(?:#\s*)?designated => (.+)$/m.exec(String(text || ''));
  return m ? m[1].trim() : null;
}

// An ad-hoc signature's requirement names the exact code (cdhash): every build
// differs. A certificate-signed one (release.yml's self-signed certificate)
// names the certificate, so the next version must satisfy it.
function isStableRequirement(req) {
  return Boolean(req) && !/\bcdhash\b/.test(req);
}

function manualError(code, message) {
  const err = new Error(message);
  err.manual = code;
  return err;
}

// Engine for a Mac copy that can replace itself (see the top of this file).
//   fetchFn: net.fetch. openUrl: shell.openExternal. arch: process.arch.
//   bundle: the running Afterglow.app. workDir: where downloads and the script
//   go (~/Library/Caches/...). run(cmd, args): execRun. spawn(cmd, args):
//   spawnDetached. quit(): app.quit. pid: this process. shPath: how the script
//   names a path (the tests' Windows runs pass Git's /c/... form). channel:
//   'dev' for Afterglow Dev (from its version unless given), which reads the
//   dev-build prerelease and keeps its files in "<workDir>-dev", so the two
//   apps never touch each other's downloads.
function macUpdateEngine({ fetchFn, currentVersion, openUrl, arch, bundle, workDir: baseWorkDir, run = execRun, spawn = spawnInstaller, quit, pid = process.pid, shPath = (p) => p, now = Date.now, log = () => {}, channel = channelOfVersion(currentVersion) }) {
  const dev = channel === 'dev';
  const workDir = dev ? `${baseWorkDir}-dev` : baseWorkDir;
  const releases = releasePageEngine({ fetchFn, currentVersion, openUrl, channel });
  const manifestName = dev ? MAC_DEV_MANIFEST : MAC_MANIFEST;
  const assetUrl = (version, name) => (dev ? `${DEV_DOWNLOAD_URL}/${encodeURIComponent(name)}` : releaseAssetUrl(version, name));
  const headers = { Accept: 'application/octet-stream', 'User-Agent': 'Afterglow-updater' };
  let pending = null; // { version, file } found by the last check
  let ready = null; // { version, newApp } downloaded, checked and unpacked
  const marker = path.join(workDir, 'next-launch');
  const pendingVersion = () => {
    try {
      const v = fs.readFileSync(marker, 'utf8');
      return /^\d+\.\d+\.\d+(?:-dev\.\d+)?$/.test(v) && channelOfVersion(v) === channel && isNewer(v, currentVersion) ? v : null;
    } catch { return null; }
  };
  let launched = false;

  let requirement = null; // this copy's, when certificate-signed (set by verify)
  const noteFailed = (version, code) => {
    try {
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(path.join(workDir, 'failed'), `${version} ${code}\n`);
    } catch {}
  };
  const readFailed = () => {
    try {
      const [version, code] = fs.readFileSync(path.join(workDir, 'failed'), 'utf8').trim().split(/\s+/);
      return { version, code };
    } catch {
      return null;
    }
  };

  const plistValue = async (app, key) => {
    const r = await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')]);
    return r.stdout.trim();
  };

  // The unpacked app must be Afterglow, this version, intact, and (if this copy
  // has a stable signature) signed with the same certificate.
  const verify = async (newApp, version) => {
    const [id, ownId, v] = await Promise.all([plistValue(newApp, 'CFBundleIdentifier'), plistValue(bundle, 'CFBundleIdentifier'), plistValue(newApp, 'CFBundleShortVersionString')]);
    if (id !== ownId) throw manualError('signature', `the update is ${id}, not ${ownId}`);
    if (v !== version) throw new Error(`the update says it is version ${v}, not ${version}`);
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', newApp]);
    } catch (err) {
      throw manualError('signature', `the update's signature does not verify (${err.message})`);
    }
    const own = await run('/usr/bin/codesign', ['-d', '-r-', bundle]);
    const req = parseDesignatedRequirement(`${own.stdout}\n${own.stderr}`);
    requirement = isStableRequirement(req) ? req : null;
    if (requirement) {
      try {
        await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${req}`, newApp]);
      } catch {
        throw manualError('signature', 'the update is not signed with the same certificate as this copy');
      }
    }
  };

  const unpack = async (dir, zip, version) => {
    const unpacked = path.join(dir, 'app');
    await fs.promises.rm(unpacked, { recursive: true, force: true });
    await run('/usr/bin/ditto', ['-x', '-k', zip, unpacked]);
    const apps = (await fs.promises.readdir(unpacked)).filter((n) => n.endsWith('.app'));
    if (apps.length !== 1) throw new Error('the update holds no app');
    const newApp = path.join(unpacked, apps[0]);
    if (!(await fs.promises.lstat(newApp)).isDirectory()) throw manualError('signature', 'the update\'s app is not a folder');
    await verify(newApp, version);
    ready = { version, newApp };
    launched = false;
  };

  const launch = async () => {
    if (!ready || launched) return false;
    const script = path.join(workDir, 'install.sh');
    fs.writeFileSync(script, macSwapScript({ pid, app: bundle, newApp: shPath(ready.newApp), workDir: shPath(workDir), version: ready.version, relaunch: true, requirement }), { mode: 0o700 });
    fs.rmSync(marker, { force: true });
    await spawn('/bin/sh', [script]);
    launched = true;
    log(`updates: installing version ${ready.version} and restarting`);
    return true;
  };

  return {
    installOn: 'launch',
    async installPending() {
      await this.cleanup();
      const version = pendingVersion();
      if (!version || readFailed()?.version === version) return false;
      // Re-read the release and unpack the verified archive again. Neither a
      // cached hash nor the previously expanded bundle is a trust anchor.
      const r = await this.check();
      if (!r.available || r.manual || pending?.version !== version) return false;
      const dir = path.join(workDir, version);
      const zip = path.join(dir, 'update.zip');
      const st = await fs.promises.lstat(zip).catch(() => null);
      if (!st?.isFile() || st.size !== pending.file.size || await hashFileSha512(zip) !== pending.file.sha512) {
        fs.rmSync(marker, { force: true });
        return false;
      }
      await unpack(dir, zip, version);
      return launch();
    },

    // Leftovers of an earlier update (the log and the failure note stay). Not
    // while an install script from the last ten minutes is still there: it may
    // be waiting to install (Afterglow was quit and opened again quickly).
    async cleanup({ now = Date.now() } = {}) {
      let names = [];
      try {
        names = await fs.promises.readdir(workDir);
        const st = await fs.promises.stat(path.join(workDir, 'install.sh')).catch(() => null);
        if (st && now - st.mtimeMs < 10 * 60 * 1000) return;
      } catch {
        return;
      }
      const keep = new Set(['update.log', 'failed']);
      const version = pendingVersion();
      if (version) { keep.add('next-launch'); keep.add(version); }
      await Promise.all(names.filter((n) => !keep.has(n))
        .map((n) => fs.promises.rm(path.join(workDir, n), { recursive: true, force: true }).catch(() => {})));
    },

    async check() {
      // Afterglow Dev: the manifest is what says which build is newest.
      const { published, manifest, ...r } = dev ? await checkDevBuild({ fetchFn, currentVersion }) : await releases.check();
      if (!r.available) {
        pending = null;
        return r;
      }
      const failed = readFailed();
      if (failed && failed.version === r.version) return { ...r, manual: ['blocked', 'signature', 'noFiles'].includes(failed.code) ? failed.code : 'failed' };
      let m = manifest;
      if (!dev) {
        const res = await fetchFn(releaseAssetUrl(r.version, MAC_MANIFEST), { headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
        // Every release has one (it is published with the release); missing means
        // it is being replaced this moment (attach-intel): a quiet retry later.
        if (res.status === 404) throw new Error(`${MAC_MANIFEST} is not in release ${r.version} (yet)`);
        if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${MAC_MANIFEST}`);
        m = parseMacManifest(await res.json(), r.version);
        if (!m) {
          log(`updates: ${MAC_MANIFEST} of ${r.version} is not usable`);
          return { ...r, manual: 'noFiles' };
        }
      }
      const file = m.files.find((f) => f.arch === arch);
      if (!file) {
        // The Intel build is added after publishing (or failed): wait a while
        // for it, then offer the download page.
        if (arch === 'x64' && Number.isFinite(published) && now() - published < INTEL_GRACE_MS) {
          log(`updates: version ${r.version} has no Intel update yet; checking again later`);
          pending = null;
          return { available: false, version: r.version, url: r.url };
        }
        return { ...r, manual: 'noFiles' };
      }
      pending = { version: r.version, file };
      return r;
    },

    async download(onProgress = () => {}) {
      const p = pending;
      if (!p) throw new Error('nothing to download');
      const dir = path.join(workDir, p.version);
      await fs.promises.rm(dir, { recursive: true, force: true });
      await fs.promises.mkdir(dir, { recursive: true });
      try {
        const zip = path.join(dir, 'update.zip');
        const res = await fetchFn(assetUrl(p.version, p.file.name), { headers, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
        // A dev build's files are replaced in place by the next build: missing
        // for a moment, or already a newer build (its size or SHA-512 then
        // differs): tried again at the next check.
        if (res.status === 404 && dev) throw new Error(`${p.file.name} is being replaced on the ${DEV_TAG} prerelease`);
        if (res.status === 404) throw manualError('noFiles', `${p.file.name} is listed but missing from the release`);
        if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status} for ${p.file.name}`);
        const hash = createHash('sha512');
        let got = 0;
        const out = await fs.promises.open(zip, 'w');
        try {
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length;
            if (got > p.file.size) {
              reader.cancel().catch(() => {});
              throw new Error(`the download is bigger than the ${p.file.size} bytes ${manifestName} says`);
            }
            hash.update(value);
            await out.write(value);
            onProgress((got / p.file.size) * 100);
          }
        } finally {
          await out.close();
        }
        if (got !== p.file.size) throw new Error(`the download is incomplete (${got} of ${p.file.size} bytes)`);
        if (hash.digest('base64') !== p.file.sha512) throw new Error('the download is damaged (its SHA-512 does not match); nothing was changed');
        await unpack(dir, zip, p.version);
      } catch (err) {
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
        // Not downloaded again for this version (a later version tries afresh).
        if (err && err.manual) noteFailed(p.version, err.manual);
        throw err;
      }
    },

    setInstallOnQuit(on) {
      try {
        if (on && ready) fs.writeFileSync(marker, ready.version);
        else if (!on) fs.rmSync(marker, { force: true });
        return true;
      } catch (err) {
        log('updates: could not save next-launch choice: ' + err.message);
        return false;
      }
    },

    async install() {
      if (await launch()) quit();
    },

    openPage(url) {
      return releases.openPage(url);
    },
  };
}

// Engine for Windows: electron-updater's autoUpdater (GitHub provider, from
// resources/app-update.yml, written by electron-builder). The updater only
// downloads or installs when Updater says so. autoInstallOnAppQuit stays off
// so Windows shutdown/sign-out never interrupts NSIS mid-install; instead, a
// pending download installs on the next launch before the backend starts (or at
// once with "Restart now" after stopping the backend). What is "verified" there
// is the release's own metadata, fetched at that moment: the marker, the update
// info and the installer all live in a folder the user can write, and the build
// is unsigned (so electron-updater's publisher check answers null, which proves
// nothing). One attempt per version: a marker that survives one is dropped and
// the version is offered with Restart now instead, so a failed install can't
// keep running on every launch.
// prerelease: Afterglow Dev, whose versions are X.Y.Z-dev.N and which reads
// dev.yml from the dev-build prerelease (generic provider; packaging/dev-config.mjs).
const PENDING_INSTALL_FILE = 'pending-install.json';
// Next to the marker: the version whose install was tried and did not happen.
// It is not armed for startup again, so a broken installer can't run every launch.
const FAILED_INSTALL_FILE = 'install-failed.json';
// One startup may run the installer. A marker that still says a newer version is
// pending after that means it did not install (it failed, or a UAC prompt was
// dismissed): stop there and offer Restart now instead.
const MAX_INSTALL_ATTEMPTS = 1;
// How long a startup waits for the release's own metadata before leaving the
// pending update for the next launch.
const PENDING_VERIFY_TIMEOUT_MS = 20 * 1000;

function electronUpdaterEngine({
  autoUpdater,
  log = () => {},
  prerelease = false,
  cacheDir = null,
  spawn = spawnInstaller,
  verifySignature = null,
  timers = { setTimeout, clearTimeout },
}) {
  const say = (level) => (m) => log(`updater ${level}: ${m instanceof Error ? m.message : m}`);
  autoUpdater.logger = { info: say('info'), warn: say('warn'), error: say('error'), debug() {} };
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = prerelease === true;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableWebInstaller = true; // the release has the full installer only
  // Without a listener an 'error' event would throw. The logger above has
  // already written it down; check() and download() reject on their own.
  autoUpdater.on('error', () => {});

  const channel = prerelease === true ? 'dev' : 'stable';
  let downloaded = null; // { version, fileName, sha512, isAdminRightsRequired, channel }
  let armedForNextLaunch = false;

  const resolveCacheDir = async () => {
    if (cacheDir) return cacheDir;
    const helper = autoUpdater.downloadedUpdateHelper
      || (typeof autoUpdater.getOrCreateDownloadHelper === 'function' ? await autoUpdater.getOrCreateDownloadHelper() : null);
    return helper && helper.cacheDir ? helper.cacheDir : null;
  };

  const readJson = async (file) => {
    try {
      return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch {
      return null;
    }
  };

  // The version whose install was tried and did not happen, or null.
  const failedVersion = async (dir) => {
    const note = await readJson(path.join(dir, FAILED_INSTALL_FILE));
    return note && parseVersion(note.version) ? String(note.version) : null;
  };

  const noteFailedInstall = async (dir, version) => {
    try {
      await fs.promises.writeFile(path.join(dir, FAILED_INSTALL_FILE), `${JSON.stringify({ version })}\n`, 'utf8');
    } catch (err) {
      log(`updates: could not record that version ${version} did not install (${err.message})`);
    }
  };

  // Removing it can fail (a locked or read-only folder); that is logged, never
  // hidden, and the attempt count in it is what still stops a second install.
  const dropMarker = async (marker) => {
    try {
      await fs.promises.rm(marker, { force: true });
      return true;
    } catch (err) {
      log(`updates: could not remove the pending update marker (${err.message})`);
      return false;
    }
  };

  // The marker is what makes the next launch install this version, and it carries
  // the number of installs already tried for it, so one that survives an attempt
  // can never cause a second. Resolves true when the marker now says what was
  // asked for, false when it does not: the settings text then offers Restart now
  // instead of promising the next start.
  const syncPendingMarker = async () => {
    const dir = await resolveCacheDir().catch(() => null);
    if (!dir) return false;
    const marker = path.join(dir, PENDING_INSTALL_FILE);
    if (!armedForNextLaunch || !downloaded) {
      await dropMarker(marker);
      return true;
    }
    const { version } = downloaded;
    const previous = await readJson(marker);
    const same = previous && previous.version === version && previous.sha512 === downloaded.sha512;
    const attempts = same && Number.isSafeInteger(previous.attempts) && previous.attempts > 0 ? previous.attempts : 0;
    const failed = (await failedVersion(dir)) === version;
    if (failed || attempts >= MAX_INSTALL_ATTEMPTS) {
      if (!failed) await noteFailedInstall(dir, version);
      log(`updates: version ${version} did not install last time; it will not be installed on startup again (Restart now still tries)`);
      await dropMarker(marker);
      return false;
    }
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(marker, JSON.stringify({ ...downloaded, attempts }, null, 2) + '\n', 'utf8');
      return true;
    } catch (err) {
      log(`updates: could not record the pending update (${err.message})`);
      return false;
    }
  };

  const clearPendingFiles = async (dir) => {
    await dropMarker(path.join(dir, PENDING_INSTALL_FILE));
    await fs.promises.rm(path.join(dir, 'pending'), { recursive: true, force: true }).catch(() => {});
  };

  // The SHA-512 the release publishes for `fileName` right now: electron-updater
  // fetches and reads latest.yml (dev.yml for Afterglow Dev). null when the
  // release doesn't list that file. Rejects when the check can't be made at all.
  const publishedSha512 = async (fileName, version) => {
    let timer = null;
    const limit = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the release did not answer in time')), PENDING_VERIFY_TIMEOUT_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    let r;
    try {
      r = await Promise.race([autoUpdater.checkForUpdates(), limit]);
    } finally {
      clearTimeout(timer);
    }
    const info = r && r.updateInfo;
    if (!r?.isUpdateAvailable || info?.version !== version) return null;
    const files = Array.isArray(info.files) ? info.files : [];
    const listed = files.find((f) => f && typeof f.url === 'string' && path.basename(f.url) === fileName);
    if (listed && typeof listed.sha512 === 'string' && listed.sha512) return listed.sha512;
    if (typeof info.path === 'string' && path.basename(info.path) === fileName
        && typeof info.sha512 === 'string' && info.sha512) return info.sha512;
    return null;
  };

  return {
    installOn: 'launch',
    async check() {
      const r = await autoUpdater.checkForUpdates();
      if (!r || !r.updateInfo) return { available: false, version: null };
      return { available: r.isUpdateAvailable === true, version: r.updateInfo.version || null };
    },
    async download(onProgress = () => {}) {
      let info = null;
      const onDownloaded = (ev) => { info = ev; };
      const progress = (p) => onProgress(p && Number.isFinite(p.percent) ? p.percent : null);
      autoUpdater.on('download-progress', progress);
      autoUpdater.on('update-downloaded', onDownloaded);
      try {
        const files = await autoUpdater.downloadUpdate();
        const helper = autoUpdater.downloadedUpdateHelper;
        const helperInfo = helper && helper.downloadedFileInfo;
        const version = (info && info.version) || (helper && helper.versionInfo && helper.versionInfo.version) || null;
        const filePath = (info && info.downloadedFile) || (helper && helper.file) || (Array.isArray(files) ? files[0] : null);
        const fileName = (helperInfo && helperInfo.fileName) || (filePath ? path.basename(filePath) : null);
        const sha512 = (helperInfo && helperInfo.sha512) || (info && info.sha512) || null;
        const isAdminRightsRequired = Boolean(helperInfo && helperInfo.isAdminRightsRequired);
        downloaded = version && fileName && sha512 ? { version, fileName, sha512, isAdminRightsRequired, channel } : null;
      } finally {
        autoUpdater.removeListener('download-progress', progress);
        autoUpdater.removeListener('update-downloaded', onDownloaded);
      }
    },
    // Never enable autoInstallOnAppQuit on Windows: record the next-launch
    // intent instead. Resolves true when the marker now matches the setting, and
    // false when it does not (it could not be written, or this version already
    // failed to install): the user is then offered Restart now instead.
    setInstallOnQuit(on) {
      autoUpdater.autoInstallOnAppQuit = false;
      armedForNextLaunch = Boolean(on);
      return syncPendingMarker();
    },
    // Runs at startup, before the backend starts: installs the update an earlier
    // session downloaded, but only while the release still publishes that file.
    async installPending({ currentVersion } = {}) {
      const dir = await resolveCacheDir().catch(() => null);
      if (!dir) return false;
      // A previous copy may still be locked by NSIS. Retry cleanup next time.
      const names = await fs.promises.readdir(dir).catch(() => []);
      for (const name of names.filter((n) => /^install-[A-Za-z0-9]{6}$/.test(n))) {
        await fs.promises.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
      }
      // A note about a version that is installed now (or older) says nothing.
      const stale = await failedVersion(dir);
      if (stale && !isNewer(stale, currentVersion)) {
        await fs.promises.rm(path.join(dir, FAILED_INSTALL_FILE), { force: true }).catch(() => {});
      }
      const marker = path.join(dir, PENDING_INSTALL_FILE);
      let meta;
      try {
        meta = JSON.parse(await fs.promises.readFile(marker, 'utf8'));
      } catch (err) {
        if (err && err.code !== 'ENOENT') {
          log(`updates: ignoring unreadable pending update (${err.message})`);
          await clearPendingFiles(dir);
        }
        return false;
      }
      if (!meta || typeof meta !== 'object' || !parseVersion(meta.version)
          || channelOfVersion(meta.version) !== channelOfVersion(currentVersion)
          || (meta.channel && meta.channel !== channel)) {
        await clearPendingFiles(dir);
        return false;
      }
      if (!isNewer(meta.version, currentVersion)) {
        // Already on (or past) the pending version: clean up leftover installer files.
        await clearPendingFiles(dir);
        return false;
      }
      // An install was tried for this version and Afterglow is still the old
      // copy: it did not happen. Never run it again by itself (Restart now still
      // does), so a broken installer can't keep the app from starting. The
      // download is kept, so Restart now needs no second download.
      const attempts = Number.isSafeInteger(meta.attempts) && meta.attempts > 0 ? meta.attempts : 0;
      if (attempts >= MAX_INSTALL_ATTEMPTS) {
        log(`updates: version ${meta.version} did not install on the last try; offering Restart now instead`);
        await noteFailedInstall(dir, meta.version);
        await dropMarker(marker);
        return false;
      }
      const pendingDir = path.join(dir, 'pending');
      if (typeof meta.fileName !== 'string' || !meta.fileName || path.basename(meta.fileName) !== meta.fileName
          || !meta.fileName.toLowerCase().endsWith('.exe') || typeof meta.sha512 !== 'string' || !meta.sha512) {
        log('updates: ignoring invalid pending update metadata');
        await clearPendingFiles(dir);
        return false;
      }
      let updateInfo;
      try {
        updateInfo = JSON.parse(await fs.promises.readFile(path.join(pendingDir, 'update-info.json'), 'utf8'));
      } catch {
        log('updates: pending update info is missing; clearing cache');
        await clearPendingFiles(dir);
        return false;
      }
      if (!updateInfo || updateInfo.fileName !== meta.fileName || updateInfo.sha512 !== meta.sha512) {
        log('updates: pending update info does not match; clearing cache');
        await clearPendingFiles(dir);
        return false;
      }
      const original = path.join(pendingDir, meta.fileName);
      const staging = await fs.promises.mkdtemp(path.join(dir, 'install-'));
      let running = false;
      try {
        const exePath = path.join(staging, 'Afterglow-Setup.exe');
        let actualSha;
        try {
          const st = await fs.promises.lstat(original);
          if (!st.isFile()) throw new Error('not a regular file');
          await fs.promises.copyFile(original, exePath, fs.constants.COPYFILE_EXCL);
          actualSha = await hashFileSha512(exePath);
          if (actualSha !== meta.sha512) throw new Error('SHA-512 mismatch');
          // The installed build is unsigned and app-update.yml has no publisher, so
          // autoUpdater.verifySignature() answers null, which means "not checked",
          // never "verified". A reason it does give still refuses the file.
          const checkSig = verifySignature || (typeof autoUpdater.verifySignature === 'function' ? (f) => autoUpdater.verifySignature(f) : null);
          if (checkSig) {
            const sigResult = await checkSig(exePath);
            if (sigResult != null) throw new Error(`signature check failed: ${sigResult}`);
          }
        } catch (err) {
          log(`updates: pending update verification failed (${err.message}); clearing cache`);
          await clearPendingFiles(dir);
          return false;
        }
        // Everything checked so far is in a folder the user can write to: the
        // marker, the update info and the installer could all have been replaced
        // together. Only the release's own metadata says which bytes it publishes,
        // so ask it now, and leave the update for the next launch when it can't say.
        let published;
        try {
          published = await publishedSha512(meta.fileName, meta.version);
        } catch (err) {
          log(`updates: could not check the pending update against the release (${err.message}); trying again at the next launch`);
          return false;
        }
        if (!published) {
          log(`updates: the release does not publish ${meta.fileName}; not installing it`);
          return false;
        }
        if (published !== actualSha) {
          log('updates: the downloaded update is not the file the release publishes; not installing it');
          return false;
        }
        // Record the attempt before anything runs: a marker still here at the next
        // launch then stops a second try, whatever became of the installer.
        try {
          await fs.promises.writeFile(marker, JSON.stringify({ ...meta, attempts: attempts + 1 }, null, 2) + '\n', 'utf8');
        } catch (err) {
          log(`updates: could not record the install attempt (${err.message}); not installing this time`);
          return false;
        }
        const args = ['--updated', '/S', '--force-run'];
        // These are per-user installers. Never request elevation from cache metadata.
        try {
          await spawn(exePath, args);
          running = true;
        } catch (err) {
          log('updates: could not start pending installer: ' + err.message);
          await noteFailedInstall(dir, meta.version);
          return false;
        }
        log('updates: installing pending version ' + meta.version + ' on launch');
        return true;
      } finally {
        if (!running) await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
      }
    },
    prepareInstall() {
      const helper = autoUpdater.downloadedUpdateHelper;
      try {
        if (!downloaded || !fs.lstatSync(helper.file).isFile()) return false;
        // An explicit attempt can fail after this process has exited, too.
        const dir = cacheDir || helper.cacheDir;
        fs.writeFileSync(path.join(dir, FAILED_INSTALL_FILE), JSON.stringify({ version: downloaded.version }));
        fs.rmSync(path.join(dir, PENDING_INSTALL_FILE), { force: true });
        return true;
      } catch (err) {
        log('updates: cannot prepare Restart now: ' + err.message);
        return false;
      }
    },
    install() {
      // quitAndInstall returns void even on failure. An error or a process
      // still alive after the deadline means the stopped app needs recovery.
      return new Promise((_resolve, reject) => {
        const fail = (err) => {
          timers.clearTimeout(timer);
          autoUpdater.removeListener('error', fail);
          reject(err);
        };
        const timer = timers.setTimeout(() => fail(new Error('installer did not quit Afterglow')), 15000);
        timer.unref?.();
        autoUpdater.once('error', fail);
        try { autoUpdater.quitAndInstall(true, true); } catch (err) { fail(err); }
      });
    },
    openPage() {},
  };
}

// status: 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'ready' | 'error'
// error: null | 'check' | 'download' (only after something the user asked for)
// manual: null, or why a Mac copy offers the download page (a MAC_REASONS key)
function initialState({ mode, currentVersion, autoInstall, reason = null, installOn = 'launch' }) {
  return {
    mode, current: currentVersion, autoInstall: Boolean(autoInstall),
    status: 'idle', version: null, url: null, progress: null, error: null, manual: reason,
    installOn,
    installOnQuit: Boolean(autoInstall), // legacy field for automatic installation on next launch
  };
}

// The checks, downloads and what to tell the user. Emits 'change' (state).
class Updater extends EventEmitter {
  // reason: a Mac copy that can't replace itself (mode 'notify'): why (MAC_REASONS key).
  // beforeInstall: optional async hook awaited before engine.install() on explicit "Restart now".
  // onInstallFailure: called when that handoff fails after everything was already
  // stopped for it (main.js starts a fresh copy: nothing is left on screen).
  constructor({ mode, currentVersion, engine = null, autoInstall = true, reason = null, log = () => {}, timers = { setTimeout, clearTimeout }, beforeInstall = null, onInstallFailure = null }) {
    super();
    this.engine = mode === 'off' ? null : engine;
    this.reason = mode === 'notify' ? reason : null;
    this.log = log;
    this.timers = timers;
    this.beforeInstall = beforeInstall;
    this.onInstallFailure = onInstallFailure;
    this.timer = null;
    this.checking = null; // the check under way
    this.manualPending = false; // the user is waiting for it
    this.beforeManual = 'idle'; // the status before "Checking…"
    this.downloading = null; // the download under way
    this.userDownload = false; // the user asked for this download (setting off)
    this.installing = false;
    const installOn = (this.engine && this.engine.installOn) || 'launch';
    this.state = initialState({ mode: this.engine ? mode : 'off', currentVersion, autoInstall, reason: this.engine ? this.reason : null, installOn });
  }

  // Install a verified pending update before the backend starts.
  async installPending() {
    if (this.state.mode !== 'install' || !this.engine || typeof this.engine.installPending !== 'function') return false;
    try {
      return Boolean(await this.engine.installPending({ currentVersion: this.state.current }));
    } catch (err) {
      this.log(`updates: could not install pending update: ${err && err.message ? err.message : err}`);
      return false;
    }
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
          const manual = r.manual || this.reason;
          this.log(`updates: version ${r.version} is available (this is ${this.state.current})${manual ? `; download page only (${manual})` : ''}`);
          this.set({ status: 'available', version: r.version, url: r.url || null, error: null, manual });
          // Not awaited: the check is done; the download reports on its own.
          if (this.state.mode === 'install' && this.state.autoInstall) this.download();
        } else {
          this.log(`updates: up to date (${this.state.current})`);
          this.set({ status: 'up-to-date', version: null, url: null, error: null, manual: this.reason });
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
    if (this.state.mode !== 'install' || this.state.status !== 'available' || this.state.manual) return Promise.resolve(this.getState());
    if (byUser) this.userDownload = true;
    this.downloading = this.runDownload(byUser).finally(() => { this.downloading = null; });
    return this.downloading;
  }

  // Install on launch: wanted when the setting is on or the user asked for this download.
  wantInstallOnQuit() {
    return this.state.autoInstall || this.userDownload;
  }

  async runDownload(byUser) {
    this.set({ status: 'downloading', progress: 0, error: null });
    try {
      await this.engine.download((pct) => {
        const p = pct === null ? null : Math.max(0, Math.min(100, Math.round(pct)));
        if (p !== null && p !== this.state.progress && this.state.status === 'downloading') this.set({ progress: p });
      });
      const wanted = this.wantInstallOnQuit();
      // The engine answers false when it could not record it (Windows: the
      // marker could not be written, or this version already failed to install):
      // the note then offers Restart now instead of promising the next start.
      const recorded = await this.engine.setInstallOnQuit(wanted);
      const onQuit = wanted && recorded !== false;
      const when = '; it installs the next time Afterglow starts';
      this.log(`updates: version ${this.state.version} downloaded${onQuit ? when : wanted ? '; Restart now installs it' : ''}`);
      this.set({ status: 'ready', progress: 100, error: null, installOnQuit: onQuit });
    } catch (err) {
      this.log(`updates: download failed: ${err && err.message ? err.message : err}`);
      if (err && err.manual) {
        // Mac: this version can't be installed by Afterglow (e.g. signed
        // differently): offer the download page, don't download it again.
        this.set({ status: 'available', progress: null, error: null, manual: err.manual });
      } else {
        // Back to "available": the next check (or the button) tries again.
        this.set({ status: 'available', progress: null, error: byUser ? 'download' : null });
      }
    }
    return this.getState();
  }

  // "Restart now", "Download update" or "Open download page".
  act() {
    const { mode, status, url, manual } = this.state;
    if (mode === 'install' && status === 'ready') {
      if (this.installing) return 'install';
      if (this.engine.prepareInstall && !this.engine.prepareInstall()) {
        this.set({ status: 'available', error: 'download', progress: null, installOnQuit: false });
        return null;
      }
      this.installing = true;
      this.log(`updates: restarting to install version ${this.state.version}`);
      // Async, so a handoff that throws (the Mac script, quitAndInstall) rejects
      // here and reaches installFailed() instead of vanishing in a callback.
      const handoff = (async () => {
        if (typeof this.beforeInstall === 'function') {
          // The backend must be gone (and its lights back) before the installer
          // takes the app away; handing off early is what breaks the install.
          if (await this.beforeInstall() === false) {
            this.installing = false;
            return;
          }
        }
        await this.engine.install();
      })();
      handoff.catch((err) => this.installFailed(err));
      return 'install';
    }
    if (status === 'available' && (mode === 'notify' || manual)) {
      Promise.resolve(this.engine.openPage(url)).catch((err) => this.log(`updates: could not open the release page: ${err.message}`));
      return 'open';
    }
    if (mode === 'install' && status === 'available') {
      this.download({ byUser: true });
      return 'download';
    }
    return null;
  }

  // The Restart now handoff failed. Everything was already stopped for it, so
  // the app must not be left running with nothing open: onInstallFailure has
  // main.js start a fresh copy and tell the user.
  installFailed(err) {
    this.installing = false;
    this.log(`updates: could not start the installer: ${err && err.message ? err.message : err}`);
    if (typeof this.onInstallFailure !== 'function') return;
    try {
      this.onInstallFailure(err);
    } catch (hookErr) {
      this.log(`updates: could not recover from the failed install: ${hookErr && hookErr.message ? hookErr.message : hookErr}`);
    }
  }

  // The "Install updates automatically" setting changed. On Windows the
  // returned promise settles once the next-launch marker matches the setting.
  setAutoInstall(on) {
    const auto = Boolean(on);
    if (auto === this.state.autoInstall) return;
    this.set({ autoInstall: auto });
    if (this.state.mode !== 'install') return;
    // While downloading defer the marker (see runDownload); it is applied when done.
    let recorded;
    if (this.state.status !== 'downloading') {
      const wanted = this.wantInstallOnQuit();
      recorded = Promise.resolve(this.engine.setInstallOnQuit(wanted)).then((ok) => {
        // Not recorded (Windows): say Restart now rather than promise the next start.
        if (wanted && ok === false) this.set({ installOnQuit: false });
        return ok;
      });
      this.set({ installOnQuit: wanted });
    }
    if (auto && this.state.status === 'available') this.download();
    return recorded;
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
  const page = s.mode === 'notify' || Boolean(s.manual); // a Mac copy that can't install this version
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
      if (page) {
        const why = MAC_REASONS[s.manual] || 'Download it from the release page.';
        out.line = s.error === 'check' ? `Couldn't check for updates just now. Version ${v} is available.` : `Version ${v} is available. ${why}`;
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
      if (s.installOnQuit === false) {
        out.line = `Version ${v} is ready. Click Restart now to install it.`;
      } else {
        out.line = `Version ${v} is ready. It installs the next time Afterglow starts.`;
      }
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
  MAC_MANIFEST, MAC_ZIPS, MAC_REASONS, MAX_UPDATE_BYTES, MAC_TOOLS, INTEL_GRACE_MS,
  DEV_TAG, DEV_DOWNLOAD_URL, DEV_PAGE_URL, MAC_DEV_MANIFEST, MAC_DEV_ZIPS, PENDING_INSTALL_FILE, channelOfVersion, checkDevBuild,
  FAILED_INSTALL_FILE, MAX_INSTALL_ATTEMPTS, PENDING_VERIFY_TIMEOUT_MS,
  updateMode, parseVersion, isNewer, parseLatestRelease, releasePageEngine, electronUpdaterEngine,
  releaseAssetUrl, parseMacManifest, macBundlePath, macInstallBlocker, shQuote, macSwapScript,
  parseDesignatedRequirement, isStableRequirement, macUpdateEngine, execRun, spawnDetached, spawnInstaller,
  Updater, updateText,
};
