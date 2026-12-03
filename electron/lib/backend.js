'use strict';
// Start the Python backend (or the mock), wait until it answers HTTP, stop it on quit.

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pythonPath(root, platform = process.platform) {
  return platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
}

// Command line for the backend, run through backend_guard.py (see that file).
function backendCommand({ root, mock, port, platform = process.platform }) {
  const guard = path.join(__dirname, '..', 'backend_guard.py');
  return {
    command: pythonPath(root, platform),
    args: ['-u', guard, mock ? 'mock' : 'backend', '--port', String(port)],
  };
}

// True if anything answers HTTP on 127.0.0.1:port.
async function httpAnswers(port, timeoutMs = 1000) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

class Backend {
  // command/args override the Python command (tests).
  // onUnexpectedExit(code) is called if the backend exits after it was ready
  // and stop() was not called.
  constructor({ root, mock = false, port, command, args, log = console.log, readyTimeoutMs = 30000, onUnexpectedExit = null }) {
    const cmd = backendCommand({ root, mock, port });
    this.root = root;
    this.port = port;
    this.mock = mock;
    this.command = command || cmd.command;
    this.args = args || cmd.args;
    this.log = log;
    this.readyTimeoutMs = readyTimeoutMs;
    this.onUnexpectedExit = onUnexpectedExit;
    this.stopping = false;
    this.child = null;
    this.owned = false;
    this.exited = null; // promise, resolves with the exit code
    this.tail = [];
  }

  // Start (or reuse a server already answering on the port) and wait until ready.
  async start() {
    this.stopping = false; // an earlier timed-out start() calls stop(), which sets it
    if (await httpAnswers(this.port)) {
      this.log(`something already answers on port ${this.port}; using it (it will not be stopped on quit)`);
      return { reused: true };
    }
    if (!fs.existsSync(this.command)) {
      throw new Error(`Python not found at ${this.command}. Create the environment first (run .\\run.ps1 once from the repo root).`);
    }
    this.child = spawn(this.command, this.args, {
      cwd: this.root,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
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
      if (await httpAnswers(this.port, 500)) {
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
  async stop(graceMs = 5000) {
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

module.exports = { Backend, backendCommand, pythonPath, httpAnswers };
