// The Windows files the app's updater (electron-updater) reads, made ready for
// a GitHub release. Run by .github/workflows/release.yml:
//
//   node packaging/updater-files.mjs <folder> <version>
//
// electron-builder writes Afterglow-Setup-<version>.exe, its .blockmap and
// latest.yml (which names the .exe). The release carries the installer as
// Afterglow-Setup.exe, the name the website links to, so this renames the
// .exe and the .blockmap and rewrites latest.yml to match. Then it checks
// latest.yml against the file: version, name, size and SHA-512 must all
// agree, or the release is not published (an updater that can't find or
// verify the file would fail quietly on every user's PC).
//
// The Mac app's own updater (electron/lib/updates.js) reads latest-mac.json:
// build.sh writes Afterglow-<version>-arm64-mac.zip (and -x64- on Intel); this
// renames them to Afterglow-Mac.zip / Afterglow-Mac-Intel.zip and writes
// latest-mac.json with each one's size and SHA-512, checked with the app's own
// parser. The Apple Silicon zip is required. The Intel build is added after
// the release is published (release.yml attach-intel, which runs
// packaging/release-check.mjs attach-intel: replacing a published manifest is
// not something shell should do, since the asset API deletes it first):
//
//   node packaging/updater-files.mjs --mac-intel <folder> <version>
//
// renames its zip and adds it to the published latest-mac.json.
//
// Afterglow Dev on the Mac (.github/workflows/dev-build.yml):
//
//   node packaging/updater-files.mjs --mac-dev <folder> <version>
//
// renames build.sh --channel dev's Afterglow-Dev-<version>-arm64-mac.zip to
// Afterglow-Dev-Mac.zip and writes dev-mac.json for the dev-build prerelease.

import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

// The app's updater: the manifest is checked with the parser the app uses.
const { MAC_ZIPS, MAC_MANIFEST, MAC_DEV_ZIPS, MAC_DEV_MANIFEST, parseMacManifest } = createRequire(import.meta.url)("../electron/lib/updates.js");

export const FINAL_NAME = "Afterglow-Setup.exe";
export const builtName = (version) => `Afterglow-Setup-${version}.exe`;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// latest.yml with every mention of the built name replaced by the final one.
export function rewriteLatestYml(text, version, finalName = FINAL_NAME) {
  return text.replace(new RegExp(escapeRe(builtName(version)), "g"), finalName);
}

// The fields electron-updater uses, from electron-builder's latest.yml
// (a fixed, simple layout: no YAML library needed).
export function readLatestYml(text) {
  const top = (key) => {
    const m = new RegExp(`^${key}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, "m").exec(text);
    return m ? m[1] : null;
  };
  const files = [];
  const block = /^files:\s*$([\s\S]*?)^(?=\S)/m.exec(text);
  if (block) {
    for (const item of block[1].split(/^\s*-\s+/m).slice(1)) {
      const field = (key) => {
        const m = new RegExp(`^\\s*${key}:\\s*['"]?([^'"\\r\\n]+?)['"]?\\s*$`, "m").exec(item);
        return m ? m[1] : null;
      };
      files.push({ url: field("url"), sha512: field("sha512"), size: Number(field("size")) });
    }
  }
  return { version: top("version"), path: top("path"), sha512: top("sha512"), files };
}

// Problems (empty if none) with latest.yml for the published file.
export function checkLatestYml(info, { version, name, sha512, size }) {
  const problems = [];
  if (info.version !== version) problems.push(`version is ${info.version}, expected ${version}`);
  if (info.path !== name) problems.push(`path is ${info.path}, expected ${name}`);
  if (info.sha512 !== sha512) problems.push("sha512 does not match the file");
  if (info.files.length !== 1) problems.push(`lists ${info.files.length} files, expected 1`);
  for (const f of info.files) {
    if (f.url !== name) problems.push(`files.url is ${f.url}, expected ${name}`);
    if (f.sha512 !== sha512) problems.push("files.sha512 does not match the file");
    if (f.size !== size) problems.push(`files.size is ${f.size}, the file is ${size} bytes`);
  }
  return problems;
}

export function sha512Base64(file) {
  return createHash("sha512").update(readFileSync(file)).digest("base64");
}

// Renames and rewrites in `dir`; returns the problems found (empty: ready).
export function prepare(dir, version) {
  const exe = join(dir, builtName(version));
  const map = `${exe}.blockmap`;
  const yml = join(dir, "latest.yml");
  for (const f of [exe, map, yml]) if (!existsSync(f)) return [`missing ${f}`];
  const finalExe = join(dir, FINAL_NAME);
  renameSync(exe, finalExe);
  renameSync(map, `${finalExe}.blockmap`);
  const text = rewriteLatestYml(readFileSync(yml, "utf8"), version);
  writeFileSync(yml, text);
  return checkLatestYml(readLatestYml(text), {
    version, name: FINAL_NAME, sha512: sha512Base64(finalExe), size: statSync(finalExe).size,
  });
}

// -- Mac ------------------------------------------------------------------------

export { MAC_ZIPS, MAC_MANIFEST, MAC_DEV_ZIPS, MAC_DEV_MANIFEST };
export const builtMacZip = (version, arch) => `Afterglow-${version}-${arch}-mac.zip`;
export const builtMacDevZip = (version, arch) => `Afterglow-Dev-${version}-${arch}-mac.zip`;
const REQUIRED_MAC = ["arm64"];

// Renames the Mac zips in `dir` and writes latest-mac.json (dev: true, Afterglow
// Dev's, dev-mac.json); returns the problems found (empty: ready).
export function prepareMac(dir, version, { dev = false } = {}) {
  const zips = dev ? MAC_DEV_ZIPS : MAC_ZIPS;
  const manifestName = dev ? MAC_DEV_MANIFEST : MAC_MANIFEST;
  const builtName = dev ? builtMacDevZip : builtMacZip;
  const files = [];
  const problems = [];
  for (const [arch, name] of Object.entries(zips)) {
    const built = join(dir, builtName(version, arch));
    if (!existsSync(built)) {
      if (REQUIRED_MAC.includes(arch)) problems.push(`missing ${built}`);
      continue;
    }
    const final = join(dir, name);
    renameSync(built, final);
    files.push({ arch, name, size: statSync(final).size, sha512: sha512Base64(final) });
  }
  if (problems.length) return problems;
  const manifest = { version, files };
  writeFileSync(join(dir, manifestName), `${JSON.stringify(manifest, null, 2)}
`);
  // Read back and checked as the app will.
  const read = parseMacManifest(JSON.parse(readFileSync(join(dir, manifestName), "utf8")), version, zips);
  if (!read) return [`${manifestName} is not one the app accepts`];
  for (const f of read.files) {
    const p = join(dir, f.name);
    if (statSync(p).size !== f.size || sha512Base64(p) !== f.sha512) problems.push(`${f.name}: size or SHA-512 does not match`);
  }
  return problems;
}

// release.yml attach-intel: the release is already published with
// latest-mac.json (Apple Silicon only, downloaded into `dir`). Renames the
// Intel zip and adds (or replaces) its entry; returns the problems found. The
// workflow uploads the zip first and this manifest after it, so no Mac ever
// reads an entry for a file that isn't there yet.
export function addIntelToManifest(dir, version) {
  const built = join(dir, builtMacZip(version, "x64"));
  const manifestPath = join(dir, MAC_MANIFEST);
  for (const f of [built, manifestPath]) if (!existsSync(f)) return [`missing ${f}`];
  let current;
  try {
    current = parseMacManifest(JSON.parse(readFileSync(manifestPath, "utf8")), version);
  } catch {
    current = null;
  }
  if (!current) return [`the published ${MAC_MANIFEST} is not one for ${version}`];
  const final = join(dir, MAC_ZIPS.x64);
  renameSync(built, final);
  const entry = { arch: "x64", name: MAC_ZIPS.x64, size: statSync(final).size, sha512: sha512Base64(final) };
  const manifest = { version, files: [...current.files.filter((f) => f.arch !== "x64"), entry] };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const read = parseMacManifest(JSON.parse(readFileSync(manifestPath, "utf8")), version);
  if (!read || !read.files.some((f) => f.arch === "x64")) return [`${MAC_MANIFEST} is not one the app accepts`];
  return [];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "--mac-dev") {
  const [dir, version] = process.argv.slice(3);
  if (!dir || !/^\d+\.\d+\.\d+-dev\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/updater-files.mjs --mac-dev <folder> <X.Y.Z-dev.N>");
    process.exit(2);
  }
  const problems = prepareMac(dir, version, { dev: true });
  for (const p of problems) console.error(`::error::${MAC_DEV_MANIFEST}: ${p}`);
  if (problems.length) process.exit(1);
  console.log(`${MAC_DEV_MANIFEST} lists ${MAC_DEV_ZIPS.arm64} (version ${version}); size and SHA-512 match`);
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2] === "--mac-intel") {
  const [dir, version] = process.argv.slice(3);
  if (!dir || !/^\d+\.\d+\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/updater-files.mjs --mac-intel <folder> <version>");
    process.exit(2);
  }
  const problems = addIntelToManifest(dir, version);
  for (const p of problems) console.error(`::error::${MAC_MANIFEST}: ${p}`);
  if (problems.length) process.exit(1);
  console.log(`${MAC_MANIFEST} now lists ${MAC_ZIPS.x64}; size and SHA-512 match`);
} else if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !/^\d+\.\d+\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/updater-files.mjs <folder> <version>");
    process.exit(2);
  }
  const problems = prepare(dir, version);
  const macProblems = prepareMac(dir, version);
  for (const p of problems) console.error(`::error::latest.yml: ${p}`);
  for (const p of macProblems) console.error(`::error::${MAC_MANIFEST}: ${p}`);
  if (problems.length || macProblems.length) process.exit(1);
  console.log(`latest.yml points at ${FINAL_NAME} (version ${version}); size and SHA-512 match`);
  const mac = JSON.parse(readFileSync(join(dir, MAC_MANIFEST), "utf8")).files.map((f) => `${f.name} (${f.arch})`);
  console.log(`${MAC_MANIFEST} lists ${mac.join(" and ")}; sizes and SHA-512 match`);
}
