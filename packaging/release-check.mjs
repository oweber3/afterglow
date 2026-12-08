// The checks that decide whether a release or a dev build publishes, kept out of
// the workflows so they can be tested: .github/workflows/release.yml and
// .github/workflows/dev-build.yml run them.
//
//   node packaging/release-check.mjs next-version release-dry-run.log --exit-status 0 [--expect 1.2.3]
//   node packaging/release-check.mjs local release-files 1.2.3
//   node packaging/release-check.mjs release releases.json 1.2.3 --manifest latest-mac.json [--allow-draft]
//   node packaging/release-check.mjs dev-publish 1.2.1-dev.12 [--repo owner/name]
//
// Exit codes: 0 publish / all good, 1 a failure, 2 wrong arguments, 3 the
// prerelease already has a newer dev build (nothing to do, not an error).
//
// next-version reads semantic-release's dry run, but not by looking for the first
// version-shaped text: the commit analyzer prints every commit subject in its own
// log lines, so a subject such as `docs: The next release version is 9.9.9` would
// win if it did. Only a line carrying semantic-release's *own* prefix counts, and
// its message has to start with the sentence; two different versions in it is a
// failure, not a coin toss. With --expect (release.yml's publish job) the version
// semantic-release is about to publish must be the one the binaries were stamped
// with, or nothing is tagged. "Nothing to publish" comes only from
// "There are no relevant changes, so no new version is released." Everything else
// (a failed dry run, output with neither) is a failure: an empty version skips
// every build, so a run that only *looked* empty would stay green and publish
// nothing.
//
// local checks what is about to be uploaded, before anything is: every file
// CLAUDE.md names is there and has content, latest.yml agrees with the installer
// next to it (name, size, SHA-512) and latest-mac.json is one the Mac app accepts
// and agrees with its zip. A release that is missing a file the updaters need is
// never a good one to make.
//
// release checks what GitHub has, not a log or the local build directory. It
// takes `gh api repos/<owner>/<repo>/releases` (the list, which does include
// drafts: asked by tag, a draft can be a 404) or `gh release view --json ...`,
// and the release for this version must carry every file CLAUDE.md and both
// updaters need, under exactly those names, not be a prerelease, and (--allow-draft
// for the check that runs while the release is still a draft) end up published.
// The --manifest is the latest-mac.json from the release itself: it must be one
// the Mac app accepts and must name the zip that is in the release, same size.
// It is required, so a download that failed cannot turn into "one less thing to
// check". The Intel Mac files are added later (release.yml attach-intel) and are
// never required.
//
// dev-publish is the Mac path's newer-build comparison for the Windows job, asked
// the way the Mac job asks it: GitHub, not a file a failed download left behind. A
// dev.yml that is confirmed absent (no prerelease, or no such asset on it) means
// publish; a read that failed (network, 500, no asset list) is a failure, never
// "nothing there", because publishing over a newer build is the one thing this
// must not do. Builds are compared by their run number (X.Y.Z-dev.N), not by the
// version in front of it: 0.2.1-dev.100 is newer than 0.2.2-dev.99, since the run
// number only ever climbs while the release the dev build sits above can change
// beneath it.

import { appendFileSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { FINAL_NAME, checkLatestYml, readLatestYml, sha512Base64 } from "./updater-files.mjs";

// The app's updater: the manifest is checked with the parser the app uses.
const { MAC_ZIPS, MAC_MANIFEST, parseMacManifest } = createRequire(import.meta.url)("../electron/lib/updates.js");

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

// -- next version ---------------------------------------------------------------

// semantic-release's own line, as signale prints it:
//   [7:02:13 PM] [semantic-release] › ℹ  The next release version is 0.4.1
// A plugin's line carries the plugin's name in a second bracket, and that is
// where the commit analyzer prints each commit subject:
//   [7:02:12 PM] [semantic-release] [@semantic-release/commit-analyzer] › ℹ  Analyzing commit: docs: The next release version is 9.9.9
// So the prefix has to be the core logger's (no second bracket) *and* the
// message has to start with the sentence: a subject can be either one alone, not
// both. The glyph after "›" is skipped, whatever signale drew.
const CORE_LINE = /^(?:\[[^\]]*\]\s*)?\[semantic-release\]\s*›\s*(?:[^\w\s]+\s*)?(.*)$/u;
const VERSION_SAID = /^The next release version is (\d+\.\d+\.\d+)(?![\d.+-])/;
// semantic-release's own line, anchored at the start of the message the same
// way: "There are no relevant changes, so no new version is released." Anything
// else (an unknown log, a reworded one) is a failure, not "nothing to publish".
const NOTHING_SAID = /^(?:there (?:are|were) no relevant changes|no relevant changes)/i;

// What the dry run said: the version to release, that there is nothing to, or a
// problem (the log named more than one version, so it names none).
export function readNextVersion(log) {
  const text = String(log || "");
  const seen = new Set();
  let nothing = false;
  for (const line of text.split(/\r?\n/)) {
    const core = CORE_LINE.exec(line.trim());
    if (!core) continue;
    const said = VERSION_SAID.exec(core[1]);
    if (said) seen.add(said[1]);
    else if (NOTHING_SAID.test(core[1])) nothing = true;
  }
  if (seen.size === 1) return { version: [...seen][0], nothingToPublish: false, problem: null };
  if (seen.size > 1) {
    return {
      version: null,
      nothingToPublish: false,
      problem: `the dry run named more than one version (${[...seen].join(", ")}), so there is no telling which one it would publish`,
    };
  }
  return { version: null, nothingToPublish: nothing, problem: null };
}

// ok: the run may go on; version '' means nothing to publish. A dry run that
// failed, that said neither, or that disagreed with `expect` (the version the
// builds were stamped with) is not "nothing to publish".
export function decideNextVersion({ exitStatus = 0, log = "", expect = null } = {}) {
  const { version, nothingToPublish, problem } = readNextVersion(log);
  if (Number(exitStatus) !== 0) {
    return { ok: false, version: "", problem: `semantic-release --dry-run failed (exit ${exitStatus}), so there is no next version to build` };
  }
  if (problem) return { ok: false, version: "", problem };
  const wanted = expect === null || expect === undefined || expect === "" ? null : String(expect);
  if (wanted) {
    if (!version) {
      return {
        ok: false,
        version: "",
        problem: nothingToPublish
          ? `semantic-release has nothing to publish, but the builds were stamped with ${wanted}`
          : `the dry run named no version, so it cannot be the ${wanted} the builds were stamped with`,
      };
    }
    if (version !== wanted) {
      return { ok: false, version: "", problem: `semantic-release is about to publish ${version}, but the builds were stamped with ${wanted}: nothing was tagged` };
    }
    return { ok: true, version, problem: null };
  }
  if (version) return { ok: true, version, problem: null };
  if (nothingToPublish) return { ok: true, version: "", problem: null };
  return {
    ok: false,
    version: "",
    problem: 'the dry run neither named a version ("The next release version is ...") nor said there was nothing to release',
  };
}

// -- What is about to be uploaded ------------------------------------------------

const sizeOf = (dir, name) => {
  try {
    const st = statSync(join(dir, name));
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
};

// Problems (empty: ready to publish) with the folder a release is published from.
export function checkLocalFiles(dir, version) {
  const problems = [];
  const missing = new Set();
  for (const name of REQUIRED_ASSETS) {
    if (!sizeOf(dir, name)) {
      problems.push(`${name} is missing or empty`);
      missing.add(name);
    }
  }
  // The Windows updater reads latest.yml and then the file it names.
  if (!missing.has(FINAL_NAME) && !missing.has("latest.yml")) {
    const info = readLatestYml(readFileSync(join(dir, "latest.yml"), "utf8"));
    const found = checkLatestYml(info, {
      version,
      name: FINAL_NAME,
      sha512: sha512Base64(join(dir, FINAL_NAME)),
      size: sizeOf(dir, FINAL_NAME),
    });
    for (const p of found) problems.push(`latest.yml: ${p}`);
  }
  // The Mac app reads latest-mac.json and then the zip it names.
  if (!missing.has(MAC_MANIFEST)) {
    let json = null;
    try {
      json = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8"));
    } catch {
      json = null;
    }
    const read = json && parseMacManifest(json, version, MAC_ZIPS);
    if (!read) {
      problems.push(`${MAC_MANIFEST} is not one the Mac app accepts for ${version}`);
    } else {
      if (!read.files.some((f) => f.arch === "arm64")) problems.push(`${MAC_MANIFEST} names no Apple Silicon zip`);
      for (const f of read.files) {
        const size = sizeOf(dir, f.name);
        if (!size) problems.push(`${MAC_MANIFEST} names ${f.name}, which is not here`);
        else if (size !== f.size) problems.push(`${MAC_MANIFEST} says ${f.name} is ${f.size} bytes, the file is ${size}`);
        else if (sha512Base64(join(dir, f.name)) !== f.sha512) problems.push(`the SHA-512 ${MAC_MANIFEST} has for ${f.name} does not match the file`);
      }
    }
  }
  return problems;
}

// -- What GitHub has -------------------------------------------------------------

// Problems (empty: published, with every file). `release` is one release, with
// the fields below (`gh release view --json ...`, or normalized from the REST
// list); `manifest` is that release's latest-mac.json.
export function checkRelease(release, version, { manifest = null, allowDraft = false } = {}) {
  if (!release || typeof release !== "object") return ["the release on GitHub could not be read"];
  const problems = [];
  if (release.tagName !== `v${version}`) {
    problems.push(`the newest published release is ${release.tagName || "none"}, not v${version}: the site's buttons and the app's updater would find another release`);
  }
  if (release.isDraft !== false && !allowDraft) problems.push("the release is a draft: drafts stay invisible to the site and to installed apps");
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

// One release, under the names checkRelease reads, from either `gh release view
// --json tagName,isDraft,isPrerelease,assets` or the REST list (`gh api
// repos/<owner>/<repo>/releases`, which is the way to see a draft: asked by tag,
// a draft can be a 404). { release, problem }: problem set means there is nothing
// to read for this version.
export function readRelease(json, version) {
  if (!json || typeof json !== "object") return { release: null, problem: "no release could be read" };
  let one = json;
  if (Array.isArray(json)) {
    one = json.find((r) => r && (r.tag_name === `v${version}` || r.tagName === `v${version}`)) || null;
    if (!one) return { release: null, problem: `there is no release for v${version} on GitHub` };
  }
  const assets = Array.isArray(one.assets) ? one.assets.map((a) => ({ name: a && a.name, size: a && a.size })) : one.assets;
  return {
    release: {
      tagName: one.tagName === undefined ? one.tag_name : one.tagName,
      isDraft: one.isDraft === undefined ? one.draft : one.isDraft,
      isPrerelease: one.isPrerelease === undefined ? one.prerelease : one.isPrerelease,
      assets,
    },
    problem: null,
  };
}

// -- Afterglow Dev: which build is newer ----------------------------------------

const DEV_TAG = "dev-build";
const DEV_YML = "dev.yml";
const API = "https://api.github.com";

// X.Y.Z-dev.N -> N, the workflow run number. Null if it is not a dev version:
// there is then nothing to compare, and guessing is how an older build replaces
// a newer one.
export function devRun(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)-dev\.(\d+)$/.exec(String(version || "").trim());
  return m ? Number(m[4]) : null;
}

// What the dev-build prerelease has, asked the way the Mac job asks it.
//   { liveYml, problem }: liveYml null with no problem is a *confirmed* nothing
//   (no prerelease, or no dev.yml on it). A problem is a read that failed, and the
//   caller must never take that for "nothing there".
export async function fetchLiveDevYml({ fetchFn, repo, token = null, tag = DEV_TAG, timeoutMs = 20000 } = {}) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "afterglow-release-check" };
  const authed = token ? { ...headers, Authorization: `Bearer ${token}` } : headers;
  const signal = AbortSignal.timeout(timeoutMs);
  const failed = (err) => `could not ask GitHub for the ${tag} prerelease (${err && err.message ? err.message : err})`;
  let listing;
  try {
    listing = await fetchFn(`${API}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers: authed, signal });
  } catch (err) {
    return { liveYml: null, problem: failed(err) };
  }
  if (listing.status === 404) return { liveYml: null, problem: null }; // no prerelease yet
  if (listing.status !== 200) return { liveYml: null, problem: `GitHub answered ${listing.status} for the ${tag} prerelease` };
  let json = null;
  try {
    json = await listing.json();
  } catch {
    return { liveYml: null, problem: `the ${tag} prerelease listing is not JSON` };
  }
  const assets = json && Array.isArray(json.assets) ? json.assets : null;
  if (!assets) return { liveYml: null, problem: `the ${tag} prerelease listing has no asset list` };
  const asset = assets.find((a) => a && a.name === DEV_YML);
  if (!asset) return { liveYml: null, problem: null }; // listed, and it is not there
  if (!asset.url) return { liveYml: null, problem: `${DEV_YML} is listed on the ${tag} prerelease without a URL` };
  let file;
  try {
    file = await fetchFn(asset.url, { headers: { ...authed, Accept: "application/octet-stream" }, signal });
  } catch (err) {
    return { liveYml: null, problem: `could not download ${DEV_YML} (${err && err.message ? err.message : err})` };
  }
  if (file.status === 404) return { liveYml: null, problem: `${DEV_YML} is listed on the ${tag} prerelease, but GitHub has no file for it` };
  if (file.status !== 200) return { liveYml: null, problem: `GitHub answered ${file.status} for ${DEV_YML}` };
  try {
    return { liveYml: await file.text(), problem: null };
  } catch (err) {
    return { liveYml: null, problem: `could not read ${DEV_YML} (${err && err.message ? err.message : err})` };
  }
}

// The build on the prerelease is newer, this one is (or is the same run: a re-run
// may refresh its own files), or there is nothing to compare. By run number only:
// 0.2.1-dev.100 must not be replaced by 0.2.2-dev.99, which is what comparing the
// versions as versions would allow.
export function compareDevBuilds(live, version) {
  const liveRun = devRun(live);
  const run = devRun(version);
  if (!liveRun || !run) return { status: "broken", live: live || null };
  if (liveRun > run) return { status: "newer", live };
  return { status: "publish", live };
}

// publish, newer, broken (dev.yml is not a dev build's) or failed (it could not be
// read at all: never publish on that).
export async function decideDevPublish({ fetchFn, repo, token = null, version, tag = DEV_TAG } = {}) {
  const { liveYml, problem } = await fetchLiveDevYml({ fetchFn, repo, token, tag });
  if (problem) return { status: "failed", live: null, problem };
  if (liveYml === null) return { status: "publish", live: null, problem: null };
  const live = readLatestYml(liveYml).version;
  return { ...compareDevBuilds(live, version), problem: null };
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

// A flag with no value of its own.
const without = (args, flag) => args.filter((a) => a !== flag);

function nextVersion(args) {
  const statusAt = args.indexOf("--exit-status");
  const exitStatus = statusAt < 0 ? 0 : Number(args[statusAt + 1]);
  const expect = parseOptional(args, "--expect");
  const [logPath, ...rest] = withoutFlag(withoutFlag(args, "--exit-status"), "--expect");
  if (
    !logPath || rest.length || !Number.isInteger(exitStatus) || exitStatus < 0
    || (args.includes("--expect") && !expect)
  ) {
    console.error("usage: node packaging/release-check.mjs next-version <semantic-release log> [--exit-status N] [--expect X.Y.Z]");
    return 2;
  }
  const log = readText(logPath);
  if (log === null) {
    console.error(`::error::could not read ${logPath}: the dry run wrote no log`);
    return 1;
  }
  const { ok, version, problem } = decideNextVersion({ exitStatus, log, expect });
  if (!ok) {
    console.error(`::error::${problem}. Not treating it as "nothing to publish".`);
    return 1;
  }
  append(process.env.GITHUB_OUTPUT, `version=${version}\n`);
  const summary = version
    ? `Next release: v${version}${expect ? `, the version the builds were stamped with` : ""}`
    : "No feat/fix/perf commits since the last release: nothing to publish.";
  append(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  console.log(summary);
  return 0;
}

function local(args) {
  const [dir, version, ...rest] = args;
  if (!dir || rest.length || !/^\d+\.\d+\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/release-check.mjs local <folder to publish> <version>");
    return 2;
  }
  const problems = checkLocalFiles(dir, version);
  if (problems.length) {
    for (const p of problems) console.error(`::error::${dir} is not ready to publish: ${p}`);
    return 1;
  }
  console.log(`${dir} has every file v${version} publishes, and both manifests agree with the files next to them`);
  return 0;
}

function release(args) {
  const manifestPath = parseOptional(args, "--manifest");
  const allowDraft = args.includes("--allow-draft");
  const [releasePath, version, ...rest] = without(withoutFlag(args, "--manifest"), "--allow-draft");
  if (!releasePath || rest.length || !/^\d+\.\d+\.\d+$/.test(version || "") || !manifestPath) {
    console.error("usage: node packaging/release-check.mjs release <gh api releases, or gh release view --json ...> <version> --manifest <latest-mac.json from the release> [--allow-draft]");
    return 2;
  }
  const json = readJson(releasePath);
  if (json === null) {
    console.error(`::error::could not read ${releasePath}: GitHub wrote nothing usable`);
    return 1;
  }
  const { release: one, problem } = readRelease(json, version);
  if (problem) {
    console.error(`::error::v${version} is not published with every file: ${problem}`);
    return 1;
  }
  // A manifest that could not be read is a failure, never "one less thing to check".
  const manifestText = readText(manifestPath);
  if (manifestText === null) {
    console.error(`::error::v${version} is not published with every file: ${manifestPath} was not downloaded (${MAC_MANIFEST} must be read from the release)`);
    return 1;
  }
  let manifest = null;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    manifest = null;
  }
  if (manifest === null) {
    console.error(`::error::v${version} is not published with every file: ${manifestPath} is not JSON`);
    return 1;
  }
  const problems = checkRelease(one, version, { manifest, allowDraft });
  if (problems.length) {
    for (const p of problems) console.error(`::error::v${version} is not published with every file: ${p}`);
    return 1;
  }
  const files = REQUIRED_ASSETS.join(", ");
  console.log(`v${version} is the release${allowDraft ? "" : " and it is published"}, with ${files}; ${MAC_MANIFEST} is one the Mac app accepts`);
  return 0;
}

async function devPublish(args) {
  const repo = parseOptional(args, "--repo") || process.env.GITHUB_REPOSITORY || "";
  const [version, ...rest] = withoutFlag(args, "--repo");
  if (!version || rest.length || !/^\d+\.\d+\.\d+-dev\.\d+$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error("usage: node packaging/release-check.mjs dev-publish <X.Y.Z-dev.N> [--repo owner/name]");
    return 2;
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  const { status, live, problem } = await decideDevPublish({ fetchFn: globalThis.fetch, repo, token, version });
  if (status === "failed") {
    console.error(`::error::${problem}: ${version} is not published (a read that failed is not "nothing there")`);
    return 1;
  }
  if (status === "broken") {
    console.error(`::error::the ${DEV_YML} on the ${DEV_TAG} prerelease is not a dev build (version ${live === null ? "none" : live}), so ${version} is not published`);
    return 1;
  }
  if (status === "newer") {
    console.log(`The ${DEV_TAG} prerelease already has the newer Afterglow Dev ${live}: ${version} is not published`);
    return 3;
  }
  console.log(`The ${DEV_TAG} prerelease has no newer build${live ? ` (it has ${live})` : ""}: publishing Afterglow Dev ${version}`);
  return 0;
}

const COMMANDS = { "next-version": nextVersion, local, release, "dev-publish": devPublish };

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [command, ...args] = process.argv.slice(2);
  const run = COMMANDS[command];
  if (run) {
    // The exit code, not process.exit(): stdout and stderr are pipes in Actions
    // (asynchronous), so exiting outright can cut off the ::error:: lines that
    // say what is wrong.
    Promise.resolve()
      .then(() => run(args))
      .then((code) => {
        process.exitCode = code;
      })
      .catch((err) => {
        console.error(`::error::${err && err.message ? err.message : err}`);
        process.exitCode = 1;
      });
  } else {
    console.error(`usage: node packaging/release-check.mjs <${Object.keys(COMMANDS).join("|")}> ...`);
    process.exitCode = 2;
  }
}
