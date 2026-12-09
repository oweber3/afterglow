'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { powerSaveBlocker } = require('electron');
const { createWallpaperMode, wallpaperCaptureGeometry } = require('./wallpaper-mode');

const exec = promisify(execFile);
const LABEL = 'com.afterglow.dev.wallpaper-frames';
const PROVIDER = 'com.afterglow.dev.wallpaper.extension';
const CHOICE = '0E4394B4-F0F6-4E79-BB15-7AA7F8BADD29';
const WORKER_ARG = '--afterglow-wallpaper-worker';

function xmlString(value) {
  return `<string>${String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`;
}

function launchPlist({ args, hash, log }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${xmlString(LABEL)}
  <key>ProgramArguments</key><array>${args.map(xmlString).join('')}</array>
  <key>MachServices</key><dict><key>${LABEL}</key><true/></dict>
  <key>EnvironmentVariables</key><dict><key>AFTERGLOW_WALLPAPER_PEER_REQUIREMENT</key>${xmlString(`cdhash H"${hash}"`)}</dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key>${xmlString(log)}
  <key>StandardErrorPath</key>${xmlString(log)}
</dict></plist>`;
}

function makeMacWallpaper({ app, getURL, display, onChange, log = () => {} }) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || Number.parseInt(os.release(), 10) < 25) return null;
  const resources = app.isPackaged
    ? path.join(process.resourcesPath, 'wallpaper')
    : path.join(__dirname, '..', 'mac-wallpaper', 'dist', 'arm64');
  const extension = app.isPackaged
    ? path.join(process.resourcesPath, '..', 'Extensions', 'AfterglowWallpaper.appex')
    : path.join(resources, 'AfterglowWallpaper.appex');
  const control = path.join(resources, 'wallpaper-store');
  const addon = path.join(resources, 'frame-service.node');
  const placeholder = path.join(resources, 'placeholder.mp4');
  if (![extension, control, addon, placeholder].every((file) => fs.existsSync(file))) return null;

  const folder = path.join(app.getPath('userData'), 'wallpaper');
  const journal = path.join(folder, 'previous.plist');
  const job = path.join(folder, 'frame-service.plist');
  const ready = path.join(folder, 'ready');
  const options = path.join(folder, 'worker.json');
  const logFile = path.join(folder, 'worker.log');
  const wallpaperStore = path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.wallpaper', 'Store', 'Index.plist');
  const documents = path.join(os.homedir(), 'Library', 'Containers', PROVIDER, 'Data', 'Documents');
  const library = path.join(documents, 'videos', CHOICE);
  const video = path.join(library, 'afterglow-lockscreen.mp4');
  const presented = path.join(library, 'presented');
  const domain = `gui/${process.getuid()}`;

  async function stopWorker() {
    try {
      await exec('/bin/launchctl', ['print', `${domain}/${LABEL}`]);
    } catch (failure) {
      if (Number.isInteger(failure.code)) return;
      throw failure;
    }
    await exec('/bin/launchctl', ['bootout', `${domain}/${LABEL}`]);
  }

  async function waitForFile(file, message) {
    for (let tick = 0; tick < 80; tick++) {
      if (fs.existsSync(file)) return;
      await wait(100);
    }
    throw new Error(message);
  }

  async function prepare(url) {
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    await stopWorker();
    await fsp.rm(ready, { force: true });
    await fsp.writeFile(logFile, '', { mode: 0o600 });
    await exec('/usr/bin/pluginkit', ['-a', extension]);
    await fsp.mkdir(library, { recursive: true, mode: 0o700 });
    await fsp.rm(presented, { force: true });
    await fsp.copyFile(placeholder, video);
    await fsp.writeFile(path.join(library, 'metadata.json'), JSON.stringify({
      id: CHOICE, name: 'Afterglow Lock Screen', filename: path.basename(video),
      duration: 1, fps: 16, resolution: [960, 620], dateAdded: 0,
    }), { mode: 0o600 });

    const { stderr } = await exec('/usr/bin/codesign', ['-d', '-vvvv', extension]);
    const hash = /^CDHash=([a-f0-9]+)$/m.exec(stderr)?.[1];
    if (!hash) throw new Error('Could not verify the Afterglow wallpaper extension.');
    const screen = display();
    const nativeSize = await exec(control, ['native-size', String(screen.id)])
      .then(({ stdout }) => JSON.parse(stdout))
      .catch((failure) => { log(`lock screen resolution: ${failure.message}`); return null; });
    const geometry = wallpaperCaptureGeometry(screen, nativeSize);
    await fsp.writeFile(options, JSON.stringify({ url, addon, ready, ...geometry }), { mode: 0o600 });
    const args = [process.execPath, ...(app.isPackaged ? [] : [app.getAppPath()]), WORKER_ARG, options,
      `--user-data-dir=${path.join(folder, 'renderer')}`];
    await fsp.writeFile(job, launchPlist({ args, hash, log: logFile }), { mode: 0o600 });
    await exec('/bin/launchctl', ['bootstrap', domain, job]);
    await waitForFile(ready, 'The lock screen renderer did not start.');
  }

  async function controlWallpaper(action, extra = []) {
    try {
      await exec(control, [action, wallpaperStore, journal, ...extra]);
    } catch (failure) {
      throw new Error(failure.stderr?.trim() || failure.message);
    }
  }

  const mode = createWallpaperMode({
    getURL, prepare,
    apply: async () => {
      await controlWallpaper('activate', [video]);
      await waitForFile(presented, 'macOS did not display the Afterglow wallpaper.');
    },
    restore: () => controlWallpaper('restore'),
    keepDisplayAwake: () => {
      const id = powerSaveBlocker.start('prevent-display-sleep');
      return () => powerSaveBlocker.stop(id);
    },
    teardown: async () => {
      await stopWorker();
      await exec('/usr/bin/pluginkit', ['-r', extension]).catch((err) => log(err.message));
      await fsp.rm(ready, { force: true });
    },
    onChange,
  });
  if (fs.existsSync(journal)) mode.stop({ recover: true });
  return mode;
}

module.exports = { makeMacWallpaper, WORKER_ARG };
