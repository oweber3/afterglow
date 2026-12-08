// The checks that decide whether a release or a dev build publishes, kept out of
// the workflows so they can be tested: .github/workflows/release.yml and
// .github/workflows/dev-build.yml run them.
//
//   node packaging/release-check.mjs next-version next-version.txt --exit-status 0 [--expect 1.2.3]
//   node packaging/release-check.mjs local release-files 1.2.3
//   node packaging/release-check.mjs publish 1.2.3 [--local release-files] [--repo owner/name]
//   node packaging/release-check.mjs release releases.json 1.2.3 --manifest latest-mac.json
//   node packaging/release-check.mjs comments 1.2.3 [--repo owner/name]
//   node packaging/release-check.mjs dev-publish 1.2.1-dev.12 [--repo owner/name] [--manifest dev.yml|dev-mac.json]
//
// Exit codes: 0 publish / all good, 1 a failure, 2 wrong arguments, 3 the
// prerelease already has a newer dev build (nothing to do, not an error).
//
// next-version reads the file packaging/semrel-version.cjs (a plugin in
// .releaserc.json) writes: "none" while nothing is picked, the version once
// semantic-release has one. It is never read out of the log, where the commit
// analyzer prints every commit subject in a line of its own: a subject such as
// `docs: The next release version is 9.9.9` would win a parser that looked for
// version-shaped text. With --expect (release.yml's publish job) the version
// semantic-release is about to publish must be the one the binaries were stamped
// with, or nothing is tagged. A file that is not there at all means the plugin never
// ran: a failure, never "nothing to publish", because an empty version skips every
// build and a run that only *looked* empty would stay green and publish nothing.
//
// local checks what is about to be uploaded, before anything is: every file
// CLAUDE.md names is there and has content, latest.yml agrees with the installer
// next to it (name, size, SHA-512) and latest-mac.json is one the Mac app accepts
// and agrees with its zip. A release that is missing a file the updaters need is
// never a good one to make. It then writes SHA256SUMS.txt next to them (their
// SHA-256, from the files themselves), which .releaserc.json uploads as an extra
// asset: neither manifest mentions Afterglow-Mac.dmg, so that file is the only
// record of the disk image the release was made with.
//
// publish is the step that makes the release: it finds the draft semantic-release
// uploaded (only the list has drafts: asked by tag, a draft can be a 404), reads the
// draft's *own* latest-mac.json and latest.yml back through the asset API (drafts
// need the asset API with a token), checks every required file with those, compares
// each of GitHub's assets — size, and the digest when the API returns one — with the
// file built here (--local), or in promote mode (without --local) reads the draft's own
// SHA256SUMS.txt, checks every required file against it — GitHub's digest when there is
// one, the downloaded bytes when there is not, which is how the disk image is checked at
// all — and downloads the Mac zip(s) and Windows installer to check their SHA-512
// against the manifests too; a draft without that file is not promoted, since nothing
// then vouches for the disk image. Promote also checks the current latest release
// so an older draft is published with make_latest=false instead of moving latest
// backward, then PATCHes draft=false and reads the release back to see that GitHub
// says published. A PATCH GitHub accepted but did not apply is retried like a failed
// one; the draft is left alone if any file is wrong, and the recovery run
// (release.yml's promote_tag input) uses the same command without --local.
// Publishing a draft that already went through is a pass, not an error.
//
// release checks the published release GitHub calls the newest: `gh release view
// --json ...` or the REST list, and the release for this version must carry every
// file CLAUDE.md and both updaters need, under exactly those names, and not be a
// draft or a prerelease. The --manifest is the latest-mac.json from the release
// itself: it must be one the Mac app accepts and must name the zip that is in the
// release, same size. It is required, so a download that failed cannot turn into
// "one less thing to check". The Intel Mac files are added later (release.yml
// attach-intel) and are never required.
//
// comments is the release's word on the issues and pull requests its commits fixed
// (CLAUDE.md). @semantic-release/github would comment the moment the release exists —
// a draft, whose page nobody can open — so it is told not to (successCommentCondition:
// false in .releaserc.json) and release.yml runs this after the release is published.
// GitHub numbers issues and pull requests together, and one endpoint comments on
// either, so nothing here guesses which of the two a `Closes #12` names.
//
// dev-publish is the newer-build comparison both dev jobs do, asked of GitHub and
// not of a file a failed download left behind: the manifest on the dev-build
// prerelease (dev.yml for Windows, --manifest dev-mac.json for the Mac) is
// downloaded from the asset API. A manifest that is confirmed absent (no prerelease,
// or no such asset on it) means publish — but only when the build's own files are not
// on the page either: a manifest that is gone while Afterglow-Dev-Setup.exe (or the Mac
// zip and dmg) is there says nothing about which build that is. A newer run is mid
// upload (--clobber removes the manifest before putting it back), or its manifest upload
// failed, and an older run publishing then is how its installer replaces a newer build:
// that fails closed instead. A read that failed (network, 500, no asset list) is a
// failure too, never "nothing there". Builds are compared by their run number
// (X.Y.Z-dev.N), not by the version in front of it: 0.2.1-dev.100 is newer than
// 0.2.2-dev.99, since the run number only ever climbs while the release the dev build
// sits above can change beneath it.

import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { FINAL_NAME, checkLatestYml, readLatestYml, sha512Base64 } from "./updater-files.mjs";

// The app's updater: the manifest is checked with the parser the app uses.
const { MAC_ZIPS, MAC_MANIFEST, parseMacManifest, parseVersion, isNewer } = createRequire(import.meta.url)("../electron/lib/updates.js");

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

// The extra file every release carries, written by `local` from the files just checked:
// the SHA-256 of each of them. It is not one of the names above (the site and both
// updaters never read it), so publishing does not depend on it — but the promote_tag run
// does, because it is the only record of the disk image: neither latest.yml nor
// latest-mac.json mentions Afterglow-Mac.dmg.
export const SUMS_NAME = "SHA256SUMS.txt";

// -- GitHub's API ---------------------------------------------------------------

const API = "https://api.github.com";

// The headers every request here sends: the REST API's JSON, or an asset's bytes.
export function apiHeaders(token = null, accept = "application/vnd.github+json") {
  return {
    Accept: accept,
    "User-Agent": "afterglow-release-check",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

// GitHub's own sha256 of an asset, when the API returns one (it does for uploads):
// `digest: "sha256:..."`. Null when it does not, never a guess.
function assetDigest(asset) {
  const digest = asset && typeof asset.digest === "string" ? asset.digest.trim() : "";
  return /^sha256:[0-9a-f]{64}$/i.test(digest) ? digest.slice("sha256:".length).toLowerCase() : null;
}

// sha256 of a local file, hex, the way GitHub's digest spells it; null if unreadable.
function sha256Hex(file) {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

// A JSON GET: { json, problem }. A problem is never "there is nothing there".
async function apiGetJson(fetchFn, url, token, timeoutMs, what) {
  let response;
  try {
    response = await fetchFn(url, { headers: apiHeaders(token), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return { json: null, problem: `could not ask GitHub for ${what} (${err && err.message ? err.message : err})` };
  }
  if (response.status !== 200) return { json: null, problem: `GitHub answered ${response.status} for ${what}` };
  try {
    return { json: await response.json(), problem: null };
  } catch {
    return { json: null, problem: `${what} is not JSON` };
  }
}

// -- next version ---------------------------------------------------------------

// What packaging/semrel-version.cjs writes: one line, "none" until semantic-release has
// picked a version, then that version. Nothing here looks at the log.
export const NONE = "none";

const VERSION_LINE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

// What the file says: the version to release, that there is nothing to, or a problem.
// `text` null is a file the plugin never wrote, which is neither of those.
export function readVersionFile(text) {
  if (text === null || text === undefined) {
    return {
      version: null,
      nothingToPublish: false,
      problem: "semantic-release never wrote its version file (packaging/semrel-version.cjs did not run), so there is no telling which version it would publish",
    };
  }
  const lines = String(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) {
    return { version: null, nothingToPublish: false, problem: "the version file is empty, so it names no version and does not say \"none\" either" };
  }
  if (lines.length > 1) {
    return {
      version: null,
      nothingToPublish: false,
      problem: `the version file has more than one line (${lines.join(" | ")}), so there is no telling which version semantic-release picked`,
    };
  }
  const [line] = lines;
  if (line === NONE) return { version: null, nothingToPublish: true, problem: null };
  if (VERSION_LINE.test(line)) return { version: line, nothingToPublish: false, problem: null };
  return { version: null, nothingToPublish: false, problem: `the version file says "${line}", which is neither a version nor "${NONE}"` };
}

// ok: the run may go on; version '' means nothing to publish. A dry run that
// failed, that left no version file, or that disagreed with `expect` (the version the
// builds were stamped with) is not "nothing to publish".
export function decideNextVersion({ exitStatus = 0, text = null, expect = null } = {}) {
  if (Number(exitStatus) !== 0) {
    return { ok: false, version: "", problem: `semantic-release --dry-run failed (exit ${exitStatus}), so there is no next version to build` };
  }
  const { version, nothingToPublish, problem } = readVersionFile(text);
  if (problem) return { ok: false, version: "", problem };
  const wanted = expect === null || expect === undefined || expect === "" ? null : String(expect);
  if (wanted) {
    if (!version) {
      return {
        ok: false,
        version: "",
        problem: nothingToPublish
          ? `semantic-release has nothing to publish, but the builds were stamped with ${wanted}`
          : `no version was written, so it cannot be the ${wanted} the builds were stamped with`,
      };
    }
    if (version !== wanted) {
      return { ok: false, version: "", problem: `semantic-release is about to publish ${version}, but the builds were stamped with ${wanted}: nothing was tagged` };
    }
    return { ok: true, version, problem: null };
  }
  if (version) return { ok: true, version, problem: null };
  if (nothingToPublish) return { ok: true, version: "", problem: null };
  return { ok: false, version: "", problem: "the version file neither named a version nor said \"none\"" };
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

// SHA256SUMS.txt for a folder: one line per required file, `<sha256>  <name>`, from the
// files themselves. A file that cannot be read is a problem, never a line with a hash
// that is not its own.
export function sumsText(dir) {
  const lines = [];
  for (const name of REQUIRED_ASSETS) {
    const hex = sha256Hex(join(dir, name));
    if (!hex) return { text: null, problem: `${name} is missing or could not be read, so ${SUMS_NAME} cannot be written` };
    lines.push(`${hex}  ${name}`);
  }
  return { text: `${lines.join("\n")}\n`, problem: null };
}

// Writes it next to those files. Problems (empty: written) say what went wrong.
export function writeSums(dir) {
  const { text, problem } = sumsText(dir);
  if (problem) return [problem];
  try {
    writeFileSync(join(dir, SUMS_NAME), text);
  } catch (err) {
    return [`could not write ${SUMS_NAME} (${err && err.message ? err.message : err})`];
  }
  return [];
}

// SHA256SUMS.txt as a draft has it: { sums (name -> sha256), problem }. Every line has to
// be a hash and a name: a file cut off halfway would otherwise leave names unchecked.
export function parseSums(text) {
  const sums = new Map();
  const lines = String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return { sums, problem: `${SUMS_NAME} is empty` };
  for (const line of lines) {
    const found = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (!found) return { sums, problem: `${SUMS_NAME} has a line that is not a SHA-256 and a file name (${line})` };
    sums.set(found[2].trim(), found[1].toLowerCase());
  }
  return { sums, problem: null };
}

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
  if (manifest !== null) problems.push(...checkManifest(release, version, manifest));
  return problems;
}

// The Mac manifest against the release's own files: one the app accepts, naming a zip
// the release has, at the size the release has for it.
export function checkManifest(release, version, manifest) {
  const problems = [];
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const read = parseMacManifest(manifest, version, MAC_ZIPS);
  if (!read) return [`${MAC_MANIFEST} is not one the Mac app accepts for ${version}`];
  if (!read.files.some((f) => f.arch === "arm64")) problems.push(`${MAC_MANIFEST} names no Apple Silicon zip`);
  for (const f of read.files) {
    const a = assets.find((one) => one && one.name === f.name);
    if (!a) problems.push(`${MAC_MANIFEST} names ${f.name}, which the release does not have`);
    else if (a.size !== f.size) problems.push(`${MAC_MANIFEST} says ${f.name} is ${f.size} bytes, the release has ${a.size}`);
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
  const assets = Array.isArray(one.assets)
    ? one.assets.map((a) => ({
      name: a && a.name,
      size: a && a.size,
      // Kept when GitHub gives them: the URL is how a draft's file is read, and the
      // digest is what the upload is compared with (see compareAssets).
      ...(a && a.url ? { url: a.url } : {}),
      ...(a && a.digest ? { digest: a.digest } : {}),
    }))
    : one.assets;
  return {
    release: {
      id: one.id === undefined || one.id === null ? null : Number(one.id),
      tagName: one.tagName === undefined ? one.tag_name : one.tagName,
      isDraft: one.isDraft === undefined ? one.draft : one.isDraft,
      isPrerelease: one.isPrerelease === undefined ? one.prerelease : one.isPrerelease,
      assets,
    },
    problem: null,
  };
}

// -- The draft, and publishing it ------------------------------------------------

// Every file GitHub has, against the file built here: a truncated upload, or one that
// is not this run's file at all, is caught before the release is published. Sizes
// always; the digest when GitHub returns one (it does for uploads: `digest:
// "sha256:..."`), which is the only way to tell two uploads of a file this size apart.
// Missing files are skipped: checkRelease and checkLocalFiles have already said so.
export function compareAssets(release, dir) {
  const problems = [];
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  for (const name of REQUIRED_ASSETS) {
    const asset = assets.find((a) => a && a.name === name);
    const size = sizeOf(dir, name);
    if (!asset || !size) continue;
    if (Number.isSafeInteger(asset.size) && asset.size !== size) {
      problems.push(`the draft has ${name} at ${asset.size} bytes, the file built here is ${size}: the upload is not this run's file`);
    }
    const digest = assetDigest(asset);
    if (digest) {
      const here = sha256Hex(join(dir, name));
      if (here && here !== digest) {
        problems.push(`GitHub's digest for ${name} is not the file built here: the upload is not this run's file`);
      }
    }
  }
  return problems;
}

// latest.yml as the draft has it: the Windows updater's manifest for this release,
// naming Afterglow-Setup.exe, its own two halves agreeing, and the size the draft has
// for the installer. When the files built here are known, the SHA-512 and size have to
// be theirs too (a manifest uploaded from another run describes another installer).
export function checkDraftLatestYml(text, { version, assetSize = null, localSha512 = null, localSize = null } = {}) {
  const problems = [];
  const info = readLatestYml(String(text ?? ""));
  const prefix = "the draft's latest.yml";
  if (info.version !== version) problems.push(`${prefix} is for ${info.version}, not ${version}`);
  if (info.path !== FINAL_NAME) problems.push(`${prefix} says path is ${info.path}, expected ${FINAL_NAME}`);
  if (info.files.length !== 1) problems.push(`${prefix} lists ${info.files.length} files, expected 1`);
  for (const file of info.files) {
    if (file.url !== FINAL_NAME) problems.push(`${prefix} says files.url is ${file.url}, expected ${FINAL_NAME}`);
    if (info.sha512 !== file.sha512) problems.push(`${prefix} has a different sha512 at the top than for ${FINAL_NAME}`);
    if (localSha512 && file.sha512 !== localSha512) problems.push(`${prefix} has a SHA-512 the file built here does not have`);
    if (localSize !== null && localSize !== 0 && file.size !== localSize) problems.push(`${prefix} says ${FINAL_NAME} is ${file.size} bytes, the file built here is ${localSize}`);
    if (assetSize !== null && file.size !== assetSize) problems.push(`${prefix} says ${FINAL_NAME} is ${file.size} bytes, the draft has ${assetSize}`);
  }
  return problems;
}

// One asset of a draft, read as text through the asset API (a draft's files are not on
// /releases/download): { text, problem }. A problem is a failed read, never an empty file.
async function fetchAssetText({ fetchFn, asset, name, token = null, timeoutMs = 20000 } = {}) {
  const failed = (why) => ({ text: null, problem: `could not read the draft's ${name}: ${why}` });
  if (!asset) return failed("the draft does not have it");
  if (!asset.url) return failed("the draft lists it without a URL to read it");
  let response;
  try {
    response = await fetchFn(asset.url, { headers: apiHeaders(token, "application/octet-stream"), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return failed(err && err.message ? err.message : String(err));
  }
  if (response.status === 404) return failed("GitHub has no file for it");
  if (response.status !== 200) return failed(`GitHub answered ${response.status}`);
  try {
    return { text: await response.text(), problem: null };
  } catch (err) {
    return failed(err && err.message ? err.message : String(err));
  }
}

// The draft's own latest-mac.json and latest.yml, read back through the asset API:
// a draft's files are not on /releases/download (until it is published that is a
// 404), and the check has to look at what GitHub has, not at what was in the folder.
//   { manifestText, ymlText, problem }: a problem is a failed read, never an empty
//   manifest, so a download that broke cannot become "one less thing to check".
export async function fetchDraftManifests({ fetchFn, release, token = null, timeoutMs = 20000 } = {}) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const out = { manifestText: null, ymlText: null, problem: null };
  for (const [name, key] of [[MAC_MANIFEST, "manifestText"], ["latest.yml", "ymlText"]]) {
    const asset = assets.find((a) => a && a.name === name);
    const { text, problem } = await fetchAssetText({ fetchFn, asset, name, token, timeoutMs });
    if (problem) return { ...out, problem };
    out[key] = text;
  }
  return out;
}

// Everything wrong with a draft about to be published (empty: it may be published):
// every required file under its name and with content, its own latest-mac.json naming
// the zip it has, its own latest.yml for the installer it has, and (with `localDir`,
// the files built for this run) GitHub's sizes and digests being theirs.
export function checkDraft({ release, version, localDir = null, manifestText, ymlText }) {
  const problems = [];
  let manifest = null;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    manifest = null;
  }
  problems.push(...checkRelease(release, version, { allowDraft: true }));
  if (manifest === null) {
    // A manifest GitHub serves that is not JSON is a failed read, never one check less.
    problems.push(`${MAC_MANIFEST} on the draft is not JSON`);
  } else {
    problems.push(...checkManifest(release, version, manifest));
    // The manifest can name the right zip with another build's hash, which the Mac app
    // then refuses. Only the files built here can tell.
    const read = parseMacManifest(manifest, version, MAC_ZIPS);
    if (localDir && read) {
      for (const f of read.files) {
        if (sizeOf(localDir, f.name) && sha512Base64(join(localDir, f.name)) !== f.sha512) {
          problems.push(`${MAC_MANIFEST} has a SHA-512 the ${f.name} built here does not have`);
        }
      }
    }
  }
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const installer = assets.find((a) => a && a.name === FINAL_NAME);
  if (localDir) problems.push(...compareAssets(release, localDir));
  problems.push(...checkDraftLatestYml(ymlText, {
    version,
    assetSize: installer && Number.isSafeInteger(installer.size) ? installer.size : null,
    localSha512: localDir && sizeOf(localDir, FINAL_NAME) ? sha512Base64(join(localDir, FINAL_NAME)) : null,
    localSize: localDir ? sizeOf(localDir, FINAL_NAME) || null : null,
  }));
  return problems;
}

// Downloads a draft asset through the API (with auth) and computes its byte length,
// SHA-512 (for latest-mac.json / latest.yml) and SHA-256 (for GitHub's digest).
async function fetchAssetHashes({ fetchFn, asset, token = null, timeoutMs = 5 * 60 * 1000 } = {}) {
  const name = asset && asset.name ? asset.name : "asset";
  const failed = (why) => ({ bytes: 0, sha512: null, sha256: null, problem: `could not download the draft's ${name}: ${why}` });
  if (!asset || !asset.url) return failed("the draft lists it without a URL to read it");
  let response;
  try {
    response = await fetchFn(asset.url, { headers: apiHeaders(token, "application/octet-stream"), signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return failed(err && err.message ? err.message : String(err));
  }
  if (response.status === 404) return failed("GitHub has no file for it");
  if (response.status !== 200) return failed(`GitHub answered ${response.status}`);
  const h512 = createHash("sha512");
  const h256 = createHash("sha256");
  let bytes = 0;
  try {
    if (response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        h512.update(value);
        h256.update(value);
      }
    } else if (typeof response.arrayBuffer === "function") {
      const buf = Buffer.from(await response.arrayBuffer());
      bytes = buf.length;
      h512.update(buf);
      h256.update(buf);
    } else {
      return failed("response has no body");
    }
  } catch (err) {
    return failed(err && err.message ? err.message : String(err));
  }
  if (Number.isSafeInteger(asset.size) && bytes !== asset.size) {
    return failed(`downloaded ${bytes} bytes, expected ${asset.size}`);
  }
  return { bytes, sha512: h512.digest("base64"), sha256: h256.digest("hex"), problem: null };
}

// In promote mode (no --local folder), verify the draft against the build that made it,
// which is not on this machine: every required file — the disk image included, which
// neither manifest mentions — against its SHA-256 in the draft's own SHA256SUMS.txt
// (GitHub's digest when the API returns one, the downloaded bytes when it does not), and
// the Mac zip(s) and Windows installer also against the SHA-512 in latest-mac.json /
// latest.yml. A draft without that file is not promoted: nothing would vouch for
// Afterglow-Mac.dmg.
async function verifyDraftAssets({ fetchFn, release, manifestText, ymlText, version, token = null, timeoutMs = 5 * 60 * 1000 } = {}) {
  const assets = release && Array.isArray(release.assets) ? release.assets : [];
  const asset = (name) => assets.find((a) => a && a.name === name);
  const sumsAsset = asset(SUMS_NAME);
  if (!sumsAsset) {
    return {
      problems: [`the draft has no ${SUMS_NAME}, so nothing here can vouch for Afterglow-Mac.dmg or for the manifests: the run that made it uploaded no record of its files`],
      problem: null,
    };
  }
  const sumsFile = await fetchAssetText({ fetchFn, asset: sumsAsset, name: SUMS_NAME, token, timeoutMs });
  if (sumsFile.problem) return { problems: [], problem: sumsFile.problem };
  const { sums, problem: sumsProblem } = parseSums(sumsFile.text);
  if (sumsProblem) return { problems: [`the draft's ${sumsProblem}`], problem: null };
  const problems = [];
  for (const name of REQUIRED_ASSETS) {
    if (!sums.has(name)) problems.push(`the draft's ${SUMS_NAME} does not list ${name}, so nothing here checks it`);
  }
  // Downloaded once per file: the sums check and a manifest can both want the same bytes.
  const downloaded = new Map();
  const hashes = async (name) => {
    if (!downloaded.has(name)) downloaded.set(name, await fetchAssetHashes({ fetchFn, asset: asset(name), token, timeoutMs }));
    return downloaded.get(name);
  };
  for (const name of REQUIRED_ASSETS) {
    const expected = sums.get(name);
    if (!expected) continue;
    const digest = assetDigest(asset(name));
    if (digest) {
      if (digest !== expected) problems.push(`the draft's ${name} does not match the SHA-256 in ${SUMS_NAME} (and is not GitHub's digest of it)`);
      continue;
    }
    const got = await hashes(name);
    if (got.problem) return { problems: [], problem: got.problem };
    if (got.sha256 !== expected) problems.push(`the draft's ${name} does not match the SHA-256 in ${SUMS_NAME}`);
  }
  const manifest = JSON.parse(manifestText);
  const read = parseMacManifest(manifest, version, MAC_ZIPS);
  const ymlInfo = readLatestYml(String(ymlText ?? ""));
  const targets = [
    ...(read ? read.files.map((f) => ({ name: f.name, expectedSha512: f.sha512, source: MAC_MANIFEST })) : []),
    { name: FINAL_NAME, expectedSha512: ymlInfo.sha512, source: "latest.yml" },
  ];
  for (const { name, expectedSha512, source } of targets) {
    const got = await hashes(name);
    if (got.problem) return { problems: [], problem: got.problem };
    if (got.sha512 !== expectedSha512) {
      problems.push(`the draft's ${name} does not match the SHA-512 in ${source}`);
    }
    const digest = assetDigest(asset(name));
    if (digest && got.sha256 !== digest) {
      problems.push(`the draft's ${name} does not match GitHub's digest`);
    }
  }
  return { problems, problem: null };
}

// Current latest published release tag on GitHub: { tag, problem }. 404 is confirmed
// none (first release); any other failure is a problem so promote never guesses and
// moves latest backward.
async function fetchLatestRelease({ fetchFn, repo, token = null, timeoutMs = 20000 } = {}) {
  let response;
  try {
    response = await fetchFn(`${API}/repos/${repo}/releases/latest`, {
      headers: apiHeaders(token),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { tag: null, problem: `could not ask GitHub for the current latest release (${err && err.message ? err.message : err})` };
  }
  if (response.status === 404) return { tag: null, problem: null };
  if (response.status !== 200) return { tag: null, problem: `GitHub answered ${response.status} for the current latest release` };
  let json;
  try {
    json = await response.json();
  } catch {
    return { tag: null, problem: "the current latest release on GitHub is not JSON" };
  }
  const tag = json && typeof json.tag_name === "string" ? json.tag_name.trim() : "";
  if (!tag || !parseVersion(tag)) {
    return { tag: null, problem: "the current latest release on GitHub has no usable tag" };
  }
  return { tag, problem: null };
}

// What release.yml's publish job does, and its promote_tag recovery run: find the
// draft, check it the way checkDraft describes (plus in promote mode downloading and
// verifying the draft's binary hashes and checking whether a newer release is already
// latest), and PATCH it to published, reading it back to see that GitHub agrees. One
// attempt is one round trip; a release GitHub accepted but did not apply (or a build
// still uploading) is retried with a growing pause. A release that is already
// published and complete is a pass, not an error, so re-running the job changes
// nothing.
export async function publishDraftRelease({
  fetchFn, repo, version, token = null, localDir = null,
  attempts = 5, delayMs = 2000, timeoutMs = 20000, downloadTimeoutMs = 5 * 60 * 1000,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const tag = `v${version}`;
  let problems = [];
  let problem = null;
  let lastAttempt = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    lastAttempt = attempt;
    if (attempt > 1) await sleep(delayMs * 2 ** (attempt - 2));
    const listing = await apiGetJson(fetchFn, `${API}/repos/${repo}/releases?per_page=100`, token, timeoutMs, "the release list");
    if (listing.problem) {
      problem = listing.problem;
      continue;
    }
    const { release, problem: readProblem } = readRelease(listing.json, version);
    if (readProblem) {
      problem = readProblem;
      continue;
    }
    const manifests = await fetchDraftManifests({ fetchFn, release, token, timeoutMs });
    if (manifests.problem) {
      problem = manifests.problem;
      continue;
    }
    problems = checkDraft({ release, version, localDir, manifestText: manifests.manifestText, ymlText: manifests.ymlText });
    if (problems.length) {
      problem = null;
      continue;
    }
    let isLatest = true;
    if (!localDir) {
      const verified = await verifyDraftAssets({
        fetchFn, release, manifestText: manifests.manifestText, ymlText: manifests.ymlText,
        version, token, timeoutMs: downloadTimeoutMs,
      });
      if (verified.problem) {
        problem = verified.problem;
        continue;
      }
      if (verified.problems.length) {
        problems = verified.problems;
        problem = null;
        continue;
      }
      const latest = await fetchLatestRelease({ fetchFn, repo, token, timeoutMs });
      if (latest.problem) {
        problem = latest.problem;
        continue;
      }
      isLatest = !(latest.tag && isNewer(latest.tag, version));
    }
    if (release.isDraft === false) {
      return { ok: true, alreadyPublished: true, published: false, isLatest, attempts: attempt, problems: [], problem: null };
    }
    if (!release.id) {
      problem = `GitHub did not say which release ${tag} is, so it cannot be published`;
      continue;
    }
    let patched;
    try {
      patched = await fetchFn(`${API}/repos/${repo}/releases/${release.id}`, {
        method: "PATCH",
        headers: { ...apiHeaders(token), "Content-Type": "application/json" },
        body: JSON.stringify(isLatest ? { draft: false } : { draft: false, make_latest: "false" }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      problem = `GitHub could not be asked to publish ${tag} (${err && err.message ? err.message : err})`;
      continue;
    }
    if (patched.status !== 200) {
      problem = `GitHub answered ${patched.status} when asked to publish ${tag}`;
      continue;
    }
    const confirmed = await apiGetJson(fetchFn, `${API}/repos/${repo}/releases/${release.id}`, token, timeoutMs, `${tag} back from GitHub`);
    if (confirmed.problem) {
      problem = confirmed.problem;
      continue;
    }
    if (confirmed.json && confirmed.json.draft === false) {
      return { ok: true, alreadyPublished: false, published: true, isLatest, attempts: attempt, problems: [], problem: null };
    }
    problem = `GitHub accepted publishing ${tag}, but still shows it as a draft`;
  }
  // A read that failed says nothing about the files (they may be fine), so only one of
  // the two is reported: the last problems found with the files, or why the attempt failed.
  return { ok: false, alreadyPublished: false, published: false, isLatest: false, attempts: lastAttempt, problems: problem ? [] : problems, problem };
}

// -- Afterglow Dev: which build is newer ----------------------------------------

const DEV_TAG = "dev-build";
const DEV_YML = "dev.yml";
const DEV_MAC_MANIFEST = "dev-mac.json";

// The files a dev build uploads next to its manifest: Windows puts the installer (and its
// blockmap) up before dev.yml, the Mac the dmg and the zip before dev-mac.json. A manifest
// that is gone while these are there is a page in the middle of an upload — --clobber
// deletes the file before putting it back — or one whose manifest upload failed, never a
// page a first publish may go over.
const DEV_BUILD_FILES = Object.freeze({
  [DEV_YML]: ["Afterglow-Dev-Setup.exe", "Afterglow-Dev-Setup.exe.blockmap"],
  [DEV_MAC_MANIFEST]: ["Afterglow-Dev-Mac.dmg", "Afterglow-Dev-Mac.zip"],
});

// X.Y.Z-dev.N -> N, the workflow run number. Null if it is not a dev version:
// there is then nothing to compare, and guessing is how an older build replaces
// a newer one.
export function devRun(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)-dev\.(\d+)$/.exec(String(version || "").trim());
  return m ? Number(m[4]) : null;
}

// The version a dev manifest on the prerelease names: dev.yml is electron-builder's
// YAML, dev-mac.json is the Mac app's (updater-files.mjs --mac-dev). Null if it names
// none, which is a build that cannot be compared. Both jobs ask the same question
// about their own file, so neither guesses from a download that failed.
function devManifestVersion(text, manifest) {
  if (/\.json$/i.test(manifest)) {
    try {
      const json = JSON.parse(String(text ?? ""));
      return json && typeof json.version === "string" ? json.version : null;
    } catch {
      return null;
    }
  }
  return readLatestYml(String(text ?? "")).version;
}

// What the dev-build prerelease has, asked the way both dev jobs ask it: the manifest
// `manifest` names (dev.yml on Windows, dev-mac.json on the Mac), downloaded from the
// asset API.
//   { liveYml, problem, orphaned }: liveYml null with no problem is a *confirmed* nothing
//   (no prerelease, or no manifest on it), and `orphaned` names the build's own files that
//   are there without it — a page that cannot be compared with, not one to publish over. A
//   problem is a read that failed, and the caller must never take that for "nothing there".
export async function fetchLiveDevYml({ fetchFn, repo, token = null, tag = DEV_TAG, manifest = DEV_YML, timeoutMs = 20000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  const failed = (err) => `could not ask GitHub for the ${tag} prerelease (${err && err.message ? err.message : err})`;
  let listing;
  try {
    listing = await fetchFn(`${API}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers: apiHeaders(token), signal });
  } catch (err) {
    return { liveYml: null, problem: failed(err), orphaned: [] };
  }
  // No prerelease yet: nothing to compare against, and nothing on it either.
  if (listing.status === 404) return { liveYml: null, problem: null, orphaned: [] };
  if (listing.status !== 200) return { liveYml: null, problem: `GitHub answered ${listing.status} for the ${tag} prerelease`, orphaned: [] };
  let json = null;
  try {
    json = await listing.json();
  } catch {
    return { liveYml: null, problem: `the ${tag} prerelease listing is not JSON`, orphaned: [] };
  }
  const assets = json && Array.isArray(json.assets) ? json.assets : null;
  if (!assets) return { liveYml: null, problem: `the ${tag} prerelease listing has no asset list`, orphaned: [] };
  const asset = assets.find((a) => a && a.name === manifest);
  if (!asset) {
    // Listed, and the manifest is not there. Its build's own files being there makes that
    // ambiguous (see DEV_BUILD_FILES), so they are reported: a first publish is the page
    // that has none of them.
    const orphaned = (DEV_BUILD_FILES[manifest] || []).filter((name) => assets.some((a) => a && a.name === name));
    return { liveYml: null, problem: null, orphaned };
  }
  if (!asset.url) return { liveYml: null, problem: `${manifest} is listed on the ${tag} prerelease without a URL`, orphaned: [] };
  let file;
  try {
    file = await fetchFn(asset.url, { headers: apiHeaders(token, "application/octet-stream"), signal });
  } catch (err) {
    return { liveYml: null, problem: `could not download ${manifest} (${err && err.message ? err.message : err})`, orphaned: [] };
  }
  if (file.status === 404) return { liveYml: null, problem: `${manifest} is listed on the ${tag} prerelease, but GitHub has no file for it`, orphaned: [] };
  if (file.status !== 200) return { liveYml: null, problem: `GitHub answered ${file.status} for ${manifest}`, orphaned: [] };
  try {
    return { liveYml: await file.text(), problem: null, orphaned: [] };
  } catch (err) {
    return { liveYml: null, problem: `could not read ${manifest} (${err && err.message ? err.message : err})`, orphaned: [] };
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

// publish, newer, broken (the manifest is not a dev build's), failed (it could not be
// read at all) or ambiguous (the manifest is gone while the build's own files are there:
// nothing says whether that build is newer, and publishing over a newer build is the one
// thing this must not do). Only a page with no manifest and none of its files is a first
// publish.
export async function decideDevPublish({ fetchFn, repo, token = null, version, tag = DEV_TAG, manifest = DEV_YML } = {}) {
  const { liveYml, problem, orphaned = [] } = await fetchLiveDevYml({ fetchFn, repo, token, tag, manifest });
  if (problem) return { status: "failed", live: null, problem };
  if (liveYml === null) {
    if (orphaned.length === 0) return { status: "publish", live: null, problem: null };
    return {
      status: "ambiguous",
      live: null,
      problem: `the ${tag} prerelease has ${orphaned.join(" and ")} but no ${manifest}, so there is no telling whether that build is newer than ${version}`,
    };
  }
  const live = devManifestVersion(liveYml, manifest);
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

function nextVersion(args) {
  const statusAt = args.indexOf("--exit-status");
  const exitStatus = statusAt < 0 ? 0 : Number(args[statusAt + 1]);
  const expect = parseOptional(args, "--expect");
  const [filePath, ...rest] = withoutFlag(withoutFlag(args, "--exit-status"), "--expect");
  if (
    !filePath || rest.length || !Number.isInteger(exitStatus) || exitStatus < 0
    || (args.includes("--expect") && !expect)
  ) {
    console.error("usage: node packaging/release-check.mjs next-version <file packaging/semrel-version.cjs wrote> [--exit-status N] [--expect X.Y.Z]");
    return 2;
  }
  // null is a file the plugin never wrote: a failed run, not an empty release.
  const text = readText(filePath);
  const { ok, version, problem } = decideNextVersion({ exitStatus, text, expect });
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
  // Written last, and only over a folder that is ready: it is what the promote_tag run
  // checks the draft's disk image against.
  const unwritten = writeSums(dir);
  if (unwritten.length) {
    for (const p of unwritten) console.error(`::error::${dir} is not ready to publish: ${p}`);
    return 1;
  }
  console.log(`${dir} has every file v${version} publishes, both manifests agree with the files next to them, and ${SUMS_NAME} lists all of them`);
  return 0;
}

async function publish(args) {
  const localDir = parseOptional(args, "--local");
  const repo = parseOptional(args, "--repo") || process.env.GITHUB_REPOSITORY || "";
  const [version, ...rest] = withoutFlag(withoutFlag(args, "--local"), "--repo");
  if (
    !version || rest.length || !/^\d+\.\d+\.\d+$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(repo)
    || (args.includes("--local") && !localDir)
  ) {
    console.error("usage: node packaging/release-check.mjs publish <version> [--local <folder built for it>] [--repo owner/name]");
    return 2;
  }
  // A --local folder with nothing in it would quietly become the recovery run's check,
  // with no file compared: say so instead.
  if (localDir && !sizeOf(localDir, FINAL_NAME)) {
    console.error(`::error::${localDir} has no ${FINAL_NAME}: nothing to compare the draft with. Pass the folder the release is published from, or leave --local out for the promote_tag recovery run.`);
    return 1;
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  const result = await publishDraftRelease({ fetchFn: globalThis.fetch, repo, version, token, localDir });
  if (!result.ok) {
    if (result.problems.length) {
      for (const p of result.problems) console.error(`::error::the draft for v${version} is not ready to publish: ${p}`);
      console.error(`::error::v${version} stays a draft, which the site and installed apps never see. GitHub has the wrong file, so the promote_tag run would find it too: delete that draft release and the tag v${version} on GitHub, then run the Release workflow again ("Releases" in CLAUDE.md).`);
    } else {
      console.error(`::error::v${version} could not be published after ${result.attempts} attempts: ${result.problem || "GitHub did not say why"}.`);
      console.error(`::error::If GitHub has that draft, run the Release workflow by hand with promote_tag=v${version} (Actions > Release > Run workflow): it checks the same files and publishes it, deleting nothing. If there is no release for v${version} at all, delete the tag on GitHub and run the workflow again.`);
    }
    return 1;
  }
  if (result.alreadyPublished) {
    append(process.env.GITHUB_OUTPUT, `published=false\nis_latest=${result.isLatest ? "true" : "false"}\n`);
    console.log(`v${version} is already published with every file: nothing to do`);
    return 0;
  }
  append(process.env.GITHUB_OUTPUT, `published=true\nis_latest=${result.isLatest ? "true" : "false"}\n`);
  console.log(`v${version} is published (attempt ${result.attempts})${result.isLatest ? "" : " with make_latest=false (a newer release is already latest)"}`);
  return 0;
}

function release(args) {
  const manifestPath = parseOptional(args, "--manifest");
  const [releasePath, version, ...rest] = withoutFlag(args, "--manifest");
  if (!releasePath || rest.length || !/^\d+\.\d+\.\d+$/.test(version || "") || !manifestPath) {
    console.error("usage: node packaging/release-check.mjs release <gh api releases, or gh release view --json ...> <version> --manifest <latest-mac.json from the release>");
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
  const problems = checkRelease(one, version, { manifest });
  if (problems.length) {
    for (const p of problems) console.error(`::error::v${version} is not published with every file: ${p}`);
    return 1;
  }
  const files = REQUIRED_ASSETS.join(", ");
  console.log(`v${version} is the release and it is published, with ${files}; ${MAC_MANIFEST} is one the Mac app accepts`);
  return 0;
}

// The numbers a release's commits say they close: GitHub's own keywords (`Closes #12`,
// `Fixes #12, #13`, `resolved: #9`) on a line of a commit message, anywhere in the
// message. Numbers in order, each once; a bare "#12" without a keyword is a mention,
// not a fix, and is left alone. A number can be an issue or a pull request: GitHub
// numbers them together, and a commit body closing either reads the same.
const CLOSE_KEYWORD = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b[:\s]*((?:#\d+[\s,]*)+)/gi;

export function fixedNumbers(text) {
  const numbers = new Set();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    CLOSE_KEYWORD.lastIndex = 0;
    let match;
    while ((match = CLOSE_KEYWORD.exec(line)) !== null) {
      for (const one of match[1].matchAll(/#(\d+)/g)) numbers.add(Number(one[1]));
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

// The previous v* tag in `tag`'s own ancestry (empty string if none, e.g. the
// first release). Using ancestry rather than globally sorting all v* tags avoids
// picking a newer release when promoting or releasing an older tag.
export function previousReleaseTag(tag, { cwd } = {}) {
  try {
    return execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", `${tag}^`], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1024 * 1024,
    }).trim();
  } catch {
    return "";
  }
}

// One comment, on the issue or the pull request a number names. GitHub hands out one
// number per issue and per pull request, and its issue-comment endpoint takes either:
// a commit body that says `Closes #12` closes whichever of the two 12 is, so the comment
// goes the same way. Returns { ok, problem } and never throws: the release is already
// published by the time this runs, so a comment that cannot be posted is a warning on
// the run, never a failed release.
export function postComment({ repo, number, body, run = execFileSync } = {}) {
  try {
    run("gh", ["api", "--method", "POST", `repos/${repo}/issues/${number}/comments`, "-f", `body=${body}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, problem: null };
  } catch (err) {
    const said = err && err.stderr ? String(err.stderr).trim().split(/\r?\n/)[0] : err && err.message ? err.message : String(err);
    return { ok: false, problem: said };
  }
}

// The release's word on what it fixed, once it is published. A courtesy, not a check.
async function comments(args) {
  const repo = parseOptional(args, "--repo") || process.env.GITHUB_REPOSITORY || "";
  const [version, ...rest] = withoutFlag(args, "--repo");
  if (!version || rest.length || !/^\d+\.\d+\.\d+$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    console.error("usage: node packaging/release-check.mjs comments <version> [--repo owner/name]");
    return 2;
  }
  const tag = `v${version}`;
  const git = (gitArgs) => execFileSync("git", gitArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const previous = previousReleaseTag(tag);
  let log = "";
  try {
    log = git(["log", "--format=%B", previous ? `${previous}..${tag}` : tag]);
  } catch (err) {
    console.error(`::warning::could not read the commits of ${tag}, so its issues and pull requests are not commented on (${err && err.message ? err.message : err})`);
    return 0;
  }
  const numbers = fixedNumbers(log);
  if (numbers.length === 0) {
    console.log(`No commit in ${tag} says it closes an issue or a pull request: nothing to comment on`);
    return 0;
  }
  const url = `https://github.com/${repo}/releases/tag/${tag}`;
  const body = `Fixed in Afterglow ${version}: ${url}\n\nAfterglow updates itself from that release, and the download buttons on the website lead to it.`;
  for (const number of numbers) {
    const said = postComment({ repo, number, body });
    if (said.ok) {
      console.log(`Commented on #${number}: fixed in ${version}`);
    } else {
      console.error(`::warning::could not comment on #${number} (${said.problem})`);
    }
  }
  return 0;
}

async function devPublish(args) {
  const repo = parseOptional(args, "--repo") || process.env.GITHUB_REPOSITORY || "";
  const manifest = parseOptional(args, "--manifest") || DEV_YML;
  const [version, ...rest] = withoutFlag(withoutFlag(args, "--repo"), "--manifest");
  if (
    !version || rest.length || !/^\d+\.\d+\.\d+-dev\.\d+$/.test(version) || !/^[\w.-]+\/[\w.-]+$/.test(repo)
    || manifest !== DEV_YML && manifest !== DEV_MAC_MANIFEST
  ) {
    console.error(`usage: node packaging/release-check.mjs dev-publish <X.Y.Z-dev.N> [--repo owner/name] [--manifest ${DEV_YML}|${DEV_MAC_MANIFEST}]`);
    return 2;
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || null;
  const { status, live, problem } = await decideDevPublish({ fetchFn: globalThis.fetch, repo, token, version, manifest });
  if (status === "failed") {
    console.error(`::error::${problem}: ${version} is not published (a read that failed is not "nothing there")`);
    return 1;
  }
  if (status === "ambiguous") {
    // Fails closed: the manifest is gone while the build's own files are there, so nothing
    // can tell whether this run's build is the newer one. Deleting those files is the way
    // out (a first publish), or waiting for the next develop build.
    console.error(`::error::${problem}: ${version} is not published, because doing so could replace a newer build. Delete those files from the ${DEV_TAG} prerelease on GitHub if they are what is left of a failed upload (Releases > ${DEV_TAG}), or leave it to the next develop build.`);
    return 1;
  }
  if (status === "broken") {
    console.error(`::error::the ${manifest} on the ${DEV_TAG} prerelease is not a dev build (version ${live === null ? "none" : live}), so ${version} is not published`);
    return 1;
  }
  if (status === "newer") {
    console.log(`The ${DEV_TAG} prerelease already has the newer Afterglow Dev ${live}: ${version} is not published`);
    return 3;
  }
  console.log(`The ${DEV_TAG} prerelease has no newer build${live ? ` (it has ${live})` : ""}: publishing Afterglow Dev ${version}`);
  return 0;
}

const COMMANDS = { "next-version": nextVersion, local, publish, release, comments, "dev-publish": devPublish };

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
