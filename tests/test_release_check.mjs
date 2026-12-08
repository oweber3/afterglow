// The checks that decide whether a release or a dev build publishes
// (packaging/release-check.mjs): the dry run's version, the files about to be
// uploaded, the release on GitHub itself, and the newer-build comparison for
// Afterglow Dev.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync, renameSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  REQUIRED_ASSETS, readNextVersion, decideNextVersion, checkLocalFiles, checkRelease, readRelease,
  devRun, compareDevBuilds, fetchLiveDevYml, decideDevPublish,
} from "../packaging/release-check.mjs";
import { prepare, prepareMac } from "../packaging/updater-files.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// semantic-release --dry-run, as signale prints it (the leading timestamp and
// the "› ℹ" marker are what the old workflow's log parsing had to skip).
const versionLog = (v) => `[7:02:11 PM] [semantic-release] › ℹ  Start semantic-release analysis\n[7:02:12 PM] [semantic-release] › ℹ  The next release version is ${v}\n`;
const nothingLog = `[7:02:11 PM] [semantic-release] › ℹ  Start semantic-release analysis\n[7:02:12 PM] [semantic-release] › ℹ  There are no relevant changes, so no new version is released.\n`;
// The commit analyzer prints every commit subject in a line of its own, so a
// subject that reads like the version line is in the log too.
const decoySubject = "docs: The next release version is 9.9.9";
const decoyLog = (v) => [
  "[7:02:11 PM] [semantic-release] › ℹ  Start semantic-release analysis",
  `[7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  Analyzing commit: ${decoySubject}`,
  "[7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  Analyzing commit: [semantic-release] › ℹ  The next release version is 8.8.8",
  `[7:02:13 PM] [semantic-release] › ℹ  The next release version is ${v}`,
  "",
].join("\n");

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

// A release folder as release.yml builds it, made by updater-files.mjs itself:
// the installer, its .blockmap, latest.yml, the Mac zip, latest-mac.json and the
// disk image.
function releaseFolder(version = "1.2.3") {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-files-"));
  const exe = Buffer.alloc(4096, 2);
  writeFileSync(join(dir, `Afterglow-Setup-${version}.exe`), exe);
  writeFileSync(join(dir, `Afterglow-Setup-${version}.exe.blockmap`), Buffer.alloc(900, 3));
  const hash = sha(exe);
  writeFileSync(
    join(dir, "latest.yml"),
    `version: ${version}\nfiles:\n  - url: Afterglow-Setup-${version}.exe\n    sha512: ${hash}\n    size: ${exe.length}\npath: Afterglow-Setup-${version}.exe\nsha512: ${hash}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`,
  );
  assert.deepEqual(prepare(dir, version), [], "updater-files.mjs makes the Windows side");
  writeFileSync(join(dir, `Afterglow-${version}-arm64-mac.zip`), Buffer.alloc(1234, 1));
  assert.deepEqual(prepareMac(dir, version), [], "updater-files.mjs makes the Mac side");
  writeFileSync(join(dir, `Afterglow-${version}-arm64.dmg`), Buffer.alloc(5000, 4));
  renameSync(join(dir, `Afterglow-${version}-arm64.dmg`), join(dir, "Afterglow-Mac.dmg"));
  return dir;
}

// -- next version ---------------------------------------------------------------

test("next-version: the version semantic-release picked from the commits", () => {
  assert.deepEqual(readNextVersion(versionLog("0.0.7")), { version: "0.0.7", nothingToPublish: false, problem: null });
  assert.deepEqual(readNextVersion(versionLog("1.4.0")), { version: "1.4.0", nothingToPublish: false, problem: null });
  assert.deepEqual(decideNextVersion({ exitStatus: 0, log: versionLog("1.4.0") }), { ok: true, version: "1.4.0", problem: null });
});

test("next-version: a commit subject that reads like the version line never wins", () => {
  // The commit analyzer prints `Analyzing commit: docs: The next release version
  // is 9.9.9`, and a parser that takes the first version-shaped text in the log
  // picked 9.9.9: every build then carried a version no tag has.
  assert.equal(readNextVersion(decoyLog("0.4.1")).version, "0.4.1");
  assert.deepEqual(decideNextVersion({ log: decoyLog("0.4.1") }), { ok: true, version: "0.4.1", problem: null });

  // Even a subject written as a whole logger line stays a subject: the plugin's
  // own name sits between the two, so that line is never semantic-release's.
  assert.equal(readNextVersion(decoyLog("0.4.1")).version, "0.4.1", "8.8.8 in the decoy subject is not the version");

  // "Nothing to publish" is the other half of the same hole: a subject like
  // `docs: There are no relevant changes, so no new version is released` used to
  // make a release that was coming look like one that wasn't.
  const nothingSubject = "Analyzing commit: docs: There are no relevant changes, so no new version is released";
  const nothingLine = `[7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  ${nothingSubject}\n`;
  assert.deepEqual(readNextVersion(`${nothingLine}[7:02:13 PM] [semantic-release] › ℹ  The next release version is 0.4.1\n`), { version: "0.4.1", nothingToPublish: false, problem: null });
  assert.equal(decideNextVersion({ log: nothingLine }).ok, false, "a commit subject cannot say there is nothing to release");

  // Decoys and no real line: nothing to go on, so the run fails rather than
  // building 9.9.9 or calling it "nothing to publish".
  const onlyDecoys = `[7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  Analyzing commit: ${decoySubject}\n`;
  assert.deepEqual(readNextVersion(onlyDecoys), { version: null, nothingToPublish: false, problem: null });
  const decided = decideNextVersion({ log: onlyDecoys });
  assert.equal(decided.ok, false);
  assert.match(decided.problem, /neither named a version/);
});

test("next-version: two versions in the log is a failure, not a coin toss", () => {
  const both = `${versionLog("0.4.1")}[7:02:14 PM] [semantic-release] › ℹ  The next release version is 0.5.0\n`;
  const read2 = readNextVersion(both);
  assert.equal(read2.version, null);
  assert.match(read2.problem, /more than one version \(0\.4\.1, 0\.5\.0\)/);
  const decided = decideNextVersion({ log: both });
  assert.equal(decided.ok, false);
  assert.match(decided.problem, /more than one version/);
  assert.equal(decided.version, "", "no version, so nothing is built or tagged");

  // The same line twice is the same version, which is not ambiguous.
  assert.equal(readNextVersion(`${versionLog("0.4.1")}[7:02:14 PM] [semantic-release] › ℹ  The next release version is 0.4.1\n`).version, "0.4.1");
});

test("next-version: nothing to publish only when semantic-release says so", () => {
  assert.deepEqual(readNextVersion(nothingLog), { version: null, nothingToPublish: true, problem: null });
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

test("next-version: what it will publish has to be what the builds were stamped with", () => {
  // release.yml's publish job: the binaries carry `version`, so semantic-release
  // publishing anything else must stop before the tag exists.
  assert.deepEqual(decideNextVersion({ log: decoyLog("0.4.1"), expect: "0.4.1" }), { ok: true, version: "0.4.1", problem: null });

  const other = decideNextVersion({ log: decoyLog("0.4.1"), expect: "0.4.2" });
  assert.equal(other.ok, false);
  assert.match(other.problem, /about to publish 0\.4\.1, but the builds were stamped with 0\.4\.2/);
  assert.equal(other.version, "");

  // A decoy cannot satisfy --expect either.
  const decoyOnly = decideNextVersion({ log: decoyLog("9.9.9").replace(/\[7:02:13 PM\].*\n/, ""), expect: "9.9.9" });
  assert.equal(decoyOnly.ok, false, "the subject says 9.9.9, semantic-release did not");

  // Nothing to publish is a mismatch too: the builds are for a version that is not coming.
  const nothing = decideNextVersion({ log: nothingLog, expect: "0.4.1" });
  assert.equal(nothing.ok, false);
  assert.match(nothing.problem, /nothing to publish, but the builds were stamped with 0\.4\.1/);
});

test("next-version: the command writes the version for the builds and fails loudly otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const out = join(dir, "output");
    const summary = join(dir, "summary");
    const log = join(dir, "release-dry-run.log");
    writeFileSync(out, "");
    writeFileSync(summary, "");
    const env = { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary };
    writeFileSync(log, decoyLog("0.4.1"));
    assert.equal(cli(["next-version", log, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=0.4.1\n");
    assert.match(readFileSync(summary, "utf8"), /Next release: v0\.4\.1/);

    // The publish job's check: the same version, or the run stops.
    assert.equal(cli(["next-version", log, "--exit-status", "0", "--expect", "0.4.1"], env).code, 0);
    assert.match(readFileSync(summary, "utf8"), /the version the builds were stamped with/);
    const wrong = cli(["next-version", log, "--exit-status", "0", "--expect", "0.4.9"], env);
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /::error::semantic-release is about to publish 0\.4\.1, but the builds were stamped with 0\.4\.9/);

    writeFileSync(log, nothingLog);
    writeFileSync(out, "");
    assert.equal(cli(["next-version", log, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=\n", "an empty version skips the builds");
    assert.match(readFileSync(summary, "utf8"), /nothing to publish/);
    assert.equal(cli(["next-version", log, "--exit-status", "0", "--expect", "0.4.1"], env).code, 1, "nothing to publish is not the stamped version");

    // A failed dry run: no version written, an error annotation, exit 1.
    const before = readFileSync(out, "utf8");
    const failed = cli(["next-version", log, "--exit-status", "1"], env);
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /::error::.*failed/);
    assert.equal(readFileSync(out, "utf8"), before, "nothing new for the builds");

    assert.equal(cli(["next-version"], env).code, 2, "no log");
    assert.equal(cli(["next-version", log, "--expect"], env).code, 2, "--expect needs a version");
    assert.equal(cli(["next-version", join(dir, "nope.log")], env).code, 1, "a log that isn't there fails the step");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- the files about to be uploaded ---------------------------------------------

test("local: a release folder with every file and both manifests agreeing is ready", () => {
  const dir = releaseFolder();
  try {
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), []);
    assert.equal(cli(["local", dir, "1.2.3"]).code, 0);
    assert.equal(cli(["local", dir, "1.2.4"]).code, 1, "the manifests are for another version");
    assert.equal(cli(["local", dir]).code, 2, "a version is required");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local: a missing or empty file is caught before anything is published", () => {
  const dir = releaseFolder();
  try {
    unlinkSync(join(dir, "Afterglow-Mac.dmg"));
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), ["Afterglow-Mac.dmg is missing or empty"]);

    writeFileSync(join(dir, "Afterglow-Setup.exe.blockmap"), Buffer.alloc(0));
    assert.ok(checkLocalFiles(dir, "1.2.3").includes("Afterglow-Setup.exe.blockmap is missing or empty"));

    const run = cli(["local", dir, "1.2.3"]);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /::error::.*Afterglow-Mac\.dmg is missing or empty/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local: latest.yml must agree with the installer next to it", () => {
  const dir = releaseFolder();
  try {
    writeFileSync(join(dir, "Afterglow-Setup.exe"), Buffer.alloc(4096, 7)); // same size, other bytes
    const problems = checkLocalFiles(dir, "1.2.3");
    assert.ok(problems.includes("latest.yml: sha512 does not match the file"), problems.join(" / "));
    assert.ok(problems.includes("latest.yml: files.sha512 does not match the file"), problems.join(" / "));

    // A latest.yml for another version: the updater would offer an update to a
    // version that is not there.
    const yml = readFileSync(join(dir, "latest.yml"), "utf8").replace(/^version: .*$/m, "version: 1.2.2");
    writeFileSync(join(dir, "latest.yml"), yml);
    assert.ok(checkLocalFiles(dir, "1.2.3").some((p) => /latest\.yml: version is 1\.2\.2, expected 1\.2\.3/.test(p)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local: latest-mac.json must be one the app accepts, and match its zip", () => {
  const dir = releaseFolder();
  try {
    const path = join(dir, "latest-mac.json");
    const good = JSON.parse(readFileSync(path, "utf8"));

    // A hash that is a hash but not this file's: the Mac app would refuse the
    // download, and the release would be the one every Mac tries.
    const wrongHash = structuredClone(good);
    wrongHash.files[0].sha512 = `${good.files[0].sha512[0] === "A" ? "B" : "A"}${good.files[0].sha512.slice(1)}`;
    writeFileSync(path, JSON.stringify(wrongHash));
    assert.ok(checkLocalFiles(dir, "1.2.3").some((p) => /the SHA-512 latest-mac\.json has for Afterglow-Mac\.zip does not match the file/.test(p)));

    const wrongSize = structuredClone(good);
    wrongSize.files[0].size += 1;
    writeFileSync(path, JSON.stringify(wrongSize));
    assert.ok(checkLocalFiles(dir, "1.2.3").some((p) => /says Afterglow-Mac\.zip is 1235 bytes, the file is 1234/.test(p)));

    // Not the app's shape at all, and a manifest naming a zip that isn't here.
    writeFileSync(path, "{ not json");
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), ["latest-mac.json is not one the Mac app accepts for 1.2.3"]);
    writeFileSync(path, JSON.stringify({ version: "1.2.3", files: [{ arch: "x64", name: "Afterglow-Mac.zip", size: 1, sha512: sha(Buffer.from("x")) }] }));
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), ["latest-mac.json is not one the Mac app accepts for 1.2.3"]);

    writeFileSync(path, JSON.stringify(good));
    unlinkSync(join(dir, "Afterglow-Mac.zip"));
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), [
      "Afterglow-Mac.zip is missing or empty",
      "latest-mac.json names Afterglow-Mac.zip, which is not here",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- the release on GitHub ------------------------------------------------------

test("release: every file CLAUDE.md names, published, is a good release", () => {
  const { release, manifest } = releaseJson();
  assert.deepEqual(checkRelease(release, "1.2.3", { manifest }), []);
  assert.deepEqual(checkRelease(release, "1.2.3"), [], "the manifest check is optional in the function, never in the command");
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
  // While it is being filled: the same release, every file looked at, draft allowed.
  assert.deepEqual(checkRelease(draft.release, "1.2.3", { allowDraft: true }), []);
  draft.release.assets = draft.release.assets.filter((a) => a.name !== "latest-mac.json");
  assert.deepEqual(checkRelease(draft.release, "1.2.3", { allowDraft: true }), ["missing latest-mac.json"], "a draft is still checked");

  const pre = releaseJson({ release: { isPrerelease: true } });
  assert.match(checkRelease(pre.release, "1.2.3").join(" / "), /prerelease/);

  // The newest release is still the one before: the site's buttons and the
  // updater would find that one instead.
  const behind = releaseJson({ release: { tagName: "v1.2.2" } });
  assert.match(checkRelease(behind.release, "1.2.3")[0], /newest published release is v1\.2\.2, not v1\.2\.3/);

  assert.deepEqual(checkRelease(null, "1.2.3"), ["the release on GitHub could not be read"]);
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

test("release: the list GitHub's API prints is read too, drafts included", () => {
  const { release } = releaseJson();
  // `gh api repos/<owner>/<repo>/releases` uses GitHub's own field names, and is
  // the way to see a draft: asked by tag, a draft can answer 404.
  const list = [
    { tag_name: "v1.2.4", draft: true, prerelease: false, assets: [] },
    { tag_name: "v1.2.3", draft: true, prerelease: false, assets: release.assets },
    { tag_name: "v1.2.2", draft: false, prerelease: false, assets: [] },
  ];
  const found = readRelease(list, "1.2.3");
  assert.equal(found.problem, null);
  assert.equal(found.release.isDraft, true, "the draft is what the check has to see");
  assert.deepEqual(found.release, { ...release, isDraft: true });

  const notYet = readRelease(list, "1.2.5");
  assert.equal(notYet.release, null);
  assert.match(notYet.problem, /there is no release for v1\.2\.5 on GitHub/);

  // One release from `gh release view --json ...`: already the right shape.
  assert.deepEqual(readRelease(release, "1.2.3").release, release);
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
    assert.match(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]).stdout, /is the release and it is published/);

    // No manifest: the download failed, so there is no checking it. Never a pass.
    const noManifest = cli(["release", releasePath, "1.2.3"]);
    assert.equal(noManifest.code, 2);
    assert.match(noManifest.stderr, /--manifest/);

    const missingFile = cli(["release", releasePath, "1.2.3", "--manifest", join(dir, "nope.json")]);
    assert.equal(missingFile.code, 1);
    assert.match(missingFile.stderr, /latest-mac\.json must be read from the release/);

    // A failed download that left half a file behind is not a manifest either.
    writeFileSync(join(dir, "half.json"), '{"version": "1.2.3", "files": [');
    const malformed = cli(["release", releasePath, "1.2.3", "--manifest", join(dir, "half.json")]);
    assert.equal(malformed.code, 1);
    assert.match(malformed.stderr, /half\.json is not JSON/);

    // A manifest that points at the wrong zip, or the wrong size.
    writeFileSync(join(dir, "other.json"), JSON.stringify({ version: "1.2.3", files: [{ arch: "arm64", name: "Afterglow-Mac-Intel.zip", size: 1234, sha512: sha(Buffer.alloc(1234, 1)) }] }));
    const wrongZip = cli(["release", releasePath, "1.2.3", "--manifest", join(dir, "other.json")]);
    assert.equal(wrongZip.code, 1);
    assert.match(wrongZip.stderr, /not one the Mac app accepts for 1\.2\.3/);

    const wrongSize = releaseJson();
    wrongSize.release.assets.find((a) => a.name === "Afterglow-Mac.zip").size = 10;
    writeFileSync(releasePath, JSON.stringify(wrongSize.release));
    const size = cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]);
    assert.equal(size.code, 1);
    assert.match(size.stderr, /says Afterglow-Mac\.zip is 1234 bytes, the release has 10/);

    // A draft, on purpose (the step before it is published), and without the flag.
    const draft = releaseJson({ release: { isDraft: true } });
    writeFileSync(releasePath, JSON.stringify(draft.release));
    assert.equal(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]).code, 1);
    assert.equal(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath, "--allow-draft"]).code, 0);

    // No blockmap on GitHub: the release is not done.
    const noBlockmap = releaseJson();
    noBlockmap.release.assets = noBlockmap.release.assets.filter((a) => a.name !== "Afterglow-Setup.exe.blockmap");
    writeFileSync(releasePath, JSON.stringify(noBlockmap.release));
    const bad = cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /::error::v1\.2\.3 is not published with every file: missing Afterglow-Setup\.exe\.blockmap/);

    assert.equal(cli(["release", releasePath, "1.2"]).code, 2, "a version is required");
    writeFileSync(releasePath, "not json");
    assert.equal(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]).code, 1, "GitHub wrote nothing usable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- Afterglow Dev: which build is newer ----------------------------------------

const devYml = (v) => `version: ${v}\nfiles:\n  - url: Afterglow-Dev-Setup.exe\n    sha512: abc\n    size: 10\npath: Afterglow-Dev-Setup.exe\nsha512: abc\n`;

const reply = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  async json() {
    if (body && typeof body === "object") return body;
    throw new Error("not JSON");
  },
  async text() {
    if (typeof body === "string") return body;
    throw new Error("no text");
  },
});

const API_TAG = "https://api.github.com/repos/oweber3/afterglow/releases/tags/dev-build";
const ASSET = "https://api.github.com/repos/oweber3/afterglow/releases/assets/7";

// The two answers GitHub gives, plus the failures the job must not take for
// "nothing there".
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    for (const [match, answer] of routes) {
      if (String(url).includes(match)) {
        if (answer instanceof Error) throw answer;
        return typeof answer === "function" ? answer(String(url)) : answer;
      }
    }
    throw new Error(`no fake for ${url}`);
  };
  fn.calls = calls;
  return fn;
}

test("dev-publish: builds are compared by run number, not by the version in front", () => {
  // 0.2.2-dev.99 is run 99 of a dev build above 0.2.2; 0.2.1-dev.100 is run 100,
  // above 0.2.1. Comparing them as versions says 0.2.2 is newer and lets an older
  // run replace a newer build.
  assert.deepEqual(compareDevBuilds("0.2.1-dev.100", "0.2.2-dev.99"), { status: "newer", live: "0.2.1-dev.100" });
  assert.deepEqual(compareDevBuilds("0.2.2-dev.99", "0.2.1-dev.100"), { status: "publish", live: "0.2.2-dev.99" });

  assert.deepEqual(compareDevBuilds("0.2.1-dev.12", "0.2.1-dev.11"), { status: "newer", live: "0.2.1-dev.12" });
  assert.deepEqual(compareDevBuilds("0.2.1-dev.7", "0.2.1-dev.8"), { status: "publish", live: "0.2.1-dev.7" });
  assert.deepEqual(compareDevBuilds("0.2.1-dev.8", "0.2.1-dev.8"), { status: "publish", live: "0.2.1-dev.8" }, "a re-run of the same run may refresh its files");
  assert.equal(compareDevBuilds(null, "0.2.1-dev.8").status, "broken");
  assert.equal(compareDevBuilds("1.2.3", "0.2.1-dev.8").status, "broken", "a stable version on the prerelease cannot be compared");

  assert.equal(devRun("0.2.1-dev.100"), 100);
  assert.equal(devRun("v0.2.1-dev.100"), null, "the version is never given a v here");
  assert.equal(devRun("0.2.1"), null);
});

test("dev-publish: no prerelease, or no dev.yml on it, is a confirmed nothing", async () => {
  const noRelease = fakeFetch([[API_TAG, reply(404, { message: "Not Found" })]]);
  assert.deepEqual(await fetchLiveDevYml({ fetchFn: noRelease, repo: "oweber3/afterglow" }), { liveYml: null, problem: null });
  assert.deepEqual(await decideDevPublish({ fetchFn: noRelease, repo: "oweber3/afterglow", version: "0.2.1-dev.8" }), { status: "publish", live: null, problem: null });

  // The release is there, the asset is not: also nothing to compare against.
  const noAsset = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "Afterglow-Dev-Setup.exe", url: ASSET }] })]]);
  assert.deepEqual(await decideDevPublish({ fetchFn: noAsset, repo: "oweber3/afterglow", version: "0.2.1-dev.8" }), { status: "publish", live: null, problem: null });
});

test("dev-publish: a read that failed is never 'nothing there'", async () => {
  const failures = [
    ["the listing answered 500", [[API_TAG, reply(500, { message: "boom" })]]],
    ["the network went away", [[API_TAG, new Error("fetch failed")]]],
    ["the listing is not JSON", [[API_TAG, reply(200, "not json")]]],
    ["the listing has no assets", [[API_TAG, reply(200, { name: "dev-build" })]]],
    ["dev.yml has no URL", [[API_TAG, reply(200, { assets: [{ name: "dev.yml" }] })]]],
    ["the download answered 500", [[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, reply(500, "")]]],
    ["the download failed", [[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, new Error("ECONNRESET")]]],
    ["the file went missing between listing and download", [[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, reply(404, "")]]],
  ];
  for (const [what, routes] of failures) {
    const decision = await decideDevPublish({ fetchFn: fakeFetch(routes), repo: "oweber3/afterglow", version: "0.2.1-dev.8" });
    assert.equal(decision.status, "failed", `${what} must not publish`);
    assert.equal(decision.live, null);
    assert.ok(decision.problem && decision.problem.length > 0, `${what}: says why`);
  }

  // Nothing is published on an unreadable dev.yml either.
  const broken = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, reply(200, "version: nope\n")]]);
  assert.equal((await decideDevPublish({ fetchFn: broken, repo: "oweber3/afterglow", version: "0.2.1-dev.8" })).status, "broken");
});

test("dev-publish: the build on the prerelease decides, with the token when there is one", async () => {
  const newer = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, reply(200, devYml("0.2.1-dev.100"))]]);
  assert.deepEqual(
    await decideDevPublish({ fetchFn: newer, repo: "oweber3/afterglow", version: "0.2.2-dev.99" }),
    { status: "newer", live: "0.2.1-dev.100", problem: null },
    "an older run's job leaves a newer build alone",
  );

  const token = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "dev.yml", url: ASSET }] })], [ASSET, reply(200, devYml("0.2.1-dev.7"))]]);
  const decision = await decideDevPublish({ fetchFn: token, repo: "oweber3/afterglow", token: "tok", version: "0.2.1-dev.8" });
  assert.deepEqual(decision, { status: "publish", live: "0.2.1-dev.7", problem: null });
  assert.equal(token.calls[0].opts.headers.Authorization, "Bearer tok");
  assert.equal(token.calls[1].opts.headers.Authorization, "Bearer tok", "the asset read is authenticated too");
  assert.match(token.calls[0].url, /repos\/oweber3\/afterglow\/releases\/tags\/dev-build$/);
});

test("dev-publish: the command takes a version and a repo, and nothing else", () => {
  const bad = cli(["dev-publish", "1.2.3", "--repo", "oweber3/afterglow"]);
  assert.equal(bad.code, 2, "only a dev version");
  assert.equal(cli(["dev-publish", "0.2.1-dev.8", "--repo", "nope"]).code, 2, "a repo, not a word");
  assert.equal(cli(["dev-publish"]).code, 2);
});

// -- the workflows that run all this --------------------------------------------

test("release.yml: the version comes from a dry run whose failure is not 'nothing to publish'", () => {
  const wf = read(".github/workflows/release.yml");
  const version = wf.slice(wf.indexOf("  version:"), wf.indexOf("  build-windows:"));
  assert.doesNotMatch(version, /\|\s*tee/, "a pipeline would hide semantic-release's exit status");
  assert.match(version, /--exit-status/);
  assert.match(version, /release-check\.mjs next-version/);
  assert.match(version, /version: \$\{\{ steps\.next\.outputs\.version \}\}/);
});

test("release.yml: nothing is tagged for a version the builds do not carry", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  assert.match(publish, /release-check\.mjs next-version release-dry-run\.log --exit-status "\$status" --expect "\$EXPECTED"/);
  assert.ok(publish.indexOf("--expect") < publish.indexOf("semantic-release > release.log"), "checked before the real run tags anything");
});

test("release.yml: every file is checked locally, then on GitHub, before it is published", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));

  // The six files, and the manifests agreeing with them, before semantic-release.
  assert.match(publish, /release-check\.mjs local release-files "\$VERSION"/);
  assert.ok(publish.indexOf("release-check.mjs local release-files") < publish.indexOf("semantic-release > release.log"));

  // The release is a draft (draftRelease in .releaserc.json) until all of it is
  // there, and only then published.
  assert.equal(JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1].draftRelease, true);
  assert.match(publish, /gh api "repos\/\$GITHUB_REPOSITORY\/releases\?per_page=20"/, "the list is the way to see a draft");
  assert.match(publish, /release-check\.mjs release release-draft\.json "\$VERSION" --manifest release-files\/latest-mac\.json --allow-draft/);
  assert.match(publish, /gh api -X PATCH "repos\/\$GITHUB_REPOSITORY\/releases\/\$\(cat release-id\.txt\)" -F draft=false/);
  assert.ok(publish.indexOf("--allow-draft") < publish.indexOf("-F draft=false"), "verified while a draft, published after");
});

test("release.yml: a manifest that could not be downloaded fails the run", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  // The old step swallowed the download error and then checked the release
  // without the manifest, which passed.
  const download = publish.slice(publish.indexOf('gh release download "v$VERSION" --pattern latest-mac.json'));
  const firstLine = download.slice(0, download.indexOf("\n"));
  assert.doesNotMatch(firstLine, /\|\|\s*true/, "a failed download is not a skipped check");
  assert.match(firstLine, /^gh release download "v\$VERSION" --pattern latest-mac\.json/);
  assert.match(publish, /if ! gh release download "v\$VERSION" --pattern latest-mac\.json/, "and it is retried, not passed over");
  assert.doesNotMatch(publish, /if \[ -s release-check\/latest-mac\.json \]/, "there is no metadata-only pass any more");
  assert.match(publish, /--manifest release-check\/latest-mac\.json/, "the published release is checked with the manifest it has");
  assert.match(publish, /for attempt in 1 2 3 4 5 6/);
  assert.match(publish, /release-check\.mjs release release-check\/release\.json "\$VERSION" --manifest release-check\/latest-mac\.json/, "the release is checked on GitHub, not by what the log says");
  assert.doesNotMatch(publish, /grep -q "Published release/, "a log line is not the release");
  assert.match(publish, /gh release view .*--json tagName,isDraft,isPrerelease,assets/);
  assert.ok(publish.indexOf("release-check.mjs release release-check/release.json") > publish.indexOf("semantic-release > release.log"), "after it publishes");
  assert.doesNotMatch(publish, /build-mac-intel|Afterglow-Mac-Intel/, "the Intel files never hold the release back");

  // The names are CLAUDE.md's, and the release's own asset list agrees.
  const assets = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1].assets.map((a) => a.path.replace("release-files/", ""));
  assert.deepEqual([...assets].sort(), [...REQUIRED_ASSETS].sort());
});

test("dev-build.yml: the Windows job compares with the build on the prerelease too", () => {
  const wf = read(".github/workflows/dev-build.yml");
  const win = wf.slice(wf.indexOf("\n  build:\n"), wf.indexOf("\n  build-mac:\n"));
  // Read from GitHub, not from a file a failed download left behind: a file that
  // is not there is not the same as dev.yml not being there.
  assert.doesNotMatch(win, /gh release download dev-build --pattern dev\.yml/, "a failed download looked like 'no dev.yml yet'");
  assert.doesNotMatch(win, /Test-Path live\/dev\.yml/);
  assert.match(win, /release-check\.mjs dev-publish "\$v" --repo \$env:GITHUB_REPOSITORY/);
  assert.match(win, /\$decision = \$LASTEXITCODE/);
  assert.match(win, /\$decision -eq 3/, "a newer build on the prerelease is not an error");
  assert.match(win, /\$decision -ne 0/, "and a read that failed is");
  assert.match(win, /for \(\$i = 1; \$i -le 3; \$i\+\+\)/, "a failed read is retried before it fails the run");
  const check = win.indexOf("dev-publish");
  const upload = win.indexOf("gh release upload dev-build packaging/out/Afterglow-Dev-Setup.exe");
  assert.ok(check > 0 && check < upload, "checked before anything is replaced");
});

test("tests.yml: the frozen set and pytest are installed in one pip call", () => {
  const wf = read(".github/workflows/tests.yml");
  const job = wf.slice(wf.indexOf("  python-frozen:"), wf.indexOf("  javascript:"));
  assert.match(job, /python -m pip install -r packaging\/requirements-build\.txt pytest\b/, "one invocation: the first failure is not masked");
  assert.equal((job.match(/-m pip install/g) || []).length, 1);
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
