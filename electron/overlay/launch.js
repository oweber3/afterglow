'use strict';
// Dev launcher: the whole app (../main.js, which starts the overlay) with glow
// options and diagnostics for testing. From electron/:
//
//   $env:AFTERGLOW_MOCK="1"; $env:AFTERGLOW_PORT="8808"; npx electron overlay/launch.js --glow-style pulse
//
//   --glow-style orbit|pulse         default style (same as AFTERGLOW_GLOW_STYLE); the
//                                    settings message's glow_style wins when present
// Optional diagnostics (development only):
//   AFTERGLOW_QUIT_AFTER_MS=N        quit by itself (handled by main.js)
//   AFTERGLOW_GLOW_SWITCH=ms:style,… switch style live at these times (like a settings change)
//   AFTERGLOW_GLOW_METRICS=1         log CPU use of every Electron process every 2 s
//   AFTERGLOW_GLOW_CAPTURE=<dir>     save PNGs of each glow window (over dark grey) at
//                                    AFTERGLOW_GLOW_CAPTURE_AT ms after start (comma list)
//   AFTERGLOW_GLOW_OFF=1             don't start the overlay (CPU baseline)
//   AFTERGLOW_GLOW_CAPTURE_CORNER=px put the orbit comet's head px past the top-right corner
//                                    just before each capture
//   AFTERGLOW_GLOW_CAPTURE_FLARE=1  hold the beat flare at its peak for each capture
//   AFTERGLOW_GLOW_TRACE=1          keep per-frame values in the page; written to
//                                    <capture dir>/trace-<n>.json 400 ms before
//                                    AFTERGLOW_QUIT_AFTER_MS

const fs = require('node:fs');
const path = require('node:path');

const overlay = require('./index.js');
const { app } = require('electron');

const argv = process.argv.slice(1);
const styleArg = (() => {
  const i = argv.findIndex((a) => a === '--glow-style' || a.startsWith('--glow-style='));
  if (i < 0) return undefined;
  return argv[i].includes('=') ? argv[i].split('=')[1] : argv[i + 1];
})();

if (process.env.AFTERGLOW_GLOW_OFF === '1') {
  overlay.start = () => Promise.resolve(); // baseline for CPU comparisons: main.js's call does nothing
} else {
  overlay.start({ style: styleArg }); // first call wins; main.js's later call is a no-op
}
require('../main.js');

const log = (...a) => console.log('[glow-dev]', ...a);
const captureDir = process.env.AFTERGLOW_GLOW_CAPTURE;

app.whenReady().then(() => {
  const t0 = Date.now();

  if (process.env.AFTERGLOW_GLOW_METRICS === '1') {
    app.getAppMetrics(); // first call primes the CPU counters
    // percentCPUUsage is % of one core; Task Manager shows % of all cores.
    const cores = require('node:os').cpus().length;
    setInterval(() => {
      const glowPids = new Set(overlay._windows().filter((e) => !e.win.isDestroyed()).map((e) => e.win.webContents.getOSProcessId()));
      const m = app.getAppMetrics();
      const sum = (f) => m.filter(f).reduce((s, p) => s + p.cpu.percentCPUUsage, 0);
      const total = sum(() => true);
      const glow = sum((p) => glowPids.has(p.pid));
      const gpu = sum((p) => p.type === 'GPU');
      const main = sum((p) => p.type === 'Browser');
      log(`t=${((Date.now() - t0) / 1000).toFixed(0)}s cpu (% of one core) total ${total.toFixed(1)} | glow pages ${glow.toFixed(1)} | gpu ${gpu.toFixed(1)} | main ${main.toFixed(1)} | ${cores} cores -> total ${(total / cores).toFixed(2)}% of machine`);
    }, 2000).unref();
  }

  for (const item of (process.env.AFTERGLOW_GLOW_SWITCH || '').split(',').filter(Boolean)) {
    const [ms, style] = item.split(':');
    setTimeout(() => {
      for (const entry of overlay._windows()) {
        if (entry.win.isDestroyed()) continue;
        entry.win.webContents.executeJavaScript(`window.__glow.setStyle(${JSON.stringify(style)}); 0`).catch(() => {});
      }
      log(`switched style to ${style}`);
    }, Number(ms));
  }

  if (captureDir) {
    fs.mkdirSync(captureDir, { recursive: true });
    const at = (process.env.AFTERGLOW_GLOW_CAPTURE_AT || '3000').split(',').map(Number).filter((n) => n > 0);
    for (const ms of at) setTimeout(() => capture(ms).catch((e) => log('capture failed', e.message)), ms);
  }

  if (process.env.AFTERGLOW_GLOW_TRACE === '1' && captureDir) {
    const quitAfter = Number(process.env.AFTERGLOW_QUIT_AFTER_MS) || 10000;
    setTimeout(() => saveTraces(), Math.max(500, quitAfter - 400));
  }
});

async function capture(ms) {
  for (const [i, entry] of overlay._windows().entries()) {
    if (entry.win.isDestroyed()) continue;
    if (process.env.AFTERGLOW_GLOW_CAPTURE_FLARE === '1') {
      // Hold a fake beat so the flare sits at its peak (1) while capturing.
      await entry.win.webContents.executeJavaScript('window.__glow.model.lastBeatMs = performance.now() + 1e6; 0');
      await new Promise((r) => setTimeout(r, 400));
    }
    const corner = Number(process.env.AFTERGLOW_GLOW_CAPTURE_CORNER);
    if (Number.isFinite(corner) && process.env.AFTERGLOW_GLOW_CAPTURE_CORNER !== undefined) {
      // Put the first comet's head this many px past the top-right corner.
      await entry.win.webContents.executeJavaScript(
        `(() => { const w = innerWidth, h = innerHeight; window.__glow.model.phase = (w + ${corner}) / (2 * (w + h)); return 0; })()`);
      await new Promise((r) => setTimeout(r, 50)); // let a frame with the new position reach the screen
    }
    const img = await entry.win.webContents.capturePage();
    if (process.env.AFTERGLOW_GLOW_CAPTURE_FLARE === '1') {
      await entry.win.webContents.executeJavaScript('window.__glow.model.lastBeatMs = -Infinity; 0');
    }
    const out = path.join(captureDir, `glow-${i}-${ms}ms.png`);
    fs.writeFileSync(out, overDarkGrey(img).toPNG());
    const state = await entry.win.webContents.executeJavaScript('JSON.stringify(window.__glow && window.__glow.lastOut)');
    log(`captured ${out} ${entry.name} bounds=${JSON.stringify(entry.win.getBounds())} state=${state}`);
  }
}

// The page is transparent: composite it over #202020 so the PNG shows what a
// dark desktop would.
function overDarkGrey(img) {
  const { nativeImage } = require('electron');
  const { width, height } = img.getSize();
  const buf = Buffer.from(img.toBitmap()); // BGRA, premultiplied
  for (let p = 0; p < buf.length; p += 4) {
    const a = buf[p + 3] / 255;
    for (let c = 0; c < 3; c++) buf[p + c] = Math.min(255, Math.round(buf[p + c] + 0x20 * (1 - a)));
    buf[p + 3] = 255;
  }
  return nativeImage.createFromBitmap(buf, { width, height });
}

async function saveTraces() {
  for (const [i, entry] of overlay._windows().entries()) {
    if (entry.win.isDestroyed()) continue;
    try {
      const json = await entry.win.webContents.executeJavaScript('JSON.stringify(window.__glow && window.__glow.trace)');
      fs.writeFileSync(path.join(captureDir, `trace-${i}.json`), json || 'null');
    } catch (e) {
      log('trace failed', e.message);
    }
  }
}
