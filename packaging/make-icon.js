'use strict';
// Writes the app icon (electron/build/icon.ico) from the logo
// (electron/lib/logo.js: an arc of light on a near-black rounded square).
// Generated at build time, so no image file is kept in git. Sizes 16..256;
// 256 is PNG, the rest classic BMP entries (what every Windows tool, NSIS
// included, reads).
//
// Also writes icon.png (1024 px) next to it: the source electron-builder makes
// the macOS app icon from, for when there is a Mac build.
//
//   node packaging/make-icon.js [out.ico]

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { logoRgba } = require('../electron/lib/logo');

const SIZES = [16, 24, 32, 48, 64, 128, 256];

// Straight (not premultiplied) RGBA pixels, top row first.
function iconRgba(size) {
  return logoRgba(size);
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

if (require.main === module) {
  const out = path.resolve(process.argv[2] || path.join(__dirname, '..', 'electron', 'build', 'icon.ico'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, buildIco());
  const png = path.join(path.dirname(out), 'icon.png');
  fs.writeFileSync(png, encodePng(iconRgba(1024), 1024));
  console.log(`icons written: ${out}, ${png}`);
}

module.exports = { buildIco, iconRgba, encodePng, SIZES };
