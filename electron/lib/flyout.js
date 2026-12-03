'use strict';
// Tray flyout: pure helpers (no Electron), tested by test/flyout.test.js.

// Where the flyout goes: by the tray icon, on the taskbar's side of the screen, inside
// the work area (the screen minus the taskbar), `margin` px from its edges.
//   tray: the icon's bounds ({x, y, width, height}; may be all zeros if Windows
//         doesn't say); workArea, bounds: the display's (DIP); size: {width, height}.
// Returns {x, y, width, height}.
function flyoutBounds({ tray, workArea, bounds, size, margin = 12 }) {
  const wa = workArea;
  const width = Math.min(size.width, wa.width - 2 * margin);
  const height = Math.min(size.height, wa.height - 2 * margin);
  const known = tray && tray.width > 0 && tray.height > 0;
  const cx = known ? tray.x + tray.width / 2 : wa.x + wa.width;
  const cy = known ? tray.y + tray.height / 2 : wa.y + wa.height;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const minX = wa.x + margin, maxX = wa.x + wa.width - width - margin;
  const minY = wa.y + margin, maxY = wa.y + wa.height - height - margin;
  // Which edge the taskbar is on: the side where the work area stops short of the screen.
  const b = bounds || wa;
  const side = known
    ? (cy >= wa.y + wa.height ? 'bottom' : cy <= wa.y ? 'top' : cx <= wa.x ? 'left' : cx >= wa.x + wa.width ? 'right' : null)
    : null;
  const edge = side || (wa.y > b.y ? 'top' : wa.x > b.x ? 'left' : wa.x + wa.width < b.x + b.width ? 'right' : 'bottom');
  let x, y;
  if (edge === 'top' || edge === 'bottom') {
    x = clamp(Math.round(cx - width / 2), minX, maxX);
    y = edge === 'top' ? minY : maxY;
  } else {
    y = clamp(Math.round(cy - height / 2), minY, maxY);
    x = edge === 'left' ? minX : maxX;
  }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

// A click on the tray icon while the flyout is open first takes the focus away from
// it (which hides it), then arrives as a click. Without this, that click would open it
// straight back. True when a click at `now` should open the flyout.
const REOPEN_GUARD_MS = 350;
function clickOpens({ visible, hiddenAt = 0, now = Date.now() }) {
  if (visible) return false;
  return now - hiddenAt > REOPEN_GUARD_MS;
}

// The page asks for its height; keep it sane.
function clampHeight(h, { min = 220, max = 760 } = {}) {
  const n = Number(h);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.min(max, Math.max(min, n)));
}

module.exports = { flyoutBounds, clickOpens, clampHeight, REOPEN_GUARD_MS };
