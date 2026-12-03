'use strict';
// Writes the app icon (electron/build/icon.ico) from the tray icon's design
// (electron/lib/trayicon.js: a glowing magenta ring), on a dark rounded square
// so it reads on light and dark backgrounds. Generated at build time, so no
// image file is kept in git. Sizes 16..256; 256 is PNG, the rest classic BMP
// entries (what every Windows tool, NSIS included, reads).
//
// --icns writes the Mac app icon (electron/build/icon.icns) instead: the same
// design on Apple's icon grid (the rounded square inset to 824 of 1024 px),
// PNG entries 16..1024 (packaging/build.sh).
//
//   node packaging/make-icon.js [out.ico]
//   node packaging/make-icon.js --icns [out.icns]

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { ringPixels } = require('../electron/lib/trayicon');

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const BG = [15, 12, 20]; // RGB, the app's dark background

// Coverage of a rounded square (anti-aliased), 0..1.
function squareCoverage(x, y, size) {
  const r = size * 0.22;
  const cx = Math.min(Math.max(x + 0.5, r), size - r);
  const cy = Math.min(Math.max(y + 0.5, r), size - r);
  const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
  return Math.max(0, Math.min(1, r - d + 0.5));
}

// The tray ring (same colours: a pale pink core in a magenta glow), drawn
// thinner for large sizes; the tray's own pixels (ringPixels) are used as they
// are at the sizes the tray uses. Premultiplied, 0..1: [r, g, b, a].
function ringAt(x, y, size) {
  const c = (size - 1) / 2;
  const radius = size * 0.3;
  const half = Math.max(0.7, size * 0.045);
  const d = Math.abs(Math.hypot(x - c, y - c) - radius);
  const core = Math.max(0, Math.min(1, half - d + 0.5));
  const glow = Math.exp(-((d / (half * 3.2)) ** 2)) * 0.75 * (1 - core);
  return [
    (core * 245 + glow * 225) / 255,
    (core * 175 + glow * 60) / 255,
    (core * 245 + glow * 225) / 255,
    core + glow,
  ];
}

// Straight (not premultiplied) RGBA pixels, top row first. useTray: false
// always draws the ring (the Mac icon's inner sizes are not tray sizes).
function iconRgba(size, { useTray = true } = {}) {
  const tray = useTray && size <= 32 ? ringPixels(size) : null; // premultiplied BGRA
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const bgA = squareCoverage(x, y, size);
      const [rr, rg, rb, sa] = tray
        ? [tray[i + 2] / 255, tray[i + 1] / 255, tray[i] / 255, tray[i + 3] / 255]
        : ringAt(x, y, size);
      // src over dst, premultiplied
      const pr = rr + (BG[0] / 255) * bgA * (1 - sa);
      const pg = rg + (BG[1] / 255) * bgA * (1 - sa);
      const pb = rb + (BG[2] / 255) * bgA * (1 - sa);
      const a = sa + bgA * (1 - sa);
      const un = (v) => (a > 0 ? Math.round(Math.min(1, v / a) * 255) : 0);
      out[i] = un(pr);
      out[i + 1] = un(pg);
      out[i + 2] = un(pb);
      out[i + 3] = Math.round(a * 255);
    }
  }
  return out;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// A 32-bit BMP icon entry: header, BGRA rows bottom-up, empty AND mask.
function encodeBmp(rgba, size) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // XOR + AND masks
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4;
      const d = ((size - 1 - y) * size + x) * 4;
      pixels[d] = rgba[s + 2];
      pixels[d + 1] = rgba[s + 1];
      pixels[d + 2] = rgba[s];
      pixels[d + 3] = rgba[s + 3];
    }
  }
  const maskRow = Math.ceil(size / 32) * 4;
  return Buffer.concat([header, pixels, Buffer.alloc(maskRow * size)]);
}

function buildIco(sizes = SIZES) {
  const images = sizes.map((s) => {
    const rgba = iconRgba(s);
    return { size: s, data: s >= 256 ? encodePng(rgba, s) : encodeBmp(rgba, s) };
  });
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // icon
  head.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(img.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.data.length;
    entries.push(e);
  }
  return Buffer.concat([head, ...entries, ...images.map((i) => i.data)]);
}

// Mac: the icon drawn on Apple's grid, size x size RGBA: the rounded square
// takes the middle 824/1024, transparent around it (as macOS app icons are).
const MAC_INSET = 824 / 1024;
function macIconRgba(size) {
  const inner = Math.round(size * MAC_INSET);
  const off = Math.floor((size - inner) / 2);
  const src = iconRgba(inner, { useTray: false });
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < inner; y++) src.copy(out, ((y + off) * size + off) * 4, y * inner * 4, (y + 1) * inner * 4);
  return out;
}

// ICNS entries: [type, pixel size], every one a PNG.
const ICNS_TYPES = [
  ['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512],
  ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512],
];

function buildIcns(types = ICNS_TYPES) {
  const pngs = new Map();
  const entries = types.map(([type, size]) => {
    if (!pngs.has(size)) pngs.set(size, encodePng(macIconRgba(size), size));
    const data = pngs.get(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const body = Buffer.concat(entries);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

if (require.main === module) {
  const icns = process.argv[2] === '--icns';
  const arg = icns ? process.argv[3] : process.argv[2];
  const out = path.resolve(arg || path.join(__dirname, '..', 'electron', 'build', icns ? 'icon.icns' : 'icon.ico'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, icns ? buildIcns() : buildIco());
  console.log(`icon written: ${out}`);
}

module.exports = { buildIco, buildIcns, iconRgba, macIconRgba, encodePng, SIZES, ICNS_TYPES };
