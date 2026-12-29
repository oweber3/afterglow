'use strict';

const fs = require('node:fs');
const { app, BrowserWindow, powerMonitor } = require('electron');

function start(file) {
  const { url, addon, ready, size, zoomFactor, scaleFactor } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const address = new URL(url);
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' ||
      !/^\/views\/[a-z0-9_]{1,40}\/$/.test(address.pathname) || address.searchParams.get('wallpaper') !== '1') {
    throw new Error('Invalid lock screen wallpaper address.');
  }
  const { publish, displayIsAsleep } = require(addon);
  app.whenReady().then(async () => {
    app.dock?.hide();
    const window = new BrowserWindow({
      ...size, show: false, useContentSize: true, enableLargerThanScreen: true,
      webPreferences: { offscreen: { useSharedTexture: true }, backgroundThrottling: false, sandbox: true },
    });
    const view = window.webContents;
    view.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.on('will-navigate', (event) => event.preventDefault());
    view.on('will-redirect', (event) => event.preventDefault());
    view.session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    // The looks draw at up to 60 FPS. A higher capture limit lets Electron pick up
    // more of those frames while macOS is locked.
    view.setFrameRate(120);

    const held = [];
    let loaded = false;
    let notified = false;
    let locked = powerMonitor.getSystemIdleState(1) === 'locked';
    let suspended = false;
    let painting = true;
    function syncPainting() {
      const paint = !suspended && !displayIsAsleep() && (locked || !notified);
      if (paint === painting) return;
      painting = paint;
      view.backgroundThrottling = !paint;
      if (paint) view.startPainting();
      else view.stopPainting();
    }
    view.on('paint', (event) => {
      const texture = event.texture;
      if (!texture) return;
      const { widgetType, handle, pixelFormat } = texture.textureInfo;
      if (widgetType !== 'frame' || !handle.ioSurface || pixelFormat !== 'bgra') {
        texture.release();
        return;
      }
      held.push(texture);
      if (held.length > 4) held.shift().release();
      publish(handle.ioSurface);
      if (loaded && !notified) {
        notified = true;
        fs.writeFileSync(ready, '', { mode: 0o600 });
        syncPainting();
      }
    });
    app.on('before-quit', () => held.splice(0).forEach((texture) => texture.release()));
    powerMonitor.on('lock-screen', () => {
      locked = true;
      syncPainting();
    });
    powerMonitor.on('unlock-screen', () => {
      locked = false;
      syncPainting();
    });
    powerMonitor.on('suspend', () => { suspended = true; syncPainting(); });
    powerMonitor.on('resume', () => { suspended = false; syncPainting(); });
    // system suspend and display sleep are separate events on macOS.
    setInterval(syncPainting, 500).unref();
    await view.loadURL(url);
    view.setZoomFactor(zoomFactor ?? scaleFactor);
    loaded = true;
    view.invalidate();
  }).catch((failure) => {
    console.error(failure);
    app.exit(1);
  });
}

module.exports = { start };
