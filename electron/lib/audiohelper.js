'use strict';
// macOS: where the system audio capture runs (see audio/index.js).
//
// macOS asks for, and remembers, each privacy permission per "responsible"
// app, the app a process belongs to. Afterglow needs two:
// - Automation (to control Music): the backend's AppleScript. Needs
//   NSAppleEventsUsageDescription in the responsible app's Info.plist.
// - System Audio Recording: the loopback capture. Needs
//   NSAudioCaptureUsageDescription.
//
// Installed app: Afterglow.app is responsible for everything it starts and
// its Info.plist must carry both keys, so the capture runs in-process.
//
// Development copy started from a terminal (`npm start`): the terminal is
// responsible. Terminal has the Apple-events key (Music control works, as
// before) but not the audio one, so macOS can't even ask and the loopback
// track arrives already ended. The development Electron.app has the opposite
// (audio key, no Apple-events key): started as an app of its own it can be
// allowed to record audio, but never to control Music. So a development copy
// runs only the capture as a separate small app, `open -a Electron.app
// audio/helper.js` (Launch Services makes it responsible for itself; macOS
// asks once whether "Electron" may record system audio). The helper sends to
// the backend's /audio-in itself, logs through a named pipe into this
// process's log, and quits when this process is gone.
//
// Started by Finder / `open` (parent pid 1) a development copy is its own
// responsible app already and captures in-process. AFTERGLOW_AUDIO_CAPTURE=
// "in-process" | "helper" | "off" overrides the choice.

const path = require('node:path');

const MODES = ['in-process', 'helper', 'off'];
const HELPER_SCRIPT = path.join(__dirname, '..', 'audio', 'helper.js');

function captureMode({ platform, packaged, ppid, env = {} }) {
  if (platform !== 'darwin') return 'off'; // Windows: the backend captures itself
  if (MODES.includes(env.AFTERGLOW_AUDIO_CAPTURE)) return env.AFTERGLOW_AUDIO_CAPTURE;
  if (packaged || ppid === 1) return 'in-process';
  return 'helper';
}

// .../Electron.app/Contents/MacOS/Electron -> .../Electron.app (null if not in a bundle)
function bundlePath(execPath) {
  const i = execPath.lastIndexOf('.app/Contents/MacOS/');
  return i < 0 ? null : execPath.slice(0, i + 4);
}

function openArgs({ bundle, script = HELPER_SCRIPT, url, parentPid, logPipe }) {
  // -n: a new instance (not the running app); -g: stay in the background.
  const args = ['-n', '-g', '-a', bundle];
  if (logPipe) args.push('--stdout', logPipe, '--stderr', logPipe);
  args.push('--args', script, `--url=${url}`, `--parent-pid=${parentPid}`);
  return args;
}

// Parse the helper's own arguments (audio/helper.js).
function helperArgs(argv) {
  const out = { url: null, parentPid: null };
  for (const a of argv) {
    if (a.startsWith('--url=')) out.url = a.slice(6);
    else if (a.startsWith('--parent-pid=')) {
      const n = Number(a.slice(13));
      if (Number.isInteger(n) && n > 1) out.parentPid = n;
    }
  }
  return out;
}

// Start the helper app. Returns { stop() } (the helper itself quits within a
// second of this process ending; stop() only ends the log relay).
function startHelper({ url, log = console.log, execPath = process.execPath }) {
  const fs = require('node:fs');
  const os = require('node:os');
  const { spawn, spawnSync } = require('node:child_process');
  const bundle = bundlePath(execPath);
  if (!bundle) {
    log('audio helper: Electron is not in an app bundle; no system audio');
    return { stop() {} };
  }
  let logPipe = path.join(os.tmpdir(), `afterglow-audio-${process.pid}.fifo`);
  try {
    fs.rmSync(logPipe, { force: true });
    if (spawnSync('mkfifo', [logPipe]).status !== 0) logPipe = null;
  } catch {
    logPipe = null;
  }
  let relay = null;
  if (logPipe) {
    relay = fs.createReadStream(logPipe);
    relay.on('error', () => {});
    relay.on('data', (chunk) => process.stdout.write(chunk));
  }
  log('audio helper: starting the system audio capture as a separate app (development copy; lib/audiohelper.js)');
  const child = spawn('open', openArgs({ bundle, url, parentPid: process.pid, logPipe }), { stdio: 'ignore' });
  child.on('error', (err) => log(`audio helper: could not start (${err.message})`));
  child.on('exit', (code) => {
    if (code) log(`audio helper: open exited with ${code}`);
  });
  return {
    stop() {
      if (relay) relay.destroy();
      relay = null;
      if (logPipe) {
        try { fs.rmSync(logPipe, { force: true }); } catch { /* ignore */ }
      }
    },
  };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

module.exports = { captureMode, bundlePath, openArgs, helperArgs, startHelper, alive, HELPER_SCRIPT };
