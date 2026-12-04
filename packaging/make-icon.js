'use strict';
// Generates Afterglow's Eclipse logo assets from electron/lib/logo.js:
//
//   node packaging/make-icon.js [out.ico]      Windows icon (electron/build/icon.ico + icon.png)
//   node packaging/make-icon.js --icns [out]   Mac icon (electron/build/icon.icns)
//   node packaging/make-icon.js --all          Shared set in web/shared/logo/ (SVG, tile-less mark.svg, PNGs at
//                                              16/20/32/64/128/256/512, .ico, .icns), site/img/,
//                                              and electron/build/
//
// ICO contains sizes 16..256 (256 as PNG, smaller as 32-bit BMP for Windows/NSIS).
// ICNS uses Apple's 824/1024 inset grid with PNG entries 16..1024.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { logoRgba, logoSvg } = require('../electron/lib/logo');

const ROOT = path.resolve(__dirname, '..');
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const SHARED_PNG_SIZES = [16, 20, 32, 64, 128, 256, 512];

// Straight (not premultiplied) RGBA pixels, top row first: the logo.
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

// Mac: the icon drawn on Apple's grid, size x size RGBA: the rounded square
// takes the middle 824/1024, transparent around it (as macOS app icons are).
const MAC_INSET = 824 / 1024;
function macIconRgba(size) {
  const inner = Math.round(size * MAC_INSET);
  const off = Math.floor((size - inner) / 2);
  const src = iconRgba(inner);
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

function writeAll() {
  const sharedDir = path.join(ROOT, 'web', 'shared', 'logo');
  const siteImgDir = path.join(ROOT, 'site', 'img');
  const buildDir = path.join(ROOT, 'electron', 'build');
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.mkdirSync(siteImgDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });

  const svg = logoSvg();
  fs.writeFileSync(path.join(sharedDir, 'logo.svg'), svg);
  fs.writeFileSync(path.join(siteImgDir, 'logo.svg'), svg);
  // The mark alone (glow, corona, disc) with no tile, for dark pages such as the app's welcome screen.
  fs.writeFileSync(path.join(sharedDir, 'mark.svg'), logoSvg({ background: false }));

  for (const s of SHARED_PNG_SIZES) {
    fs.writeFileSync(path.join(sharedDir, `logo-${s}.png`), encodePng(iconRgba(s), s));
  }
  fs.copyFileSync(path.join(sharedDir, 'logo-16.png'), path.join(siteImgDir, 'favicon-16.png'));
  fs.copyFileSync(path.join(sharedDir, 'logo-32.png'), path.join(siteImgDir, 'favicon-32.png'));
  fs.writeFileSync(path.join(siteImgDir, 'icon-180.png'), encodePng(iconRgba(180), 180));

  const ico = buildIco();
  const icns = buildIcns();
  fs.writeFileSync(path.join(sharedDir, 'icon.ico'), ico);
  fs.writeFileSync(path.join(sharedDir, 'icon.icns'), icns);
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
  fs.writeFileSync(path.join(buildDir, 'icon.icns'), icns);
  fs.writeFileSync(path.join(buildDir, 'icon.png'), encodePng(iconRgba(1024), 1024));

  console.log(`shared logo set written: ${sharedDir}`);
}

if (require.main === module) {
  const mode = process.argv[2];
  if (mode === '--all') {
    writeAll();
  } else {
    const icns = mode === '--icns';
    const arg = icns ? process.argv[3] : mode;
    const out = path.resolve(arg || path.join(ROOT, 'electron', 'build', icns ? 'icon.icns' : 'icon.ico'));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    if (icns) {
      fs.writeFileSync(out, buildIcns());
      console.log(`icon written: ${out}`);
    } else {
      fs.writeFileSync(out, buildIco());
      const png = path.join(path.dirname(out), 'icon.png');
      fs.writeFileSync(png, encodePng(iconRgba(1024), 1024));
      console.log(`icons written: ${out}, ${png}`);
    }
  }
}

module.exports = { buildIco, buildIcns, iconRgba, macIconRgba, encodePng, writeAll, SIZES, SHARED_PNG_SIZES, ICNS_TYPES };
