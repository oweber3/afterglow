'use strict';
// The logo drawn in code (lib/logo.js) and the icons made from it: app icon,
// Windows tray, macOS menu bar, the window icon and the installer's .ico.
const test = require('node:test');
const assert = require('node:assert/strict');
const { logoRgba, templateAlpha, logoSvg, colourAt, intensity, angleOf, BG } = require('../lib/logo');
const { ringPixels, appIconPixels, createAppIcon, createTrayIcon } = require('../lib/trayicon');
const { buildIco, SIZES } = require('../../packaging/make-icon');

const px = (buf, size, x, y) => Array.from(buf.subarray((y * size + x) * 4, (y * size + x) * 4 + 4));
const brightness = ([r, g, b]) => r + g + b;

test('angles run clockwise from 12 o\'clock', () => {
  assert.equal(Math.round(angleOf(0, -1)), 0);
  assert.equal(Math.round(angleOf(1, 0)), 90);
  assert.equal(Math.round(angleOf(0, 1)), 180);
  assert.equal(Math.round(angleOf(-1, 0)), -90, '9 o\'clock, the start of the -90..270 range');
  assert.equal(Math.round(angleOf(-1, 0.01)), 269, 'just below 9 o\'clock');
});

test('the arc is amber at the top, pink on the right, violet at the bottom, dark on the left', () => {
  const [tr, tg, tb] = colourAt(10);
  assert.ok(tr > 240 && tg > 140 && tb < 60, 'top is amber');
  const [rr, , rb] = colourAt(95);
  assert.ok(rr > 240 && rb > 120, 'right is pink');
  const [br, , bb] = colourAt(200);
  assert.ok(bb > 240 && br < 160, 'bottom is violet');
  assert.equal(intensity(90), 1);
  assert.equal(intensity(270), 0, 'the left side is not lit');
});

test('app icon: a dark rounded square with transparent corners and the arc on the right', () => {
  const s = 128;
  const img = logoRgba(s);
  assert.equal(img.length, s * s * 4);
  assert.equal(px(img, s, 0, 0)[3], 0, 'corner is transparent');
  assert.deepEqual(px(img, s, 64, 64), [...BG, 255], 'the middle is the dark background');
  const right = px(img, s, Math.round(64 + s * 0.31), 64);
  const left = px(img, s, Math.round(64 - s * 0.31), 64);
  assert.ok(brightness(right) > 400, 'the arc is bright on the right');
  assert.ok(brightness(left) < 120, 'and nearly gone on the left');
});

test('small icons still draw the arc', () => {
  for (const s of [16, 24, 32]) {
    const img = logoRgba(s);
    let lit = 0;
    for (let i = 0; i < img.length; i += 4) if (brightness([img[i], img[i + 1], img[i + 2]]) > 300) lit++;
    assert.ok(lit >= s / 2, `${s}px: ${lit} bright pixels`);
  }
});

test('tray icon: the arc on a transparent background, premultiplied BGRA', () => {
  const t = ringPixels(32);
  assert.equal(t.length, 32 * 32 * 4);
  assert.equal(px(t, 32, 16, 16)[3], 0, 'the middle is empty');
  assert.equal(px(t, 32, 0, 0)[3], 0, 'no background');
  for (let i = 0; i < t.length; i += 4) {
    assert.ok(t[i] <= t[i + 3] && t[i + 1] <= t[i + 3] && t[i + 2] <= t[i + 3], 'premultiplied');
  }
  const right = px(t, 32, 28, 16);
  assert.ok(right[3] > 200, 'the arc is solid on the right');
  let made = null;
  createTrayIcon({ createFromBitmap: (buf, opts) => { made = opts; return {}; } });
  assert.deepEqual(made, { width: 32, height: 32, scaleFactor: 2 });
});

test('window icon: the full app icon, premultiplied BGRA', () => {
  const w = appIconPixels(64);
  assert.equal(px(w, 64, 0, 0)[3], 0);
  assert.deepEqual(px(w, 64, 32, 32), [BG[2], BG[1], BG[0], 255]);
  let made = null;
  createAppIcon({ createFromBitmap: (buf, opts) => { made = opts; return {}; } });
  assert.deepEqual(made, { width: 64, height: 64, scaleFactor: 2 });
});

test('menu bar: alpha only, thicker on the right than near its ends', () => {
  const s = 36;
  const a = templateAlpha(s);
  const row = (y) => Array.from(a.subarray(y * s, (y + 1) * s));
  const rightWidth = row(18).slice(18).filter((v) => v > 128).length;
  const topWidth = Array.from({ length: s }, (_, y) => a[y * s + 18]).slice(0, 18).filter((v) => v > 128).length;
  assert.ok(rightWidth >= topWidth, `right ${rightWidth}px vs top ${topWidth}px`);
  assert.equal(a[18 * s + 18], 0, 'the middle is empty');
});

test('installer .ico: one entry per size, 256 stored as PNG', () => {
  const ico = buildIco();
  assert.equal(ico.readUInt16LE(2), 1, 'icon type');
  assert.equal(ico.readUInt16LE(4), SIZES.length);
  for (let i = 0; i < SIZES.length; i++) {
    const e = 6 + i * 16;
    assert.equal(ico[e] || 256, SIZES[i]);
    const off = ico.readUInt32LE(e + 12);
    if (SIZES[i] === 256) assert.equal(ico.subarray(off + 1, off + 4).toString('ascii'), 'PNG');
    else assert.equal(ico.readUInt32LE(off), 40, 'BMP header');
  }
});

test('SVG: valid shape, background optional', () => {
  const svg = logoSvg();
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100">/);
  assert.match(svg, /<rect width="100" height="100"/);
  assert.ok((svg.match(/<path /g) || []).length > 100);
  assert.doesNotMatch(logoSvg({ background: false }), /<rect/);
});

test('the packaged app, installer, uninstaller and Mac build all use the generated icons', () => {
  const build = require('../package.json').build;
  assert.equal(build.win.icon, 'build/icon.ico');
  assert.equal(build.nsis.installerIcon, 'build/icon.ico');
  assert.equal(build.nsis.uninstallerIcon, 'build/icon.ico');
  // Mac: the logo on Apple's icon grid (packaging/make-icon.js --icns, run by packaging/build.sh).
  assert.equal(build.mac.icon, 'build/icon.icns');
});
