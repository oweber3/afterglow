// The checks that decide whether a release or a dev build publishes
// (packaging/release-check.mjs): the dry run's version, the release on GitHub
// itself, and the newer-build comparison for Afterglow Dev.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  REQUIRED_ASSETS, readNextVersion, decideNextVersion, checkRelease, decideDevPublish,
} from "../packaging/release-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// semantic-release --dry-run, as signale prints it (the leading timestamp and
// the "› ℹ" marker are what the sed line in the old workflow had to skip).
const versionLog = (v) => `[7:02:11 PM] [semantic-release] › ℹ  Start semantic-release analysis\n[7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  Analyzing commit: fix: the player bar\n[7:02:13 PM] [semantic-release] › ℹ  The next release version is ${v}\n`;
const nothingLog = `[7:02:11 PM] [semantic-release] › ℹ  Start semantic-release analysis\n[7:02:12 PM] [semantic-release] › ℹ  There are no relevant changes, so no new version is released.\n`;

const cli = (args, env = {}) => {
  try {
    const stdout = execFileSync(process.execPath, [join(ROOT, "packaging/release-check.mjs"), ...args], {
      cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env },
    });
    return { code: 0, stdout };
  } catch (e) {
    return { code: e.status, stdout: String(e.stdout || ""), stderr: String(e.stderr || "") };
  }
};

const sha = (bytes) => createHash("sha512").update(bytes).digest("base64");

function releaseJson(over = {}) {
  const zip = Buffer.alloc(1234, 1);
  const setup = Buffer.alloc(4096, 2);
  const manifest = { version: "1.2.3", files: [{ arch: "arm64", name: "Afterglow-Mac.zip", size: zip.length, sha512: sha(zip) }] };
  const assets = [
    { name: "Afterglow-Setup.exe", size: setup.length },
    { name: "Afterglow-Setup.exe.blockmap", size: 900 },
    { name: "latest.yml", size: 300 },
    { name: "Afterglow-Mac.dmg", size: 5000 },
    { name: "Afterglow-Mac.zip", size: zip.length },
    { name: "latest-mac.json", size: 200 },
  ];
  return {
    release: { tagName: "v1.2.3", isDraft: false, isPrerelease: false, assets, ...(over.release || {}) },
    manifest: over.manifest === undefined ? manifest : over.manifest,
  };
}

test("next-version: the version semantic-release picked from the commits", () => {
  assert.deepEqual(readNextVersion(versionLog("0.0.7")), { version: "0.0.7", nothingToPublish: false });
  assert.deepEqual(readNextVersion(versionLog("1.4.0")), { version: "1.4.0", nothingToPublish: false });
  assert.deepEqual(decideNextVersion({ exitStatus: 0, log: versionLog("1.4.0") }), { ok: true, version: "1.4.0", problem: null });
});

test("next-version: nothing to publish only when semantic-release says so", () => {
  assert.deepEqual(readNextVersion(nothingLog), { version: null, nothingToPublish: true });
  assert.deepEqual(decideNextVersion({ exitStatus: 0, log: nothingLog }), { ok: true, version: "", problem: null });
});

test("next-version: a failed or silent dry run is a failure, not 'nothing to publish'", () => {
  // The old step piped through tee, so this exit status was lost and the run
  // went green with no builds.
  const failed = decideNextVersion({ exitStatus: 1, log: "Error: GitHub token is not valid\n" });
  assert.equal(failed.ok, false);
  assert.match(failed.problem, /dry-run failed \(exit 1\)/);
  assert.equal(failed.version, "", "no version, so nothing is built");

  // Exit 0 but neither line: a changed message or a half-written log.
  const silent = decideNextVersion({ exitStatus: 0, log: "[semantic-release] › ℹ  Start semantic-release analysis\n" });
  assert.equal(silent.ok, false);
  assert.match(silent.problem, /neither named a version/);

  // A failed dry run that happens to print a version is still a failure.
  assert.equal(decideNextVersion({ exitStatus: 2, log: versionLog("1.0.1") }).ok, false);
});

test("next-version: the command writes the version for the builds and fails loudly otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const out = join(dir, "output");
    const summary = join(dir, "summary");
    const log = join(dir, "release-dry-run.log");
    writeFileSync(log, versionLog("0.4.1"));
    const env = { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary };
    assert.deepEqual(cli(["next-version", log, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=0.4.1\n");
    assert.match(readFileSync(summary, "utf8"), /Next release: v0\.4\.1/);

    writeFileSync(log, nothingLog);
    assert.deepEqual(cli(["next-version", log, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=0.4.1\nversion=\n", "an empty version skips the builds");
    assert.match(readFileSync(summary, "utf8"), /nothing to publish/);

    // A failed dry run: no version written, an error annotation, exit 1.
    const before = readFileSync(out, "utf8");
    const failed = cli(["next-version", log, "--exit-status", "1"], env);
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /::error::.*failed/);
    assert.equal(readFileSync(out, "utf8"), before, "nothing new for the builds");

    assert.equal(cli(["next-version"], env).code, 2, "no log");
    assert.equal(cli(["next-version", join(dir, "nope.log")], env).code, 1, "a log that isn't there fails the step");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release: every file CLAUDE.md names, published, is a good release", () => {
  const { release, manifest } = releaseJson();
  assert.deepEqual(checkRelease(release, "1.2.3", { manifest }), []);
  assert.deepEqual(checkRelease(release, "1.2.3"), [], "the manifest check is optional");
});

test("release: the Intel Mac files are added later and are never required", () => {
  const { release, manifest } = releaseJson({
    release: {
      assets: [
        { name: "Afterglow-Setup.exe", size: 4096 },
        { name: "Afterglow-Setup.exe.blockmap", size: 900 },
        { name: "latest.yml", size: 300 },
        { name: "Afterglow-Mac.dmg", size: 5000 },
        { name: "Afterglow-Mac.zip", size: 1234 },
        { name: "latest-mac.json", size: 200 },
      ],
    },
  });
  assert.deepEqual(checkRelease(release, "1.2.3", { manifest }), []);
  assert.deepEqual([...REQUIRED_ASSETS].sort(), [
    "Afterglow-Mac.dmg", "Afterglow-Mac.zip", "Afterglow-Setup.exe", "Afterglow-Setup.exe.blockmap", "latest-mac.json", "latest.yml",
  ]);
  assert.ok(!REQUIRED_ASSETS.some((n) => /Intel/.test(n)), "the Intel download is added by attach-intel");
});

test("release: a missing or empty file, a draft, a prerelease, another release on top", () => {
  const missing = releaseJson();
  missing.release.assets = missing.release.assets.filter((a) => a.name !== "Afterglow-Setup.exe.blockmap");
  assert.deepEqual(checkRelease(missing.release, "1.2.3"), ["missing Afterglow-Setup.exe.blockmap"]);

  const empty = releaseJson();
  empty.release.assets.find((a) => a.name === "Afterglow-Setup.exe").size = 0;
  assert.match(checkRelease(empty.release, "1.2.3")[0], /Afterglow-Setup\.exe has no content \(0 bytes\)/);

  const draft = releaseJson({ release: { isDraft: true } });
  assert.match(checkRelease(draft.release, "1.2.3").join(" / "), /draft/);

  const pre = releaseJson({ release: { isPrerelease: true } });
  assert.match(checkRelease(pre.release, "1.2.3").join(" / "), /prerelease/);

  // The newest release is still the one before: the site's buttons and the
  // updater would find that one instead.
  const behind = releaseJson({ release: { tagName: "v1.2.2" } });
  assert.match(checkRelease(behind.release, "1.2.3")[0], /newest published release is v1\.2\.2, not v1\.2\.3/);

  assert.deepEqual(checkRelease(null, "1.2.3"), ["the newest published release could not be read"]);
});

test("release: latest-mac.json must be one the Mac app accepts, naming the zip that is there", () => {
  const { release } = releaseJson();
  // A manifest for a different version, or with a hash that isn't one.
  assert.match(checkRelease(release, "1.2.3", { manifest: { version: "1.2.2", files: [] } })[0], /not one the Mac app accepts/);
  assert.match(checkRelease(release, "1.2.3", { manifest: {} })[0], /not one the Mac app accepts/);

  // Naming a zip the release does not have, or one of a different size.
  const named = releaseJson({ manifest: { version: "1.2.3", files: [{ arch: "x64", name: "Afterglow-Mac-Intel.zip", size: 10, sha512: sha(Buffer.from("x")) }] } });
  const problems = checkRelease(named.release, "1.2.3", { manifest: named.manifest });
  assert.ok(problems.some((p) => /names no Apple Silicon zip/.test(p)), problems.join(" / "));
  assert.ok(problems.some((p) => /names Afterglow-Mac-Intel\.zip, which the release does not have/.test(p)), problems.join(" / "));

  const wrongSize = releaseJson();
  wrongSize.release.assets.find((a) => a.name === "Afterglow-Mac.zip").size = 99;
  assert.match(checkRelease(wrongSize.release, "1.2.3", { manifest: wrongSize.manifest })[0], /says Afterglow-Mac\.zip is 1234 bytes, the release has 99/);
});

test("release: the command fails on an incomplete release and passes on a complete one", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const { release, manifest } = releaseJson();
    const releasePath = join(dir, "release.json");
    const manifestPath = join(dir, "latest-mac.json");
    writeFileSync(releasePath, JSON.stringify(release));
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.equal(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]).code, 0);
    assert.match(cli(["release", releasePath, "1.2.3"]).stdout, /newest published release/);

    // No blockmap on GitHub: the release is not done.
    release.assets = release.assets.filter((a) => a.name !== "Afterglow-Setup.exe.blockmap");
    writeFileSync(releasePath, JSON.stringify(release));
    const bad = cli(["release", releasePath, "1.2.3"]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /::error::v1\.2\.3 is not published with every file: missing Afterglow-Setup\.exe\.blockmap/);

    assert.equal(cli(["release", releasePath, "1.2"]).code, 2, "a version is required");
    writeFileSync(releasePath, "not json");
    assert.equal(cli(["release", releasePath, "1.2.3"]).code, 1, "gh wrote nothing usable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dev-publish: a newer Afterglow Dev build on the prerelease is never replaced", () => {
  const devYml = (v) => `version: ${v}\nfiles:\n  - url: Afterglow-Dev-Setup.exe\n    sha512: abc\n    size: 10\npath: Afterglow-Dev-Setup.exe\nsha512: abc\n`;
  assert.deepEqual(decideDevPublish(devYml("0.2.1-dev.12"), "0.2.1-dev.11"), { status: "newer", live: "0.2.1-dev.12" });
  assert.deepEqual(decideDevPublish(devYml("0.2.1-dev.7"), "0.2.1-dev.8"), { status: "publish", live: "0.2.1-dev.7" });
  assert.deepEqual(decideDevPublish(devYml("0.2.1-dev.8"), "0.2.1-dev.8"), { status: "publish", live: "0.2.1-dev.8" }, "a re-run of the same run may refresh its files");
  assert.equal(decideDevPublish(devYml("0.3.1-dev.2"), "0.2.1-dev.30").status, "newer", "the next release's dev build is newer too");
  assert.deepEqual(decideDevPublish(null, "0.2.1-dev.8"), { status: "publish", live: null }, "no prerelease yet");
  assert.equal(decideDevPublish("version: nope\n", "0.2.1-dev.8").status, "broken");

  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const live = join(dir, "dev.yml");
    writeFileSync(live, devYml("0.2.1-dev.12"));
    assert.equal(cli(["dev-publish", live, "0.2.1-dev.11"]).code, 3, "nothing to do");
    assert.equal(cli(["dev-publish", live, "0.2.1-dev.13"]).code, 0, "newer: publish");
    assert.equal(cli(["dev-publish", join(dir, "nope.yml"), "0.2.1-dev.13"]).code, 0, "no dev.yml yet: publish");
    writeFileSync(live, "version: nope\n");
    assert.equal(cli(["dev-publish", live, "0.2.1-dev.13"]).code, 1, "a dev.yml that can't be used fails the run");
    assert.equal(cli(["dev-publish", live, "1.2.3"]).code, 2, "only a dev version");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("release.yml: the version comes from a dry run whose failure is not 'nothing to publish'", () => {
  const wf = read(".github/workflows/release.yml");
  const version = wf.slice(wf.indexOf("  version:"), wf.indexOf("  build-windows:"));
  assert.doesNotMatch(version, /\|\s*tee/, "a pipeline would hide semantic-release's exit status");
  assert.match(version, /--exit-status/);
  assert.match(version, /release-check\.mjs next-version/);
  assert.match(version, /version: \$\{\{ steps\.next\.outputs\.version \}\}/);
});

test("release.yml: the release is checked on GitHub, not by what the log says", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  assert.doesNotMatch(publish, /grep -q "Published release/, "a log line is not the release");
  assert.doesNotMatch(publish, /\|\s*tee/);
  assert.match(publish, /gh release view .*--json tagName,isDraft,isPrerelease,assets/);
  assert.match(publish, /gh release download "v\$VERSION" --pattern latest-mac\.json/);
  assert.match(publish, /release-check\.mjs release release-check\/release\.json "\$VERSION" --manifest release-check\/latest-mac\.json/);
  assert.ok(publish.indexOf("release-check.mjs release ") > publish.indexOf("semantic-release"), "after it publishes");
  assert.doesNotMatch(publish, /build-mac-intel|Afterglow-Mac-Intel/, "the Intel files never hold the release back");

  // The names are CLAUDE.md's, and the release's own asset list agrees.
  const assets = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1].assets.map((a) => a.path.replace("release-files/", ""));
  assert.deepEqual([...assets].sort(), [...REQUIRED_ASSETS].sort());
});

test("dev-build.yml: the Windows job compares with the build on the prerelease too", () => {
  const wf = read(".github/workflows/dev-build.yml");
  const win = wf.slice(wf.indexOf("\n  build:\n"), wf.indexOf("\n  build-mac:\n"));
  assert.match(win, /gh release download dev-build --pattern dev\.yml/);
  assert.match(win, /release-check\.mjs dev-publish live\/dev\.yml \$v/);
  assert.match(win, /\$LASTEXITCODE -eq 3/, "a newer build on the prerelease is not an error");
  const check = win.indexOf("dev-publish live/dev.yml");
  const upload = win.indexOf("gh release upload dev-build packaging/out/Afterglow-Dev-Setup.exe");
  assert.ok(check > 0 && check < upload, "checked before anything is replaced");
});

test("windows-build.yml: no pytest flags for folders that hold no Python tests", () => {
  const wf = read(".github/workflows/windows-build.yml");
  assert.match(wf, /pytest -q/);
  assert.doesNotMatch(wf, /--ignore=/);
});

test("tests.yml: the ordinary run exercises the pinned set the builds bundle", () => {
  const wf = read(".github/workflows/tests.yml");
  const job = wf.slice(wf.indexOf("  python-frozen:"), wf.indexOf("  javascript:"));
  assert.match(job, /runs-on: windows-latest/, "the set has Windows-only packages");
  assert.match(job, /pip install -r packaging\/requirements-build\.txt/);
  assert.match(job, /cache-dependency-path: packaging\/requirements-build\.txt/);
  assert.match(job, /python -m pytest/);
  const pinned = read("packaging/requirements-build.txt");
  for (const name of ["fastapi==", "starlette==", "numpy==", "pyinstaller=="]) assert.ok(pinned.includes(name), name);
});

test("the bug form asks for the version the app shows, not one in the file names", () => {
  const form = read(".github/ISSUE_TEMPLATE/bug_report.yml");
  assert.doesNotMatch(form, /in the downloaded file's name/);
  assert.match(form, /id: version/);
  assert.match(form, /Settings/);
  assert.match(form, /Updates/);
});
