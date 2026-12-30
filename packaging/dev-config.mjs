// Afterglow Dev: the build of the develop branch that installs next to the normal
// app (its own name, install folder, settings and port; see electron/lib/channel.js)
// and updates itself from the "dev-build" prerelease on GitHub, which
// .github/workflows/dev-build.yml replaces on every push to develop.
//
//   node packaging/dev-config.mjs config <out.json>        electron-builder config for it
//   node packaging/dev-config.mjs version <vX.Y.Z> <run>   its version: X.Y.(Z+1)-dev.<run>
//
// build.ps1 -Channel dev runs the first; the workflow the second.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const DEV_TAG = "dev-build";
export const DEV_URL = `https://github.com/oweber3/afterglow/releases/download/${DEV_TAG}`;
export const DEV_SETUP = "Afterglow-Dev-Setup.exe";
// The Mac Dev app (Apple Silicon): electron-builder writes the disk image under
// DEV_DMG_BUILT; the workflow publishes it as DEV_MAC_DMG, next to the update
// zip and dev-mac.json (packaging/updater-files.mjs --mac-dev).
export const DEV_DMG_BUILT = "Afterglow-Dev-${version}-${arch}.${ext}";
export const DEV_MAC_DMG = "Afterglow-Dev-Mac.dmg";

// The normal build config (electron/package.json "build") turned into Afterglow Dev's.
// Every name that Windows or Electron uses to tell apps apart changes: appId (the
// installer's identity), the package name (the install folder), productName (the
// app's data folder, single-instance lock, startup entry, shortcuts).
export function devBuildConfig(build, { platform = process.platform, arch = process.arch } = {}) {
  const c = structuredClone(build);
  c.appId = `${build.appId}.dev`;
  c.productName = "Afterglow Dev";
  c.extraMetadata = { ...(build.extraMetadata || {}), name: "afterglow-dev", productName: "Afterglow Dev", afterglowChannel: "dev" };
  c.win = { ...build.win, executableName: "AfterglowDev", publish: [{ provider: "generic", url: DEV_URL }] };
  c.nsis = {
    ...build.nsis,
    shortcutName: "Afterglow Dev",
    uninstallDisplayName: "Afterglow Dev",
    artifactName: DEV_SETUP.replace(".exe", ".${ext}"),
  };
  // Mac: the same app settings and signing; "Afterglow Dev.app" (from
  // productName) with its own bundle id (appId), so macOS keeps its permissions
  // apart from Afterglow's. build.sh --channel dev; dev-build.yml publishes it.
  c.mac = { ...build.mac };
  if (platform === "darwin" && arch === "arm64") {
    c.beforePack = "./mac-wallpaper/before-pack.js";
    c.mac.extraResources = [{
      from: "mac-wallpaper/dist/${arch}",
      to: "wallpaper",
      filter: ["wallpaper-store", "frame-service.node", "placeholder.mp4", "Phosphene-LICENSE.txt"],
    }];
    c.mac.extraFiles = [...(build.mac.extraFiles || []), {
      from: "mac-wallpaper/dist/${arch}/AfterglowWallpaper.appex",
      to: "Extensions/AfterglowWallpaper.appex",
    }];
    // The extension is signed by its build step with the sandbox entitlements
    // it needs. App signing must preserve that signature.
    c.mac.signIgnore = ["AfterglowWallpaper\\.appex(?:/|$)"];
  }
  c.dmg = { ...build.dmg, artifactName: DEV_DMG_BUILT, title: "Afterglow Dev ${version}" };
  return c;
}

// The dev build's version: just above the latest release, then the run number, so
// each build is newer than the one before (and than the release it starts from).
export function devVersion(latestTag, run) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(latestTag || "").trim());
  const n = Number(run);
  if (!m || !Number.isInteger(n) || n < 1) return null;
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}-dev.${n}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "config" && a) {
    const electron = join(dirname(fileURLToPath(import.meta.url)), "..", "electron");
    const pkg = JSON.parse(readFileSync(join(electron, "package.json"), "utf8"));
    writeFileSync(a, JSON.stringify(devBuildConfig(pkg.build), null, 2));
    console.log(`Afterglow Dev config: ${a}`);
  } else if (cmd === "version" && a && b) {
    const v = devVersion(a, b);
    if (!v) {
      console.error(`not a release tag and run number: ${a} ${b}`);
      process.exit(2);
    }
    console.log(v);
  } else {
    console.error("usage: node packaging/dev-config.mjs config <out.json> | version <vX.Y.Z> <run>");
    process.exit(2);
  }
}
