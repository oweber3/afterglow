'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { Backend, backendCommand, httpAnswers } = require('../lib/backend');

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// A stand-in backend: serves HTTP after a short delay and exits when its stdin
// closes, like backend_guard.py does.
const FAKE = `
const http = require('node:http');
const port = Number(process.argv[1]);
setTimeout(() => {
  http.createServer((q, r) => r.end('ok')).listen(port, '127.0.0.1', () => console.log('listening'));
}, 300);
process.stdin.resume();
process.stdin.on('end', () => { console.log('stdin closed'); process.exit(0); });
`;

test('backendCommand runs the guard with the venv python and the port', () => {
  const cmd = backendCommand({ root: 'C:\\repo', mock: true, port: 8805, platform: 'win32' });
  assert.equal(cmd.command, path.join('C:\\repo', '.venv', 'Scripts', 'python.exe'));
  assert.deepEqual(cmd.args.slice(2), ['mock', '--port', '8805']);
  assert.match(cmd.args[1], /backend_guard\.py$/);
  assert.equal(backendCommand({ root: '/r', mock: false, port: 1, platform: 'linux' }).args[2], 'backend');
});

test('start waits for HTTP; stop closes stdin and the process exits', async () => {
  const port = await freePort();
  const lines = [];
  const b = new Backend({ root: process.cwd(), port, command: process.execPath, args: ['-e', FAKE, String(port)], log: (l) => lines.push(l) });
  const res = await b.start();
  assert.equal(res.reused, false);
  assert.equal(await httpAnswers(port), true);
  const child = b.child;
  await b.stop(3000);
  assert.notEqual(child.exitCode, null);
  assert.equal(child.exitCode, 0); // exited by itself, not killed
  assert.ok(lines.some((l) => l.includes('[backend] stdin closed')));
  assert.equal(await httpAnswers(port), false);
});

test('a backend that dies after start is reported; stop() is not', async () => {
  const port = await freePort();
  let exitCode;
  const died = new Promise((resolve) => {
    exitCode = resolve;
  });
  const DIES = FAKE.replace("console.log('listening')", "setTimeout(() => process.exit(7), 300)");
  const b = new Backend({ root: process.cwd(), port, command: process.execPath, args: ['-e', DIES, String(port)], log: () => {}, onUnexpectedExit: exitCode });
  await b.start();
  assert.equal(await died, 7);
  assert.equal(b.child, null);

  let called = false;
  const port2 = await freePort();
  const b2 = new Backend({ root: process.cwd(), port: port2, command: process.execPath, args: ['-e', FAKE, String(port2)], log: () => {}, onUnexpectedExit: () => (called = true) });
  await b2.start();
  await b2.stop(3000);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(called, false);
});

test('an already running server on the port is reused and not stopped', async (t) => {
  const port = await freePort();
  const server = http.createServer((q, r) => r.end('ok'));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  const b = new Backend({ root: process.cwd(), port, command: 'does-not-exist', log: () => {} });
  assert.deepEqual(await b.start(), { reused: true });
  await b.stop();
  assert.equal(await httpAnswers(port), true);
});

test('a backend that exits early is reported with its output', async () => {
  const port = await freePort();
  const b = new Backend({
    root: process.cwd(), port, command: process.execPath,
    args: ['-e', 'console.error("boom: port taken"); process.exit(3)'], log: () => {},
  });
  await assert.rejects(b.start(), /exited \(code 3\)[\s\S]*boom: port taken/);
});

test('a missing python gives a helpful error', async () => {
  const port = await freePort();
  const b = new Backend({ root: path.join(__dirname, 'no-such-root'), port, log: () => {} });
  await assert.rejects(b.start(), /Python not found/);
});

test('a backend that never answers is stopped after the timeout', async () => {
  const port = await freePort();
  const b = new Backend({
    root: process.cwd(), port, command: process.execPath, readyTimeoutMs: 800,
    args: ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], log: () => {},
  });
  await assert.rejects(b.start(), /did not answer/);
  assert.equal(b.child, null);
});

test('a crash is still reported after a restart attempt timed out', async () => {
  const port = await freePort();
  const DIES = FAKE.replace("console.log('listening')", "setTimeout(() => process.exit(7), 300)");
  const NEVER = 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))';
  const codes = [];
  let wake;
  const crashed = () => new Promise((r) => (wake = r));
  const b = new Backend({
    root: process.cwd(), port, command: process.execPath, args: ['-e', DIES, String(port)],
    log: () => {}, readyTimeoutMs: 700, onUnexpectedExit: (c) => { codes.push(c); wake?.(); },
  });
  let p = crashed();
  await b.start();
  await p; // crash 1
  b.args = ['-e', NEVER];
  await assert.rejects(b.start(), /did not answer/); // restart attempt times out (stop() ran)
  b.args = ['-e', DIES, String(port)];
  p = crashed();
  await b.start(); // restart succeeds
  await p; // crash 2 must still be reported
  assert.deepEqual(codes, [7, 7]);
});
