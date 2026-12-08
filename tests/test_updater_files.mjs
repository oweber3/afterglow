// The updaters' release files (Windows: latest.yml; Mac: latest-mac.json): packaging/updater-files.mjs (run by
// release.yml) and the release settings that publish them.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

import {
  FINAL_NAME, builtName, rewriteLatestYml, readLatestYml, checkLatestYml, prepare,
  MAC_MANIFEST, builtMacZip, prepareMac, addIntelToManifest,
  MAC_DEV_MANIFEST, MAC_DEV_ZIPS, builtMacDevZip,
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
  assert.ok(publish.indexOf("updater-files.mjs") < publish.indexOf("semantic-release"), "checked before anything is published");

  // The six names CLAUDE.md's, plus SHA256SUMS.txt: the record `release-check.mjs local`
  // writes and the promote run checks the draft against, which no button and no updater
  // reads.
  const assets = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1].assets.map((a) => a.path);
  assert.deepEqual(assets, ["release-files/Afterglow-Setup.exe", "release-files/Afterglow-Mac.dmg", "release-files/Afterglow-Setup.exe.blockmap", "release-files/latest.yml", "release-files/latest-mac.json", "release-files/Afterglow-Mac.zip", "release-files/SHA256SUMS.txt"]);
  assert.ok(!assets.some((a) => /Intel/.test(a)), "the Intel files are added by attach-intel, after publishing");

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
  // The two files go up under the names a release carries, and the manifest that names
  // the zip is replaced without ever leaving the release without one: that is
  // packaging/release-check.mjs attach-intel, not shell (the asset API deletes an asset
  // before it can upload its replacement, which is what `gh release upload --clobber`
  // does to a published latest-mac.json).
  assert.match(attach, /release-check\.mjs attach-intel release-files "\$VERSION"/);
  assert.doesNotMatch(attach, /(^|\n)\s+gh release upload/, "nothing is uploaded with --clobber inline");

  const manual = read(".github/workflows/mac-build.yml");
  assert.match(manual, /^on:\s*\n\s+workflow_dispatch:/m);
  assert.doesNotMatch(manual, /semantic-release|gh release/, "never releases");
  for (const label of ["macos-latest", "macos-15-intel"]) assert.ok(manual.includes(`runner: ${label}`), label);
});

test("Mac: the zips get their fixed names and latest-mac.json lists their sizes and SHA-512", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    const arm = Buffer.from("apple silicon app"), intel = Buffer.from("intel app!");
    writeFileSync(join(dir, builtMacZip("2.0.0", "arm64")), arm);
    writeFileSync(join(dir, builtMacZip("2.0.0", "x64")), intel);
    assert.deepEqual(prepareMac(dir, "2.0.0"), []);
    const m = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8"));
    const sha = (b) => createHash("sha512").update(b).digest("base64");
    assert.deepEqual(m, { version: "2.0.0", files: [
      { arch: "arm64", name: "Afterglow-Mac.zip", size: arm.length, sha512: sha(arm) },
      { arch: "x64", name: "Afterglow-Mac-Intel.zip", size: intel.length, sha512: sha(intel) },
    ] });
    assert.ok(existsSync(join(dir, "Afterglow-Mac.zip")) && existsSync(join(dir, "Afterglow-Mac-Intel.zip")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // No Intel build: published without it. No Apple Silicon build: not published.
  const noIntel = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    writeFileSync(join(noIntel, builtMacZip("2.0.0", "arm64")), "a");
    assert.deepEqual(prepareMac(noIntel, "2.0.0"), []);
    assert.deepEqual(JSON.parse(readFileSync(join(noIntel, MAC_MANIFEST), "utf8")).files.map((f) => f.arch), ["arm64"]);
    assert.match(prepareMac(noIntel, "2.0.1")[0], /missing .*Afterglow-2\.0\.1-arm64-mac\.zip/);
  } finally {
    rmSync(noIntel, { recursive: true, force: true });
  }
});

test("release: the Mac jobs upload the updater zip; publish names it and writes latest-mac.json", () => {
  const wf = read(".github/workflows/release.yml").replace(/\r\n/g, "\n");
  const arm = wf.slice(wf.indexOf("  build-mac:"), wf.indexOf("  build-mac-intel:"));
  const intel = wf.slice(wf.indexOf("  build-mac-intel:"), wf.indexOf("  publish:"));
  assert.ok(arm.includes("packaging/out/Afterglow-${{ needs.version.outputs.version }}-arm64-mac.zip"));
  assert.ok(intel.includes("packaging/out/Afterglow-${{ needs.version.outputs.version }}-x64-mac.zip"));
  for (const job of [arm, intel]) {
    // The signing certificate from the secrets (build.sh signs ad hoc without them).
    assert.match(job, /MAC_CERT_P12_BASE64: \$\{\{ secrets\.MAC_CERT_P12_BASE64 \}\}/);
    assert.match(job, /MAC_CERT_PASSWORD: \$\{\{ secrets\.MAC_CERT_PASSWORD \}\}/);
  }
  const build = read("packaging/build.sh");
  assert.match(build, /ditto -c -k --sequesterRsrc --keepParent "\$app" "\$zip"/);
  assert.match(build, /-c\.mac\.sign=\$pack\/mac-sign\.js/);
  assert.match(build, /if \[ -n "\$\{MAC_CERT_P12_BASE64:-\}" \]; then/, "no secrets: ad hoc, the build still works");
});

test("attach-intel: the Intel zip is added to the published latest-mac.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    const arm = Buffer.from("apple silicon app"), intel = Buffer.from("intel app!");
    // What publish wrote (and the workflow downloads again).
    writeFileSync(join(dir, builtMacZip("2.0.0", "arm64")), arm);
    assert.deepEqual(prepareMac(dir, "2.0.0"), []);
    rmSync(join(dir, "Afterglow-Mac.zip"));
    writeFileSync(join(dir, builtMacZip("2.0.0", "x64")), intel);
    assert.deepEqual(addIntelToManifest(dir, "2.0.0"), []);
    const sha = (b) => createHash("sha512").update(b).digest("base64");
    const m = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8"));
    assert.deepEqual(m.files, [
      { arch: "arm64", name: "Afterglow-Mac.zip", size: arm.length, sha512: sha(arm) },
      { arch: "x64", name: "Afterglow-Mac-Intel.zip", size: intel.length, sha512: sha(intel) },
    ]);
    assert.ok(existsSync(join(dir, "Afterglow-Mac-Intel.zip")));
    // A re-run replaces the Intel entry instead of adding a second one.
    writeFileSync(join(dir, builtMacZip("2.0.0", "x64")), intel);
    assert.deepEqual(addIntelToManifest(dir, "2.0.0"), []);
    assert.equal(JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8")).files.length, 2);
    // Another release's manifest, or none: refused.
    writeFileSync(join(dir, builtMacZip("2.0.1", "x64")), intel);
    assert.match(addIntelToManifest(dir, "2.0.1")[0], /not one for 2\.0\.1/);
    rmSync(join(dir, MAC_MANIFEST));
    assert.match(addIntelToManifest(dir, "2.0.1")[0], /missing/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release: attach-intel uploads the Intel zip before the manifest that names it", () => {
  const wf = read(".github/workflows/release.yml").replace(/\r\n/g, "\n");
  const attach = wf.slice(wf.indexOf("  attach-intel:"));
  // The order lives in the script, where it can be tested (tests/test_release_check.mjs:
  // both Intel files, then the manifest that names the zip). The job hands it the folder
  // and the version, once to attach and once to read the release back.
  const order = ['run: node packaging/release-check.mjs attach-intel release-files "$VERSION"', 'attach-intel release-files "$VERSION" --check'];
  const at = order.map((s) => attach.indexOf(s));
  assert.ok(at.every((i) => i > 0), at.join(","));
  assert.deepEqual([...at].sort((a, b) => a - b), at, "attached, then read back");
  assert.match(attach, /uses: actions\/checkout@v5/, "needs packaging/release-check.mjs");
  assert.doesNotMatch(attach, /(^|\n)\s+gh release upload/, "a --clobber upload of the manifest deletes it before it puts one back");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  assert.doesNotMatch(publish, /mac-intel/, "publish never has the Intel files");
});

test("Afterglow Dev on the Mac: its own zip and dev-mac.json, never a release's names", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-updater-files-"));
  try {
    const zip = Buffer.from("afterglow dev app");
    writeFileSync(join(dir, builtMacDevZip("0.2.1-dev.12", "arm64")), zip);
    assert.equal(builtMacDevZip("0.2.1-dev.12", "arm64"), "Afterglow-Dev-0.2.1-dev.12-arm64-mac.zip");
    assert.deepEqual(prepareMac(dir, "0.2.1-dev.12", { dev: true }), []);
    assert.equal(MAC_DEV_MANIFEST, "dev-mac.json");
    assert.ok(!existsSync(join(dir, MAC_MANIFEST)), "no latest-mac.json");
    const m = JSON.parse(readFileSync(join(dir, MAC_DEV_MANIFEST), "utf8"));
    assert.deepEqual(m, { version: "0.2.1-dev.12", files: [{ arch: "arm64", name: "Afterglow-Dev-Mac.zip", size: zip.length, sha512: createHash("sha512").update(zip).digest("base64") }] });
    assert.ok(existsSync(join(dir, MAC_DEV_ZIPS.arm64)));
    // The release names and the dev names never meet.
    for (const n of ["Afterglow-Mac.zip", "Afterglow-Mac-Intel.zip", "Afterglow-Mac.dmg", "latest-mac.json"]) {
      assert.ok(!Object.values(MAC_DEV_ZIPS).includes(n) && n !== MAC_DEV_MANIFEST, n);
    }
    // Missing: refused. And the command line only takes a dev version.
    assert.match(prepareMac(dir, "0.2.1-dev.13", { dev: true })[0], /missing .*Afterglow-Dev-0\.2\.1-dev\.13-arm64-mac\.zip/);
    let code = 0;
    try { execFileSync(process.execPath, [join(ROOT, "packaging/updater-files.mjs"), "--mac-dev", dir, "0.2.1"], { stdio: "ignore" }); } catch (e) { code = e.status; }
    assert.equal(code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dev build: a Mac job beside the Windows one, published only after it, never holding it back", () => {
  const wf = read(".github/workflows/dev-build.yml").replace(/\r\n/g, "\n");
  const job = (name) => {
    const i = wf.indexOf(`\n  ${name}:\n`);
    assert.ok(i > 0, name);
    const rest = wf.slice(i + 1);
    const next = rest.slice(1).search(/\n  [a-z][a-z-]*:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const win = job("build"), mac = job("build-mac"), pub = job("publish-mac");
  assert.doesNotMatch(win, /needs:/, "the Windows job waits for nothing");
  assert.doesNotMatch(mac, /needs:/, "the Mac build runs at the same time");
  assert.match(mac, /runs-on: macos-latest/);
  assert.match(mac, /build\.sh --channel dev --version "\$\{\{ steps\.version\.outputs\.version \}\}"/);
  assert.match(mac, /MAC_CERT_P12_BASE64: \$\{\{ secrets\.MAC_CERT_P12_BASE64 \}\}/);
  assert.match(mac, /MAC_CERT_PASSWORD: \$\{\{ secrets\.MAC_CERT_PASSWORD \}\}/);
  assert.match(mac, /updater-files\.mjs --mac-dev packaging\/out/);
  assert.match(mac, /dev-config\.mjs version "\$tag" "\$\{\{ github\.run_number \}\}"/, "the same version as Windows");
  assert.match(win, /dev-config\.mjs version \$tag \$\{\{ github\.run_number \}\}/);
  assert.match(pub, /needs: \[build, build-mac\]/, "after the tests passed and Windows is published");
  assert.match(pub, /needs\.build\.outputs\.version.*needs\.build-mac\.outputs\.version/);
  const zipAt = pub.indexOf("mac-files/Afterglow-Dev-Mac.zip --clobber");
  const manifestAt = pub.indexOf("mac-files/dev-mac.json --clobber");
  assert.ok(zipAt > 0 && manifestAt > zipAt, "the zip goes up before the manifest that names it");
  assert.match(pub, /gh release upload dev-build mac-files\/Afterglow-Dev-Mac\.dmg/);
  const guard = pub.indexOf("dev-publish \"$VERSION\" --repo \"$GITHUB_REPOSITORY\" --manifest dev-mac.json");
  assert.ok(guard > 0 && guard < zipAt, "a re-run of an older run never replaces a newer Mac build");
  // The same comparator as the Windows job, asked of GitHub: a download that failed used
  // to look like a first publish, and versions were compared as versions instead of runs.
  assert.doesNotMatch(pub, /isNewer|gh release download dev-build --pattern dev-mac\.json/, "no file left behind by a failed download, and no version-to-version comparison");
  assert.match(pub, /dev-publish "\$VERSION" --repo "\$GITHUB_REPOSITORY" --manifest dev-mac\.json \|\| decision=\$\?/, "a failed read is retried, not passed over");
  assert.match(pub, /\[ "\$decision" -eq 3 \]/, "a newer build on the prerelease is not an error");
  assert.match(pub, /\[ "\$decision" -ne 0 \]/, "and a read that failed is");
  for (const m of wf.matchAll(/gh release (?:upload|create|edit) (\S+)/g)) assert.equal(m[1], "dev-build", "only ever the dev-build prerelease");
  assert.doesNotMatch(wf, /Afterglow-Mac\.(?:zip|dmg)|latest-mac\.json/, "never a release's file names");
});

test("no signing certificate or key is ever committed", () => {
  const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
  assert.deepEqual(tracked.filter((f) => /\.(p12|pfx|cer|key|keychain|keychain-db)$/i.test(f)), []);
  assert.match(read("packaging/make-mac-cert.ps1"), /OutDir must be outside the repository/);
});
