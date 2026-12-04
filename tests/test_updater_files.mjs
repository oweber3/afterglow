// The Windows updater's release files: packaging/updater-files.mjs (run by
// release.yml) and the release settings that publish them.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import {
  FINAL_NAME, builtName, rewriteLatestYml, readLatestYml, checkLatestYml, prepare,
} from "../packaging/updater-files.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// The layout electron-builder 26 writes (copied from a real build, made-up hash).
function latestYml(version, name, sha, size) {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${name}`,
    `    sha512: ${sha}`,
    `    size: ${size}`,
    `path: ${name}`,
    `sha512: ${sha}`,
    "releaseDate: '2026-12-03T19:46:27.644Z'",
    "",
  ].join("\n");
}

test("latest.yml: read, rewritten to the fixed name, checked", () => {
  const text = latestYml("1.4.0", builtName("1.4.0"), "abc+/==", 1234);
  const info = readLatestYml(text);
  assert.deepEqual(info, { version: "1.4.0", path: "Afterglow-Setup-1.4.0.exe", sha512: "abc+/==", files: [{ url: "Afterglow-Setup-1.4.0.exe", sha512: "abc+/==", size: 1234 }] });

  const out = rewriteLatestYml(text, "1.4.0");
  assert.ok(!out.includes("Afterglow-Setup-1.4.0"));
  assert.ok(out.includes("releaseDate: '2026-12-03T19:46:27.644Z'"), "the rest is kept");
  const good = { version: "1.4.0", name: FINAL_NAME, sha512: "abc+/==", size: 1234 };
  assert.deepEqual(checkLatestYml(readLatestYml(out), good), []);

  // Not rewritten (the site's name and the updater's would differ): caught.
  assert.ok(checkLatestYml(info, good).some((p) => /path is Afterglow-Setup-1\.4\.0\.exe/.test(p)));
  assert.ok(checkLatestYml(readLatestYml(out), { ...good, version: "1.5.0" }).some((p) => /version/.test(p)));
  assert.ok(checkLatestYml(readLatestYml(out), { ...good, sha512: "zzz" }).some((p) => /sha512/.test(p)));
  assert.ok(checkLatestYml(readLatestYml(out), { ...good, size: 1 }).some((p) => /size/.test(p)));
  // A version that only looks alike is left alone.
  assert.ok(rewriteLatestYml(latestYml("1.4.0", "Afterglow-Setup-1x4x0.exe", "a", 1), "1.4.0").includes("1x4x0"));
});

test("prepare(): renames the installer and the blockmap, and checks latest.yml against the file", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    const bytes = Buffer.from("not really an installer");
    const sha = createHash("sha512").update(bytes).digest("base64");
    writeFileSync(join(dir, builtName("2.0.0")), bytes);
    writeFileSync(join(dir, `${builtName("2.0.0")}.blockmap`), "map");
    writeFileSync(join(dir, "latest.yml"), latestYml("2.0.0", builtName("2.0.0"), sha, bytes.length));
    assert.deepEqual(prepare(dir, "2.0.0"), []);
    assert.ok(existsSync(join(dir, "Afterglow-Setup.exe")));
    assert.ok(existsSync(join(dir, "Afterglow-Setup.exe.blockmap")));
    assert.ok(!existsSync(join(dir, builtName("2.0.0"))));
    assert.equal(readLatestYml(readFileSync(join(dir, "latest.yml"), "utf8")).files[0].url, "Afterglow-Setup.exe");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const bad = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    writeFileSync(join(bad, builtName("2.0.0")), "x");
    writeFileSync(join(bad, `${builtName("2.0.0")}.blockmap`), "map");
    writeFileSync(join(bad, "latest.yml"), latestYml("2.0.0", builtName("2.0.0"), "wrong", 1));
    assert.ok(prepare(bad, "2.0.0").some((p) => /sha512/.test(p)), "a hash that doesn't match fails the release");
    assert.match(prepare(bad, "3.0.0")[0], /missing/);
  } finally {
    rmSync(bad, { recursive: true, force: true });
  }
});

test("release: the Windows job uploads the updater files and the release publishes them", () => {
  const wf = read(".github/workflows/release.yml");
  const win = wf.slice(wf.indexOf("build-windows:"), wf.indexOf("build-mac:"));
  for (const f of ["Afterglow-Setup-${{ needs.version.outputs.version }}.exe", "Afterglow-Setup-${{ needs.version.outputs.version }}.exe.blockmap", "packaging/out/latest.yml"]) {
    assert.ok(win.includes(f), f);
  }
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  // Publishes only once the tests passed and the Windows and Apple Silicon builds exist;
  // it does not wait for the slower Intel build.
  assert.match(publish, /needs: \[tests, version, build-windows, build-mac\]/);
  assert.match(publish, /!cancelled\(\)/);
  assert.match(publish, /needs\.tests\.result == 'success'/);
  assert.match(publish, /needs\.build-windows\.result == 'success'/);
  assert.match(publish, /needs\.build-mac\.result == 'success'/);
  assert.doesNotMatch(publish, /build-mac-intel/);
  // The builds start while the tests run: version does not wait for them.
  const version = wf.slice(wf.indexOf("  version:"), wf.indexOf("  build-windows:"));
  assert.doesNotMatch(version, /needs:/);
  assert.match(publish, /node packaging\/updater-files\.mjs release-files "\$VERSION"/);
  assert.ok(publish.indexOf("updater-files.mjs") < publish.indexOf("semantic-release |"), "checked before anything is published");

  const assets = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1].assets.map((a) => a.path);
  assert.deepEqual(assets, ["release-files/Afterglow-Setup.exe", "release-files/Afterglow-Mac.dmg", "release-files/Afterglow-Setup.exe.blockmap", "release-files/latest.yml"]);

  assert.match(read("packaging/build.ps1"), /--publish", "never"/, "electron-builder never uploads by itself");
});

test("release: an Intel Mac build, added to the release as Afterglow-Mac-Intel.dmg when it succeeded", () => {
  const wf = read(".github/workflows/release.yml").replace(/\r\n/g, "\n");
  const arm = wf.slice(wf.indexOf("  build-mac:"), wf.indexOf("  build-mac-intel:"));
  assert.match(arm, /runs-on: macos-latest/);
  assert.match(arm, /-arm64\.dmg/);
  const intel = wf.slice(wf.indexOf("  build-mac-intel:"), wf.indexOf("  publish:"));
  assert.match(intel, /runs-on: macos-15-intel/);
  assert.match(intel, /\.\/packaging\/build\.sh/);
  assert.match(intel, /name: mac-intel/);
  assert.match(intel, /-x64\.dmg/);
  assert.doesNotMatch(intel, /continue-on-error/, "a failed Intel build shows as a failed job");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  assert.match(publish, /mv "release-files\/Afterglow-\$VERSION-arm64\.dmg" release-files\/Afterglow-Mac\.dmg/);
  const attach = wf.slice(wf.indexOf("  attach-intel:"));
  assert.match(attach, /needs: \[version, build-mac-intel, publish\]/);
  assert.match(attach, /needs\.publish\.result == 'success' && needs\.build-mac-intel\.result == 'success'/);
  assert.match(attach, /mv "release-files\/Afterglow-\$VERSION-x64\.dmg" release-files\/Afterglow-Mac-Intel\.dmg/);
  assert.match(attach, /gh release upload "v\$VERSION" release-files\/Afterglow-Mac-Intel\.dmg/);

  const manual = read(".github/workflows/mac-build.yml");
  assert.match(manual, /^on:\s*\n\s+workflow_dispatch:/m);
  assert.doesNotMatch(manual, /semantic-release|gh release/, "never releases");
  for (const label of ["macos-latest", "macos-15-intel"]) assert.ok(manual.includes(`runner: ${label}`), label);
});
