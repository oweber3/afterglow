'use strict';
// The installer's uninstall step (electron/build/installer.nsh): what it removes
// (the "Launch at Windows startup" entry, and an update that was waiting to
// install) and what it must leave alone (settings, caches, logs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const { PENDING_INSTALL_FILE } = require('../lib/updates');

const ROOT = path.join(__dirname, '..');

test('AG72: uninstalling Afterglow also removes the update that was waiting to install', () => {
  const nsh = fs.readFileSync(path.join(ROOT, 'build', 'installer.nsh'), 'utf8');
  const updaterDir = '$LOCALAPPDATA\\${APP_PACKAGE_NAME}-updater';
  // "<package.json name>-updater" is electron-updater's own folder (app-update.yml's
  // updaterCacheDirName), so Afterglow and Afterglow Dev each remove only their own.
  assert.ok(nsh.includes(`RMDir /r "${updaterDir}"`), 'the pending download folder goes');
  assert.ok(nsh.includes(`Delete "${updaterDir}\\${PENDING_INSTALL_FILE}"`), `and its ${PENDING_INSTALL_FILE} marker`);
  assert.ok(nsh.indexOf('!ifdef APP_PACKAGE_NAME') < nsh.indexOf('RMDir /r'), 'only when the build defines it');
  // Only on an uninstall: an update runs the old uninstaller while the installer
  // inside that folder is running.
  const guard = nsh.slice(nsh.indexOf('${ifNot} ${isUpdated}'), nsh.indexOf('!macroend'));
  assert.ok(guard.includes('RMDir /r') && guard.includes('DeleteRegValue'), 'inside the isUpdated guard');
  // Settings, caches and logs stay: no other folder is removed.
  assert.equal((nsh.match(/RMDir \/r/g) || []).length, 1, 'one folder, the updater cache');
});
