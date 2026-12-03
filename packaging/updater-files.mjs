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

import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !/^\d+\.\d+\.\d+$/.test(version || "")) {
    console.error("usage: node packaging/updater-files.mjs <folder> <version>");
    process.exit(2);
  }
  const problems = prepare(dir, version);
  if (problems.length) {
    for (const p of problems) console.error(`::error::latest.yml: ${p}`);
    process.exit(1);
  }
  console.log(`latest.yml points at ${FINAL_NAME} (version ${version}); size and SHA-512 match`);
}
