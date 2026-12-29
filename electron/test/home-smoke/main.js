'use strict';
// Opens the real Home page in a hidden window with a stand-in for main.js (preload.js here),
// sends it one app state (argv: platform, lock screen on 0|1), and prints what the page threw
// as one JSON line: {"errors": [...], "actions": [...], "title": "..."}. Used by
// test/home-page-load.test.js.
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const [platform = 'win32', lockActive = '0'] = process.argv.slice(-2);
const errors = [];
const actions = [];

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 1200, height: 900,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false,
      additionalArguments: [`--home-smoke=${JSON.stringify({ platform, lockActive: lockActive === '1' })}`] },
  });
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message);
  });
  win.webContents.on('preload-error', (_event, _path, error) => errors.push(`preload: ${error.message}`));
  ipcMain.on('smoke:error', (_event, message) => errors.push(message));
  ipcMain.on('smoke:action', (_event, action) => actions.push(action));
  await win.loadFile(path.join(__dirname, '..', '..', 'home', 'renderer', 'index.html'));
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const title = await win.webContents.executeJavaScript('document.getElementById("look-title")?.textContent || ""');
  process.stdout.write(`${JSON.stringify({ errors, actions, title })}\n`);
  app.exit(0);
}).catch((error) => {
  process.stdout.write(`${JSON.stringify({ errors: [`harness: ${error.message}`], actions, title: '' })}\n`);
  app.exit(0);
});
