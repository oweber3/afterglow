// The app's "What's new" notes, made at build time from the same commit messages
// the release reads (docs/VERSIONING.md). For every v* tag in the history, the
// feat / fix / perf commit subjects since the tag before it; plus, for the version
// being built, the ones since the last tag.
//
//   node packaging/whatsnew.mjs <version> [out.json]     (default: electron/whatsnew.json)
//
// build.ps1 and build.sh run it before electron-builder, with the version they
// stamp; it needs the git history and tags (workflows: checkout fetch-depth 0).
// The file is generated, never committed (.gitignore); the app copes without it
// (electron/lib/whatsnew.js).
//
// Output: { "versions": [ { "version": "0.4.0", "date": "2026-12-03",
//   "new": [...], "fixed": [...], "faster": [...] }, ... ] }, newest first.

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SECTIONS = { feat: "new", fix: "fixed", perf: "faster" };
// Every type the release understands (.releaserc.json); the others give no release.
export const TYPES = ["feat", "fix", "perf", "revert", "refactor", "docs", "style", "test", "build", "ci", "chore"];
const SUBJECT = /^([a-z]+)(?:\(([^()\r\n]*)\))?(!)?: (\S.*)$/;

// "feat(home)!: something" -> { type, scope, breaking, text }; null if it isn't a Conventional Commit.
export function parseSubject(subject) {
  const m = SUBJECT.exec(String(subject || "").trim());
  if (!m) return null;
  return { type: m[1], scope: m[2] || null, breaking: Boolean(m[3]), text: m[4].trim() };
}

// The commit-message rule (docs/VERSIONING.md), for tests/test_commit_subjects.mjs:
// null if `subject` is a type the release understands, else why not.
// Merge commits are never checked; git's own `Revert "..."` subjects pass.
export function subjectProblem(subject) {
  const s = String(subject || "").trim();
  if (/^Revert ".+"$/.test(s)) return null;
  const p = parseSubject(s);
  if (!p) return 'not "type: what changed" (for example "fix: lyrics stay in time after sleep")';
  if (!TYPES.includes(p.type)) return `"${p.type}" is not a type the release understands (${TYPES.join(", ")})`;
  return null;
}

// The note for a subject: the prefix gone, the first letter a capital.
export function noteText(text) {
  const t = String(text || "").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : "";
}

// Commit subjects -> { new, fixed, faster }: only feat / fix / perf, each note once.
export function groupSubjects(subjects) {
  const out = { new: [], fixed: [], faster: [] };
  const seen = new Set();
  for (const s of subjects) {
    const p = parseSubject(s);
    if (!p || !Object.hasOwn(SECTIONS, p.type)) continue;
    const text = noteText(p.text);
    const key = text.toLowerCase().replace(/\s+/g, " ").replace(/[.\s]+$/, "");
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out[SECTIONS[p.type]].push(text);
  }
  return out;
}

const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
export function parseVersion(v) {
  const m = VERSION.exec(String(v || "").trim());
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || null } : null;
}

// Release versions only (X.Y.Z): order by number. Pre-releases sort before their release.
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < 3; i += 1) if (x.nums[i] !== y.nums[i]) return x.nums[i] - y.nums[i];
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre < y.pre ? -1 : 1;
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

const lines = (s) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// The release tags in HEAD's history (vX.Y.Z only), oldest first.
export function releaseTags(cwd) {
  return lines(git(cwd, ["tag", "--list", "v*", "--merged", "HEAD"]))
    .filter((t) => /^v\d+\.\d+\.\d+$/.test(t))
    .sort(compareVersions);
}

function subjectsBetween(cwd, from, to) {
  const range = from ? `${from}..${to}` : to;
  return lines(git(cwd, ["log", "--no-merges", "--format=%s", range]));
}

function commitDate(cwd, rev) {
  return git(cwd, ["log", "-1", "--format=%cs", rev]).trim();
}

// Every released version (and `version`, when it is newer than the last tag), newest first.
// Versions with nothing to say (no feat / fix / perf) are left out.
// Throws if git fails, or if there are no v* tags (a shallow checkout) unless allowNoTags.
export function collect({ cwd, version = null, allowNoTags = false, today = new Date() }) {
  const tags = releaseTags(cwd);
  if (!tags.length && !allowNoTags) {
    throw new Error("no v* tags in the history (a shallow checkout? the workflow needs fetch-depth: 0)");
  }
  const out = [];
  let prev = null;
  for (const tag of tags) {
    out.push({ version: tag.slice(1), date: commitDate(cwd, tag), ...groupSubjects(subjectsBetween(cwd, prev, tag)) });
    prev = tag;
  }
  const last = tags.length ? tags[tags.length - 1].slice(1) : null;
  if (version && parseVersion(version) && (!last || compareVersions(version, last) > 0)) {
    out.push({ version: String(version).replace(/^v/, ""), date: today.toISOString().slice(0, 10), ...groupSubjects(subjectsBetween(cwd, prev, "HEAD")) });
  }
  return { versions: out.filter((v) => v.new.length || v.fixed.length || v.faster.length).reverse() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const allowNoTags = args.includes("--allow-no-tags");
  const [version, outArg] = args.filter((a) => !a.startsWith("--"));
  if (!version || !parseVersion(version)) {
    console.error("usage: node packaging/whatsnew.mjs <version> [out.json] [--allow-no-tags]");
    process.exit(2);
  }
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const out = outArg ? resolve(outArg) : join(root, "electron", "whatsnew.json");
  try {
    const notes = collect({ cwd: root, version, allowNoTags });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(notes, null, 2)}\n`);
    const top = notes.versions[0];
    console.log(`What's new: ${notes.versions.length} versions (newest ${top ? top.version : "none"}) -> ${out}`);
  } catch (err) {
    console.error(`whatsnew.mjs: ${err.message}`);
    process.exit(1);
  }
}
