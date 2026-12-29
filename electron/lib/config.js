'use strict';
// Edits to the backend's config.json. The backend owns the file; we only
// change `all_monitors_enabled`, `monitors.<id>.view` and the app's own
// `desktop_app` section, keep every other key as it is, and replace the file
// atomically.
//
// Where it is (configPathFor): a development copy uses the repo root; the
// installed app uses %APPDATA%\Afterglow\config.json on Windows and
// ~/Library/Application Support/Afterglow/config.json on a Mac (never the
// install folder or app bundle); AFTERGLOW_CONFIG names another file. The backend picks the same
// file (afterglow/config.py resolve_config_path; lib/backend.js passes it as
// --config to the installed app's backend).

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const nodePath = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const CONFIG_ENV = 'AFTERGLOW_CONFIG';
const APP_DIR = 'Afterglow';

// The installed app's per-user config.json: %APPDATA%\Afterglow\config.json
// on Windows, ~/Library/Application Support/Afterglow/config.json on a Mac
// (where Electron keeps the app's own data too: app.getPath('userData')).
// appDir: the folder's name; "Afterglow Dev" for the dev build (lib/channel.js).
function userConfigPath(env = process.env, platform = process.platform, appDir = APP_DIR) {
  if (platform === 'darwin') {
    const home = env.HOME || os.homedir();
    return nodePath.join(home, 'Library', 'Application Support', appDir, 'config.json');
  }
  const base = env.APPDATA || nodePath.join(os.homedir(), 'AppData', 'Roaming');
  return nodePath.join(base, appDir, 'config.json');
}

// config.json to use: AFTERGLOW_CONFIG, else the per-user file when packaged,
// else <root>/config.json (development, exactly as before).
function configPathFor({ root, packaged = false, env = process.env, platform = process.platform, appDir = APP_DIR }) {
  if (env[CONFIG_ENV]) return nodePath.resolve(env[CONFIG_ENV]);
  if (packaged) return userConfigPath(env, platform, appDir);
  return nodePath.join(root, 'config.json');
}

// Create the folder of a config.json that does not exist yet (the installed
// app's first run: %APPDATA%\Afterglow or ~/Library/Application
// Support/Afterglow), so the app can save its own
// preferences before the backend has created the file. editConfigFile itself
// never creates folders. Returns false if that is not possible.
function ensureConfigDir(file) {
  try {
    fs.mkdirSync(nodePath.dirname(file), { recursive: true });
    return true;
  } catch {
    return false;
  }
}

// Clear recovery guidance when config.json or its app-data folder cannot be written.
function describeAppDataError(filePath, err, platform = process.platform) {
  const dir = nodePath.dirname(filePath);
  const reason = err && err.message ? err.message : String(err || 'unknown error');
  if (/config\.json not changed:/i.test(reason)) {
    return `Settings file ${filePath} could not be updated (${reason}). Fix or remove the damaged JSON file so settings can be saved.`;
  }
  if (platform === 'win32') {
    return `Settings folder ${dir} is not writable (${reason}). Check folder permissions or Windows Security Controlled Folder Access (Ransomware Protection), free up disk space, or set AFTERGLOW_CONFIG to a writable file.`;
  }
  return `Settings folder ${dir} is not writable (${reason}). Check folder permissions or disk space, or set AFTERGLOW_CONFIG to a writable file.`;
}

// Verify the settings folder exists and can be written to. Returns { ok: true }
// or { ok: false, error, message }.
function checkConfigDirWritable(filePath, platform = process.platform) {
  const dir = nodePath.dirname(filePath);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = nodePath.join(dir, `.afterglow-write-check-${randomUUID()}.tmp`);
    const fd = fs.openSync(probe, 'wx');
    fs.closeSync(fd);
    fs.unlinkSync(probe);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err, message: describeAppDataError(filePath, err, platform) };
  }
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function parsePort(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function parseConfigText(text) {
  const data = JSON.parse(text.replace(/^﻿/, ''));
  if (!isObject(data)) throw new Error('config.json: top level must be an object');
  return data;
}

// Port to use: AFTERGLOW_PORT / --port, else config.json's port (real backend
// only; the mock ignores config.json), else 8765.
// defaultPort: 8765, or the dev build's own (lib/channel.js), so both can run at once.
function resolvePort({ envPort, argPort, mock, configPath, defaultPort = 8765 }) {
  const explicit = parsePort(argPort) ?? parsePort(envPort);
  if (explicit) return explicit;
  if (!mock && configPath) {
    try {
      const p = parsePort(parseConfigText(fs.readFileSync(configPath, 'utf8')).port);
      if (p) return p;
    } catch {
      // missing or unreadable: the backend will create it with the default
    }
  }
  return defaultPort;
}

function setAllEnabled(data, value) {
  data.all_monitors_enabled = Boolean(value);
  return data;
}

function setMonitorView(data, id, view, name) {
  if (!isObject(data.monitors)) data.monitors = {};
  const entry = data.monitors[id];
  if (isObject(entry)) {
    entry.view = view;
  } else {
    data.monitors[id] = { ...(name ? { name } : {}), view, enabled: true };
  }
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Windows refuses a rename while another process has the file open for a
// moment (the backend reading it, an editor, antivirus). Retry briefly.
async function renameWithRetry(from, to, tries = 10) {
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (err) {
      if (i >= tries - 1 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      await sleep(30 * (i + 1));
    }
  }
}

const CONFIG_LOCK_WAIT_MS = 2000;

function configLock(path, timeout = 0) {
  // Python uses the same SQLite sidecar. The OS releases the transaction lock
  // if either process exits. Keep the file in place so writers share one lock.
  return new DatabaseSync(`${path}.write-lock`, { timeout });
}

async function acquireConfigLock(path) {
  const db = configLock(path);
  const deadline = performance.now() + CONFIG_LOCK_WAIT_MS;
  try {
    for (;;) {
      try {
        db.exec('BEGIN IMMEDIATE');
        return db;
      } catch (err) {
        const left = deadline - performance.now();
        if ((err.errcode & 0xff) !== 5 || left <= 0) throw err; // SQLITE_BUSY
        await sleep(Math.min(25, left));
      }
    }
  } catch (err) {
    db.close();
    throw err;
  }
}

// Re-read config.json, apply `change(data)`, write it back atomically.
// A missing file starts from {} (the backend fills in defaults). An invalid
// file is left alone and an error is thrown.
async function editConfigFile(path, change) {
  const lock = await acquireConfigLock(path);
  try {
    let data = {};
    try {
      data = parseConfigText(await fsp.readFile(path, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw new Error(`config.json not changed: ${err.message}`);
    }
    change(data);
    const tmp = `${path}.electron-${randomUUID()}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
      await renameWithRetry(tmp, path);
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    return data;
  } finally {
    lock.close();
  }
}

// Afterglow Dev (lib/channel.js) has its own port, so it can run next to Afterglow.
// Its backend writes every default into a new config.json, the normal port 8765
// included, and resolvePort trusts config.json; so before the port is chosen,
// make the dev build's file say its own port: create it with that port, or change
// 8765 (the backend's default, never a choice) to it. Any other port is kept.
// Synchronous: main.js picks the port while it loads. Returns what it did:
// 'created' | 'changed' | 'kept' | 'skipped' (unreadable: left alone).
const STABLE_PORT = 8765;
function claimPort(file, port) {
  if (port === STABLE_PORT) return 'kept';
  let lock;
  try {
    lock = configLock(file, CONFIG_LOCK_WAIT_MS);
    lock.exec('BEGIN IMMEDIATE');
    let data = null;
    try {
      data = parseConfigText(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') return 'skipped';
    }
    if (data && parsePort(data.port) !== STABLE_PORT) return 'kept';
    const out = data ? { ...data, port } : { port };
    const tmp = `${file}.electron-${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      return 'skipped';
    }
    return data ? 'changed' : 'created';
  } catch {
    return 'skipped';
  } finally {
    lock?.close();
  }
}

module.exports = {
  CONFIG_ENV, userConfigPath, configPathFor, ensureConfigDir, describeAppDataError, checkConfigDirWritable,
  parsePort, parseConfigText, resolvePort, setAllEnabled, setMonitorView, editConfigFile, claimPort, STABLE_PORT,
};
