'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
// WallpaperExtensionKit bridge adapted from Phosphene (1816e6e). Its MIT
// license is bundled alongside the binaries.
const PROVIDER = path.join(ROOT, 'provider');

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

function build() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
  const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], { encoding: 'utf8' });
  if (Number.parseInt(sdk, 10) < 26) throw new Error('The macOS 26 SDK or newer is needed for the Dev wallpaper extension.');

  const out = path.join(ROOT, 'dist', 'arm64');
  const bundle = path.join(out, 'AfterglowWallpaper.appex');
  const macOS = path.join(bundle, 'Contents', 'MacOS');
  fs.mkdirSync(macOS, { recursive: true });
  fs.copyFileSync(path.join(PROVIDER, 'Info.plist'), path.join(bundle, 'Contents', 'Info.plist'));

  const swift = fs.readdirSync(PROVIDER).filter((name) => name.endsWith('.swift')).map((name) => path.join(PROVIDER, name));
  const target = 'arm64-apple-macos26.0';
  run('xcrun', ['swiftc', '-O', '-parse-as-library', '-swift-version', '6', '-target', target,
    '-module-name', 'AfterglowWallpaper', '-application-extension',
    '-enable-upcoming-feature', 'InternalImportsByDefault', '-enable-upcoming-feature', 'MemberImportVisibility',
    '-enable-upcoming-feature', 'NonisolatedNonsendingByDefault',
    '-import-objc-header', path.join(PROVIDER, 'WallpaperExtension-Bridging-Header.h'),
    ...swift, '-framework', 'CoreGraphics',
    '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
    '-o', path.join(macOS, 'AfterglowWallpaper')]);
  run('codesign', ['--force', '--sign', '-', '--entitlements', path.join(PROVIDER, 'entitlements.plist'), bundle]);

  run('xcrun', ['swiftc', '-O', '-target', target, path.join(ROOT, 'WallpaperStore.swift'), '-o', path.join(out, 'wallpaper-store')]);
  const include = path.resolve(path.dirname(fs.realpathSync(process.execPath)), '..', 'include', 'node');
  if (!fs.existsSync(path.join(include, 'node_api.h'))) throw new Error(`Node development headers are missing at ${include}.`);
  run('xcrun', ['clang', '-O2', '-fblocks', '-target', target, '-bundle', '-undefined', 'dynamic_lookup',
    '-I', include, '-framework', 'AppKit', '-framework', 'CoreFoundation', '-framework', 'IOSurface',
    path.join(ROOT, 'frame-service.m'), '-o', path.join(out, 'frame-service.node')]);
  for (const file of ['placeholder.mp4', 'Phosphene-LICENSE.txt']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(out, file));
  }
}

module.exports = { build };
if (require.main === module) build();
