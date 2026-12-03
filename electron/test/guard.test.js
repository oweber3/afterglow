'use strict';
// backend_guard.py's parent watcher, run for real in the venv's Python:
// it must notice the stdin pipe closing, ignore data written to it, and never
// block other work in the process (on Windows a pending blocking read on the
// pipe made loading numpy's OpenBLAS DLL hang).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pythonPath } = require('../lib/backend');

const ROOT = path.resolve(__dirname, '..', '..');
const PY = pythonPath(ROOT);
const ELECTRON_DIR = path.resolve(__dirname, '..');

const CHILD = `
import sys, threading, time
sys.path.insert(0, ${JSON.stringify(ELECTRON_DIR)})
import backend_guard
done = threading.Event()
def watch():
    backend_guard.wait_for_parent_exit(poll_s=0.05)
    done.set()
threading.Thread(target=watch, daemon=True).start()
time.sleep(0.5)
t = time.time()
try:
    import numpy
    print("native-load", round(time.time() - t, 2), flush=True)
except ImportError:
    print("native-load skipped", flush=True)
print("still-watching", not done.is_set(), flush=True)
print("gone", done.wait(10), flush=True)
`;

function lines(child, onLine) {
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, i).trim());
      buf = buf.slice(i + 1);
    }
  });
}

test('guard watcher: survives data, sees the pipe close, never blocks a DLL load', { skip: !fs.existsSync(PY) && 'no .venv', timeout: 30000 }, async () => {
  const child = spawn(PY, ['-u', '-c', CHILD], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const seen = [];
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out; seen ${JSON.stringify(seen)}; stderr ${stderr}`)), 25000);
    lines(child, (line) => {
      seen.push(line);
      if (line.startsWith('still-watching')) {
        child.stdin.write('hello\n'); // the app never writes, but data must not end the watch
        setTimeout(() => child.stdin.end(), 300); // the app goes away
      }
      if (line.startsWith('gone')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  await exited;
  const loadLine = seen.find((l) => l.startsWith('native-load'));
  assert.ok(loadLine, `no native-load line: ${seen}`);
  if (!loadLine.includes('skipped')) assert.ok(Number(loadLine.split(' ')[1]) < 10, loadLine);
  assert.ok(seen.includes('still-watching True'), `watcher ended early: ${seen}`);
  assert.ok(seen.includes('gone True'), `watcher missed the pipe closing: ${seen}`);
});
