'use strict';

const { spawn: spawnChild } = require('node:child_process');
const { viewUrl } = require('./views');

function primaryLookURL(baseURL, displays) {
  const primary = displays.find((display) => display.primary);
  if (!primary) return null;
  // Eclipse uses its standalone lyrics layout in this single window.
  return viewUrl(baseURL, primary.view, primary.monitorId);
}

function watchLockScreen({
  powerMonitor, executable, getURL, enabled = false, platform = process.platform,
  spawn = spawnChild, log = () => {},
}) {
  let locked = false;
  let suspended = false;
  let child = null;
  let runningURL = null;
  const listeners = {
    'lock-screen': () => { locked = true; refresh(); },
    'unlock-screen': () => { locked = false; refresh(); },
    suspend: () => { suspended = true; refresh(); },
    resume: () => { suspended = false; refresh(); },
  };
  const supported = platform === 'darwin' && Boolean(executable);

  function stopChild() {
    if (!child) return;
    const previous = child;
    child = null;
    runningURL = null;
    previous.kill();
    log('lock screen: helper stopped');
  }

  function refresh() {
    const url = supported && enabled && locked && !suspended ? getURL() : null;
    if (child && url === runningURL) return;
    stopChild();
    if (!url) return;
    try {
      const process = spawn(executable, [url, '--watch-parent'], { stdio: ['ignore', 'inherit', 'inherit'] });
      child = process;
      runningURL = url;
      log('lock screen: helper started');
      const clear = () => {
        if (child === process) {
          child = null;
          runningURL = null;
        }
      };
      process.once('exit', clear);
      process.on('error', (error) => { clear(); log(`lock screen: ${error.message}`); });
    } catch (error) {
      log(`lock screen: ${error.message}`);
    }
  }

  if (supported) {
    for (const [event, listener] of Object.entries(listeners)) powerMonitor.on(event, listener);
  }
  return {
    refresh,
    setEnabled(value) { enabled = value === true; refresh(); },
    stop() {
      locked = false;
      for (const [event, listener] of Object.entries(listeners)) powerMonitor.removeListener(event, listener);
      stopChild();
    },
  };
}

module.exports = { primaryLookURL, watchLockScreen };
