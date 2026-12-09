// The app's "What's new": a short summary per version, made at build time. For
// every v* tag in the history, and for the version being built (the commits since
// the last tag), the version's curated lines from packaging/highlights.json, or
// when it has none, at most 4 `feat` subjects (or 1 `fix`/`perf` if there is no
// feat), plus how many more changes the release page lists (docs/VERSIONING.md).
//
//   node packaging/whatsnew.mjs <version> [out.json]     (default: electron/whatsnew.json)
//
// build.ps1 and build.sh run it before electron-builder, with the version they
// stamp; it needs the git history and tags (workflows: checkout fetch-depth 0).
// The file is generated, never committed (.gitignore); the app copes without it
// (electron/lib/whatsnew.js).
//
// Output: { "versions": [ { "version": "0.4.0", "date": "2026-12-03",
//   "highlights": [...], "more": 47 }, ... ] }, newest first.

import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SECTIONS = { feat: "new", fix: "fixed", perf: "faster" };
const LOCK_SCREEN_CHANGE = /\block[ -]screen\b/i;
const LOCK_SCREEN_INTRO = "Introducing Lock Screen Mode. In Home, click Start lock screen mode and lock your Mac while music plays. Click Stop lock screen mode to restore your wallpaper.";
// Every type the release understands (.releaserc.json); the others give no release.
export const TYPES = ["release", "feat", "fix", "perf", "revert", "refactor", "docs", "style", "test", "build", "ci", "chore"];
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

export const HIGHLIGHTS_FILE = join(dirname(fileURLToPath(import.meta.url)), "highlights.json");
export const MAX_FEATS = 4;

// packaging/highlights.json: { "0.5.0": ["a line", ...], ... }. Throws on a bad file
// (the tests check the committed one, so a build never meets one).
export function parseHighlights(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("highlights.json: not an object of versions");
  for (const [k, v] of Object.entries(data)) {
    if (!/^\d+\.\d+\.\d+$/.test(k)) throw new Error(`highlights.json: "${k}" is not a version (X.Y.Z)`);
    if (!Array.isArray(v) || !v.length || !v.every((s) => typeof s === "string" && s.trim())) {
      throw new Error(`highlights.json: "${k}" needs a list of lines`);
    }
  }
  return data;
}

export function loadHighlights(file = HIGHLIGHTS_FILE) {
  return parseHighlights(readFileSync(file, "utf8"));
}

// A version's curated lines: its own, or for a pre-release (0.5.1-dev.3) its release's.
export function curatedFor(highlights, version) {
  const v = String(version || "");
  const own = Object.hasOwn(highlights, v) ? highlights[v] : null;
  const base = v.replace(/-.*$/, "");
  return own || (Object.hasOwn(highlights, base) ? highlights[base] : null);
}

// One version's summary: { highlights, more } from its commit subjects.
// Curated lines when there are some; else at most MAX_FEATS features, or the one
// headline fix (or speed-up) when there is no feature. more: the changes not
// listed (the release page has them all).
export function summarize(subjects, curated = null) {
  const g = groupSubjects(subjects);
  const total = g.new.length + g.fixed.length + g.faster.length;
  let lines;
  if (curated && curated.length) lines = curated.map((s) => s.trim());
  else if (g.new.length) lines = g.new.slice(0, MAX_FEATS);
  else lines = [...g.fixed, ...g.faster].slice(0, 1);
  return { highlights: lines, more: Math.max(0, total - lines.length), features: g.new.length, total };
}

// Every released version (and `version`, when it is newer than the last tag), newest first.
// Versions with nothing to say (no feat / fix / perf and no curated lines) are left out.
// Throws if git fails, or if there are no v* tags (a shallow checkout) unless allowNoTags.
// Also returns `uncurated`: the version being built when it has features but no lines
// in highlights.json (the build warns; it never fails for it).
export function collect({ cwd, version = null, allowNoTags = false, today = new Date(), highlights = {} }) {
  const tags = releaseTags(cwd);
  if (!tags.length && !allowNoTags) {
    throw new Error("no v* tags in the history (a shallow checkout? the workflow needs fetch-depth: 0)");
  }
  const out = [];
  let prev = null;
  let uncurated = null;
  const add = (v, date, subjects) => {
    const curated = curatedFor(highlights, v)?.filter((line) => !LOCK_SCREEN_CHANGE.test(line));
    const s = summarize(subjects.filter((subject) => !LOCK_SCREEN_CHANGE.test(subject)), curated);
    // Keep the first-time instructions with the version that introduced the mode.
    const introducesMode = subjects.some((subject) => {
      const change = parseSubject(subject);
      return change?.type === "feat" && /^(?:add|introduce) (?:Retina )?lock screen mode\b/i.test(change.text);
    });
    if (s.highlights.length || introducesMode) {
      const entry = { version: v, date, highlights: s.highlights, more: s.more };
      if (introducesMode) entry.lockScreenModeHighlight = LOCK_SCREEN_INTRO;
      out.push(entry);
    }
    return { curated, s };
  };
  for (const tag of tags) {
    add(tag.slice(1), commitDate(cwd, tag), subjectsBetween(cwd, prev, tag));
    prev = tag;
  }
  const last = tags.length ? tags[tags.length - 1].slice(1) : null;
  if (version && parseVersion(version) && (!last || compareVersions(version, last) > 0)) {
    const v = String(version).replace(/^v/, "");
    const { curated, s } = add(v, today.toISOString().slice(0, 10), subjectsBetween(cwd, prev, "HEAD"));
    if (!curated?.length && s.features > 0) uncurated = v;
  }
  return { versions: out.reverse(), uncurated };
}

// The version semantic-release will pick next from the subjects since `last`
// (.releaserc.json: release -> major; feat -> minor; fix, perf, revert -> patch;
// breaking marks don't change it). null: nothing to release.
export function nextVersion(last, subjects) {
  const p = parseVersion(last);
  if (!p) return null;
  const types = subjects.map(parseSubject).filter(Boolean).map((s) => s.type);
  if (subjects.some((s) => /^Revert ".+"$/.test(String(s).trim()))) types.push("revert");
  const [a, b, c] = p.nums;
  if (types.includes("release")) return `${a + 1}.0.0`;
  if (types.includes("feat")) return `${a}.${b + 1}.0`;
  if (types.some((t) => ["fix", "perf", "revert"].includes(t))) return `${a}.${b}.${c + 1}`;
  return null;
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
    const { versions, uncurated } = collect({ cwd: root, version, allowNoTags, highlights: loadHighlights() });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify({ versions }, null, 2)}\n`);
    const top = versions[0];
    console.log(`What's new: ${versions.length} versions (newest ${top ? top.version : "none"}) -> ${out}`);
    if (uncurated) {
      // A GitHub annotation in a workflow, a plain line locally. Never fails the build:
      // the app then lists the version's first features instead.
      console.log(`::warning::What's new: ${uncurated} has new features but no lines in packaging/highlights.json; the app lists its first ${MAX_FEATS} features instead.`);
    }
  } catch (err) {
    console.error(`whatsnew.mjs: ${err.message}`);
    process.exit(1);
  }
}
