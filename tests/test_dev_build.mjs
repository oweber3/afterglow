// Afterglow Dev's build config and version (packaging/dev-config.mjs): it must not
// share an identity with the normal app, and each build must be newer than the last.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { devBuildConfig, devVersion, DEV_URL, DEV_SETUP } from "../packaging/dev-config.mjs";

const pkg = JSON.parse(readFileSync(new URL("../electron/package.json", import.meta.url), "utf8"));
const normal = pkg.build;
const dev = devBuildConfig(normal);

test("every name Windows tells apps apart by is different", () => {
  assert.notEqual(dev.appId, normal.appId);
  assert.equal(dev.productName, "Afterglow Dev");
  assert.equal(dev.extraMetadata.productName, "Afterglow Dev");
  assert.notEqual(dev.extraMetadata.name, pkg.name, "the install folder follows the package name");
  assert.notEqual(dev.win.executableName, normal.win.executableName);
  assert.equal(dev.nsis.shortcutName, "Afterglow Dev");
  assert.equal(dev.nsis.uninstallDisplayName, "Afterglow Dev");
  assert.equal(dev.extraMetadata.afterglowChannel, "dev", "the app knows it is the dev build");
});

test("it updates from the dev-build prerelease, under a fixed name", () => {
  assert.deepEqual(dev.win.publish, [{ provider: "generic", url: DEV_URL }]);
  assert.match(DEV_URL, /\/releases\/download\/dev-build$/);
  assert.equal(dev.nsis.artifactName, "Afterglow-Dev-Setup.${ext}");
  assert.equal(DEV_SETUP, "Afterglow-Dev-Setup.exe");
});

test("the normal config is left alone, and the rest is kept", () => {
  assert.equal(normal.productName, "Afterglow");
  assert.equal(normal.win.publish[0].provider, "github");
  assert.deepEqual(dev.extraResources, normal.extraResources);
  assert.deepEqual(dev.files, normal.files);
  assert.equal(dev.nsis.include, normal.nsis.include, "the uninstall step (startup entry) is kept");
  assert.equal(dev.mac, undefined, "Windows only");
});

test("versions: above the latest release, rising with each build", () => {
  assert.equal(devVersion("v0.2.0", 7), "0.2.1-dev.7");
  assert.equal(devVersion("0.2.0", "12"), "0.2.1-dev.12");
  assert.equal(devVersion("v1.9.9", 1), "1.9.10-dev.1");
  assert.equal(devVersion("nope", 1), null);
  assert.equal(devVersion("v0.2.0", 0), null);
  assert.equal(devVersion("", 3), null);
  // semver: a later run is newer; a build after the next release is newer still.
  const order = ["0.2.1-dev.7", "0.2.1-dev.12", "0.3.1-dev.13"];
  const key = (v) => { const [core, pre] = v.split("-dev."); return [...core.split(".").map(Number), Number(pre)]; };
  for (let i = 1; i < order.length; i++) {
    const a = key(order[i - 1]), b = key(order[i]);
    const cmp = a.findIndex((x, j) => x !== b[j]);
    assert.ok(cmp >= 0 && a[cmp] < b[cmp], `${order[i - 1]} < ${order[i]}`);
  }
});
