'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { Backend, backendCommand, httpAnswers, probe, probeDetails, computeBuildId, isPackaged, bundledBackendPath, backendExeName } = require('../lib/backend');

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

// Answers like an Afterglow backend: GET /health -> {"app":"afterglow"}.
const afterglowHandler = (q, r) => (q.url === '/health' ? r.end('{"app":"afterglow"}') : r.end('ok'));

// A stand-in backend: serves HTTP after a short delay and exits when its stdin
// closes, like backend_guard.py does.
const FAKE = `
const http = require('node:http');
const port = Number(process.argv[1]);
setTimeout(() => {
  http.createServer((q, r) => (q.url === '/health' ? r.end('{"app":"afterglow"}') : r.end('ok'))).listen(port, '127.0.0.1', () => console.log('listening'));
}, 300);
process.stdin.resume();
process.stdin.on('end', () => { console.log('stdin closed'); process.exit(0); });
`;
// The same, but it crashes (code 7) 300 ms after its first health check is answered, so
// start() has always seen it ready first, however slow the machine (a fixed delay from
// launch raced start() on CI).
const HEALTH = `r.end('{"app":"afterglow"}')`;
const FAKE_DIES = FAKE.replace(HEALTH, `(setTimeout(() => process.exit(7), 300), ${HEALTH})`);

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
  const DIES = FAKE_DIES;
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
  const server = http.createServer(afterglowHandler);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  const b = new Backend({ root: process.cwd(), port, command: 'does-not-exist', log: () => {} });
  assert.deepEqual(await b.start(), { reused: true });
  await b.stop();
  assert.equal(await httpAnswers(port), true);
});

for (const [what, handler] of [
  ['a 404', (q, r) => { r.statusCode = 404; r.end('not found'); }],
  ['a plain page', (q, r) => r.end('<html>hello</html>')],
  ['other JSON', (q, r) => r.end('{"app":"something-else"}')],
]) {
  test(`another program on the port (${what}) fails start() with a clear error and is not reused`, async (t) => {
    const port = await freePort();
    const server = http.createServer(handler);
    await new Promise((r) => server.listen(port, '127.0.0.1', r));
    t.after(() => server.close());
    assert.equal(await probe(port), 'other');
    const b = new Backend({ root: process.cwd(), port, command: process.execPath, args: ['-e', FAKE, String(port)], log: () => {} });
    await assert.rejects(b.start(), (err) => {
      assert.equal(err.code, 'PORT_IN_USE');
      assert.match(err.message, new RegExp(`Port ${port} is in use by another program`));
      return true;
    });
    assert.equal(b.child, null); // nothing was spawned
  });
}

test('probe tells nothing, Afterglow and other programs apart', async (t) => {
  const port = await freePort();
  assert.equal(await probe(port), 'none');
  assert.equal(await httpAnswers(port), false);
  const server = http.createServer(afterglowHandler);
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());
  assert.equal(await probe(port), 'afterglow');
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
  const DIES = FAKE_DIES;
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

test('backendCommand, installed app: the bundled exe with the per-user config, run from its folder', () => {
  const res = 'C:\\Users\\x\\AppData\\Local\\Programs\\Afterglow\\resources';
  const cmd = backendCommand({ root: 'C:\\ignored', mock: false, port: 8765, platform: 'win32', packaged: true, resourcesPath: res, configPath: 'C:\\u\\Afterglow\\config.json' });
  assert.equal(cmd.command, path.join(res, 'backend', 'afterglow-backend.exe'));
  assert.equal(cmd.command, bundledBackendPath(res, 'win32'));
  assert.deepEqual(cmd.args, ['backend', '--port', '8765', '--config', 'C:\\u\\Afterglow\\config.json']);
  assert.equal(cmd.cwd, path.join(res, 'backend'));
  // Without configPath: %APPDATA%\Afterglow\config.json, never the install folder.
  const def = backendCommand({ root: 'C:\\ignored', mock: false, port: 1, packaged: true, resourcesPath: res });
  const i = def.args.indexOf('--config');
  assert.ok(i > 0);
  assert.match(def.args[i + 1], /[\\/]Afterglow[\\/]config\.json$/);
  assert.ok(!def.args[i + 1].startsWith(res));
});

test('backendCommand, installed Mac app: Contents/Resources/backend/afterglow-backend, per-user config', () => {
  const res = '/Applications/Afterglow.app/Contents/Resources';
  assert.equal(backendExeName('darwin'), 'afterglow-backend');
  assert.equal(backendExeName('win32'), 'afterglow-backend.exe');
  const prev = process.env.AFTERGLOW_CONFIG;
  delete process.env.AFTERGLOW_CONFIG;
  try {
    const cmd = backendCommand({ root: '/ignored', mock: false, port: 8765, platform: 'darwin', packaged: true, resourcesPath: res });
    assert.equal(cmd.command, path.join(res, 'backend', 'afterglow-backend'));
    assert.equal(cmd.cwd, path.join(res, 'backend'));
    const i = cmd.args.indexOf('--config');
    assert.deepEqual(cmd.args.slice(0, 3), ['backend', '--port', '8765']);
    assert.equal(cmd.args[i + 1], path.join(process.env.HOME || os.homedir(), 'Library', 'Application Support', 'Afterglow', 'config.json'));
  } finally {
    if (prev !== undefined) process.env.AFTERGLOW_CONFIG = prev;
  }
});

test('backendCommand, development: unchanged unless a config path is given', () => {
  const dev = backendCommand({ root: 'C:\\repo', mock: false, port: 8765, platform: 'win32' });
  assert.deepEqual(dev.args.slice(2), ['backend', '--port', '8765']);
  assert.equal(dev.cwd, 'C:\\repo');
  const withCfg = backendCommand({ root: 'C:\\repo', mock: false, port: 8765, platform: 'win32', configPath: 'C:\\repo\\config.json' });
  assert.deepEqual(withCfg.args.slice(2), ['backend', '--port', '8765', '--config', 'C:\\repo\\config.json']);
  const mock = backendCommand({ root: 'C:\\repo', mock: true, port: 8805, platform: 'win32', configPath: 'C:\\x.json' });
  assert.deepEqual(mock.args.slice(2), ['mock', '--port', '8805']); // the mock has no config.json
});

test('isPackaged: only a packaged Electron app', () => {
  assert.equal(isPackaged({ versions: { node: '24' } }), false); // plain Node (these tests)
  assert.equal(isPackaged({ versions: { electron: '45' }, defaultApp: true }), false); // `electron .`
  assert.equal(isPackaged({ versions: { electron: '45' } }), true); // installed Afterglow.exe
  assert.equal(isPackaged(), false);
  assert.equal(new Backend({ root: process.cwd(), port: 1 }).packaged, false);
});

test('installed app: a missing bundled backend and the mock give clear errors', async () => {
  const port = await freePort();
  const missing = new Backend({ root: process.cwd(), port, packaged: true, resourcesPath: path.join(process.cwd(), 'no-such-dir'), log: () => {} });
  await assert.rejects(missing.start(), /Part of Afterglow is missing .*Reinstall Afterglow/);
  const mock = new Backend({ root: process.cwd(), port, mock: true, packaged: true, resourcesPath: process.cwd(), log: () => {} });
  await assert.rejects(mock.start(), /mock feed is not part of the installed app/);
});

test('the installed app logs the backend to a per-channel file', () => {
  const { backendLogPath } = require('../lib/backend');
  assert.equal(backendLogPath({ appDir: 'Afterglow Dev', platform: 'darwin', home: '/Users/someone' }),
    '/Users/someone/Library/Logs/Afterglow Dev/backend.log');
  assert.equal(backendLogPath({ appDir: 'Afterglow', platform: 'darwin', home: '/Users/someone' }),
    '/Users/someone/Library/Logs/Afterglow/backend.log');
  assert.equal(backendLogPath({ appDir: 'Afterglow', platform: 'win32', home: 'C:\\Users\\someone', localAppData: 'C:\\Users\\someone\\AppData\\Local' }),
    'C:\\Users\\someone\\AppData\\Local\\Afterglow\\logs\\backend.log');
  const withFile = new Backend({ root: os.tmpdir(), port: 8901, packaged: false, logFile: '/tmp/x/backend.log' });
  assert.equal(withFile.spawnEnv({ A: '1' }).AFTERGLOW_LOG_FILE, '/tmp/x/backend.log');
  const without = new Backend({ root: os.tmpdir(), port: 8902, packaged: false });
  assert.equal('AFTERGLOW_LOG_FILE' in without.spawnEnv({ A: '1' }), false);
});

// -- AG11: backend build identity verification -----------------------------------------

test('AG11: matching buildId is reused; older or different build is treated as a conflict', async (t) => {
  const port = await freePort();
  let healthBody = { app: 'afterglow', version: '0.1.0', build: 'packaged:0.4.0:100:200' };
  const server = http.createServer((q, r) => (q.url === '/health' ? r.end(JSON.stringify(healthBody)) : r.end('ok')));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());

  const matching = new Backend({ root: process.cwd(), port, command: 'does-not-exist', buildId: 'packaged:0.4.0:100:200', log: () => {} });
  assert.deepEqual(await matching.start(), { reused: true });

  // Older backend without build field: refused as conflict.
  healthBody = { app: 'afterglow' };
  const older = new Backend({ root: process.cwd(), port, command: 'does-not-exist', buildId: 'packaged:0.4.0:100:200', log: () => {} });
  await assert.rejects(older.start(), (err) => err.code === 'PORT_IN_USE' && /another or older Afterglow backend/.test(err.message));

  // Different build: refused as conflict.
  healthBody = { app: 'afterglow', version: '0.1.0', build: 'packaged:0.3.0:99:199' };
  await assert.rejects(older.start(), (err) => err.code === 'PORT_IN_USE' && /another or older Afterglow backend/.test(err.message));

  // Mock feed on the port when expecting real backend: refused as conflict.
  healthBody = { app: 'afterglow', mock: true };
  await assert.rejects(older.start(), (err) => err.code === 'PORT_IN_USE' && /mock feed/.test(err.message));
});

test('AG11: a mock feed already on the port is reused by the mock app (it has no build id)', async (t) => {
  const port = await freePort();
  // Exactly what mock/feed.py answers.
  const server = http.createServer((q, r) => (q.url === '/health'
    ? r.end(JSON.stringify({ app: 'afterglow', mock: true }))
    : r.end('ok')));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());

  const mock = new Backend({
    root: process.cwd(), port, mock: true, command: 'does-not-exist', buildId: 'mock', log: () => {},
  });
  assert.deepEqual(await mock.start(), { reused: true });

  // The same feed is a conflict for the real backend (see the test above), and
  // a real backend is a conflict for the mock app.
  const real = new Backend({ root: process.cwd(), port, command: 'does-not-exist', buildId: 'source:0.1.0:x', log: () => {} });
  await assert.rejects(real.start(), (err) => err.code === 'PORT_IN_USE');
});

test('AG11: a source backend started by hand (run.ps1) must also identify the running code', async (t) => {
  const port = await freePort();
  let healthBody = { app: 'afterglow', version: '0.1.0', build: 'source:0.1.0:c:\\repo' };
  const server = http.createServer((q, r) => (q.url === '/health' ? r.end(JSON.stringify(healthBody)) : r.end('ok')));
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  t.after(() => server.close());

  const own = 'source:0.1.0:c:\\repo:1700000000000';
  const app = new Backend({ root: process.cwd(), port, command: 'does-not-exist', buildId: own, log: () => {} });
  await assert.rejects(app.start(), (err) => err.code === 'PORT_IN_USE');
  healthBody.build = own;
  assert.deepEqual(await app.start(), { reused: true });

  // A backend this app left running from an older tree does carry a stamp: refused.
  healthBody = { app: 'afterglow', version: '0.1.0', build: 'source:0.1.0:c:\\repo:1600000000000' };
  await assert.rejects(app.start(), (err) => err.code === 'PORT_IN_USE' && /another or older Afterglow backend/.test(err.message));

  // Another folder (or version): refused too.
  healthBody = { app: 'afterglow', version: '0.1.0', build: 'source:0.1.0:d:\\other' };
  await assert.rejects(app.start(), (err) => err.code === 'PORT_IN_USE');
});

test('AG11: spawned backend receives AFTERGLOW_BUILD_ID and computeBuildId distinguishes packaged vs source', async () => {
  const fs = require('node:fs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-buildid-'));
  try {
    const exe = path.join(tmpDir, 'backend', backendExeName('win32'));
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, 'v1');
    const id1 = computeBuildId({ root: tmpDir, packaged: true, resourcesPath: tmpDir, platform: 'win32', appVersion: '0.4.0' });
    const id2 = computeBuildId({ root: tmpDir, packaged: true, resourcesPath: tmpDir, platform: 'win32', appVersion: '0.5.0' });
    assert.notEqual(id1, id2);
    assert.equal(computeBuildId({ root: path.resolve(__dirname, '../..'), packaged: false, mock: true }), 'mock');
    const srcId = computeBuildId({ root: path.resolve(__dirname, '../..'), packaged: false });
    assert.match(srcId, /^source:0\.1\.0:/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const port = await freePort();
  const FAKE_WITH_ENV = `
    const http = require('node:http');
    const port = Number(process.argv[1]);
    http.createServer((q, r) => (q.url === '/health' ? r.end(JSON.stringify({ app: 'afterglow', build: process.env.AFTERGLOW_BUILD_ID })) : r.end('ok')))
      .listen(port, '127.0.0.1');
    process.stdin.resume();
    process.stdin.on('end', () => process.exit(0));
  `;
  const b = new Backend({
    root: process.cwd(), port, command: process.execPath, args: ['-e', FAKE_WITH_ENV, String(port)],
    buildId: 'custom-build-42', log: () => {},
  });
  assert.equal(b.spawnEnv({}).AFTERGLOW_BUILD_ID, 'custom-build-42');
  assert.deepEqual(await b.start(), { reused: false });
  assert.equal((await probeDetails(port)).build, 'custom-build-42');
  await b.stop(3000);
});

// -- AG11: a changed .py file under afterglow/ is a different development build ------

test('AG11: the source build id follows the newest .py file, so a stale dev backend is told apart', () => {
  const fs = require('node:fs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-buildid-mtime-'));
  const stamp = (id) => Number(id.slice(id.lastIndexOf(':') + 1));
  try {
    fs.mkdirSync(path.join(root, 'afterglow', 'lights'), { recursive: true });
    const files = [
      path.join(root, 'afterglow', '__init__.py'),
      path.join(root, 'afterglow', 'server.py'),
      path.join(root, 'afterglow', 'lights', 'model.py'),
    ];
    fs.writeFileSync(files[0], '__version__ = "1.2.3"\n');
    fs.writeFileSync(files[1], 'print("hi")\n');
    fs.writeFileSync(files[2], 'x = 1\n');
    const old = new Date('2024-01-01T00:00:00Z');
    for (const f of files) fs.utimesSync(f, old, old);
    const before = computeBuildId({ root, packaged: false, platform: 'win32' });
    assert.equal(before, computeBuildId({ root, packaged: false, platform: 'win32' }), 'the same tree gives the same id');
    assert.match(before, /^source:1\.2\.3:/, 'still starts with the version');
    assert.equal(stamp(before), old.getTime(), 'the newest .py file, anywhere under afterglow/');

    // An editor save or a git checkout of one file: a different build.
    const newer = new Date('2024-06-01T00:00:00Z');
    fs.utimesSync(files[2], newer, newer);
    const after = computeBuildId({ root, packaged: false, platform: 'win32' });
    assert.notEqual(after, before, 'a backend left running from the old tree is not reused');
    assert.equal(stamp(after), newer.getTime());

    // Bytecode caches and files that aren't Python don't count.
    const pycache = path.join(root, 'afterglow', '__pycache__');
    fs.mkdirSync(pycache);
    fs.writeFileSync(path.join(pycache, 'server.cpython-312.pyc'), 'x');
    fs.writeFileSync(path.join(root, 'afterglow', 'notes.txt'), 'x');
    const later = new Date('2025-01-01T00:00:00Z');
    for (const f of [path.join(pycache, 'server.cpython-312.pyc'), path.join(root, 'afterglow', 'notes.txt')]) fs.utimesSync(f, later, later);
    assert.equal(computeBuildId({ root, packaged: false, platform: 'win32' }), after);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// -- AG73: non-HTTP port occupants and quarantine guidance ----------------------------

test('AG73: non-HTTP TCP servers on the port produce a friendly PORT_IN_USE error, not a traceback', async (t) => {
  const net = require('node:net');
  // A server that resets or ignores the connection can emit ECONNRESET on its
  // own socket; that is the port occupant's business, not Afterglow's.
  const serverFor = (onConn) => {
    const sockets = new Set();
    const server = net.createServer((s) => {
      sockets.add(s);
      s.on('error', () => {});
      s.on('close', () => sockets.delete(s));
      onConn(s);
    });
    server.stop = () => {
      for (const s of sockets) s.destroy();
      server.close();
    };
    return server;
  };
  for (const [mode, onConn] of [
    ['non-HTTP banner', (s) => { s.write('SSH-2.0-fake\r\n'); }],
    ['immediate close', (s) => { s.end(); }],
    ['silent socket', () => {}],
  ]) {
    const server = serverFor(onConn);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => server.stop());
    const { port } = server.address();
    assert.equal(await probe(port, 250), 'other', mode);
    const b = new Backend({
      root: process.cwd(), port, command: process.execPath,
      args: ['-e', FAKE, String(port)], log: () => {},
    });
    await assert.rejects(b.start(), (err) => {
      assert.equal(err.code, 'PORT_IN_USE', mode);
      assert.match(err.message, new RegExp(`Port ${port} is in use by another program`), mode);
      return true;
    });
    assert.equal(b.child, null, `${mode}: backend was never spawned`);
  }
});

test('AG73: an OS port-bind error on startup is turned into a friendly PORT_IN_USE message', async () => {
  const port = await freePort();
  const b = new Backend({
    root: process.cwd(), port, command: process.execPath,
    args: ['-e', 'console.error("ERROR: [Errno 10048] error while attempting to bind on address (127.0.0.1, 8765)"); process.exit(1)'],
    log: () => {},
  });
  await assert.rejects(b.start(), (err) => err.code === 'PORT_IN_USE' && /Port \d+ is in use by another program/.test(err.message));
});

test('AG73: missing or blocked packaged backend gives clear quarantine recovery guidance', async () => {
  const fs = require('node:fs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'afterglow-quarantine-'));
  try {
    const portWin = await freePort();
    const missingWin = new Backend({ root: tmpDir, port: portWin, packaged: true, platform: 'win32', resourcesPath: tmpDir, log: () => {} });
    await assert.rejects(missingWin.start(), /Part of Afterglow is missing[\s\S]*Reinstall Afterglow[\s\S]*quarantine/i);

    const portMac = await freePort();
    const missingMac = new Backend({ root: tmpDir, port: portMac, packaged: true, platform: 'darwin', resourcesPath: tmpDir, log: () => {} });
    await assert.rejects(missingMac.start(), /Part of Afterglow is missing[\s\S]*Reinstall Afterglow[\s\S]*Applications/i);

    // Packaged backend killed/blocked by quarantine text or SIGKILL surfaces recovery guidance.
    const blockedExe = path.join(tmpDir, 'backend', backendExeName('win32'));
    fs.mkdirSync(path.dirname(blockedExe), { recursive: true });
    fs.writeFileSync(blockedExe, 'placeholder');
    const portBlocked = await freePort();
    const blocked = new Backend({
      root: tmpDir, port: portBlocked, packaged: true, platform: 'win32', resourcesPath: tmpDir,
      command: process.execPath,
      args: ['-e', 'console.error("Operation not permitted: blocked by quarantine"); process.exit(1)'],
      log: () => {},
    });
    await assert.rejects(blocked.start(), /Windows Security or your antivirus may have quarantined or blocked it/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
