// The checks that decide whether a run publishes, kept out of the workflow so
// they can be tested: .github/workflows/release.yml and
// .github/workflows/dev-build.yml run them.
//
//   node packaging/release-check.mjs next-version release-dry-run.log --exit-status 0
//   node packaging/release-check.mjs release release.json 1.2.3 [--manifest latest-mac.json]
//   node packaging/release-check.mjs dev-publish live/dev.yml 1.2.1-dev.12
//
// next-version reads semantic-release's dry run. The version comes from its own
// line, "The next release version is 1.2.3"; "nothing to publish" only from
// "There are no relevant changes, so no new version is released." Everything
// else (a failed dry run, output with neither line) is a failure: an empty
// version skips every build, so a run that only *looked* empty would stay green
// and publish nothing.
//
// release checks what GitHub has, not a log or the local build directory: the
// newest published release, downloaded with
// `gh release view --json tagName,isDraft,isPrerelease,assets`, must be this
// version (that is what the site's buttons and electron-updater's "latest
// release" resolve to), not a draft or prerelease, and must carry every file
// CLAUDE.md and both updaters need, under exactly those names. With --manifest
// (the latest-mac.json downloaded from the release) it must be one the Mac app
// accepts and must name the zip that is in the release, same size. The Intel
// Mac files are added later (release.yml attach-intel) and are never required.
//
// dev-publish is the Mac path's newer-build comparison for the Windows job: a
// re-run of an older run's job must not put its files back over a newer build.
// Exit 0: publish. 3: the prerelease already has a newer build. 1: the dev.yml
// on the prerelease is not usable. 2: wrong arguments.

import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readLatestYml } from "./updater-files.mjs";

// The app's updater: the manifest is checked with the parser the app uses.
const { MAC_ZIPS, MAC_MANIFEST, isNewer, parseVersion, parseMacManifest } = createRequire(import.meta.url)("../electron/lib/updates.js");

// Every release carries these, under exactly these names (CLAUDE.md): the site's
// download buttons link to the .exe and the .dmg, electron-updater reads
// latest.yml and the .blockmap, and the Mac app reads latest-mac.json and the
// zip it names. The Intel Mac .dmg and .zip come a few minutes later
// (release.yml attach-intel) and are not required here.
export const REQUIRED_ASSETS = Object.freeze([
  "Afterglow-Setup.exe",
  "Afterglow-Setup.exe.blockmap",
  "latest.yml",
  "Afterglow-Mac.dmg",
  "Afterglow-Mac.zip",
  "latest-mac.json",
]);

const VERSION_LINE = /The next release version is (\d+\.\d+\.\d+)(?![\d.])/;
// semantic-release's own line; tolerant of the punctuation around it, not of
// its absence (an unknown log is a failure, not "nothing to publish").
const NOTHING_TO_RELEASE = /no relevant changes|no new version is released/i;

// What the dry run said: the version to release, or that there is nothing to.
export function readNextVersion(log) {
  const text = String(log || "");
  const line = VERSION_LINE.exec(text);
  if (line) return { version: line[1], nothingToPublish: false };
  return { version: null, nothingToPublish: NOTHING_TO_RELEASE.test(text) };
}

// ok: the run may go on; version '' means nothing to publish. A dry run that
// failed, or that said neither, is not "nothing to publish".
export function decideNextVersion({ exitStatus = 0, log = "" } = {}) {
  const { version, nothingToPublish } = readNextVersion(log);
  if (Number(exitStatus) !== 0) {
    return { ok: false, version: "", problem: `semantic-release --dry-run failed (exit ${exitStatus}), so there is no next version to build` };
  }
  if (version) return { ok: true, version, problem: null };
  if (nothingToPublish) return { ok: true, version: "", problem: null };
  return {
    ok: false,
    version: "",
    problem: 'the dry run neither named a version ("The next release version is ...") nor said there was nothing to release',
  };
}

// Problems (empty: published, with every file). `release` is what
// `gh release view --json tagName,isDraft,isPrerelease,assets` printed for the
// newest published release; `manifest` is that release's latest-mac.json.
export function checkRelease(release, version, { manifest = null } = {}) {
  if (!release || typeof release !== "object") return ["the newest published release could not be read"];
  const problems = [];
  if (release.tagName !== `v${version}`) {
    problems.push(`the newest published release is ${release.tagName || "none"}, not v${version}: the site's buttons and the app's updater would find another release`);
  }
  if (release.isDraft !== false) problems.push("the release is a draft: drafts stay invisible to the site and to installed apps");
  if (release.isPrerelease !== false) problems.push("the release is a prerelease: it is never the latest release, so installed apps would not update");
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = (name) => assets.find((a) => a && a.name === name);
  for (const name of REQUIRED_ASSETS) {
    const a = asset(name);
    if (!a) problems.push(`missing ${name}`);
    else if (!(Number.isSafeInteger(a.size) && a.size > 0)) problems.push(`${name} has no content (${a.size} bytes)`);
  }
  if (manifest !== null) {
    const read = parseMacManifest(manifest, version, MAC_ZIPS);
    if (!read) {
      problems.push(`${MAC_MANIFEST} is not one the Mac app accepts for ${version}`);
    } else {
      if (!read.files.some((f) => f.arch === "arm64")) problems.push(`${MAC_MANIFEST} names no Apple Silicon zip`);
      for (const f of read.files) {
        const a = asset(f.name);
        if (!a) problems.push(`${MAC_MANIFEST} names ${f.name}, which the release does not have`);
        else if (a.size !== f.size) problems.push(`${MAC_MANIFEST} says ${f.name} is ${f.size} bytes, the release has ${a.size}`);
      }
    }
  }
  return problems;
}

// dev-build.yml's Windows job, like publish-mac for the Mac: publish, or leave a
// newer build alone. `liveYml` is the prerelease's dev.yml as it is now (null:
// there is none yet), `version` this run's.
export function decideDevPublish(liveYml, version) {
  if (liveYml === null || liveYml === undefined) return { status: "publish", live: null };
  const live = readLatestYml(String(liveYml)).version;
  if (!parseVersion(live) || !parseVersion(version)) return { status: "broken", live };
  if (isNewer(live, version)) return { status: "newer", live };
  return { status: "publish", live };
}

// -- Command line ---------------------------------------------------------------

const readText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const readJson = (path) => {
  const text = readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// GITHUB_OUTPUT and GITHUB_STEP_SUMMARY when GitHub runs this, nothing in tests.
const append = (file, text) => {
  if (file) appendFileSync(file, text);
};

// The value after `flag`, or null when it isn't there.
function parseOptional(args, flag) {
  const i = args.indexOf(flag);
  if (i < 0) return null;
  const value = args[i + 1];
  if (!value) return null;
  return value;
}

function withoutFlag(args, flag) {
  const i = args.indexOf(flag);
  return i < 0 ? [...args] : args.filter((_, n) => n !== i && n !== i + 1);
}

function nextVersion(args) {
  const statusAt = args.indexOf("--exit-status");
  const exitStatus = statusAt < 0 ? 0 : Number(args[statusAt + 1]);
  const [logPath, ...rest] = withoutFlag(args, "--exit-status");
  if (!logPath || rest.length || !Number.isInteger(exitStatus) || exitStatus < 0) {
    console.error("usage: node packaging/release-check.mjs next-version <semantic-release log> [--exit-status N]");
    return 2;
  }
  const log = readText(logPath);
  if (log === null) {
    console.error(`::error::could not read ${logPath}: the dry run wrote no log`);
    return 1;
  }
  const { ok, version, problem } = decideNextVersion({ exitStatus, log });
  if (!ok) {
    console.error(`::error::${problem}. Not treating it as "nothing to publish".`);
    return 1;
  }
  append(process.env.GITHUB_OUTPUT, `version=${version}\n`);
  const summary = version
    ? `Next release: v${version}`
    : "No feat/fix/perf commits since the last release: nothing to publish.";
  append(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  console.log(summary);
  return 0;
}

function release(args) {
  const [releasePath, version, ...rest] = withoutFlag(args, "--manifest");
  const manifestPath = parseOptional(args, "--manifest");
  if (!releasePath || rest.length || !/^\d+\.\d+\.\d+$/.test(version || "") || (args.includes("--manifest") && !manifestPath)) {
    console.error("usage: node packaging/release-check.mjs release <gh release view --json ... output> <version> [--manifest <latest-mac.json>]");
    return 2;
  }
  const json = readJson(releasePath);
  if (json === null) {
    console.error(`::error::could not read ${releasePath}: gh release view wrote nothing usable`);
    return 1;
  }
  let manifest = null;
  if (manifestPath) {
    manifest = readJson(manifestPath);
    if (manifest === null) manifest = {}; // reported as "not one the app accepts"
  }
  const problems = checkRelease(json, version, { manifest });
  if (problems.length) {
    for (const p of problems) console.error(`::error::v${version} is not published with every file: ${p}`);
    return 1;
  }
  const files = REQUIRED_ASSETS.join(", ");
  console.log(`v${version} is the newest published release${manifestPath ? `; latest-mac.json is one the Mac app accepts` : ""}, with ${files}`);
  return 0;
}

function devPublish(args) {
  const [livePath, version, ...rest] = args;
  if (!livePath || rest.length || !/^\d+\.\d+\.\d+-dev\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/release-check.mjs dev-publish <dev.yml from the prerelease> <X.Y.Z-dev.N>");
    return 2;
  }
  const liveYml = readText(livePath);
  const { status, live } = decideDevPublish(liveYml, version);
  if (status === "broken") {
    console.error(`::error::${livePath} is not a dev.yml the updater can use (version ${live === null ? "none" : live})`);
    return 1;
  }
  if (status === "newer") {
    console.log(`The dev-build prerelease already has the newer Afterglow Dev ${live}: ${version} is not published`);
    return 3;
  }
  console.log(`The dev-build prerelease has no newer build${live ? ` (it has ${live})` : ""}: publishing Afterglow Dev ${version}`);
  return 0;
}

const COMMANDS = { "next-version": nextVersion, release, "dev-publish": devPublish };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...args] = process.argv.slice(2);
  const run = COMMANDS[command];
  if (run) {
    // The exit code, not process.exit(): stdout and stderr are pipes in Actions
    // (asynchronous), so exiting outright can cut off the ::error:: lines that
    // say what is wrong.
    process.exitCode = run(args);
  } else {
    console.error(`usage: node packaging/release-check.mjs <${Object.keys(COMMANDS).join("|")}> ...`);
    process.exitCode = 2;
  }
}
