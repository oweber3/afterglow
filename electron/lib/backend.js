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

// What listens on 127.0.0.1:port: 'afterglow' (an Afterglow backend or the
// mock feed: GET /health answers {"app": "afterglow"}), 'other' (some other
// program answers HTTP there) or 'none' (nothing answers).
async function probe(port, timeoutMs = 1000) {
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${port}/health`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return 'none';
  }
  try {
    if (!res.ok) return 'other';
    const body = await res.json();
    return body && body.app === 'afterglow' ? 'afterglow' : 'other';
  } catch {
    return 'other';
  } finally {
    try { await res.body?.cancel(); } catch { /* already read */ }
  }
}

function portInUseError(port) {
  const err = new Error(`Port ${port} is in use by another program, so Afterglow can't start. Close that program (or restart your computer) and open Afterglow again.`);
  err.code = 'PORT_IN_USE';
  return err;
}

class Backend {
  // command/args override the Python command (tests).
  // onUnexpectedExit(code) is called if the backend exits after it was ready
  // and stop() was not called.
  // packaged (default: detected) uses the installed app's bundled backend from
  // resourcesPath (default: process.resourcesPath); configPath: see backendCommand.
  constructor({
    root, mock = false, port, command, args, log = console.log, readyTimeoutMs = 30000, onUnexpectedExit = null,
    packaged = isPackaged(), resourcesPath = process.resourcesPath, configPath = null, logFile = null,
  }) {
    const cmd = backendCommand({ root, mock, port, packaged, resourcesPath, configPath });
    this.root = root;
    this.port = port;
    this.mock = mock;
    this.packaged = packaged;
    this.resourcesPath = resourcesPath;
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
  }

  // The backend's environment: this process's, plus the log file when there is one.
  spawnEnv(base = process.env) {
    const env = { ...base, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' };
    if (this.logFile) env.AFTERGLOW_LOG_FILE = this.logFile;
    if (process.platform === 'darwin' && !this.mock && !env.AFTERGLOW_KARAOKE_HELPER) {
      const folder = this.packaged && this.resourcesPath ? path.join(this.resourcesPath, '..', 'Helpers')
        : path.join(this.root, 'packaging', 'out', 'karaoke', process.arch);
      env.AFTERGLOW_KARAOKE_HELPER = path.join(folder, 'Afterglow Karaoke.app');
    }
    return env;
  }

  // Start (or reuse a server already answering on the port) and wait until ready.
  async start() {
    this.stopping = false; // an earlier timed-out start() calls stop(), which sets it
    const found = await probe(this.port);
    if (found === 'afterglow') {
      this.log(`an Afterglow ${this.mock ? 'feed' : 'backend'} already answers on port ${this.port}; using it (it will not be stopped on quit)`);
      return { reused: true };
    }
    if (found === 'other') {
      this.log(`port ${this.port} answers but is not Afterglow`);
      throw portInUseError(this.port);
    }
    if (this.packaged && this.mock) {
      throw new Error(`The mock feed is not part of the installed app. Start it from a development copy first (mock/feed.py --port ${this.port}); the app then uses it.`);
    }
    if (!fs.existsSync(this.command)) {
      throw new Error(this.packaged
        ? `Part of Afterglow is missing (${this.command}). Reinstall Afterglow.`
        : `Python not found at ${this.command}. Create the environment first (run .\\run.ps1 once from the repo root).`);
    }
    this.child = spawn(this.command, this.args, {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: this.spawnEnv(),
    });
    this.owned = true;
    this.exited = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => resolve(code ?? signal));
      this.child.once('error', (err) => {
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
        throw new Error(`backend exited (code ${exitCode}) before it was ready:\n${this.tail.slice(-8).join('\n')}`);
      }
      if (await probe(this.port, 500) === 'afterglow') {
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

module.exports = { Backend, backendCommand, backendLogPath, pythonPath, httpAnswers, probe, portInUseError, isPackaged, bundledBackendPath, backendExeName, BACKEND_EXE };
