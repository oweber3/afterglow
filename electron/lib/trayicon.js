'use strict';
// Tray, menu bar and window icons, loaded from the shared Eclipse logo files
// in web/shared/logo/ (plus the macOS menu bar template image from lib/logo.js).

const fs = require('node:fs');
const path = require('node:path');
const { logoRgba, toBgraPremultiplied, templateAlpha } = require('./logo');

const SIZE = 32;
const WINDOW_SIZE = 64;
const MENU_BAR_SIZE = 36;

// Resolves in both dev (<repo>/web/shared/logo) and packaged asar (<resources>/web/shared/logo).
function logoDir() {
  const local = path.join(__dirname, '..', '..', 'web', 'shared', 'logo');
  if (fs.existsSync(local)) return local;
  if (process.resourcesPath) return path.join(process.resourcesPath, 'web', 'shared', 'logo');
  return local;
}

function logoPath(file) {
  return path.join(logoDir(), file);
}

function logoDataUrl(size = 64) {
  const buf = fs.readFileSync(logoPath(`logo-${size}.png`));
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function fromPngSizes(nativeImage, entries) {
  if (typeof nativeImage.createEmpty === 'function') {
    const img = nativeImage.createEmpty();
    for (const [scaleFactor, size] of entries) {
      img.addRepresentation({ scaleFactor, buffer: fs.readFileSync(logoPath(`logo-${size}.png`)) });
    }
    return img;
  }
  const fallback = entries[entries.length - 1][1];
  return nativeImage.createFromPath(logoPath(`logo-${fallback}.png`));
}

// Windows tray: crisp small-size Eclipse mark at 1x/1.25x/2x DPI.
function createTrayIcon(nativeImage) {
  return fromPngSizes(nativeImage, [[1, 16], [1.25, 20], [2, 32]]);
}

// Window icon (title bar, taskbar, Alt+Tab): shared Eclipse PNGs.
function createAppIcon(nativeImage) {
  return fromPngSizes(nativeImage, [[1, 32], [2, 64], [4, 128]]);
}

// Legacy bitmap helpers (premultiplied BGRA), kept for callers/tests.
function ringPixels(size = SIZE) {
  return toBgraPremultiplied(logoRgba(size, { small: size <= 20 }));
}

function appIconPixels(size = WINDOW_SIZE) {
  return toBgraPremultiplied(logoRgba(size));
}

// macOS menu bar: the Eclipse crescent in plain black (a "template" image:
// macOS recolours it for light and dark menu bars), 18 pt high at 2x.
function ringTemplatePixels(size = MENU_BAR_SIZE) {
  const alpha = templateAlpha(size);
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < alpha.length; i++) buf[i * 4 + 3] = alpha[i]; // black, alpha only
  return buf;
}

function createMenuBarIcon(nativeImage) {
  const img = nativeImage.createFromBitmap(ringTemplatePixels(), { width: MENU_BAR_SIZE, height: MENU_BAR_SIZE, scaleFactor: 2 });
  img.setTemplateImage(true);
  return img;
}

module.exports = {
  createTrayIcon, createMenuBarIcon, createAppIcon,
  ringPixels, ringTemplatePixels, appIconPixels,
  logoDir, logoPath, logoDataUrl,
};
