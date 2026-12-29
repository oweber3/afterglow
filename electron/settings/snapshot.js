'use strict';

// Electron's BrowserWindow is asked for when a capture window is first made, not when this file
// loads: everything else here (the size checks, the cache) runs without the package, so the tests
// need no Electron for it. `new PreviewSnapshot({ BrowserWindow })` uses one of the caller's.
function browserWindow() {
  return require('electron').BrowserWindow;
}

const CAPTURE_DEADLINE_MS = 10_000;

// Render a still at the same viewport size as its old iframe. Keeping the capture
// window offscreen also works when a card is partly clipped by the scroll rail.
class PreviewSnapshot {
  win = null;
  cancelCapture = null;
  idleTimer = null;
  images = new Map();

  constructor({ BrowserWindow = null } = {}) {
    this.BrowserWindow = BrowserWindow;
  }

  async capture(url, { width, height, settings, clear }) {
    if (!url || !Number.isInteger(width) || !Number.isInteger(height)
      || width < 1 || height < 1 || width > 4096 || height > 4096 || width * height > 2_000_000) return null;

    const key = JSON.stringify([url, width, height, settings]);
    if (this.images.has(key)) return this.images.get(key);
    if (this.cancelCapture) return null;
    let cancel;
    const cancelled = new Promise((resolve) => { cancel = () => resolve(null); });
    const untilCancelled = (work) => Promise.race([work, cancelled]);
    this.cancelCapture = cancel;
    clearTimeout(this.idleTimer);
    // One deadline for the whole capture: a renderer that never paints must not block the next one.
    const deadline = setTimeout(() => this.stop(), CAPTURE_DEADLINE_MS);
    let win = this.win;
    try {
      if (!win) {
        const WindowClass = this.BrowserWindow || browserWindow();
        win = new WindowClass({
          width, height, useContentSize: true, show: false, frame: false, transparent: true, focusable: false,
          webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, spellcheck: false },
        });
        this.win = win;
        win.webContents.setFrameRate(15);
        win.webContents.on('render-process-gone', () => { if (this.win === win) this.stop(); });
        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        win.webContents.on('will-navigate', (event) => event.preventDefault());
        await untilCancelled(win.loadURL('about:blank'));
      } else {
        win.setContentSize(width, height);
      }

      if (win.isDestroyed()) return null;
      const { origin, hostname } = new URL(url);
      // Chromium's CSP host syntax can't express an IPv6 literal. The frame URL
      // itself is always restricted to the configured loopback origin.
      const policy = `default-src 'none'; style-src 'unsafe-inline'; frame-src ${hostname === '[::1]' ? 'http:' : origin}`;
      const ready = await untilCancelled(win.webContents.executeJavaScript(`new Promise((resolve) => {
        if (!document.querySelector('meta[http-equiv]')) {
          const csp = document.createElement('meta');
          csp.httpEquiv = 'Content-Security-Policy';
          csp.content = ${JSON.stringify(policy)};
          document.head.append(csp);
        }
        document.documentElement.style.colorScheme = 'normal';
        const frame = document.createElement('iframe');
        frame.style.cssText = 'position:fixed;inset:0;border:0;width:100%;height:100%;';
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
        const finish = (value) => {
          clearTimeout(timeout);
          window.removeEventListener('message', onMessage);
          resolve(value);
        };
        const onMessage = (event) => {
          if (event.source !== frame.contentWindow || event.origin !== ${JSON.stringify(origin)}
            || event.data?.type !== 'afterglow-demo-ready') return;
          window.removeEventListener('message', onMessage);
          frame.contentWindow.postMessage(${JSON.stringify({ type: 'afterglow-demo', settings })}, ${JSON.stringify(origin)});
          finish(true);
        };
        const timeout = setTimeout(() => finish(false), 2500);
        window.addEventListener('message', onMessage);
        frame.src = ${JSON.stringify(url)};
        document.body.replaceChildren(frame);
      })`));
      if (!ready || win.isDestroyed()) return null;

      const frame = win.webContents.mainFrame.frames[0];
      if (!frame) return null;
      const painted = await untilCancelled(frame.executeJavaScript(`Promise.race([
        (async () => {
          // Bubbles builds its first lyric stack after the place data is ready.
          if (location.pathname === '/views/bubbles/') await (await import('/shared/places.js')).ready;
          // A still's frame loop runs at 4 fps. Let it apply the look before waiting for its assets.
          await new Promise((resolve) => setTimeout(resolve, 350));
          await document.fonts.ready;
          await Promise.all(Array.from(document.images, (img) => img.currentSrc ? img.decode().catch(() => {}) : null));
          return true;
        })(),
        new Promise((resolve) => setTimeout(() => resolve(false), 2500)),
      ])`));
      if (!painted || win.isDestroyed()) return null;
      const image = await untilCancelled(win.webContents.capturePage());
      if (!image || image.isEmpty() || win.isDestroyed()) return null;
      // Keep transparency for the hero and downsample HiDPI captures for the small pictures.
      const scaled = image.resize({ width: Math.min(width, 960) });
      const src = clear ? scaled.toDataURL() : `data:image/jpeg;base64,${scaled.toJPEG(88).toString('base64')}`;
      this.images.set(key, src);
      if (this.images.size > 32) this.images.delete(this.images.keys().next().value);
      return src;
    } finally {
      clearTimeout(deadline);
      if (this.cancelCapture === cancel) this.cancelCapture = null;
      if (this.win === win && win && !win.isDestroyed()) {
        // Release the demo document as soon as it has become an image.
        win.webContents.executeJavaScript('document.body.replaceChildren()').catch(() => {});
        this.idleTimer = setTimeout(() => this.stop(), 600);
      }
    }
  }

  stop() {
    clearTimeout(this.idleTimer);
    this.cancelCapture?.();
    this.cancelCapture = null;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { PreviewSnapshot };
