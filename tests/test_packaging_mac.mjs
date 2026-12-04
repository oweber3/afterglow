// The Mac app build (packaging/build.sh): its icon, electron-builder's `mac`
// settings, the pinned Python packages and the build script. Builds nothing;
// the build itself is checked by build.sh (smoke tests, codesign --verify).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { buildIcns, buildIco, macIconRgba, ICNS_TYPES } = require('../packaging/make-icon.js');
// Line endings as committed (a Windows checkout may turn them into CRLF).
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

// Is the file committed as executable? Git's mode, so the answer doesn't
// depend on the checkout's file system (Windows has no executable bit).
function committedExecutable(rel) {
  try {
    const line = execFileSync('git', ['ls-files', '-s', '--', rel], { cwd: ROOT, encoding: 'utf8' });
    if (line.trim()) return line.startsWith('100755');
  } catch {
    // no git: fall back to the file system
  }
  return Boolean(fs.statSync(path.join(ROOT, rel)).mode & 0o111);
}

function pngSize(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

test('icns: header, entry lengths and one PNG of the right size per entry', () => {
  const icns = buildIcns();
  assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  const seen = [];
  for (let off = 8; off < icns.length;) {
    const type = icns.subarray(off, off + 4).toString('ascii');
    const len = icns.readUInt32BE(off + 4);
    assert.ok(len > 8 && off + len <= icns.length, `${type}: bad length`);
    const want = ICNS_TYPES.find(([t]) => t === type)[1];
    assert.deepEqual(pngSize(icns.subarray(off + 8, off + len)), [want, want], type);
    seen.push(type);
    off += len;
  }
  assert.deepEqual(seen, ICNS_TYPES.map(([t]) => t));
  assert.ok(seen.includes('ic10'), 'has the 1024 px (512@2x) image');
});

test('icns: drawn on the Mac grid (transparent margin, opaque middle)', () => {
  const size = 128;
  const px = macIconRgba(size);
  const alpha = (x, y) => px[(y * size + x) * 4 + 3];
  assert.equal(alpha(2, 2), 0, 'corner of the canvas is transparent');
  assert.equal(alpha(size / 2, 6), 0, 'margin above the rounded square');
  assert.equal(alpha(size / 2, size / 2), 255, 'middle is opaque');
  // The PNG inside decodes to the same pixels (spot check of the IDAT stream).
  const icns = buildIcns([['ic07', size]]);
  const png = icns.subarray(16);
  const idatLen = png.readUInt32BE(33);
  const raw = zlib.inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(raw.length, size * (size * 4 + 1));
});

test('Windows icon is still written (the Mac changes do not touch it)', () => {
  const ico = buildIco();
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 7);
});

test('electron-builder mac settings: ad-hoc signed, Apple events explained, icon, backend bundled', () => {
  const build = JSON.parse(read('electron/package.json')).build;
  assert.equal(build.productName, 'Afterglow');
  assert.match(build.appId, /^[a-z0-9]+(\.[a-z0-9-]+)+$/i);
  const mac = build.mac;
  assert.deepEqual(mac.target, ['dmg']);
  assert.equal(mac.identity, '-', 'ad-hoc signing (no Apple Developer certificate)');
  assert.equal(mac.hardenedRuntime, false, 'ad-hoc + hardened runtime would reject the bundled libraries');
  assert.equal(mac.icon, 'build/icon.icns');
  assert.ok(!('LSUIElement' in (mac.extendInfo || {})), 'the app has a Dock icon');
  assert.match(mac.extendInfo.NSAppleEventsUsageDescription, /Music/);
  assert.match(mac.extendInfo.NSAudioCaptureUsageDescription, /glow/);  // system audio for the beat (mac-audio)
  assert.ok(build.extraResources.some((r) => r.from.endsWith('packaging/out/backend/afterglow-backend') && r.to === 'backend'));
  assert.ok(build.win && build.nsis, 'the Windows settings are still there');
});

test('Mac build Python packages: PyObjC and PyInstaller pinned, no Windows-only packages', () => {
  const pins = Object.fromEntries(read('packaging/requirements-build-mac.txt').split('\n')
    .filter((l) => l && !l.startsWith('#')).map((l) => l.split('==').map((s) => s.trim().toLowerCase())));
  for (const [name, version] of Object.entries(pins)) assert.ok(version, `${name} is pinned`);
  for (const name of ['pyobjc-core', 'pyobjc-framework-cocoa', 'pyobjc-framework-quartz', 'pyinstaller', 'fastapi', 'uvicorn[standard]', 'macholib']) {
    assert.ok(pins[name], `${name} is in the Mac build`);
  }
  assert.ok(!Object.keys(pins).some((n) => n.startsWith('winrt') || n === 'pefile' || n === 'pywin32-ctypes'));
  const win = Object.fromEntries(read('packaging/requirements-build.txt').split('\n')
    .filter((l) => l && !l.startsWith('#')).map((l) => l.split('==').map((s) => s.trim().toLowerCase())));
  assert.equal(pins.pyinstaller, win.pyinstaller, 'same PyInstaller as the Windows build');
});

test('build.sh: executable, uses the shared spec and the Mac pins, checks the frozen script host', () => {
  assert.ok(committedExecutable('packaging/build.sh'), 'build.sh is executable');
  const sh = read('packaging/build.sh');
  assert.match(sh, /^#!\/bin\/bash/);
  assert.match(sh, /set -euo pipefail/);
  assert.match(sh, /requirements-build-mac\.txt/);
  assert.match(sh, /afterglow-backend\.spec/);
  assert.match(sh, /--macos-script-host/);
  assert.match(sh, /make-icon\.js" --icns/);
  assert.match(sh, /builder_args=\(--mac dmg /);
  assert.match(sh, /electron-builder "\$\{builder_args\[@\]\}"/);
  assert.match(sh, /codesign --verify/);
  const ignore = read('.gitignore');
  for (const p of ['packaging/out/', 'packaging/.venv-build/', 'electron/build/icon.icns']) assert.ok(ignore.includes(p), p);
});

test('spec: the Mac build adds PyObjC and keeps the Windows build as it was', () => {
  const spec = read('packaging/afterglow-backend.spec');
  assert.match(spec, /if MAC:\n\s+# [^\n]*\n\s+hidden \+= \["objc", "Foundation", "AppKit", "Quartz"/);
  assert.match(spec, /excludes=\["tkinter", "pytest", "IPython", "matplotlib", "test", "unittest\.test"\]/);
});
