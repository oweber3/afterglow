// The checks that decide whether a release or a dev build publishes
// (packaging/release-check.mjs), the plugin that tells them the version
// (packaging/semrel-version.cjs), and the workflows that run them.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, writeFileSync, readFileSync, rmSync, unlinkSync, renameSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import {
  REQUIRED_ASSETS, SUMS_NAME, sumsText, writeSums, parseSums, readVersionFile, decideNextVersion,
  checkLocalFiles, checkRelease, readRelease,
  compareAssets, checkDraftLatestYml, checkDraft, fetchDraftManifests, publishDraftRelease,
  attachIntel, checkIntel,
  previousReleaseTag, fixedNumbers, postComment, devRun, compareDevBuilds, fetchLiveDevYml, decideDevPublish,
} from "../packaging/release-check.mjs";
import { prepare, prepareMac, MAC_MANIFEST, FINAL_NAME } from "../packaging/updater-files.mjs";

const require = createRequire(import.meta.url);
const semrelVersion = require("../packaging/semrel-version.cjs");
// The parser the Mac app reads latest-mac.json with.
const { parseMacManifest } = require("../electron/lib/updates.js");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

// What packaging/semrel-version.cjs writes: one line, the version or "none".
const NONE_FILE = "none\n";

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
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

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
    release: { id: 4242, tagName: "v1.2.3", isDraft: false, isPrerelease: false, assets, ...(over.release || {}) },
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

test("next-version: the version the plugin wrote", () => {
  assert.deepEqual(readVersionFile("0.0.7\n"), { version: "0.0.7", nothingToPublish: false, problem: null });
  assert.deepEqual(readVersionFile("1.4.0"), { version: "1.4.0", nothingToPublish: false, problem: null });
  assert.deepEqual(readVersionFile("1.4.0\r\n"), { version: "1.4.0", nothingToPublish: false, problem: null });
  assert.deepEqual(decideNextVersion({ exitStatus: 0, text: "1.4.0\n" }), { ok: true, version: "1.4.0", problem: null });

  // The log is not read at all any more, so a commit subject written to look like the
  // log's version line has nothing to win: the file holds a version or it does not.
  const subject = "docs: The next release version is 9.9.9";
  assert.deepEqual(readVersionFile(`${subject}\n`), {
    version: null,
    nothingToPublish: false,
    problem: `the version file says "${subject}", which is neither a version nor "none"`,
  });
  assert.equal(decideNextVersion({ exitStatus: 0, text: `${subject}\n` }).ok, false);
});

test("next-version: \"none\" is the only way to say there is nothing to publish", () => {
  assert.deepEqual(readVersionFile(NONE_FILE), { version: null, nothingToPublish: true, problem: null });
  assert.deepEqual(decideNextVersion({ exitStatus: 0, text: NONE_FILE }), { ok: true, version: "", problem: null });
  assert.equal(decideNextVersion({ exitStatus: 0, text: "none" }).version, "", "no newline is the same thing");
});

test("next-version: no file, an empty one or two versions is a failure, never 'nothing to publish'", () => {
  // The plugin writes "none" as soon as the pipeline starts, so a file that is not
  // there at all means it never ran: semantic-release failed before it, or the plugin
  // is not in .releaserc.json any more. An empty version skips every build, so this
  // must not read as a quiet "nothing to publish".
  const missing = decideNextVersion({ exitStatus: 0, text: null });
  assert.equal(missing.ok, false);
  assert.match(missing.problem, /never wrote its version file/);
  assert.equal(missing.version, "");

  const empty = decideNextVersion({ exitStatus: 0, text: "\n \n" });
  assert.equal(empty.ok, false);
  assert.match(empty.problem, /empty/);

  const two = decideNextVersion({ exitStatus: 0, text: "1.2.3\n1.2.4\n" });
  assert.equal(two.ok, false);
  assert.match(two.problem, /more than one line \(1\.2\.3 \| 1\.2\.4\)/);
});

test("next-version: a failed run is a failure, not 'nothing to publish'", () => {
  // The old step piped through tee, so this exit status was lost and the run went
  // green with no builds.
  const failed = decideNextVersion({ exitStatus: 1, text: null });
  assert.equal(failed.ok, false);
  assert.match(failed.problem, /dry-run failed \(exit 1\)/);
  assert.equal(failed.version, "", "no version, so nothing is built");

  // Exit 0 but the plugin never got there: still a failure, not a quiet pass.
  assert.equal(decideNextVersion({ exitStatus: 0, text: null }).ok, false);
  // A failed run that happens to have written a version is still a failure.
  assert.equal(decideNextVersion({ exitStatus: 2, text: "1.0.1\n" }).ok, false);
});

test("next-version: what it will publish has to be what the builds were stamped with", () => {
  // release.yml's publish job: the binaries carry `version`, so semantic-release
  // publishing anything else must stop before the tag exists.
  assert.deepEqual(decideNextVersion({ text: "0.4.1\n", expect: "0.4.1" }), { ok: true, version: "0.4.1", problem: null });

  const other = decideNextVersion({ text: "0.4.1\n", expect: "0.4.2" });
  assert.equal(other.ok, false);
  assert.match(other.problem, /about to publish 0\.4\.1, but the builds were stamped with 0\.4\.2/);
  assert.equal(other.version, "");

  // "none" cannot satisfy --expect either: the builds are for a version not coming.
  const nothing = decideNextVersion({ text: NONE_FILE, expect: "0.4.1" });
  assert.equal(nothing.ok, false);
  assert.match(nothing.problem, /nothing to publish, but the builds were stamped with 0\.4\.1/);

  // Neither can no file at all.
  const missing = decideNextVersion({ text: null, expect: "0.4.1" });
  assert.equal(missing.ok, false);
  assert.match(missing.problem, /never wrote its version file/);
});

test("semrel-version: verifyRelease writes the version, verifyConditions says none", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const file = join(dir, "next-version.txt");
    const logged = [];
    const context = (version) => ({
      nextRelease: { version },
      env: { [semrelVersion.FILE_ENV]: file },
      logger: { log: (line) => logged.push(line) },
    });

    // verifyConditions runs before the commits are analyzed: nothing picked yet.
    semrelVersion.verifyConditions({}, context(undefined));
    assert.equal(readFileSync(file, "utf8"), "none\n");
    assert.equal(decideNextVersion({ text: readFileSync(file, "utf8") }).version, "", "nothing to publish yet");

    semrelVersion.verifyRelease({}, context("0.4.1"));
    assert.equal(readFileSync(file, "utf8"), "0.4.1\n");
    assert.deepEqual(decideNextVersion({ text: readFileSync(file, "utf8") }), { ok: true, version: "0.4.1", problem: null });
    assert.ok(logged.some((line) => line.includes("0.4.1")), "says what it wrote");

    // A plugin that cannot say which version is coming fails the release when the output
    // file is configured; when AFTERGLOW_NEXT_VERSION_FILE is unset, the plugin is a no-op
    // so a missing env can never block a real release.
    assert.throws(
      () => semrelVersion.verifyRelease({}, { nextRelease: {}, env: { [semrelVersion.FILE_ENV]: file }, logger: { log() {} } }),
      /named no next version/,
    );
    assert.doesNotThrow(
      () => semrelVersion.verifyConditions({}, { env: {}, logger: { log() {} } }),
      "unset env must be a no-op in verifyConditions",
    );
    assert.doesNotThrow(
      () => semrelVersion.verifyRelease({}, { nextRelease: { version: "0.4.1" }, env: { [semrelVersion.FILE_ENV]: "   " }, logger: { log() {} } }),
      "blank env must be a no-op in verifyRelease",
    );
    assert.doesNotThrow(
      () => semrelVersion.verifyRelease({}, { nextRelease: {}, env: {}, logger: { log() {} } }),
      "unset env must be a no-op even without nextRelease",
    );
    assert.throws(
      () => semrelVersion.verifyRelease({}, { nextRelease: { version: "0.4.1" }, env: { [semrelVersion.FILE_ENV]: join(dir, "nope", "version.txt") }, logger: { log() {} } }),
      /could not write/,
    );
    assert.equal(semrelVersion.versionFile({ [semrelVersion.FILE_ENV]: "  x.txt  " }), "x.txt");
    assert.equal(semrelVersion.versionFile({}), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("semrel-version: the command reads what the plugin wrote and fails loudly otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    const out = join(dir, "output");
    const summary = join(dir, "summary");
    const file = join(dir, "next-version.txt");
    writeFileSync(out, "");
    writeFileSync(summary, "");
    const env = { GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary };
    writeFileSync(file, "0.4.1\n");
    assert.equal(cli(["next-version", file, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=0.4.1\n");
    assert.match(readFileSync(summary, "utf8"), /Next release: v0\.4\.1/);

    // The publish job's check: the same version, or the run stops.
    assert.equal(cli(["next-version", file, "--exit-status", "0", "--expect", "0.4.1"], env).code, 0);
    assert.match(readFileSync(summary, "utf8"), /the version the builds were stamped with/);
    const wrong = cli(["next-version", file, "--exit-status", "0", "--expect", "0.4.9"], env);
    assert.equal(wrong.code, 1);
    assert.match(wrong.stderr, /::error::semantic-release is about to publish 0\.4\.1, but the builds were stamped with 0\.4\.9/);

    writeFileSync(file, NONE_FILE);
    writeFileSync(out, "");
    assert.equal(cli(["next-version", file, "--exit-status", "0"], env).code, 0);
    assert.equal(readFileSync(out, "utf8"), "version=\n", "an empty version skips the builds");
    assert.match(readFileSync(summary, "utf8"), /nothing to publish/);
    assert.equal(cli(["next-version", file, "--exit-status", "0", "--expect", "0.4.1"], env).code, 1, "nothing to publish is not the stamped version");

    // A run that failed, and one that never reached the plugin: no version written, an
    // error annotation, exit 1.
    const before = readFileSync(out, "utf8");
    const failed = cli(["next-version", file, "--exit-status", "1"], env);
    assert.equal(failed.code, 1);
    assert.match(failed.stderr, /::error::.*failed/);
    assert.equal(readFileSync(out, "utf8"), before, "nothing new for the builds");

    const absent = cli(["next-version", join(dir, "never-written.txt")], env);
    assert.equal(absent.code, 1, "no file is a failure");
    assert.match(absent.stderr, /::error::semantic-release never wrote its version file/);
    assert.equal(readFileSync(out, "utf8"), before, "and still nothing for the builds");

    assert.equal(cli(["next-version"], env).code, 2, "no file argument");
    assert.equal(cli(["next-version", file, "--expect"], env).code, 2, "--expect needs a version");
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

    // And it leaves the record the promote_tag run checks a draft against: one line per
    // required file, its own SHA-256. The disk image is in it and nowhere else.
    const written = readFileSync(join(dir, SUMS_NAME), "utf8");
    assert.deepEqual(written, sumsText(dir).text);
    assert.deepEqual(parseSums(written).sums.size, REQUIRED_ASSETS.length);
    assert.equal(parseSums(written).sums.get("Afterglow-Mac.dmg"), sha256(join(dir, "Afterglow-Mac.dmg")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local: SHA256SUMS.txt is written from the files, and never with a hash that is not theirs", () => {
  const dir = releaseFolder();
  try {
    assert.deepEqual(writeSums(dir), []);
    const lines = readFileSync(join(dir, SUMS_NAME), "utf8").trim().split("\n");
    assert.equal(lines.length, REQUIRED_ASSETS.length, "one line per required file");
    for (const line of lines) {
      const found = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
      assert.ok(found, line);
      assert.ok(REQUIRED_ASSETS.includes(found[2]), `${found[2]} is not one of the release's files`);
      assert.equal(found[1], sha256(join(dir, found[2])));
    }

    // A required file that is gone has no line to write: a missing line would leave that
    // file unchecked by the promote_tag run, which reads this instead of the build.
    unlinkSync(join(dir, "Afterglow-Mac.dmg"));
    assert.match(writeSums(dir)[0], /Afterglow-Mac\.dmg is missing or could not be read/);
    assert.equal(sumsText(dir).text, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("local: SHA256SUMS.txt is read back as a hash and a name, or not at all", () => {
  const hex = "a".repeat(64);
  assert.deepEqual(parseSums(`${hex}  Afterglow-Mac.dmg\n`), { sums: new Map([["Afterglow-Mac.dmg", hex]]), problem: null });
  // sha256sum's own two forms, and CRLF, which GitHub does not add but a Windows
  // editor does.
  assert.equal(parseSums(`${hex} *Afterglow-Mac.dmg\r\n`).sums.get("Afterglow-Mac.dmg"), hex);
  assert.equal(parseSums(`${hex.toUpperCase()}  Afterglow-Mac.dmg`).sums.get("Afterglow-Mac.dmg"), hex);

  // A file cut off halfway, or one line of something else, checks less than it says.
  assert.match(parseSums("").problem, /SHA256SUMS\.txt is empty/);
  assert.match(parseSums(`${hex}  one\nnot a hash  two\n`).problem, /not a SHA-256 and a file name \(not a hash  two\)/);
  assert.match(parseSums(`${"a".repeat(63)}  Afterglow-Mac.dmg`).problem, /not a SHA-256/);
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
    { id: 4242, tag_name: "v1.2.3", draft: true, prerelease: false, assets: release.assets },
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

    // A draft is not a release, with no flag to say otherwise: the draft is checked and
    // published by `publish`, which needs the draft's own files (draftRelease in
    // .releaserc.json keeps every release a draft until then).
    const draft = releaseJson({ release: { isDraft: true } });
    writeFileSync(releasePath, JSON.stringify(draft.release));
    const unpublished = cli(["release", releasePath, "1.2.3", "--manifest", manifestPath]);
    assert.equal(unpublished.code, 1);
    assert.match(unpublished.stderr, /the release is a draft/);
    assert.equal(cli(["release", releasePath, "1.2.3", "--manifest", manifestPath, "--allow-draft"]).code, 2, "there is no such flag");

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

// -- the draft, and publishing it ------------------------------------------------

const API = "https://api.github.com";
const REPO = "oweber3/afterglow";
const RELEASE_LIST = `${API}/repos/${REPO}/releases?per_page=100`;
const assetUrl = (name) => `${API}/repos/${REPO}/releases/assets/${name}`;

// The release GitHub would have for v1.2.3, and the fetch that answers for it: the
// list (which is the only place a draft shows up), the draft's two manifests through the
// asset API, the PATCH that publishes it, and the release read back after it. Each part
// can be broken on its own, so a test breaks exactly one thing.
function githubStub(dir, {
  draft = true,
  admitsPublishing = true, // after a PATCH GitHub accepted: does it then say published
  patchStatuses = [200],
  size = {},
  digest = {},
  bytes = {},
  without = [],
  manifestText = null,
  ymlText = null,
  sums = null, // SHA256SUMS.txt as the draft has it: the folder's own unless a test says otherwise
  latestTag = null,
  latestStatus = null,
} = {}) {
  // The six required files, and the SHA256SUMS.txt every upload carries with them: made
  // here from the folder's own files, the way `release-check.mjs local` writes it.
  const assetBytes = (name) => (name === SUMS_NAME
    ? (sums === null ? sumsText(dir).text : sums)
    : bytes[name] !== undefined ? Buffer.from(bytes[name]) : readFileSync(join(dir, name)));
  const assets = [...REQUIRED_ASSETS, SUMS_NAME].filter((name) => !without.includes(name)).map((name) => {
    const content = assetBytes(name);
    return {
      name,
      size: size[name] !== undefined ? size[name] : Buffer.byteLength(content),
      url: assetUrl(name),
      ...(digest[name] === null ? {} : { digest: digest[name] || `sha256:${createHash("sha256").update(content).digest("hex")}` }),
    };
  });
  const release = { id: 4242, tag_name: "v1.2.3", draft, prerelease: false, assets };
  const state = { draft, patches: 0 };
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    const asked = String(url);
    const method = options.method || "GET";
    calls.push({ url: asked, method, opts: options });
    if (asked === RELEASE_LIST) return reply(200, [{ ...release, draft: state.draft }]);
    if (asked === `${API}/repos/${REPO}/releases/latest`) {
      if (latestStatus !== null && latestStatus !== 200) return reply(latestStatus, {});
      if (latestTag) return reply(200, { tag_name: latestTag, draft: false, prerelease: false });
      return reply(404, { message: "Not Found" });
    }
    if (asked === `${API}/repos/${REPO}/releases/4242` && method === "PATCH") {
      const status = patchStatuses[Math.min(state.patches, patchStatuses.length - 1)];
      state.patches += 1;
      if (status === 200 && admitsPublishing) state.draft = false;
      return reply(status, {});
    }
    if (asked === `${API}/repos/${REPO}/releases/4242`) return reply(200, { id: 4242, tag_name: "v1.2.3", draft: state.draft, prerelease: false });
    if (asked === assetUrl(MAC_MANIFEST)) return reply(200, manifestText === null ? readFileSync(join(dir, MAC_MANIFEST), "utf8") : manifestText);
    if (asked === assetUrl("latest.yml")) return reply(200, ymlText === null ? readFileSync(join(dir, "latest.yml"), "utf8") : ymlText);
    for (const a of assets) {
      if (asked === assetUrl(a.name)) return reply(200, assetBytes(a.name));
    }
    throw new Error(`no fake for ${method} ${asked}`);
  };
  return { fetchFn, calls, state, release };
}

const publish = (stub, dir, over = {}) => publishDraftRelease({
  fetchFn: stub.fetchFn, repo: REPO, version: "1.2.3", localDir: dir, sleep: () => {}, ...over,
});

test("publish: the draft's own files are read through the API, then it is published", async () => {
  const dir = releaseFolder();
  try {
    const stub = githubStub(dir);
    const result = await publish(stub, dir);
    assert.deepEqual(result, { ok: true, alreadyPublished: false, published: true, isLatest: true, attempts: 1, problems: [], problem: null });

    // The manifests are read from the draft, not from the folder that was uploaded: a
    // draft's files are not on /releases/download, only the asset API has them.
    const reads = stub.calls.filter((c) => c.url === assetUrl(MAC_MANIFEST) || c.url === assetUrl("latest.yml"));
    assert.deepEqual(reads.map((c) => c.url), [assetUrl(MAC_MANIFEST), assetUrl("latest.yml")]);
    for (const one of reads) assert.equal(one.opts.headers.Accept, "application/octet-stream");

    // Then GitHub is told to publish it, and read back to see that it did.
    const patches = stub.calls.filter((c) => c.method === "PATCH");
    assert.equal(patches.length, 1);
    assert.equal(patches[0].url, `${API}/repos/${REPO}/releases/4242`);
    assert.deepEqual(JSON.parse(patches[0].opts.body), { draft: false });
    assert.equal(stub.calls.at(-1).method, "GET");
    assert.equal(stub.calls.at(-1).url, `${API}/repos/${REPO}/releases/4242`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: what is checked is the manifest on the draft, not the one built here", async () => {
  const dir = releaseFolder();
  try {
    // The folder checked here is perfect while the uploaded manifest names a zip one
    // byte longer, which the Mac app would refuse. Checking release-files/latest-mac.json
    // (what the workflow did) passed it.
    const uploaded = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8"));
    uploaded.files[0].size += 1;
    const stub = githubStub(dir, { manifestText: JSON.stringify(uploaded) });
    const result = await publish(stub, dir);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((p) => /latest-mac\.json says Afterglow-Mac\.zip is 1235 bytes/.test(p)), result.problems.join(" / "));
    assert.deepEqual(checkLocalFiles(dir, "1.2.3"), [], "and the folder was fine all along");
    assert.equal(stub.calls.filter((c) => c.method === "PATCH").length, 0, "a draft like that is never published");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: GitHub's size and digest for each file have to be the file this run built", async () => {
  const dir = releaseFolder();
  try {
    // A truncated upload: the size gives it away.
    const short = githubStub(dir, { size: { "Afterglow-Setup.exe": 10 } });
    const bySize = await publish(short, dir);
    assert.equal(bySize.ok, false);
    assert.ok(bySize.problems.some((p) => /the draft has Afterglow-Setup\.exe at 10 bytes, the file built here is 4096/.test(p)), bySize.problems.join(" / "));
    assert.equal(short.calls.filter((c) => c.method === "PATCH").length, 0);

    // The API's digest: the only way to tell an upload of other bytes this size apart.
    const otherBytes = githubStub(dir, { digest: { "Afterglow-Mac.dmg": `sha256:${"0".repeat(64)}` } });
    const byDigest = await publish(otherBytes, dir);
    assert.equal(byDigest.ok, false);
    assert.ok(byDigest.problems.some((p) => /GitHub's digest for Afterglow-Mac\.dmg is not the file built here/.test(p)), byDigest.problems.join(" / "));

    // GitHub without digests (an older API) must not fail anything by itself: sizes are
    // still checked.
    const noDigest = githubStub(dir, { digest: Object.fromEntries(REQUIRED_ASSETS.map((name) => [name, null])) });
    assert.equal((await publish(noDigest, dir)).ok, true);

    // And a file GitHub gave no digest for is downloaded and hashed here, never taken on
    // its size: another build's upload of exactly this length is what the digest would
    // have caught, so the bytes are what catches it instead.
    const sameSize = githubStub(dir, {
      digest: Object.fromEntries(REQUIRED_ASSETS.map((name) => [name, null])),
      bytes: { "Afterglow-Mac.zip": Buffer.alloc(1234, 9) },
    });
    const hashed = await publish(sameSize, dir);
    assert.equal(hashed.ok, false);
    assert.ok(
      hashed.problems.some((p) => /the draft's Afterglow-Mac\.zip is not the file built here: GitHub returned no digest for it/.test(p)),
      hashed.problems.join(" / "),
    );
    assert.equal(sameSize.calls.filter((c) => c.method === "PATCH").length, 0, "and that draft stays one");
    assert.ok(sameSize.calls.some((c) => c.url === assetUrl("Afterglow-Mac.zip")), "downloaded to hash it");

    // The manifest uploaded can name the right zip with another build's hash.
    const manifest = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8"));
    manifest.files[0].sha512 = sha(Buffer.from("another build"));
    const wrongHash = githubStub(dir, { manifestText: JSON.stringify(manifest) });
    const byManifest = await publish(wrongHash, dir);
    assert.equal(byManifest.ok, false);
    assert.ok(byManifest.problems.some((p) => /latest-mac\.json has a SHA-512 the Afterglow-Mac\.zip built here does not have/.test(p)), byManifest.problems.join(" / "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: a PATCH that failed, or that GitHub did not apply, is retried with a growing pause", async () => {
  const dir = releaseFolder();
  try {
    // One refused PATCH, then one that works: the release is published on the second try.
    const flaky = githubStub(dir, { patchStatuses: [500, 200] });
    const sleeps = [];
    const result = await publish(flaky, dir, { sleep: async (ms) => { sleeps.push(ms); } });
    assert.deepEqual(result, { ok: true, alreadyPublished: false, published: true, isLatest: true, attempts: 2, problems: [], problem: null });
    assert.deepEqual(sleeps, [2000], "waited before trying again");
    assert.equal(flaky.calls.filter((c) => c.method === "PATCH").length, 2);

    // Accepted but still a draft: an attempt that failed, so it is tried again, and the
    // last word says what to do instead of deleting the tag.
    const stuck = githubStub(dir, { admitsPublishing: false });
    const stuckSleeps = [];
    const failed = await publish(stuck, dir, { attempts: 3, delayMs: 1000, sleep: async (ms) => { stuckSleeps.push(ms); } });
    assert.equal(failed.ok, false);
    assert.equal(failed.attempts, 3);
    assert.match(failed.problem, /still shows it as a draft/);
    assert.deepEqual(stuckSleeps, [1000, 2000], "a growing pause between attempts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: nothing to do, nothing on GitHub, and nothing read are told apart", async () => {
  const dir = releaseFolder();
  try {
    // Published and complete: a re-run changes nothing, and says so.
    const published = githubStub(dir, { draft: false });
    assert.deepEqual(await publish(published, dir), { ok: true, alreadyPublished: true, published: false, isLatest: true, attempts: 1, problems: [], problem: null });
    assert.equal(published.calls.filter((c) => c.method === "PATCH").length, 0, "a published release is not touched");

    // No release for that version: semantic-release uploaded nothing.
    const none = await publish({ fetchFn: async () => reply(200, []) }, dir, { attempts: 2, delayMs: 1 });
    assert.equal(none.ok, false);
    assert.match(none.problem, /there is no release for v1\.2\.3 on GitHub/);

    // A list that could not be read is a problem, never "nothing there".
    const broken = await publish({ fetchFn: async () => reply(500, {}) }, dir, { attempts: 2, delayMs: 1 });
    assert.equal(broken.ok, false);
    assert.match(broken.problem, /GitHub answered 500 for the release list/);

    // No latest.yml on the draft: the Windows updater would find no file to read.
    const noYml = githubStub(dir, { without: ["latest.yml"] });
    const missing = await publish(noYml, dir);
    assert.equal(missing.ok, false);
    assert.match(missing.problem, /could not read the draft's latest\.yml: the draft does not have it/);

    // A manifest GitHub serves that is not JSON: a failed read, not an empty check.
    const notJson = githubStub(dir, { manifestText: "{ not json" });
    const bad = await publish(notJson, dir);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.problems, ["latest-mac.json on the draft is not JSON"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: the recovery run checks the draft without a folder to compare it with", async () => {
  const dir = releaseFolder();
  try {
    // promote_tag: the build is not on this machine, so nothing is compared with it. The
    // release still has to be complete, its manifests have to agree with the downloaded
    // binaries (sha512 + digest), and auth headers are sent to the asset API.
    const stub = githubStub(dir);
    const result = await publishDraftRelease({ fetchFn: stub.fetchFn, repo: REPO, version: "1.2.3", token: "tok", sleep: () => {} });
    assert.deepEqual(result, { ok: true, alreadyPublished: false, published: true, isLatest: true, attempts: 1, problems: [], problem: null });
    const zipRead = stub.calls.find((c) => c.url === assetUrl("Afterglow-Mac.zip"));
    const exeRead = stub.calls.find((c) => c.url === assetUrl("Afterglow-Setup.exe"));
    assert.ok(zipRead && exeRead, "downloads the Mac zip and Windows installer from the draft");
    assert.equal(zipRead.opts.headers.Authorization, "Bearer tok");
    assert.equal(zipRead.opts.headers.Accept, "application/octet-stream");
    assert.equal(exeRead.opts.headers.Authorization, "Bearer tok");

    // A wrong size on GitHub is still wrong, even without the file to compare it with:
    // latest.yml has to name the size the release has.
    const yml = readFileSync(join(dir, "latest.yml"), "utf8").replace(/^    size: \d+$/m, "    size: 10");
    const mismatch = await publishDraftRelease({ fetchFn: githubStub(dir, { ymlText: yml }).fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(mismatch.ok, false);
    assert.ok(mismatch.problems.some((p) => /latest\.yml says Afterglow-Setup\.exe is 10 bytes, the draft has 4096/.test(p)), mismatch.problems.join(" / "));

    // Same size as latest-mac.json says, but different bytes: must fail in promote mode.
    const wrongZip = githubStub(dir, { bytes: { "Afterglow-Mac.zip": Buffer.alloc(1234, 9) } });
    const zipMismatch = await publishDraftRelease({ fetchFn: wrongZip.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(zipMismatch.ok, false);
    assert.ok(zipMismatch.problems.some((p) => /Afterglow-Mac\.zip.*SHA-512|SHA-512.*Afterglow-Mac\.zip/i.test(p)), zipMismatch.problems.join(" / "));
    assert.equal(wrongZip.calls.filter((c) => c.method === "PATCH").length, 0);

    // Same size as latest.yml says, but different installer bytes: must fail in promote mode.
    const wrongExe = githubStub(dir, { bytes: { "Afterglow-Setup.exe": Buffer.alloc(4096, 9) } });
    const exeMismatch = await publishDraftRelease({ fetchFn: wrongExe.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(exeMismatch.ok, false);
    assert.ok(exeMismatch.problems.some((p) => /Afterglow-Setup\.exe.*SHA-512|SHA-512.*Afterglow-Setup\.exe/i.test(p)), exeMismatch.problems.join(" / "));
    assert.equal(wrongExe.calls.filter((c) => c.method === "PATCH").length, 0);

    // Matching sha512, but GitHub's digest disagrees with the downloaded asset bytes: must fail.
    const badDigest = githubStub(dir, { digest: { "Afterglow-Mac.zip": `sha256:${"0".repeat(64)}` } });
    const digestMismatch = await publishDraftRelease({ fetchFn: badDigest.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(digestMismatch.ok, false);
    assert.ok(digestMismatch.problems.some((p) => /Afterglow-Mac\.zip.*digest/i.test(p)), digestMismatch.problems.join(" / "));

    // Absent digest is still allowed when sha512 matches.
    const noDigest = githubStub(dir, { digest: Object.fromEntries(REQUIRED_ASSETS.map((n) => [n, null])) });
    assert.equal((await publishDraftRelease({ fetchFn: noDigest.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} })).ok, true);

    // Streaming response.body (the path real fetch takes) hashes across chunks accurately.
    const base = githubStub(dir);
    const streamFetch = async (url, opts) => {
      const res = await base.fetchFn(url, opts);
      if (String(url) === assetUrl("Afterglow-Mac.zip")) {
        const buf = Buffer.from(await res.arrayBuffer());
        const mid = Math.floor(buf.length / 2);
        return {
          status: res.status,
          ok: res.ok,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(buf.subarray(0, mid));
              controller.enqueue(buf.subarray(mid));
              controller.close();
            },
          }),
        };
      }
      return res;
    };
    assert.equal((await publishDraftRelease({ fetchFn: streamFetch, repo: REPO, version: "1.2.3", sleep: () => {} })).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: the recovery run checks every file, the disk image included, against the draft's SHA256SUMS.txt", async () => {
  const dir = releaseFolder();
  try {
    // Neither manifest mentions Afterglow-Mac.dmg, so the sums file is all that can tell
    // the draft's disk image from another build's: the same size, other bytes.
    const otherDmg = Buffer.alloc(5000, 8);
    const byDigest = githubStub(dir, { bytes: { "Afterglow-Mac.dmg": otherDmg } });
    const digestResult = await publishDraftRelease({ fetchFn: byDigest.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(digestResult.ok, false);
    assert.ok(
      digestResult.problems.some((p) => /the draft's Afterglow-Mac\.dmg does not match the SHA-256 in SHA256SUMS\.txt \(and is not GitHub's digest of it\)/.test(p)),
      digestResult.problems.join(" / "),
    );
    assert.equal(byDigest.calls.filter((c) => c.method === "PATCH").length, 0, "a draft with the wrong disk image stays a draft");
    assert.ok(byDigest.calls.some((c) => c.url === assetUrl(SUMS_NAME)), "read from the draft, through the asset API");

    // Without a digest the bytes are downloaded and hashed: the same wrong image, caught
    // the only other way there is.
    const noDigest = githubStub(dir, { bytes: { "Afterglow-Mac.dmg": otherDmg }, digest: { "Afterglow-Mac.dmg": null } });
    const bytesResult = await publishDraftRelease({ fetchFn: noDigest.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(bytesResult.ok, false);
    assert.ok(bytesResult.problems.some((p) => /the draft's Afterglow-Mac\.dmg does not match the SHA-256 in SHA256SUMS\.txt$/.test(p)), bytesResult.problems.join(" / "));
    assert.ok(noDigest.calls.some((c) => c.url === assetUrl("Afterglow-Mac.dmg")), "downloaded to hash it");

    // The draft the build made passes, disk image and all.
    const right = githubStub(dir);
    assert.deepEqual(
      await publishDraftRelease({ fetchFn: right.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} }),
      { ok: true, alreadyPublished: false, published: true, isLatest: true, attempts: 1, problems: [], problem: null },
    );

    // No SHA256SUMS.txt in the draft: nothing vouches for the disk image, so it is not
    // promoted (the way out is deleting the draft and the tag and running the release).
    const noSums = githubStub(dir, { without: [SUMS_NAME] });
    const missing = await publishDraftRelease({ fetchFn: noSums.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(missing.ok, false);
    assert.ok(missing.problems.some((p) => /the draft has no SHA256SUMS\.txt/.test(p)), missing.problems.join(" / "));
    assert.equal(noSums.calls.filter((c) => c.method === "PATCH").length, 0);

    // A sums file that skips a required file checks nothing for it.
    const partial = githubStub(dir, { sums: `${sha256(join(dir, "Afterglow-Setup.exe"))}  Afterglow-Setup.exe\n` });
    const partialResult = await publishDraftRelease({ fetchFn: partial.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(partialResult.ok, false);
    assert.ok(
      partialResult.problems.includes("the draft's SHA256SUMS.txt does not list Afterglow-Mac.dmg, so nothing here checks it"),
      partialResult.problems.join(" / "),
    );

    // One line that is not a hash and a name is a failure, never a check that passes.
    const garbage = githubStub(dir, { sums: "not a sums file\n" });
    const garbageResult = await publishDraftRelease({ fetchFn: garbage.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.equal(garbageResult.ok, false);
    assert.ok(garbageResult.problems.some((p) => /not a SHA-256 and a file name/.test(p)), garbageResult.problems.join(" / "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: promoting a stale draft uses make_latest=false when a newer release is already latest", async () => {
  const dir = releaseFolder();
  try {
    // Newer release (v1.2.4) is already latest -> promote v1.2.3 with make_latest="false".
    const stale = githubStub(dir, { latestTag: "v1.2.4" });
    const staleResult = await publishDraftRelease({ fetchFn: stale.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.deepEqual(staleResult, { ok: true, alreadyPublished: false, published: true, isLatest: false, attempts: 1, problems: [], problem: null });
    const stalePatch = stale.calls.find((c) => c.method === "PATCH");
    assert.deepEqual(JSON.parse(stalePatch.opts.body), { draft: false, make_latest: "false" });

    // Older release (v1.2.2) is latest -> promote v1.2.3 as latest normally.
    const newer = githubStub(dir, { latestTag: "v1.2.2" });
    const newerResult = await publishDraftRelease({ fetchFn: newer.fetchFn, repo: REPO, version: "1.2.3", sleep: () => {} });
    assert.deepEqual(newerResult, { ok: true, alreadyPublished: false, published: true, isLatest: true, attempts: 1, problems: [], problem: null });
    const newerPatch = newer.calls.find((c) => c.method === "PATCH");
    assert.deepEqual(JSON.parse(newerPatch.opts.body), { draft: false });

    // Reading /releases/latest failed -> must not risk moving latest backward.
    const errLatest = githubStub(dir, { latestStatus: 500 });
    const failed = await publishDraftRelease({ fetchFn: errLatest.fetchFn, repo: REPO, version: "1.2.3", attempts: 2, delayMs: 1, sleep: () => {} });
    assert.equal(failed.ok, false);
    assert.match(failed.problem, /latest release/);
    assert.equal(errLatest.calls.filter((c) => c.method === "PATCH").length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: the draft's latest.yml has to describe the installer the draft has", () => {
  const dir = releaseFolder();
  try {
    const yml = readFileSync(join(dir, "latest.yml"), "utf8");
    const assetSize = statSync(join(dir, FINAL_NAME)).size;
    assert.deepEqual(checkDraftLatestYml(yml, { version: "1.2.3", assetSize }), []);

    // Another version's manifest: installed apps would be offered a version that is not there.
    assert.match(
      checkDraftLatestYml(yml.replace(/^version: .*$/m, "version: 1.2.2"), { version: "1.2.3", assetSize })[0],
      /is for 1\.2\.2, not 1\.2\.3/,
    );
    // A name the site's buttons do not use.
    assert.match(
      checkDraftLatestYml(yml.replace(/^path: .*$/m, "path: Afterglow-Setup-1.2.3.exe"), { version: "1.2.3", assetSize })[0],
      /says path is Afterglow-Setup-1\.2\.3\.exe, expected Afterglow-Setup\.exe/,
    );
    // Its own two halves disagreeing.
    assert.match(
      checkDraftLatestYml(yml.replace(/^    sha512: .*$/m, "    sha512: abc"), { version: "1.2.3", assetSize })[0],
      /has a different sha512 at the top than for Afterglow-Setup\.exe/,
    );
    // A SHA-512 that is not the installer built here.
    assert.match(
      checkDraftLatestYml(yml, { version: "1.2.3", assetSize, localSha512: "zzz" })[0],
      /has a SHA-512 the file built here does not have/,
    );
    // The size has to be the one the draft has, and the one built here, when it is known.
    assert.match(
      checkDraftLatestYml(yml.replace(/^    size: \d+$/m, "    size: 10"), { version: "1.2.3", assetSize })[0],
      /says Afterglow-Setup\.exe is 10 bytes, the draft has 4096/,
    );
    assert.match(
      checkDraftLatestYml(yml, { version: "1.2.3", assetSize, localSize: 99 })[0],
      /says Afterglow-Setup\.exe is 4096 bytes, the file built here is 99/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: the draft's SHA256SUMS.txt is required, and has to be this build's record", async () => {
  const dir = releaseFolder();
  try {
    // A draft with every file but no SHA256SUMS.txt used to publish, and the promote_tag
    // run then had nothing to check this release with: the normal path requires it, since
    // it is the release's own record of the files it carries (the disk image included).
    const noSums = githubStub(dir, { without: [SUMS_NAME] });
    const missing = await publish(noSums, dir, { attempts: 1 });
    assert.equal(missing.ok, false);
    assert.ok(missing.problems.some((p) => /the draft has no SHA256SUMS\.txt/.test(p)), missing.problems.join(" / "));
    assert.equal(noSums.calls.filter((c) => c.method === "PATCH").length, 0);

    // Read from the draft, through the asset API: the folder's own copy says nothing
    // about what was uploaded — and nothing else is read once the record is missing.
    const reads = noSums.calls.filter((c) => c.method === "GET" && c.url.startsWith(`${API}/repos/${REPO}/releases/assets/`));
    assert.deepEqual(reads.map((c) => c.url), [assetUrl(MAC_MANIFEST), assetUrl("latest.yml")]);

    // One line that is not this build's file: the promote run would check the release
    // against another build's hashes.
    const installer = sha256(join(dir, "Afterglow-Setup.exe"));
    const foreign = githubStub(dir, { sums: sumsText(dir).text.replace(installer, "0".repeat(64)) });
    const wrong = await publish(foreign, dir, { attempts: 1 });
    assert.equal(wrong.ok, false);
    assert.ok(
      wrong.problems.some((p) => /SHA256SUMS\.txt has a SHA-256 the Afterglow-Setup\.exe built here does not have/.test(p)),
      wrong.problems.join(" / "),
    );
    assert.equal(foreign.calls.filter((c) => c.method === "PATCH").length, 0, "and it stays a draft");

    // A record that leaves a file out checks nothing for it.
    const partial = githubStub(dir, { sums: `${installer}  ${FINAL_NAME}\n` });
    const cut = await publish(partial, dir, { attempts: 1 });
    assert.equal(cut.ok, false);
    assert.ok(
      cut.problems.some((p) => /does not list Afterglow-Setup\.exe\.blockmap, so the release would carry no record of that file/.test(p)),
      cut.problems.join(" / "),
    );

    // A line that is not a hash and a name is a failure, not a check that passes.
    const garbage = githubStub(dir, { sums: "not a sums file\n" });
    const unreadable = await publish(garbage, dir, { attempts: 1 });
    assert.equal(unreadable.ok, false);
    assert.ok(unreadable.problems.some((p) => /not a SHA-256 and a file name/.test(p)), unreadable.problems.join(" / "));

    // The folder's own record, uploaded with it, is the one that passes.
    assert.equal((await publish(githubStub(dir), dir)).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("publish: the command takes a version and a folder, and nothing else", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-release-check-"));
  try {
    assert.equal(cli(["publish"]).code, 2, "a version");
    assert.equal(cli(["publish", "1.2"]).code, 2);
    assert.equal(cli(["publish", "1.2.3", "--repo", "nope"]).code, 2, "a repo, not a word");
    assert.equal(cli(["publish", "1.2.3", "--local"]).code, 2, "--local needs a folder");
    assert.equal(cli(["publish", "1.2.3", "extra"]).code, 2);

    // An empty folder would quietly turn into the recovery run's check, comparing nothing.
    const empty = cli(["publish", "1.2.3", "--local", dir, "--repo", REPO]);
    assert.equal(empty.code, 1);
    assert.match(empty.stderr, /has no Afterglow-Setup\.exe: nothing to compare the draft with/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- the Intel files, added to the published release -----------------------------

const UPLOADS = "https://uploads.github.com";
const INTEL_DMG = "Afterglow-Mac-Intel.dmg";
const INTEL_ZIP = "Afterglow-Mac-Intel.zip";
const INCOMING = `${MAC_MANIFEST}.incoming`;
const TAG_URL = `${API}/repos/${REPO}/releases/tags/v1.2.3`;

// The published release attach-intel finds, and a fetch that answers for all of it: the
// release by tag, the asset downloads, the uploads (which add to it, as GitHub's do), the
// delete and the rename the swap needs. Each part can be broken on its own, and the
// release's state is what a test reads afterwards — what a Mac would get.
function intelStub(dir, {
  manifest = null, // the latest-mac.json the release carries, when the folder's has moved on
  failUpload = [], // asset names whose upload answers 500
  failDelete = [], // asset names whose delete answers 500
  failRename = false, // the rename that gives the new manifest its name answers 500
  draft = false,
} = {}) {
  // The published release's files, as they are before this runs: the manifest on it is
  // the Apple Silicon one (attach-intel adds the Intel zip to it), and the Intel files are
  // there when an earlier run of this test put them in the folder.
  const textNames = new Set([MAC_MANIFEST, SUMS_NAME, "latest.yml"]);
  let nextId = 500;
  const seeded = [...REQUIRED_ASSETS, SUMS_NAME, INTEL_DMG, INTEL_ZIP];
  const assets = seeded
    .filter((name) => name === SUMS_NAME || name === MAC_MANIFEST || existsSync(join(dir, name)))
    .map((name) => {
      const bytes = name === MAC_MANIFEST && manifest !== null
        ? Buffer.from(manifest)
        : name === SUMS_NAME ? Buffer.from(sumsText(dir).text) : readFileSync(join(dir, name));
      nextId += 1;
      return { id: nextId, name, url: `${API}/repos/${REPO}/releases/assets/${nextId}`, bytes };
    });
  const publicAsset = (one) => ({ id: one.id, name: one.name, size: one.bytes.length, url: one.url });
  const byName = (name) => assets.find((a) => a.name === name) || null;
  const calls = [];
  const fetchFn = async (url, options = {}) => {
    const asked = String(url);
    const method = options.method || "GET";
    calls.push({ url: asked, method, opts: options });
    if (asked === TAG_URL) {
      return reply(200, { id: 4242, tag_name: "v1.2.3", draft, prerelease: false, assets: assets.map(publicAsset) });
    }
    if (method === "POST" && asked.startsWith(`${UPLOADS}/repos/${REPO}/releases/4242/assets?name=`)) {
      const name = decodeURIComponent(asked.slice(asked.indexOf("name=") + "name=".length));
      if (failUpload.includes(name)) return reply(500, {});
      // GitHub answers 422 for a name that is taken: this caller deletes first.
      const taken = byName(name);
      if (taken) assets.splice(assets.indexOf(taken), 1);
      nextId += 1;
      const one = { id: nextId, name, url: `${API}/repos/${REPO}/releases/assets/${nextId}`, bytes: Buffer.from(options.body) };
      assets.push(one);
      return reply(201, publicAsset(one));
    }
    const found = assets.find((a) => a.url === asked);
    if (!found) throw new Error(`no fake for ${method} ${asked}`);
    if (method === "DELETE") {
      if (failDelete.includes(found.name)) return reply(500, {});
      assets.splice(assets.indexOf(found), 1);
      return reply(204, {});
    }
    if (method === "PATCH") {
      if (failRename) return reply(500, {});
      found.name = JSON.parse(options.body).name;
      return reply(200, publicAsset(found));
    }
    return reply(200, textNames.has(found.name) ? found.bytes.toString("utf8") : found.bytes);
  };
  return {
    fetchFn, calls, assets, byName,
    names: () => assets.map((a) => a.name).sort(),
    at: (url, method = "GET") => calls.findIndex((c) => c.url === url && c.method === method),
  };
}

// The mac-intel artifact's two files, in the folder the release is published from (the
// names the build gives them: attach-intel renames them).
function addIntelFiles(dir, version = "1.2.3") {
  writeFileSync(join(dir, `Afterglow-${version}-x64-mac.zip`), Buffer.alloc(4321, 5));
  writeFileSync(join(dir, `Afterglow-${version}-x64.dmg`), Buffer.alloc(6000, 6));
}

test("attach-intel: the Intel files go up, and latest-mac.json is never deleted before its replacement is there", async () => {
  const dir = releaseFolder();
  try {
    addIntelFiles(dir);
    const before = readFileSync(join(dir, MAC_MANIFEST), "utf8");
    const stub = intelStub(dir, { manifest: before });
    const publishedUrl = stub.byName(MAC_MANIFEST).url;
    const result = await attachIntel({ fetchFn: stub.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.deepEqual(result, { ok: true, problems: [], problem: null, restored: false });

    // The files first, then the manifest that names the zip: a Mac never reads an entry
    // for a file that is not on the release yet.
    const dmg = stub.at(`${UPLOADS}/repos/${REPO}/releases/4242/assets?name=${INTEL_DMG}`, "POST");
    const zip = stub.at(`${UPLOADS}/repos/${REPO}/releases/4242/assets?name=${INTEL_ZIP}`, "POST");
    const incoming = stub.at(`${UPLOADS}/repos/${REPO}/releases/4242/assets?name=${INCOMING}`, "POST");
    const deleted = stub.at(publishedUrl, "DELETE");
    const renamed = stub.calls.findIndex((c) => c.method === "PATCH" && c.url.startsWith(`${API}/repos/${REPO}/releases/assets/`));
    assert.ok(dmg > 0 && zip > dmg, "both Intel files are uploaded");
    assert.ok(incoming > zip, "then the new manifest, before anything is deleted");
    assert.ok(deleted > incoming, "the published manifest is deleted only once its replacement is on the release");
    assert.ok(renamed > deleted, "and the replacement is renamed into its place after that");
    assert.deepEqual(JSON.parse(stub.calls[renamed].opts.body), { name: MAC_MANIFEST });

    // What a Mac gets: one latest-mac.json, naming both zips at the sizes on the release.
    assert.deepEqual(stub.names(), [...REQUIRED_ASSETS, SUMS_NAME, INTEL_DMG, INTEL_ZIP].sort());
    const manifest = JSON.parse(stub.byName(MAC_MANIFEST).bytes.toString("utf8"));
    const read = parseMacManifest(manifest, "1.2.3");
    assert.deepEqual(read.files.map((f) => [f.arch, f.name]), [["arm64", "Afterglow-Mac.zip"], ["x64", INTEL_ZIP]]);
    assert.equal(stub.byName(INTEL_ZIP).bytes.length, 4321, "the zip the build made");
    assert.equal(stub.byName(INTEL_DMG).bytes.length, 6000);
    assert.equal(manifest.files.find((f) => f.arch === "arm64").sha512, JSON.parse(before).files[0].sha512, "the Apple Silicon entry is untouched");

    // The way back is on disk as well, for the day the API is not enough.
    assert.equal(readFileSync(join(dir, `${MAC_MANIFEST}.backup`), "utf8"), before);

    // The job's last step: the same read back, with both Intel files hashed against the
    // ones built here (no manifest names the disk image).
    assert.deepEqual(await checkIntel({ fetchFn: stub.fetchFn, repo: REPO, version: "1.2.3", dir }), { ok: true, problems: [], problem: null });
    const otherDmg = intelStub(dir);
    assert.equal(otherDmg.byName(INTEL_DMG).bytes.length, 6000, "the release has the disk image this run made");
    otherDmg.byName(INTEL_DMG).bytes = Buffer.alloc(6000, 7);
    const swapped = await checkIntel({ fetchFn: otherDmg.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(swapped.ok, false);
    assert.ok(swapped.problems.some((p) => /the release's Afterglow-Mac-Intel\.dmg is not the file built here/.test(p)), swapped.problems.join(" / "));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("attach-intel: a swap that failed puts the old manifest back, and the release is read back either way", async () => {
  const dir = releaseFolder();
  try {
    addIntelFiles(dir);
    const published = readFileSync(join(dir, MAC_MANIFEST), "utf8");

    // The rename that gives the new manifest its name fails: the published name is empty
    // at that moment, which is exactly the state that must never be left behind.
    const stub = intelStub(dir, { manifest: published, failRename: true });
    const result = await attachIntel({ fetchFn: stub.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(result.ok, false);
    assert.equal(result.restored, true, "the old bytes are uploaded again");
    assert.equal(stub.byName(MAC_MANIFEST).bytes.toString("utf8"), published, "byte for byte what the release had");
    assert.equal(stub.names().includes(INCOMING), false, "and nothing is left waiting under another name");
    // The read-back ran on the state that resulted, not on what was meant to happen.
    assert.ok(result.problems.some((p) => /the release's latest-mac\.json is not the one this run made/.test(p)), result.problems.join(" / "));
    assert.ok(result.problems.some((p) => /latest-mac\.json names no Intel zip/.test(p)), result.problems.join(" / "));
    assert.match(result.problems.join(" / "), /run this job again/);

    // When even that fails, the run says where the bytes are and how to put them back.
    const worse = intelStub(dir, { manifest: published, failRename: true, failUpload: [MAC_MANIFEST] });
    const lost = await attachIntel({ fetchFn: worse.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(lost.ok, false);
    assert.equal(lost.restored, false);
    assert.equal(worse.byName(MAC_MANIFEST), null, "nothing there to read");
    assert.ok(lost.problems.some((p) => /upload .*latest-mac\.json\.backup as latest-mac\.json by hand/.test(p)), lost.problems.join(" / "));
    assert.ok(lost.problems.some((p) => /the release has no latest-mac\.json: installed Apple Silicon apps have nothing/.test(p)), lost.problems.join(" / "));

    // A failed upload of the new manifest costs nothing: nothing was deleted, so the
    // release still has the manifest it had, and the read-back says so.
    const clean = intelStub(dir, { manifest: published, failUpload: [INCOMING] });
    const keptUrl = clean.byName(MAC_MANIFEST).url;
    const pull = await attachIntel({ fetchFn: clean.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(pull.ok, false);
    assert.equal(pull.restored, false);
    assert.equal(clean.at(keptUrl, "DELETE"), -1, "the published manifest is never deleted for an upload that did not happen");
    assert.equal(clean.byName(MAC_MANIFEST).bytes.toString("utf8"), published);
    assert.ok(pull.problems.some((p) => /is not the one this run made/.test(p)), pull.problems.join(" / "));

    // The Intel files went up before any of that, since the manifest can name them.
    assert.equal(clean.names().includes(INTEL_DMG), true);

    // A failed upload of the Intel zip leaves half of it on the release, and the read-back
    // says which half rather than the run guessing.
    const half = intelStub(dir, { manifest: published, failUpload: [INTEL_ZIP] });
    const partial = await attachIntel({ fetchFn: half.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(partial.ok, false);
    assert.match(partial.problem, /could not upload Afterglow-Mac-Intel\.zip/);
    assert.ok(partial.problems.some((p) => /the release has no Afterglow-Mac-Intel\.zip/.test(p)), partial.problems.join(" / "));
    assert.equal(half.byName(INTEL_DMG) !== null, true, "the disk image is there, the zip is not");
    assert.equal(half.byName(MAC_MANIFEST).bytes.toString("utf8"), published, "and the manifest still names only the Apple Silicon zip");

    // A draft has no Apple Silicon apps reading it: the Intel files wait for it to be
    // published, and nothing is touched.
    const draft = intelStub(dir, { manifest: published, draft: true });
    const early = await attachIntel({ fetchFn: draft.fetchFn, repo: REPO, version: "1.2.3", dir });
    assert.equal(early.ok, false);
    assert.ok(early.problems.some((p) => /is a draft/.test(p)), early.problems.join(" / "));
    assert.equal(draft.calls.some((c) => c.method !== "GET"), false, "nothing is uploaded to a draft");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("attach-intel: the command takes a folder, a version and --check, and nothing else", () => {
  assert.equal(cli(["attach-intel"]).code, 2, "a folder");
  assert.equal(cli(["attach-intel", "release-files"]).code, 2, "a version");
  assert.equal(cli(["attach-intel", "release-files", "1.2"]).code, 2);
  assert.equal(cli(["attach-intel", "release-files", "1.2.3", "extra"]).code, 2);
  assert.equal(cli(["attach-intel", "release-files", "1.2.3", "--repo", "nope"]).code, 2, "a repo, not a word");
});

// -- the comments after publishing -----------------------------------------------

test("comments: the numbers a release's commits say they close", () => {
  assert.deepEqual(fixedNumbers("fix: the countdown stops\n\nCloses #12"), [12]);
  assert.deepEqual(fixedNumbers("Fixes #12, #13"), [12, 13]);
  assert.deepEqual(fixedNumbers("resolved: #9"), [9]);
  assert.deepEqual(fixedNumbers("closes #12\n\nCloses #12"), [12], "each number gets one comment");
  assert.deepEqual(fixedNumbers("Closes #3 and closes #2"), [2, 3], "in order");
  // A mention is not a fix: only GitHub's own keywords count.
  assert.deepEqual(fixedNumbers("see #12 and #13"), []);
  assert.deepEqual(fixedNumbers("#12 was closed by the release"), []);
  assert.deepEqual(fixedNumbers("feat: close the window (#8)"), [], "the word alone, with no number after it");
  assert.deepEqual(fixedNumbers("feat: closes #5 (#77)"), [5], "the PR number next to it is not a fix");
  assert.deepEqual(fixedNumbers(""), []);
  assert.deepEqual(fixedNumbers(null), []);
});

test("comments: the comment goes on the number, issue or pull request alike", () => {
  // One number per issue and per pull request, and one endpoint that posts to either:
  // a `Closes #12` in a commit body closes whichever 12 is, so nothing here guesses
  // which of the two it read, and a pull request gets the comment too.
  const calls = [];
  const run = (bin, args) => {
    calls.push([bin, ...args]);
    return "";
  };
  const posted = postComment({ repo: "oweber3/afterglow", number: 12, body: "Fixed in Afterglow 0.4.1: https://example/0.4.1", run });
  assert.deepEqual(posted, { ok: true, problem: null });
  assert.deepEqual(calls[0].slice(0, 3), ["gh", "api", "--method"], "gh api, not `gh issue comment`: the number may be a pull request");
  assert.equal(calls[0][3], "POST");
  assert.equal(calls[0][4], "repos/oweber3/afterglow/issues/12/comments", "the endpoint GitHub serves for both");
  assert.equal(calls[0][5], "-f");
  assert.match(calls[0][6], /^body=Fixed in Afterglow 0\.4\.1: /);

  // A comment that cannot be posted is a warning on a release that is already published,
  // never a failed release: the first line of what gh said, and no throw.
  const refused = postComment({
    repo: "oweber3/afterglow",
    number: 9,
    body: "x",
    run: () => {
      const err = new Error("Command failed");
      err.stderr = "HTTP 403: Resource not accessible by integration\nsecond line\n";
      throw err;
    },
  });
  assert.deepEqual(refused, { ok: false, problem: "HTTP 403: Resource not accessible by integration" });
});

test("comments: previousReleaseTag picks the previous v* tag in ancestry, not globally highest", () => {
  const repo = mkdtempSync(join(tmpdir(), "afterglow-comments-git-"));
  const git = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  try {
    git(["init"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    writeFileSync(join(repo, "a.txt"), "1\n");
    git(["add", "."]);
    git(["commit", "-m", "fix: first\n\nCloses #1"]);
    git(["tag", "v0.1.0"]);

    writeFileSync(join(repo, "a.txt"), "2\n");
    git(["add", "."]);
    git(["commit", "-m", "fix: second\n\nCloses #2"]);
    git(["tag", "v0.2.0"]);
    git(["tag", "dev-build"]);

    writeFileSync(join(repo, "a.txt"), "3\n");
    git(["add", "."]);
    git(["commit", "-m", "feat: third\n\nCloses #3"]);
    git(["tag", "v0.3.0"]);

    assert.equal(previousReleaseTag("v0.3.0", { cwd: repo }), "v0.2.0");
    assert.equal(previousReleaseTag("v0.2.0", { cwd: repo }), "v0.1.0");
    assert.equal(previousReleaseTag("v0.1.0", { cwd: repo }), "");
    const log = git(["log", "--format=%B", `${previousReleaseTag("v0.2.0", { cwd: repo })}..v0.2.0`]);
    assert.deepEqual(fixedNumbers(log), [2]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("comments: the command takes a version, and nothing else", () => {
  assert.equal(cli(["comments"]).code, 2);
  assert.equal(cli(["comments", "1.2"]).code, 2);
  assert.equal(cli(["comments", "1.2.3", "--repo", "nope"]).code, 2);
});

// -- Afterglow Dev: which build is newer ----------------------------------------

const devYml = (v) => `version: ${v}\nfiles:\n  - url: Afterglow-Dev-Setup.exe\n    sha512: abc\n    size: 10\npath: Afterglow-Dev-Setup.exe\nsha512: abc\n`;

const reply = (status, body) => ({
  status,
  ok: status >= 200 && status < 300,
  async json() {
    if (body && typeof body === "object" && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) return body;
    throw new Error("not JSON");
  },
  async text() {
    if (typeof body === "string") return body;
    throw new Error("no text");
  },
  async arrayBuffer() {
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    }
    // Over the bytes only: a pooled Buffer's ArrayBuffer is far bigger than the file.
    if (typeof body === "string") {
      const bytes = Buffer.from(body, "utf8");
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    throw new Error("no bytes");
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

test("dev-publish: no prerelease, or a page with none of the build's files, is a confirmed nothing", async () => {
  const noRelease = fakeFetch([[API_TAG, reply(404, { message: "Not Found" })]]);
  assert.deepEqual(await fetchLiveDevYml({ fetchFn: noRelease, repo: "oweber3/afterglow" }), { liveYml: null, problem: null, orphaned: [] });
  assert.deepEqual(await decideDevPublish({ fetchFn: noRelease, repo: "oweber3/afterglow", version: "0.2.1-dev.8" }), { status: "publish", live: null, problem: null });

  // The release is there with nothing of this build's on it: a first publish.
  const noAsset = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "notes.txt", url: ASSET }] })]]);
  assert.deepEqual(await decideDevPublish({ fetchFn: noAsset, repo: "oweber3/afterglow", version: "0.2.1-dev.8" }), { status: "publish", live: null, problem: null });
});

test("dev-publish: a manifest that is gone while the build's own files are there is never a first publish", async () => {
  // A newer run's `gh release upload --clobber` removes dev.yml (or dev-mac.json) before
  // putting it back, and an upload that failed leaves it gone for good. An older run's job
  // that read the missing manifest as "nothing there" then replaced the newer installer
  // with its own, which is what this must not do.
  const windows = fakeFetch([[API_TAG, reply(200, {
    assets: [
      { name: "Afterglow-Dev-Setup.exe", url: ASSET },
      { name: "Afterglow-Dev-Setup.exe.blockmap", url: ASSET },
    ],
  })]]);
  const win = await decideDevPublish({ fetchFn: windows, repo: "oweber3/afterglow", version: "0.2.1-dev.8" });
  assert.equal(win.status, "ambiguous");
  assert.equal(win.live, null);
  assert.match(win.problem, /has Afterglow-Dev-Setup\.exe and Afterglow-Dev-Setup\.exe\.blockmap but no dev\.yml/);
  assert.deepEqual((await fetchLiveDevYml({ fetchFn: windows, repo: "oweber3/afterglow" })).orphaned, ["Afterglow-Dev-Setup.exe", "Afterglow-Dev-Setup.exe.blockmap"]);

  // The Mac is the same question about its own two files (the dmg, the zip).
  const mac = fakeFetch([[API_TAG, reply(200, {
    assets: [
      { name: "Afterglow-Dev-Mac.dmg", url: ASSET },
      { name: "Afterglow-Dev-Mac.zip", url: ASSET },
    ],
  })]]);
  const macDecision = await decideDevPublish({ fetchFn: mac, repo: "oweber3/afterglow", version: "0.2.1-dev.8", manifest: "dev-mac.json" });
  assert.equal(macDecision.status, "ambiguous");
  assert.match(macDecision.problem, /Afterglow-Dev-Mac\.dmg and Afterglow-Dev-Mac\.zip but no dev-mac\.json/);
  const onlyZip = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "Afterglow-Dev-Mac.zip", url: ASSET }] })]]);
  assert.equal((await decideDevPublish({ fetchFn: onlyZip, repo: "oweber3/afterglow", version: "0.2.1-dev.8", manifest: "dev-mac.json" })).status, "ambiguous", "either file is enough to stop");

  // Each job asks about its own build, so the other one's files are no reason to stop.
  const windowsOnly = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "Afterglow-Dev-Setup.exe", url: ASSET }] })]]);
  assert.equal((await decideDevPublish({ fetchFn: windowsOnly, repo: "oweber3/afterglow", version: "0.2.1-dev.8", manifest: "dev-mac.json" })).status, "publish");
  const macOnly = fakeFetch([[API_TAG, reply(200, { assets: [{ name: "Afterglow-Dev-Mac.zip", url: ASSET }] })]]);
  assert.equal((await decideDevPublish({ fetchFn: macOnly, repo: "oweber3/afterglow", version: "0.2.1-dev.8" })).status, "publish");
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

test("release.yml: the version comes from the plugin's file, never from the log", () => {
  const wf = read(".github/workflows/release.yml");
  const version = wf.slice(wf.indexOf("  version:"), wf.indexOf("  build-windows:"));
  assert.doesNotMatch(version, /\|\s*tee/, "a pipeline would hide semantic-release's exit status");
  assert.match(version, /AFTERGLOW_NEXT_VERSION_FILE: next-version\.txt/);
  assert.match(version, /rm -f "\$AFTERGLOW_NEXT_VERSION_FILE"/, "a run that never reaches the plugin leaves no file, which is a failure");
  assert.match(version, /release-check\.mjs next-version "\$AFTERGLOW_NEXT_VERSION_FILE" --exit-status "\$status"/);
  assert.doesNotMatch(version, /next-version release-dry-run\.log/, "the log is not where the version comes from");
  assert.match(version, /id: next/);
  assert.match(version, /version: \$\{\{ steps\.next\.outputs\.version \}\}/);
  // The plugin that writes it is listed, so both runs (the dry run and the real one) go
  // through it: it says "none" when the pipeline starts and the version when there is one.
  assert.ok(JSON.parse(read(".releaserc.json")).plugins.includes("./packaging/semrel-version.cjs"));
});

test("release.yml: nothing is tagged for a version the builds do not carry", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  assert.match(publish, /AFTERGLOW_NEXT_VERSION_FILE: next-version\.txt/);
  assert.match(publish, /release-check\.mjs next-version "\$AFTERGLOW_NEXT_VERSION_FILE" --exit-status "\$status" --expect "\$EXPECTED"/);
  assert.ok(publish.indexOf("--expect") < publish.indexOf("semantic-release > release.log"), "checked before the real run tags anything");
  const realPublish = publish.slice(publish.indexOf("- name: Publish"), publish.indexOf("- name: The draft"));
  assert.match(realPublish, /AFTERGLOW_NEXT_VERSION_FILE: next-version\.txt/, "Publish step also sets AFTERGLOW_NEXT_VERSION_FILE");
});

test("release.yml: every file is checked locally, then the draft's own files are read, then it is published", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));

  // The six files, and the manifests agreeing with them, before semantic-release: this is
  // also what writes SHA256SUMS.txt, so the upload has it.
  assert.match(publish, /release-check\.mjs local release-files "\$VERSION"/);
  assert.ok(publish.indexOf("release-check.mjs local release-files") < publish.indexOf("semantic-release > release.log"));

  // The release is a draft (draftRelease in .releaserc.json) until all of it is there,
  // and what is checked is the draft's own latest-mac.json and latest.yml: the command
  // downloads them through the asset API, compares GitHub's sizes and digests with the
  // files validated here, then PATCHes the draft and reads it back.
  const options = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1];
  assert.equal(options.draftRelease, true);
  assert.match(publish, /release-check\.mjs publish "\$VERSION" --local release-files/);
  assert.ok(publish.indexOf("semantic-release > release.log") < publish.indexOf("release-check.mjs publish"), "after the files are uploaded");
  assert.doesNotMatch(publish, /--allow-draft/, "the manifest built here is not what a draft is checked with");
  assert.doesNotMatch(publish, /releases\?per_page=20/, "the list, the assets and the PATCH are all in the command, where they can be tested");
  assert.doesNotMatch(publish, /-F draft=false/);
  assert.doesNotMatch(publish, /node -e/);

  // The release's file names are CLAUDE.md's, plus SHA256SUMS.txt: the record the
  // promote run checks the draft against, not a file the site or an updater reads.
  const assets = options.assets.map((a) => a.path.replace("release-files/", ""));
  assert.deepEqual([...assets].sort(), [...REQUIRED_ASSETS, SUMS_NAME].sort());

  // Then the published release is checked again as the newest one, with the manifest the
  // release itself has: a download that failed is a failed check, never one less thing.
  assert.match(publish, /gh release view .*--json tagName,isDraft,isPrerelease,assets/);
  assert.match(publish, /release-check\.mjs release release-check\/release\.json "\$VERSION" --manifest release-check\/latest-mac\.json/);
  assert.match(publish, /for attempt in 1 2 3 4 5 6/);
  assert.doesNotMatch(publish, /grep -q "Published release/, "a log line is not the release");
  assert.doesNotMatch(publish, /build-mac-intel|Afterglow-Mac-Intel/, "the Intel files never hold the release back");
});

test("release.yml: the issues and pull requests are commented on after the release is published", () => {
  const wf = read(".github/workflows/release.yml");
  const publish = wf.slice(wf.indexOf("  publish:"), wf.indexOf("  attach-intel:"));
  const options = JSON.parse(read(".releaserc.json")).plugins.find((p) => Array.isArray(p) && p[0] === "@semantic-release/github")[1];
  // The plugin comments as soon as the release exists, which is a draft nobody can open.
  assert.equal(options.successCommentCondition, false);
  assert.equal(options.releasedLabels, false, "and no label on a draft either");
  assert.match(publish, /release-check\.mjs comments "\$VERSION"/);
  assert.ok(publish.indexOf("release-check.mjs publish") < publish.indexOf("release-check.mjs comments"), "after it is published");
  assert.match(publish, /id: publish/);
  assert.match(publish, /if: steps\.publish\.outputs\.published == 'true'/, "and only by the run that published it, so a re-run says nothing twice");
  assert.match(wf, /issues: write/, "the comment needs the permission");
  assert.match(wf, /pull-requests: write/, "a `Closes #12` can name a pull request as well as an issue");
});

test("release.yml: a draft that could not be published is recovered with promote_tag, not by deleting the tag", () => {
  const wf = read(".github/workflows/release.yml");
  const promote = wf.slice(wf.indexOf("  promote:"));
  assert.match(wf, /workflow_dispatch:\s*\n\s+inputs:\s*\n\s+promote_tag:/, "the input is on workflow_dispatch");
  assert.match(promote, /if: github\.event_name == 'workflow_dispatch' && inputs\.promote_tag != ''/);
  assert.match(promote, /contents: write/);
  // The tag has to be a release tag, and the version comes from it.
  assert.match(promote, /case "\$TAG" in/);
  assert.match(promote, /echo "VERSION=\$\{TAG#v\}" >> "\$GITHUB_ENV"/);
  assert.match(promote, /::error::promote_tag has to be a release tag/);
  // The same check and the same command, without a folder to compare with.
  assert.match(promote, /run: node packaging\/release-check\.mjs publish "\$VERSION"/);
  assert.match(promote, /steps\.publish\.outputs\.is_latest/);
  assert.match(promote, /gh release view "v\$VERSION" --json tagName,isDraft,isPrerelease,assets/);
  assert.match(promote, /gh release view --json tagName,isDraft,isPrerelease,assets/);
  assert.match(promote, /release-check\.mjs release release-check\/release\.json "\$VERSION" --manifest release-check\/latest-mac\.json/, "and it is read back as the published release");
  // Both Intel files are checked, not just the disk image: attach-intel uploads the two
  // together, and a release with one of them is a Mac that finds half an update.
  const noticeAt = promote.indexOf("::notice::");
  const noticeCheck = promote.slice(promote.lastIndexOf("if !", noticeAt), noticeAt);
  assert.ok(noticeCheck.includes('"Afterglow-Mac-Intel\\.dmg"'), noticeCheck);
  assert.ok(noticeCheck.includes('"Afterglow-Mac-Intel\\.zip"'), noticeCheck);
  assert.match(noticeCheck, /\|\|/, "the notice is printed when either one is missing");
  assert.match(promote, /release-check\.mjs comments "\$VERSION"/);
  // A normal push does not run the recovery; a recovery does not build or test anything.
  assert.match(wf, /if: github\.ref == 'refs\/heads\/main' && inputs\.promote_tag == ''/);
  assert.match(wf, /if: inputs\.promote_tag == ''\n    uses: \.\/\.github\/workflows\/tests\.yml/);
});

test("release.yml: the Intel files are read back from the release, not just uploaded", () => {
  const wf = read(".github/workflows/release.yml");
  const intel = wf.slice(wf.indexOf("  attach-intel:"), wf.indexOf("  promote:"));
  // One command does the whole thing, so what a release is left with is tested and not
  // shell: the two files, then the manifest swapped without a gap (never a
  // `gh release upload --clobber`, which deletes the published manifest first and would
  // leave installed Apple Silicon apps with nothing to check for updates against).
  const upload = intel.indexOf('attach-intel release-files "$VERSION"');
  assert.ok(upload > 0, "the job runs the script");
  assert.doesNotMatch(intel, /gh release upload .*latest-mac\.json/, "a --clobber upload deletes the published manifest before it puts one back");
  assert.doesNotMatch(intel, /updater-files\.mjs --mac-intel/, "the swap lives in the script, where it can be tested");
  // The upload is not the word for it: what a Mac downloads is. The release is read back
  // from GitHub by the same command in --check, in a step that runs whether the upload
  // did or not, so the run reports what the release has rather than what it meant to do.
  const checkAt = intel.indexOf('attach-intel release-files "$VERSION" --check');
  assert.ok(checkAt > upload, "after the upload, off the release itself");
  const step = intel.slice(intel.lastIndexOf("- name:", checkAt), checkAt);
  assert.match(step, /if: \$\{\{ !cancelled\(\) \}\}/, "and it runs even when the upload step failed");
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
