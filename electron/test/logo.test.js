'use strict';
// The Eclipse logo (lib/logo.js), the shared logo files in web/shared/logo/,
// the tray/window/menu bar icons (lib/trayicon.js) and packaging icons.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { logoRgba, templateAlpha, logoSvg, colourAt, angleOf, BG } = require('../lib/logo');
const {
  ringPixels, appIconPixels, createAppIcon, createTrayIcon,
  logoDir, logoPath, logoDataUrl,
} = require('../lib/trayicon');
const { buildIco, SIZES, SHARED_PNG_SIZES } = require('../../packaging/make-icon');

const px = (buf, size, x, y) => Array.from(buf.subarray((y * size + x) * 4, (y * size + x) * 4 + 4));
const brightness = ([r, g, b]) => r + g + b;

test('angles run clockwise from 12 o\'clock', () => {
  assert.equal(Math.round(angleOf(0, -1)), 0);
  assert.equal(Math.round(angleOf(1, 0)), 90);
  assert.equal(Math.round(angleOf(0, 1)), 180);
  assert.equal(Math.round(angleOf(-1, 0)), -90, '9 o\'clock, the start of the -90..270 range');
  assert.equal(Math.round(angleOf(-1, 0.01)), 269, 'just below 9 o\'clock');
});

test('corona conic gradient runs from 200deg: violet, pink, orange, amber, orange, pink, violet', () => {
  const [vr, vg, vb] = colourAt(200);
  assert.deepEqual([Math.round(vr), Math.round(vg), Math.round(vb)], [155, 87, 255], '200deg is violet');
  const [pr, pg, pb] = colourAt(140);
  assert.deepEqual([Math.round(pr), Math.round(pg), Math.round(pb)], [255, 98, 129], '140deg is pink');
  const [ar, ag, ab] = colourAt(20);
  assert.deepEqual([Math.round(ar), Math.round(ag), Math.round(ab)], [255, 178, 58], '20deg is bright amber');
  const [or, og, ob] = colourAt(80);
  assert.deepEqual([Math.round(or), Math.round(og), Math.round(ob)], [255, 159, 29], '80deg is orange');
});

test('app icon: dark rounded square, eclipse crescent thickest at bottom-right, eclipsed at top-left', () => {
  const s = 128;
  const img = logoRgba(s);
  assert.equal(img.length, s * s * 4);
  assert.equal(px(img, s, 0, 0)[3], 0, 'corner is transparent');
  assert.deepEqual(px(img, s, 64, 64), [...BG, 255], 'the middle is the dark disc');
  // Bottom-right (135deg): between disc edge (~88.9) and corona edge (~93.9)
  const crescent = px(img, s, 91, 91);
  // Top-left (315deg): covered by the disc
  const shadowed = px(img, s, 37, 37);
  assert.ok(brightness(crescent) > 400, `bottom-right crescent is bright (${crescent})`);
  assert.ok(brightness(shadowed) < 120, `top-left is shadowed (${shadowed})`);
});

test('small sizes (20px and under): crisp crescent with no blur', () => {
  for (const s of [16, 20]) {
    const img = logoRgba(s);
    let lit = 0;
    for (let i = 0; i < img.length; i += 4) if (brightness([img[i], img[i + 1], img[i + 2]]) > 280) lit++;
    assert.ok(lit >= s / 2, `${s}px: ${lit} bright pixels`);
    assert.deepEqual(px(img, s, Math.floor(s / 2), Math.floor(s / 2)), [...BG, 255], `${s}px: middle stays dark`);
  }
});

test('shared logo files exist in web/shared/logo/ with expected dimensions', () => {
  const dir = logoDir();
  assert.ok(fs.existsSync(path.join(dir, 'logo.svg')), 'logo.svg exists');
  assert.equal(
    fs.readFileSync(path.join(dir, 'mark.svg'), 'utf8').trim(), logoSvg({ background: false }),
    'mark.svg is the tile-less logo (regenerate with packaging/make-icon.js --all)',
  );
  assert.ok(fs.existsSync(path.join(dir, 'icon.ico')), 'icon.ico exists');
  assert.ok(fs.existsSync(path.join(dir, 'icon.icns')), 'icon.icns exists');
  for (const s of SHARED_PNG_SIZES) {
    const buf = fs.readFileSync(logoPath(`logo-${s}.png`));
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `logo-${s}.png is PNG`);
    assert.equal(buf.readUInt32BE(16), s, `logo-${s}.png width`);
    assert.equal(buf.readUInt32BE(20), s, `logo-${s}.png height`);
  }
});

test('tray and app icons load from the shared PNG files', () => {
  const fakeNative = () => {
    const reps = [];
    return {
      reps,
      nativeImage: {
        createEmpty: () => ({ addRepresentation: (r) => reps.push(r) }),
      },
    };
  };

  const tray = fakeNative();
  createTrayIcon(tray.nativeImage);
  assert.deepEqual(tray.reps.map((r) => [r.scaleFactor, r.buffer.readUInt32BE(16)]), [[1, 16], [1.25, 20], [2, 32]]);

  const app = fakeNative();
  createAppIcon(app.nativeImage);
  assert.deepEqual(app.reps.map((r) => [r.scaleFactor, r.buffer.readUInt32BE(16)]), [[1, 32], [2, 64], [4, 128]]);

  const url = logoDataUrl(64);
  assert.ok(url.startsWith('data:image/png;base64,'));
  assert.equal(
    url,
    `data:image/png;base64,${fs.readFileSync(logoPath('logo-64.png')).toString('base64')}`,
  );
});

test('legacy pixel helpers return premultiplied BGRA', () => {
  const t = ringPixels(32);
  assert.equal(t.length, 32 * 32 * 4);
  for (let i = 0; i < t.length; i += 4) {
    assert.ok(t[i] <= t[i + 3] && t[i + 1] <= t[i + 3] && t[i + 2] <= t[i + 3], 'premultiplied');
  }
  const w = appIconPixels(64);
  assert.equal(px(w, 64, 0, 0)[3], 0);
  assert.deepEqual(px(w, 64, 32, 32), [BG[2], BG[1], BG[0], 255]);
});

test('menu bar: alpha only, middle empty, bottom-right thicker than top-left', () => {
  const s = 36;
  const a = templateAlpha(s);
  assert.equal(a[18 * s + 18], 0, 'the middle is empty');
  let br = 0, tl = 0;
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      if (a[y * s + x] > 128) {
        if (x > 18 && y > 18) br++;
        if (x < 18 && y < 18) tl++;
      }
    }
  }
  assert.ok(br > tl, `bottom-right (${br}) > top-left (${tl})`);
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

test('SVG: Eclipse geometry, blurred glow, disc, background optional', () => {
  const svg = logoSvg();
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100">/);
  assert.match(svg, /<rect width="100" height="100" rx="22\.5" fill="#0b0b0f"/);
  assert.match(svg, /<feGaussianBlur stdDeviation="5\.5"\/>/);
  assert.match(svg, /<circle cx="47\.5" cy="47\.5" r="31" fill="#0b0b0f"\/>/);
  assert.ok((svg.match(/<path /g) || []).length >= 100);
  assert.doesNotMatch(logoSvg({ background: false }), /<rect/);
});

test('the packaged app, installer, uninstaller and Mac build all use the generated icons and shared logo', () => {
  const build = require('../package.json').build;
  assert.equal(build.win.icon, 'build/icon.ico');
  assert.equal(build.nsis.installerIcon, 'build/icon.ico');
  assert.equal(build.nsis.uninstallerIcon, 'build/icon.ico');
  assert.equal(build.mac.icon, 'build/icon.icns');
  assert.ok(build.extraResources.some((r) => r.from.endsWith('web/shared/logo') && r.to === 'web/shared/logo'));
});
