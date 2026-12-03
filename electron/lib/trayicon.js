'use strict';
// Tray, menu bar and window icons, drawn in code from the logo (lib/logo.js),
// so there is no image file to ship.

const { logoRgba, toBgraPremultiplied, templateAlpha } = require('./logo');

const SIZE = 32;

// Windows tray: the logo's arc on a transparent background, premultiplied BGRA.
function ringPixels(size = SIZE) {
  return toBgraPremultiplied(logoRgba(size, { tray: true }));
}

function createTrayIcon(nativeImage) {
  return nativeImage.createFromBitmap(ringPixels(SIZE), { width: SIZE, height: SIZE, scaleFactor: 2 });
}

// Window icon (title bar, taskbar, Alt+Tab): the full app icon, the arc on its
// dark rounded square.
const WINDOW_SIZE = 64;

function appIconPixels(size = WINDOW_SIZE) {
  return toBgraPremultiplied(logoRgba(size));
}

function createAppIcon(nativeImage) {
  return nativeImage.createFromBitmap(appIconPixels(WINDOW_SIZE), { width: WINDOW_SIZE, height: WINDOW_SIZE, scaleFactor: 2 });
}

// macOS menu bar: the arc in plain black (a "template" image: macOS recolours
// it for light and dark menu bars), 18 pt high at 2x.
const MENU_BAR_SIZE = 36;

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

module.exports = { createTrayIcon, createMenuBarIcon, createAppIcon, ringPixels, ringTemplatePixels, appIconPixels };
