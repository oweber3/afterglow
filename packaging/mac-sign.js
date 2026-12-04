'use strict';
// electron-builder's mac.sign hook: signs Afterglow.app with the Afterglow
// signing certificate instead of ad hoc. packaging/build.sh passes it
// (-c.mac.sign=<this file>) only when it has loaded the certificate into a
// temporary keychain (MAC_CERT_P12_BASE64 / MAC_CERT_PASSWORD, see
// make-mac-cert.ps1); without them the build stays ad-hoc signed as before.
//
// Why a hook: the certificate is self-signed (no paid Apple account), so
// macOS doesn't trust it, and electron-builder's identity lookup
// (`security find-identity -v`) skips untrusted identities. codesign itself
// signs with it fine when given the certificate's SHA-1 and the keychain.
// The point is a signature that stays the same from version to version: the
// app's designated requirement names this certificate (not the code's hash),
// so macOS keeps its permissions (Automation for Music, audio capture) across
// updates, and lib/updates.js only installs updates signed the same way.

const path = require('node:path');
const { createRequire } = require('node:module');

// @electron/osx-sign comes with electron-builder (electron/node_modules).
const requireFromElectron = createRequire(path.join(__dirname, '..', 'electron', 'package.json'));

module.exports = async function sign(opts) {
  const identity = process.env.AFTERGLOW_MAC_SIGN_IDENTITY;
  const keychain = process.env.AFTERGLOW_MAC_KEYCHAIN;
  if (!/^[0-9A-F]{40}$/i.test(identity || '') || !keychain) {
    throw new Error('mac-sign.js: AFTERGLOW_MAC_SIGN_IDENTITY (the certificate SHA-1) and AFTERGLOW_MAC_KEYCHAIN must be set (packaging/build.sh does this)');
  }
  const { signAsync } = requireFromElectron('@electron/osx-sign');
  // osx-sign takes --timestamp from the per-file options electron-builder
  // makes (opts.timestamp is not read): no Apple timestamp server for a
  // self-signed certificate.
  const perFile = typeof opts.optionsForFile === 'function' ? opts.optionsForFile : () => ({});
  await signAsync({
    ...opts,
    identity,
    keychain,
    identityValidation: false, // untrusted (self-signed): find-identity -v would not list it
    optionsForFile: (filePath) => ({ ...(perFile(filePath) || {}), timestamp: 'none' }),
  });
};
