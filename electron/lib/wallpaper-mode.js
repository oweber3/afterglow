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
  // A Stop that has not finished (it failed part way): no look change may turn the mode back on.
  let stopping = false;
  let busy = false;
  let error = '';
  let releaseDisplay;
  let pending = Promise.resolve();
  const state = () => ({ active, busy, error });

  // An operation that returns NOTHING_DONE leaves the last error showing (say, a Stop to retry).
  const NOTHING_DONE = Symbol('nothing done');
  function run(operation) {
    const job = pending.then(async () => {
      const before = error;
      busy = true;
      error = '';
      onChange(state());
      try {
        if (await operation() === NOTHING_DONE) error = before;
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
    start: () => run(async () => {
      if (active) return;
      const url = getURL();
      if (!url) throw new Error('Connect to Afterglow before starting lock screen mode.');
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
      stopping = true;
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
      stopping = false;
    }),
    // A new look while lock screen mode is on: restart it with that look. Nothing when it is off
    // (a Stop queued first wins), when the look is the same, or while there is no address yet
    // (main calls this again once the feed is back).
    update: () => run(async () => {
      if (!active || stopping) return NOTHING_DONE;
      const url = getURL();
      if (!url || url === activeURL) return NOTHING_DONE;
      // Forget the old look first: if the switch fails half way, the next update tries again.
      activeURL = null;
      await restore();
      releaseDisplay?.();
      releaseDisplay = undefined;
      await teardown();
      active = false;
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
  };
}

module.exports = { createWallpaperMode, wallpaperLookURL, wallpaperCaptureGeometry };
