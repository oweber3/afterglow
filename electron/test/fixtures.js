'use strict';
// Shared test data: the mock feed's fake 3-monitor desk and matching displays.

const MONITORS = [
  { id: 'ACR1202-2e552a', name: 'XV275U F5', primary: true, x: 0, y: 0, width: 2560, height: 1440,
    rotation: 0, orientation: 'landscape', scale: 1.0, view: 'kinetic', enabled: true, active: true },
  { id: 'GSM5CE4-863495', name: 'LG ULTRAGEAR', primary: false, x: -2560, y: 0, width: 2560, height: 1440,
    rotation: 0, orientation: 'landscape', scale: 1.0, view: 'album_art', enabled: true, active: true },
  { id: 'AUS2489-401af5', name: 'VG249Q3A', primary: false, x: 2560, y: 92, width: 1080, height: 1920,
    rotation: 270, orientation: 'portrait', scale: 1.0, view: 'bubbles', enabled: true, active: true },
];

function monitorsMsg(overrides = {}) {
  return { v: 1, type: 'monitors', all_enabled: true, monitors: MONITORS.map((m) => ({ ...m })), ...overrides };
}

// Electron-style displays (scale 1, so DIP == physical).
function displays() {
  return [
    { id: 1, primary: true, scaleFactor: 1, bounds: { x: 0, y: 0, width: 2560, height: 1440 } },
    { id: 2, primary: false, scaleFactor: 1, bounds: { x: -2560, y: 0, width: 2560, height: 1440 } },
    { id: 3, primary: false, scaleFactor: 1, bounds: { x: 2560, y: 92, width: 1080, height: 1920 } },
  ].map((d) => ({ ...d, physical: { ...d.bounds } }));
}

module.exports = { MONITORS, monitorsMsg, displays };
