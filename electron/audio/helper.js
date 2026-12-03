'use strict';
// The system audio capture as an app of its own: what a macOS development copy
// started from a terminal runs (lib/audiohelper.js explains why), as
//   open -n -g -a Electron.app --args audio/helper.js --url=ws://127.0.0.1:<port>/audio-in --parent-pid=<pid>
// No windows besides the hidden capture window, no Dock icon. Quits when the
// app that started it is gone.

const { app } = require('electron');
const { helperArgs, alive } = require('../lib/audiohelper');
const audio = require('./index');

const PARENT_CHECK_MS = 1000;
const { url, parentPid } = helperArgs(process.argv.slice(1));
const log = (...a) => console.log('[afterglow] [audio helper]', ...a);

// The log pipe has no reader once the parent is gone: writing must not crash this process.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {});

if (!url || !parentPid) {
  log('needs --url=... and --parent-pid=...');
  app.exit(2);
} else {
  app.on('window-all-closed', () => {}); // the capture window comes and goes; keep running
  app.whenReady().then(() => {
    if (app.dock) app.dock.hide();
    log(`started (pid ${process.pid}), sending to ${url}`);
    audio.start({ url, log });
    const timer = setInterval(() => {
      if (!alive(parentPid)) {
        clearInterval(timer);
        log('the app that started this is gone; quitting');
        app.quit();
      }
    }, PARENT_CHECK_MS);
  });
  app.on('will-quit', () => audio.stop());
}
