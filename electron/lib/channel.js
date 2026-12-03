'use strict';
// Which build this is: the normal app ("stable", from releases) or Afterglow Dev
// (built from the develop branch on every push, installed next to the normal app).
// The build stamps `afterglowChannel: "dev"` into the packaged package.json
// (packaging/dev-config.mjs); a development copy and release builds have none.
//
// The two must not share anything that would make them fight when both are
// installed: the settings folder (and so config.json), and the backend's port.
// Electron keeps the rest apart by itself (the app's data folder, the
// single-instance lock and the startup entry follow the product name).

const CHANNELS = {
  stable: { id: 'stable', name: 'Afterglow', appDir: 'Afterglow', defaultPort: 8765 },
  dev: { id: 'dev', name: 'Afterglow Dev', appDir: 'Afterglow Dev', defaultPort: 8766 },
};

// pkg: the app's package.json (as packaged).
function channelOf(pkg) {
  return pkg && pkg.afterglowChannel === 'dev' ? CHANNELS.dev : CHANNELS.stable;
}

module.exports = { channelOf, CHANNELS };
