'use strict';
// Match backend `monitors` entries (physical pixels on the Windows desktop) to
// Electron displays (DIP bounds + scaleFactor). Pure functions, no Electron.

const TOLERANCE_PX = 2; // rounding between DIP and physical pixels

// Physical-pixel rect of an Electron display.
// `toScreenRect` is Electron's screen.dipToScreenRect bound to null (Windows
// only). It knows how Windows lays out mixed-DPI desktops; without it we fall
// back to DIP bounds x scaleFactor, which is exact when every display has the
// same scale.
function physicalRect(display, toScreenRect) {
  if (typeof toScreenRect === 'function') {
    try {
      const r = toScreenRect(display.bounds);
      if (r && Number.isFinite(r.width) && r.width > 0) {
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      }
    } catch {
      // fall through to the scale-factor estimate
    }
  }
  const s = display.scaleFactor || 1;
  const b = display.bounds;
  return {
    x: Math.round(b.x * s),
    y: Math.round(b.y * s),
    width: Math.round(b.width * s),
    height: Math.round(b.height * s),
  };
}

function near(a, b, tol) {
  return Math.abs(a - b) <= tol;
}

function sameSize(m, r, tol) {
  return near(m.width, r.width, tol) && near(m.height, r.height, tol);
}

function samePlace(m, r, tol) {
  return near(m.x, r.x, tol) && near(m.y, r.y, tol) && sameSize(m, r, tol);
}

// monitors: [{id, x, y, width, height, ...}] from the backend.
// displays: [{id, physical: {x, y, width, height}, ...}].
// Returns Map(monitor id -> display). Each display is used at most once.
// Pass 1: same position and size. Pass 2 (layout data slightly out of step,
// e.g. right after a display change): same size, nearest position.
function matchMonitors(monitors, displays, tol = TOLERANCE_PX) {
  const out = new Map();
  const used = new Set();
  const pending = [];
  for (const m of monitors) {
    const d = displays.find((d) => !used.has(d) && samePlace(m, d.physical, tol));
    if (d) {
      out.set(m.id, d);
      used.add(d);
    } else {
      pending.push(m);
    }
  }
  for (const m of pending) {
    let best = null;
    let bestDist = Infinity;
    for (const d of displays) {
      if (used.has(d) || !sameSize(m, d.physical, tol)) continue;
      const dist = Math.hypot(d.physical.x - m.x, d.physical.y - m.y);
      if (dist < bestDist) {
        best = d;
        bestDist = dist;
      }
    }
    if (best) {
      out.set(m.id, best);
      used.add(best);
    }
  }
  return out;
}

module.exports = { physicalRect, matchMonitors, TOLERANCE_PX };
