'use strict';
// Edits to the backend's config.json (repo root). The backend owns the file;
// we only change `all_monitors_enabled` and `monitors.<id>.view`, keep every
// other key as it is, and replace the file atomically.

const fs = require('node:fs');
const fsp = require('node:fs/promises');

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
function resolvePort({ envPort, argPort, mock, configPath }) {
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
  return 8765;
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

// Re-read config.json, apply `change(data)`, write it back atomically.
// A missing file starts from {} (the backend fills in defaults). An invalid
// file is left alone and an error is thrown.
async function editConfigFile(path, change) {
  let data = {};
  try {
    data = parseConfigText(await fsp.readFile(path, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`config.json not changed: ${err.message}`);
  }
  change(data);
  const tmp = `${path}.electron-${process.pid}-${Date.now()}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    await renameWithRetry(tmp, path);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return data;
}

module.exports = { parsePort, parseConfigText, resolvePort, setAllEnabled, setMonitorView, editConfigFile };
