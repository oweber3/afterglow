'use strict';

const { lookView, viewUrl } = require('./views');

// The lock screen shows the look picked for the main screen in Home (`view`), or, with none
// given, the main screen's look while it shows lyrics, else Bubbles.
function wallpaperLookURL(origin, displays, view) {
  const primary = displays.find((display) => display.primary);
  const look = lookView(view) || lookView(primary?.view) || 'bubbles';
  return viewUrl(origin, look, primary?.monitorId, 'wallpaper=1&fps=60&quality=full');
}

function wallpaperCaptureGeometry({ bounds, scaleFactor }, nativeSize) {
  // A scaled Retina desktop can have a backing store larger than its panel.
  // Preserve the logical viewport while bounding the captured pixels.
  const zoomFactor = nativeSize
    ? Math.min(scaleFactor, nativeSize.width / bounds.width, nativeSize.height / bounds.height)
    : scaleFactor;
  return {
    size: {
      width: Math.floor(bounds.width * zoomFactor / 2) * 2,
      height: Math.floor(bounds.height * zoomFactor / 2) * 2,
    },
    zoomFactor,
  };
}

function createWallpaperMode({ getURL, prepare, apply, restore, teardown, keepDisplayAwake, onChange = () => {} }) {
  let active = false;
  let activeURL = null;
  let busy = false;
  let error = '';
  let releaseDisplay;
  let pending = Promise.resolve();
  const state = () => ({ active, busy, error });

  function run(operation) {
    const job = pending.then(async () => {
      busy = true;
      error = '';
      onChange(state());
      try {
        await operation();
      } catch (failure) {
        error = failure.message;
      } finally {
        busy = false;
        onChange(state());
      }
    });
    pending = job;
    return job;
  }

  return {
    state,
    // Starts lock screen mode; while it is on, a different look (a new address) restarts it with
    // that look, and the same look changes nothing.
    start: () => run(async () => {
      const url = getURL();
      if (active && (!url || url === activeURL)) return;
      if (!url) throw new Error('Connect to Afterglow before starting lock screen mode.');
      if (active) {
        await restore();
        releaseDisplay?.();
        releaseDisplay = undefined;
        await teardown();
        active = false;
        activeURL = null;
      }
      try {
        await prepare(url);
        await apply();
        releaseDisplay = keepDisplayAwake?.();
        active = true;
        activeURL = url;
      } catch (failure) {
        try {
          await restore();
          await teardown();
        } catch (rollback) {
          active = true;
          throw new Error(`${failure.message} ${rollback.message} Try Stop again.`);
        }
        throw failure;
      }
    }),
    stop: ({ recover = false } = {}) => run(async () => {
      if (!active && !recover) return;
      try {
        await restore();
        releaseDisplay?.();
        releaseDisplay = undefined;
        await teardown();
      } catch (failure) {
        active = true;
        throw failure;
      }
      active = false;
      activeURL = null;
    }),
  };
}

module.exports = { createWallpaperMode, wallpaperLookURL, wallpaperCaptureGeometry };
