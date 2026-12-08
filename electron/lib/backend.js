'use strict';
// Start the Python backend (or the mock), wait until it answers HTTP, stop it on quit.
//
// Development: the repo's .venv Python runs backend_guard.py. Installed app
// (packaged): the bundled resources\backend\afterglow-backend.exe (the same
// guard, frozen with the backend and web/ by packaging/build.ps1; on a Mac
// Afterglow.app/Contents/Resources/backend/afterglow-backend, frozen by
// packaging/build.sh) runs with --config set to the per-user config.json.
// The installed app has no mock.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { configPathFor } = require('./config');

const BACKEND_DIR = 'backend';
const BACKEND_EXE = 'afterglow-backend.exe';

// The bundled backend's file name: afterglow-backend.exe on Windows, plain
// afterglow-backend elsewhere (the Mac app).
function backendExeName(platform = process.platform) {
  return platform === 'win32' ? BACKEND_EXE : 'afterglow-backend';
}

// True in a packaged (installed) Electron app; false under `electron .` and plain Node.
function isPackaged(proc = process) {
  return Boolean(proc.versions && proc.versions.electron) && !proc.defaultApp;
}

// The bundled backend executable of the installed app.
function bundledBackendPath(resourcesPath, platform = process.platform) {
  return path.join(resourcesPath, BACKEND_DIR, backendExeName(platform));
}

// Where the installed app's backend writes its log (rotated by the backend,
// afterglow/__main__.py add_log_file): ~/Library/Logs/<appDir>/backend.log on a
// Mac, %LOCALAPPDATA%\<appDir>\logs\backend.log on Windows (next to its cache).
// appDir: "Afterglow" or "Afterglow Dev" (lib/channel.js).
function backendLogPath({ appDir = 'Afterglow', platform = process.platform, home = os.homedir(), localAppData = process.env.LOCALAPPDATA } = {}) {
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Logs', appDir, 'backend.log');
  if (platform === 'win32') return path.win32.join(localAppData || path.win32.join(home, 'AppData', 'Local'), appDir, 'logs', 'backend.log');
  return path.posix.join(home, '.cache', appDir, 'logs', 'backend.log');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pythonPath(root, platform = process.platform) {
  return platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
}

// Command line for the backend, run through backend_guard.py (see that file).
// packaged: the bundled exe in resourcesPath, with --config (the per-user
// config.json unless configPath says otherwise). Development: the venv Python,
// with --config only if configPath is given (else the backend's own default,
// the repo root, as before). cwd: where to run it.
function backendCommand({ root, mock, port, platform = process.platform, packaged = false, resourcesPath = null, configPath = null }) {
  const mode = mock ? 'mock' : 'backend';
  if (packaged) {
    const command = bundledBackendPath(resourcesPath || '', platform);
    const config = configPath || configPathFor({ root, packaged: true, platform });
    return {
      command,
      args: [mode, '--port', String(port), ...(mock ? [] : ['--config', config])],
      cwd: path.dirname(command),
    };
  }
  const guard = path.join(__dirname, '..', 'backend_guard.py');
  return {
    command: pythonPath(root, platform),
    args: ['-u', guard, mode, '--port', String(port), ...(!mock && configPath ? ['--config', configPath] : [])],
    cwd: root,
  };
}

// True if anything answers HTTP on 127.0.0.1:port.
async function httpAnswers(port, timeoutMs = 1000) {
  return (await probe(port, timeoutMs)) !== 'none';
}

function isConnRefused(err) {
  const c = err && err.cause;
  if (!c) return false;
  if (c.code === 'ECONNREFUSED') return true;
  return Array.isArray(c.errors) && c.errors.length > 0 && c.errors.every((e) => e && e.code === 'ECONNREFUSED');
}

function tcpListening(port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(true));
    socket.once('error', (err) => done(Boolean(err && err.code !== 'ECONNREFUSED')));
  });
}

// What listens on 127.0.0.1:port:
//   { status: 'afterglow', version, build, mock } | { status: 'other' } | { status: 'none' }
async function probeDetails(port, timeoutMs = 1000) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/health`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (!isConnRefused(err) && await tcpListening(port, Math.min(timeoutMs, 400))) {
      return { status: 'other' };
    }
    return { status: 'none' };
  }
  try {
    if (!res.ok) return { status: 'other' };
    const body = await res.json();
    if (!body || body.app !== 'afterglow') return { status: 'other' };
    return {
      status: 'afterglow',
      version: typeof body.version === 'string' ? body.version : null,
      build: typeof body.build === 'string' ? body.build : null,
      mock: body.mock === true,
    };
  } catch {
    return { status: 'other' };
  } finally {
    try { await res.body?.cancel(); } catch { /* already read */ }
  }
}

// What listens on 127.0.0.1:port: 'afterglow', 'other' (some other HTTP or TCP
// program holds the port) or 'none' (nothing answers).
async function probe(port, timeoutMs = 1000) {
  return (await probeDetails(port, timeoutMs)).status;
}

function portInUseError(port) {
  const err = new Error(`Port ${port} is in use by another program, so Afterglow can't start. Close that program (or restart your computer) and open Afterglow again.`);
  err.code = 'PORT_IN_USE';
  return err;
}

function backendConflictError(port, found = {}) {
  const what = found.mock ? 'the Afterglow mock feed' : 'another or older Afterglow backend';
  const err = new Error(`Port ${port} is already in use by ${what}, so Afterglow can't start. Close the other copy (or restart your computer) and open Afterglow again.`);
  err.code = 'PORT_IN_USE';
  return err;
}

function readBackendVersion(root) {
  try {
    const text = fs.readFileSync(path.join(root, 'afterglow', '__init__.py'), 'utf8');
    const m = /__version__\s*=\s*["']([^"']+)["']/.exec(text);
    if (m) return m[1];
  } catch {
    // fallback
  }
  return '0.1.0';
}

// The newest modification time of the .py files under `dir` (afterglow/), in ms:
// 0 when there are none or it can't be read.
function newestPyMtimeMs(dir) {
  let newest = 0;
  const entries = (d) => {
    try {
      return fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  const walk = (d) => {
    for (const entry of entries(d)) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__pycache__') walk(p);
        continue;
      }
      if (!entry.name.endsWith('.py')) continue;
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs > newest) newest = st.mtimeMs;
      } catch {
        // a file that went away while walking: not this build's business
      }
    }
  };
  walk(dir);
  return newest;
}

function computeBuildId({ root, mock = false, packaged = false, resourcesPath = process.resourcesPath, platform = process.platform, appVersion = null } = {}) {
  if (mock) return 'mock';
  if (packaged) {
    const exe = bundledBackendPath(resourcesPath || '', platform);
    let stamp = '';
    try {
      const st = fs.statSync(exe);
      stamp = `:${Math.trunc(st.mtimeMs)}:${st.size}`;
    } catch {
      // missing exe is reported clearly on start()
    }
    return `packaged:${appVersion || 'unknown'}${stamp}`;
  }
  const resolved = path.resolve(root || '.');
  const norm = platform === 'win32' ? resolved.toLowerCase() : resolved;
  // The folder and the version stay the same while the code in it changes, so a
  // backend left running from an older copy of the tree looked like this build.
  // Its newest .py file does change (an editor save, a git checkout): that tells
  // them apart, and a stale one is reported instead of reused. A backend started
  // by hand (run.ps1) has no id of this kind, so it is only reused while nothing
  // in afterglow/ changed since.
  return `source:${readBackendVersion(resolved)}:${norm}:${Math.trunc(newestPyMtimeMs(path.join(resolved, 'afterglow')))}`;
}

function missingPackagedError(command, platform = process.platform) {
  if (platform === 'darwin') {
    return new Error(`Afterglow's backend is missing (${command}). Reinstall Afterglow, or move Afterglow.app to Applications if macOS blocked it.`);
  }
  return new Error(`Afterglow's backend is missing (${command}). Reinstall Afterglow, or check Windows Security protection history (or your antivirus quarantine) in case it was quarantined.`);
}

function quarantineBlockedError(command, platform = process.platform, detail = '') {
  const why = detail ? ` (${detail})` : '';
  if (platform === 'darwin') {
    return new Error(`Afterglow could not start its backend (${command})${why}. macOS Gatekeeper or quarantine may be blocking it. Move Afterglow.app to Applications, then open System Settings > Privacy & Security and allow Afterglow (or Ctrl-click Afterglow.app and choose Open).`);
  }
  if (platform === 'win32') {
    return new Error(`Afterglow could not start its backend (${command})${why}. Windows Security or your antivirus may have quarantined or blocked it. Check protection history / quarantine and allow it, or reinstall Afterglow.`);
  }
  return new Error(`Afterglow could not start its backend (${command})${why}. Check file permissions or reinstall Afterglow.`);
}

const PORT_BIND_ERROR_RE = /error while attempting to bind on address|address already in use|WinError 10048|EADDRINUSE|could not start the server on .*is the port already in use/i;
const BLOCKED_SPAWN_CODES = new Set(['EACCES', 'EPERM', 'ENOEXEC', 'UNKNOWN']);
const QUARANTINE_TEXT_RE = /quarantine|operation not permitted|access is denied|blocked by/i;

class Backend {
  // command/args override the Python command (tests).
  // onUnexpectedExit(code) is called if the backend exits after it was ready
  // and stop() was not called.
  // packaged (default: detected) uses the installed app's bundled backend from
  // resourcesPath (default: process.resourcesPath); configPath: see backendCommand.
  constructor({
    root, mock = false, port, command, args, log = console.log, readyTimeoutMs = 30000, onUnexpectedExit = null,
    packaged = isPackaged(), resourcesPath = process.resourcesPath, configPath = null, logFile = null,
    buildId = null, platform = process.platform,
  }) {
    const cmd = backendCommand({ root, mock, port, packaged, resourcesPath, configPath, platform });
    this.root = root;
    this.port = port;
    this.mock = mock;
    this.packaged = packaged;
    this.platform = platform;
    this.command = command || cmd.command;
    this.args = args || cmd.args;
    this.cwd = command ? root : cmd.cwd;
    this.log = log;
    this.readyTimeoutMs = readyTimeoutMs;
    this.onUnexpectedExit = onUnexpectedExit;
    this.stopping = false;
    this.child = null;
    this.owned = false;
    this.exited = null; // promise, resolves with the exit code
    this.tail = [];
    this.logFile = logFile; // the backend also writes its log here (AFTERGLOW_LOG_FILE), or null
    this.buildId = buildId;
  }

  // The backend's environment: this process's, plus the log file and build id when set.
  spawnEnv(base = process.env) {
    return {
      ...base,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
      ...(this.logFile ? { AFTERGLOW_LOG_FILE: this.logFile } : {}),
      ...(this.buildId ? { AFTERGLOW_BUILD_ID: this.buildId } : {}),
    };
  }

  // An Afterglow on the port is ours only if it is the same kind (mock feed or
  // backend) and the same build. The mock feed has no build id of its own: its
  // suffix ("mock") is the identity. A source build the app started answers with
  // the folder, the version and the newest .py file, so a backend left running
  // from an older copy of the tree is refused; one started by hand (run.ps1)
  // answers without that stamp and can't be compared further, so it is reused
  // (electron/README.md).
  matchesExpected(found) {
    if (!found || found.status !== 'afterglow') return false;
    if (Boolean(found.mock) !== Boolean(this.mock)) return false;
    if (this.mock || !this.buildId) return true;
    const own = String(this.buildId);
    if (found.build === own) return true;
    if (own.startsWith('source:')) {
      const plain = own.replace(/:\d+$/, '');
      if (plain !== own && found.build === plain) return true;
    }
    return false;
  }

  // Start (or reuse a server already answering on the port) and wait until ready.
  async start() {
    this.stopping = false; // an earlier timed-out start() calls stop(), which sets it
    const found = await probeDetails(this.port);
    if (found.status === 'afterglow') {
      if (!this.matchesExpected(found)) {
        this.log(`port ${this.port} answers with a different Afterglow build (got ${found.build || (found.mock ? 'mock' : 'unknown')}, expected ${this.buildId || (this.mock ? 'mock' : 'real')})`);
        throw backendConflictError(this.port, found);
      }
      this.log(`an Afterglow ${this.mock ? 'feed' : 'backend'} already answers on port ${this.port}; using it (it will not be stopped on quit)`);
      return { reused: true };
    }
    if (found.status === 'other') {
      this.log(`port ${this.port} answers but is not Afterglow`);
      throw portInUseError(this.port);
    }
    if (this.packaged && this.mock) {
      throw new Error(`The mock feed is not part of the installed app. Start it from a development copy first (mock/feed.py --port ${this.port}); the app then uses it.`);
    }
    if (!fs.existsSync(this.command)) {
      throw this.packaged
        ? missingPackagedError(this.command, this.platform)
        : new Error(`Python not found at ${this.command}. Create the environment first (run .\\run.ps1 once from the repo root).`);
    }
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: this.spawnEnv(),
    });
    this.owned = true;
    let spawnError = null;
    this.exited = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => resolve(code ?? signal));
      this.child.once('error', (err) => {
        spawnError = err;
        this.tail.push(String(err.message));
        resolve(-1);
      });
    });
    this.child.stdin.on('error', () => {}); // EPIPE if the backend died first
    for (const stream of [this.child.stdout, this.child.stderr]) {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).replace(/\r$/, '');
          buf = buf.slice(i + 1);
          if (!line) continue;
          this.tail = this.tail.concat(line).slice(-20);
          this.log(`[backend] ${line}`);
        }
      });
    }
    this.log(`started ${this.mock ? 'mock feed' : 'backend'} (pid ${this.child.pid}) on port ${this.port}`);

    const deadline = Date.now() + this.readyTimeoutMs;
    let exitCode;
    this.exited.then((c) => (exitCode = c));
    while (Date.now() < deadline) {
      if (exitCode !== undefined) {
        const text = this.tail.join('\n');
        if (PORT_BIND_ERROR_RE.test(text)) {
          throw portInUseError(this.port);
        }
        if ((spawnError && BLOCKED_SPAWN_CODES.has(spawnError.code))
            || (this.packaged && (exitCode === 'SIGKILL' || exitCode === 137 || QUARANTINE_TEXT_RE.test(text)))) {
          throw quarantineBlockedError(this.command, this.platform, spawnError ? spawnError.message : String(exitCode));
        }
        throw new Error(`backend exited (code ${exitCode}) before it was ready:\n${this.tail.slice(-8).join('\n')}`);
      }
      const ready = await probeDetails(this.port, 500);
      if (ready.status === 'afterglow') {
        if (!this.matchesExpected(ready)) {
          await this.stop();
          throw backendConflictError(this.port, ready);
        }
        const child = this.child;
        this.exited.then((code) => {
          if (this.stopping || this.child !== child) return;
          this.log(`backend exited unexpectedly (code ${code})`);
          this.child = null;
          if (this.onUnexpectedExit) this.onUnexpectedExit(code);
        });
        return { reused: false };
      }
      await sleep(200);
    }
    await this.stop();
    throw new Error(`backend did not answer on port ${this.port} within ${Math.round(this.readyTimeoutMs / 1000)} s`);
  }

  get running() {
    return Boolean(this.child && this.child.exitCode === null && this.child.signalCode === null);
  }

  // Close its stdin (the guard then stops it like Ctrl+C); force-kill after graceMs.
  // Longer than the guard's own GRACE_S (8 s), which covers putting Hue lights back.
  async stop(graceMs = 10000) {
    this.stopping = true;
    if (!this.owned || !this.child) return;
    const child = this.child;
    if (this.running) {
      try {
        child.stdin.end();
      } catch {
        // already gone
      }
      const done = await Promise.race([this.exited.then(() => true), sleep(graceMs).then(() => false)]);
      if (!done) {
        this.log('backend did not stop in time; killing it');
        this.killNow();
        await Promise.race([this.exited, sleep(2000)]);
      }
    }
    this.log(`backend stopped (pid ${child.pid})`);
    this.child = null;
  }

  // Last resort, synchronous (process 'exit' handler). On Windows the venv's
  // python.exe is a launcher that starts the real interpreter as its own
  // child, so kill the whole tree.
  killNow() {
    if (!this.child || !this.running) return;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(this.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      } else {
        this.child.kill();
      }
    } catch {
      // already gone
    }
  }
}

module.exports = {
  Backend, backendCommand, backendLogPath, pythonPath, httpAnswers, probe, probeDetails,
  portInUseError, backendConflictError, computeBuildId, missingPackagedError, quarantineBlockedError,
  isPackaged, bundledBackendPath, backendExeName, BACKEND_EXE,
};
