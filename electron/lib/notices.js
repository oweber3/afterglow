'use strict';
// The third-party notices that ship with Afterglow: THIRD-PARTY-NOTICES.txt, written by
// tools/build_notices.py (Settings > General > Credits opens it in the user's viewer).
// No Electron here.
//
// Development: the repository's copy, one folder above electron/. The installed app: the copy
// electron-builder's extraResources puts in the app's resources folder (resources\
// THIRD-PARTY-NOTICES.txt on Windows, Contents/Resources/THIRD-PARTY-NOTICES.txt in the .app on
// a Mac), so the same file is there whichever build is running.

const path = require('node:path');

const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

// The one file Settings may open. It is worked out here, never taken from a page or a caller.
function noticesPath({ root, packaged = false, resourcesPath = null } = {}) {
  if (packaged) return path.join(resourcesPath || '', NOTICES_FILE);
  return path.join(root, NOTICES_FILE);
}

module.exports = { NOTICES_FILE, noticesPath };
