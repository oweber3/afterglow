'use strict';
// Tray icon drawn in code (a glowing ring), so there is no image file to ship.

const SIZE = 32;

// Raw BGRA pixels of a soft magenta ring on transparent background.
function ringPixels(size = SIZE) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const radius = size * 0.34;
  const width = size * 0.12;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.abs(Math.hypot(x - c, y - c) - radius);
      const core = Math.max(0, Math.min(1, (width - d) / 1.2 + 0.5)); // anti-aliased ring
      const glow = Math.exp(-((d / (width * 1.6)) ** 2)) * 0.55;
      const a = Math.max(core, glow);
      const i = (y * size + x) * 4;
      // Premultiplied BGRA; R and B equal so channel order can't change the hue.
      buf[i] = Math.round(235 * a);
      buf[i + 1] = Math.round((90 + 120 * core) * a);
      buf[i + 2] = Math.round(235 * a);
      buf[i + 3] = Math.round(255 * a);
    }
  }
  return buf;
}

function createTrayIcon(nativeImage) {
  return nativeImage.createFromBitmap(ringPixels(SIZE), { width: SIZE, height: SIZE, scaleFactor: 2 });
}

// macOS menu bar: a plain black ring (a "template" image: macOS recolours it
// for light and dark menu bars), 18 pt high at 2x.
const MENU_BAR_SIZE = 36;

function ringTemplatePixels(size = MENU_BAR_SIZE) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const radius = size * 0.3;
  const width = size * 0.085;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.abs(Math.hypot(x - c, y - c) - radius);
      const a = Math.max(0, Math.min(1, (width - d) / 1.2 + 0.5));
      buf[(y * size + x) * 4 + 3] = Math.round(255 * a); // black, alpha only
    }
  }
  return buf;
}

function createMenuBarIcon(nativeImage) {
  const img = nativeImage.createFromBitmap(ringTemplatePixels(), { width: MENU_BAR_SIZE, height: MENU_BAR_SIZE, scaleFactor: 2 });
  img.setTemplateImage(true);
  return img;
}

module.exports = { createTrayIcon, createMenuBarIcon, ringPixels, ringTemplatePixels };
