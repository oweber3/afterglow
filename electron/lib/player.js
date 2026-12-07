'use strict';
// Opening the music player from the home window ("Open Apple Music").
//
// macOS: the Music app, by its path; failing that, `open -a Music`, which finds
//   it wherever Launch Services has it.
// Windows: the Apple Music app from the Microsoft Store, by its AppUserModelID.
//   When it isn't installed, the Store's page for it instead (so the button is
//   useful on a new PC too).
// Anywhere else: nothing (canOpenPlayer() is false, and no button is shown).
//
// Opening a program is the only thing here that can fail in public, so every
// failure is logged and reported as false: the button must never throw.
// shell and childProcess are passed in (main.js passes Electron's shell and
// node:child_process) so the tests can watch what would have been opened.

const MUSIC_APP = '/System/Applications/Music.app';
const MUSIC_OPEN_ARGS = ['-a', 'Music']; // `open -a Music`
// The Store app's package is AppleInc.AppleMusicWin (family
// AppleInc.AppleMusicWin_nzyj5cx40ttqa); its only app id is "App".
const WINDOWS_PACKAGE = 'AppleInc.AppleMusicWin';
const WINDOWS_APP_ID = `AppleInc.AppleMusicWin_nzyj5cx40ttqa!App`;
const WINDOWS_STORE_PAGE = 'ms-windows-store://pdp/?productid=9PFHDD62MXS1';
const RUN_TIMEOUT_MS = 10000;

// Can this platform open the player at all? (The page hides the button if not.)
function canOpenPlayer(platform = process.platform) {
  return platform === 'darwin' || platform === 'win32';
}

// Opens the player. Resolves to true when the app (or, on a PC without it, its
// Store page) was handed to the system. deps: { shell, childProcess } (Electron's
// shell and node:child_process from main.js; null opens nothing).
async function openPlayer({ platform = process.platform, shell = null, childProcess = null, log = () => {} } = {}) {
  try {
    if (platform === 'darwin') return await openMac({ shell, childProcess, log });
    if (platform === 'win32') return await openWindows({ shell, childProcess, log });
    log(`opening the music player is not supported on ${platform}`);
    return false;
  } catch (err) {
    log(`could not open the music player: ${err.message}`);
    return false;
  }
}

// -- macOS --------------------------------------------------------------------

async function openMac({ shell, childProcess, log }) {
  if (await openPath(shell, MUSIC_APP, log)) return true;
  const opened = await run(childProcess, 'open', MUSIC_OPEN_ARGS, log);
  if (!opened) log('could not open the Music app');
  return opened;
}

// -- Windows ------------------------------------------------------------------

async function openWindows({ shell, childProcess, log }) {
  const installed = await windowsAppInstalled(childProcess, log);
  if (installed === false) {
    log('Apple Music is not installed; opening its Microsoft Store page');
    return openStorePage(shell, log);
  }
  const opened = await launchAppId(childProcess, WINDOWS_APP_ID, log);
  if (opened) return true;
  log('could not open Apple Music; opening its Microsoft Store page');
  return openStorePage(shell, log);
}

// Is the Store's Apple Music app installed? true / false, or null when the
// question can't be answered (no PowerShell, a timeout: try to open it anyway).
function windowsAppInstalled(childProcess, log) {
  const script = `(Get-AppxPackage -Name '${WINDOWS_PACKAGE}*' | Measure-Object).Count`;
  return new Promise((resolve) => {
    const runAsync = childProcess && childProcess.execFile;
    if (typeof runAsync !== 'function') {
      resolve(null);
      return;
    }
    try {
      runAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: RUN_TIMEOUT_MS },
        (err, stdout) => {
          if (err) {
            log(`could not check whether Apple Music is installed (${err.message})`);
            resolve(null);
            return;
          }
          const count = Number(String(stdout || '').trim());
          resolve(Number.isFinite(count) ? count > 0 : null);
        });
    } catch (err) {
      log(`could not check whether Apple Music is installed (${err.message})`);
      resolve(null);
    }
  });
}

// `explorer.exe shell:AppsFolder\<AppUserModelID>` starts a Store app. explorer
// exits with code 1 even when it opened the app, so its exit code says nothing:
// only a launch that could not start at all counts as a failure.
function launchAppId(childProcess, appId, log) {
  const runAsync = childProcess && childProcess.execFile;
  return new Promise((resolve) => {
    if (typeof runAsync !== 'function') {
      resolve(false);
      return;
    }
    try {
      runAsync('explorer.exe', [`shell:AppsFolder\\${appId}`], { windowsHide: true, timeout: RUN_TIMEOUT_MS }, (err) => {
        // A numeric code is explorer's own (always 1); anything else (ENOENT,
        // EACCES) means it never ran.
        if (err && typeof err.code !== 'number') {
          log(`could not start Apple Music (${err.message})`);
          resolve(false);
          return;
        }
        resolve(true);
      });
    } catch (err) {
      log(`could not start Apple Music (${err.message})`);
      resolve(false);
    }
  });
}

function openStorePage(shell, log) {
  if (shell && typeof shell.openExternal === 'function') {
    return Promise.resolve()
      .then(() => shell.openExternal(WINDOWS_STORE_PAGE))
      .then(() => true, (err) => {
        log(`could not open the Microsoft Store page (${err.message})`);
        return false;
      });
  }
  log('could not open the Microsoft Store page (no shell)');
  return Promise.resolve(false);
}

// -- the small pieces ---------------------------------------------------------

// shell.openPath resolves with '' when it worked, or the reason it didn't.
function openPath(shell, target, log) {
  if (!shell || typeof shell.openPath !== 'function') return Promise.resolve(false);
  return Promise.resolve()
    .then(() => shell.openPath(target))
    .then((reason) => {
      if (!reason) return true;
      log(`${target} did not open (${reason})`);
      return false;
    }, (err) => {
      log(`${target} did not open (${err.message})`);
      return false;
    });
}

// Runs a program, no shell; resolves true only when it exits cleanly.
function run(childProcess, command, args, log) {
  const runAsync = childProcess && childProcess.execFile;
  if (typeof runAsync !== 'function') return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      runAsync(command, args, { windowsHide: true, timeout: RUN_TIMEOUT_MS }, (err) => {
        if (err) {
          log(`${command} ${args.join(' ')} failed: ${err.message}`);
          resolve(false);
          return;
        }
        resolve(true);
      });
    } catch (err) {
      log(`${command} ${args.join(' ')} failed: ${err.message}`);
      resolve(false);
    }
  });
}

module.exports = { canOpenPlayer, openPlayer, MUSIC_APP, WINDOWS_APP_ID, WINDOWS_STORE_PAGE };
