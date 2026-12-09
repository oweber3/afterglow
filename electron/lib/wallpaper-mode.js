'use strict';

const { viewUrl } = require('./views');

function wallpaperLookURL(origin, displays) {
  const primary = displays.find((display) => display.primary);
  return viewUrl(origin, 'bubbles', primary?.monitorId, 'wallpaper=1&fps=60&quality=full');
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
    start: () => run(async () => {
      if (active) return;
      const url = getURL();
      if (!url) throw new Error('Connect to Afterglow before starting lock screen mode.');
      try {
        await prepare(url);
        await apply();
        releaseDisplay = keepDisplayAwake?.();
        active = true;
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
    }),
  };
}

module.exports = { createWallpaperMode, wallpaperLookURL, wallpaperCaptureGeometry };
