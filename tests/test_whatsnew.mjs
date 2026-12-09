// The app's What's new notes: packaging/whatsnew.mjs (run by build.ps1 / build.sh)
// against a made-up git history in a temporary repository, and how the builds use it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseSubject, noteText, groupSubjects, compareVersions, collect, releaseTags,
  summarize, curatedFor, parseHighlights, loadHighlights, nextVersion, subjectProblem, MAX_FEATS,
} from "../packaging/whatsnew.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

test("subjects: type, scope, breaking mark and text", () => {
  assert.deepEqual(parseSubject("feat: new Glass view"), { type: "feat", scope: null, breaking: false, text: "new Glass view" });
  assert.deepEqual(parseSubject("fix(home)!: settings reset"), { type: "fix", scope: "home", breaking: true, text: "settings reset" });
  assert.equal(parseSubject("Merge feat/x: something"), null);
  assert.equal(parseSubject("Site: a page"), null);
  assert.equal(noteText("lyrics stay in time"), "Lyrics stay in time");
  assert.equal(noteText('"At start" cards show'), '"At start" cards show');
});

test("grouping: New, Fixed, Faster; the rest and duplicates left out", () => {
  const g = groupSubjects([
    "feat: new Glass view",
    "fix: lyrics stay in time",
    "perf(settings): Settings opens faster",
    "docs: the website",
    "chore: tidy",
    "test: more",
    "ci: workflow",
    "build: pin",
    "refactor: split",
    "style: spaces",
    "revert: feat: something",
    "Merge feat/glass: new Glass view",
    "Site: not conventional",
    "feat(views): New Glass view.",
    "fix: Lyrics stay in time",
  ]);
  assert.deepEqual(g, {
    new: ["New Glass view"],
    fixed: ["Lyrics stay in time"],
    faster: ["Settings opens faster"],
  });
});

test("versions order by number", () => {
  const sorted = ["0.10.0", "0.2.0", "0.3.1", "v0.3.0", "1.0.0"].sort(compareVersions);
  assert.deepEqual(sorted, ["0.2.0", "v0.3.0", "0.3.1", "0.10.0", "1.0.0"]);
  assert.ok(compareVersions("0.4.1-dev.3", "0.4.1") < 0);
  assert.ok(compareVersions("0.4.1-dev.3", "0.4.0") > 0);
});

// A throwaway repository with a made-up history:
//   docs (untagged start) -> v0.1.0 -> branch merged (a merge commit) -> v0.2.0 -> 2 more commits (unreleased)
function fakeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-whatsnew-"));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (args, date) => execFileSync("git", args, {
    cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: date ? { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : env,
  });
  let n = 0;
  const commit = (subject, date = "2026-11-01T12:00:00Z") => {
    n += 1;
    writeFileSync(join(dir, `file${n}.txt`), `${n}\n`); // a new file each time: the merge never conflicts
    git(["add", `file${n}.txt`]);
    git(["commit", "-q", "--no-gpg-sign", "-m", subject], date);
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["config", "tag.gpgsign", "false"]);
  commit("Initial import before the standard");
  commit("feat: lyrics on every screen", "2026-11-02T12:00:00Z");
  commit("fix: the window opens centred", "2026-11-02T13:00:00Z");
  git(["tag", "v0.1.0"]);
  git(["checkout", "-q", "-b", "feat/glass"]);
  commit("feat: new Glass view", "2026-11-03T12:00:00Z");
  commit("test: Glass view tests", "2026-11-03T12:30:00Z");
  git(["checkout", "-q", "main"]);
  commit("perf: Settings opens faster", "2026-11-04T12:00:00Z");
  git(["merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "Merge feat/glass: new Glass view", "feat/glass"], "2026-11-05T12:00:00Z");
  commit("docs: the website", "2026-11-05T13:00:00Z");
  git(["tag", "v0.2.0"]);
  // a tag that isn't a release, and a release tag on another branch: both ignored
  git(["tag", "dev-build"]);
  git(["checkout", "-q", "-b", "other"]);
  commit("feat: never merged", "2026-11-06T12:00:00Z");
  git(["tag", "v9.0.0"]);
  git(["checkout", "-q", "main"]);
  commit("fix: lyrics stay in time after sleep", "2026-11-07T12:00:00Z");
  commit("chore: tidy", "2026-11-07T13:00:00Z");
  return { dir, commit, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("collect replaces lock screen commit titles with one capability-gated introduction", () => {
  const repo = fakeRepo();
  try {
    repo.commit("feat: add Retina lock screen mode to Afterglow Dev");
    repo.commit("perf: reduce lock screen rendering load");
    const { versions: [latest] } = collect({ cwd: repo.dir, version: "0.2.1-dev.7" });
    assert.deepEqual(latest.highlights, ["Lyrics stay in time after sleep"]);
    assert.equal(latest.more, 0);
    assert.match(latest.lockScreenModeHighlight, /Introducing Lock Screen Mode/);
    assert.match(latest.lockScreenModeHighlight, /Start lock screen mode.*lock your Mac.*Stop lock screen mode/);
  } finally {
    repo.done();
  }
});

test("collect: every release in the history, newest first, plus the version being built", () => {
  const repo = fakeRepo();
  try {
    assert.deepEqual(releaseTags(repo.dir), ["v0.1.0", "v0.2.0"]);
    const notes = collect({ cwd: repo.dir, version: "0.2.1", today: new Date("2026-11-08T10:00:00Z") });
    // no curated lines: the features, or the one headline fix; the rest counted
    assert.deepEqual(notes, {
      versions: [
        { version: "0.2.1", date: "2026-11-08", highlights: ["Lyrics stay in time after sleep"], more: 0 },
        { version: "0.2.0", date: "2026-11-05", highlights: ["New Glass view"], more: 1 },
        { version: "0.1.0", date: "2026-11-02", highlights: ["Lyrics on every screen"], more: 1 },
      ],
      uncurated: null,
    });
    // curated lines win, for released versions and the one being built
    const cur = collect({ cwd: repo.dir, version: "0.2.1", highlights: { "0.2.0": ["Glass!", "Faster settings"], "0.2.1": ["In time"] } });
    assert.deepEqual(cur.versions.map((v) => [v.version, v.highlights, v.more]), [
      ["0.2.1", ["In time"], 0], ["0.2.0", ["Glass!", "Faster settings"], 0], ["0.1.0", ["Lyrics on every screen"], 1],
    ]);
  } finally {
    repo.done();
  }
});

test("collect: a version not newer than the last tag adds nothing (an unstamped local build)", () => {
  const repo = fakeRepo();
  try {
    const a = collect({ cwd: repo.dir, version: "0.2.0" });
    const b = collect({ cwd: repo.dir, version: "0.1.0" });
    const c = collect({ cwd: repo.dir });
    assert.equal(a.versions[0].version, "0.2.0");
    assert.equal(a.versions.length, 2);
    assert.deepEqual(b, a);
    assert.deepEqual(c, a);
    // a dev build: its unreleased notes under its own version
    const d = collect({ cwd: repo.dir, version: "0.2.1-dev.7", today: new Date("2026-11-08T10:00:00Z") });
    assert.equal(d.versions[0].version, "0.2.1-dev.7");
  } finally {
    repo.done();
  }
});

test("collect: nothing releasable since the last tag adds no empty version", () => {
  const repo = fakeRepo();
  try {
    execFileSync("git", ["tag", "v0.2.1"], { cwd: repo.dir });
    const notes = collect({ cwd: repo.dir, version: "0.2.2" });
    assert.deepEqual(notes.versions.map((v) => v.version), ["0.2.1", "0.2.0", "0.1.0"]);
  } finally {
    repo.done();
  }
});

test("collect: no tags (a shallow checkout) fails unless allowed", () => {
  const dir = mkdtempSync(join(tmpdir(), "afterglow-whatsnew-"));
  try {
    const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    writeFileSync(join(dir, "a.txt"), "a");
    execFileSync("git", ["add", "a.txt"], { cwd: dir });
    execFileSync("git", ["-c", "commit.gpgsign=false", "commit", "-q", "-m", "feat: first"], { cwd: dir, env });
    assert.throws(() => collect({ cwd: dir, version: "0.1.0" }), /fetch-depth/);
    const notes = collect({ cwd: dir, version: "0.1.0", allowNoTags: true, today: new Date("2026-11-08T00:00:00Z") });
    assert.deepEqual(notes.versions, [{ version: "0.1.0", date: "2026-11-08", highlights: ["First"], more: 0 }]);
    assert.equal(notes.uncurated, "0.1.0"); // features but no curated lines: the build warns
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the command line writes the file", () => {
  const repo = fakeRepo();
  const out = join(repo.dir, "out", "whatsnew.json");
  try {
    // It reads Afterglow's own history (the script's repository), wherever it runs from.
    execFileSync(process.execPath, [join(ROOT, "packaging", "whatsnew.mjs"), "999.0.0", out, "--allow-no-tags"], { cwd: repo.dir, encoding: "utf8" });
    const notes = JSON.parse(readFileSync(out, "utf8"));
    assert.ok(Array.isArray(notes.versions));
    for (const v of notes.versions) {
      assert.match(v.version, /^\d+\.\d+\.\d+$/);
      assert.match(v.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(v.highlights.length > 0 && v.highlights.length <= 6);
      assert.ok(Number.isInteger(v.more) && v.more >= 0);
    }
    const bad = (() => {
      try {
        execFileSync(process.execPath, [join(ROOT, "packaging", "whatsnew.mjs"), "not-a-version"], { stdio: "pipe" });
        return 0;
      } catch (e) {
        return e.status;
      }
    })();
    assert.equal(bad, 2);
  } finally {
    repo.done();
  }
});

test("the builds write the notes first, from the full history, and never commit them", () => {
  const ps1 = read("packaging/build.ps1");
  const sh = read("packaging/build.sh");
  for (const s of [ps1, sh]) {
    const at = s.indexOf("whatsnew.mjs");
    assert.ok(at > 0, "build script runs whatsnew.mjs");
    assert.ok(at < s.lastIndexOf("electron-builder"), "before electron-builder");
    assert.match(s, /whatsnew\.json/);
  }
  assert.match(read(".gitignore"), /^electron\/whatsnew\.json\r?$/m);
  // checked out with the tags wherever an installer is built
  for (const wf of ["release.yml", "windows-build.yml", "mac-build.yml", "dev-build.yml"]) {
    const y = read(`.github/workflows/${wf}`).replace(/\r\n/g, "\n");
    const jobs = y.slice(y.indexOf("\njobs:\n")).split(/\n  (?=[A-Za-z0-9_-]+:\n)/).filter((j) => /build\.(ps1|sh)/.test(j));
    assert.ok(jobs.length > 0, `${wf} builds`);
    for (const j of jobs) assert.match(j, /fetch-depth: 0/, `${wf}: ${j.split("\n")[0]}`);
  }
  // electron-builder packs it (files: everything in electron/ but the excluded folders)
  const pkg = JSON.parse(read("electron/package.json"));
  assert.ok(pkg.build.files.includes("**/*"));
  assert.ok(!pkg.build.files.some((f) => f.startsWith("!") && /whatsnew|\*\.json/.test(f)));
});

test("summary: at most 4 features, else one headline fix; curated lines always win", () => {
  const feats = Array.from({ length: 7 }, (_, i) => `feat: feature ${i + 1}`);
  const s = summarize([...feats, "fix: a fix", "fix: another", "perf: quicker", "docs: x"]);
  assert.equal(MAX_FEATS, 4);
  assert.deepEqual(s.highlights, ["Feature 1", "Feature 2", "Feature 3", "Feature 4"]);
  assert.equal(s.more, 6); // 3 features + 2 fixes + 1 speed-up not listed
  assert.deepEqual(summarize(["fix: first fix", "fix: second", "perf: faster"]).highlights, ["First fix"]);
  assert.equal(summarize(["fix: first fix", "fix: second", "perf: faster"]).more, 2);
  assert.deepEqual(summarize(["perf: faster"]).highlights, ["Faster"]);
  assert.deepEqual(summarize(["docs: only docs"]).highlights, []);
  const c = summarize([...feats, "fix: a"], [" One ", "Two"]);
  assert.deepEqual(c.highlights, ["One", "Two"]);
  assert.equal(c.more, 6);
});

test("highlights.json: a version's own lines, or its release's for a dev build", () => {
  const h = { "0.5.0": ["a"], "0.5.1": ["b"] };
  assert.deepEqual(curatedFor(h, "0.5.0"), ["a"]);
  assert.deepEqual(curatedFor(h, "0.5.1-dev.3"), ["b"]);
  assert.equal(curatedFor(h, "0.6.0"), null);
  assert.equal(curatedFor(h, "constructor"), null);
  for (const bad of ["[]", "null", '{"v0.5.0": ["a"]}', '{"0.5.0": []}', '{"0.5.0": "a"}', '{"0.5.0": ["", "b"]}', '{"0.5.0": [1]}', "{oops"]) {
    assert.throws(() => parseHighlights(bad), undefined, bad);
  }
});

test("the committed highlights.json is valid and short: 1-6 lines a version, each one sentence", () => {
  const h = loadHighlights();
  assert.ok(Object.keys(h).length > 0);
  for (const [v, lines] of Object.entries(h)) {
    assert.ok(lines.length >= 1 && lines.length <= 6, `${v}: ${lines.length} lines`);
    for (const l of lines) {
      assert.ok(l.length <= 140, `${v}: too long: ${l}`);
      assert.doesNotMatch(l, /^(feat|fix|perf)\b/i, `${v}: written for users, not a commit subject`);
      assert.doesNotMatch(l, /[<>]/, `${v}: plain text`);
    }
  }
  assert.equal(h["0.5.0"].length, 6); // the upcoming release, as the owner worded it
});

test("next version, as semantic-release picks it", () => {
  assert.equal(nextVersion("v0.4.0", ["feat: x", "fix: y"]), "0.5.0");
  assert.equal(nextVersion("0.4.0", ["fix: y", "docs: z"]), "0.4.1");
  assert.equal(nextVersion("0.4.0", ["perf: y"]), "0.4.1");
  assert.equal(nextVersion("0.4.0", ['Revert "feat: x"']), "0.4.1");
  assert.equal(nextVersion("0.4.0", ["feat!: x"]), "0.5.0"); // breaking marks don't make it MAJOR here (docs/VERSIONING.md)
  assert.equal(nextVersion("0.4.0", ["docs: z", "chore: y"]), null);
  // `release:` is the one deliberate way to a MAJOR version
  assert.equal(nextVersion("v0.4.0", ["release: Afterglow 1.0"]), "1.0.0");
  assert.equal(nextVersion("0.4.0", ["feat: x", "fix: y", "release: Afterglow 1.0"]), "1.0.0");
  assert.equal(nextVersion("1.2.3", ["release: Afterglow 2"]), "2.0.0");
  assert.equal(nextVersion("nope", ["feat: x"]), null);
});

// A reminder, never a failure (it must not block a release): the next release's
// highlights should be written before releasing (docs/VERSIONING.md).
test("reminder: the next release has its highlights", (t) => {
  let tags;
  try {
    tags = releaseTags(ROOT);
  } catch {
    t.skip("not a git checkout");
    return;
  }
  if (!tags.length) {
    t.skip("no v* tags (shallow clone)");
    return;
  }
  const last = tags[tags.length - 1];
  const subjects = execFileSync("git", ["log", "--no-merges", "--format=%s", `${last}..HEAD`], { cwd: ROOT, encoding: "utf8" })
    .split(/\r?\n/).filter(Boolean);
  const next = nextVersion(last, subjects);
  const feats = subjects.filter((s) => parseSubject(s)?.type === "feat").length;
  if (next && feats && !curatedFor(loadHighlights(), next)) {
    t.diagnostic(`WARNING: ${next} has ${feats} new features but no lines in packaging/highlights.json; add 3-6 before releasing.`);
  }
});

test("a release: commit is hidden from the notes and picks the 1.0.0 highlights", () => {
  assert.equal(subjectProblem("release: Afterglow 1.0"), null);
  assert.deepEqual(groupSubjects(["release: Afterglow 1.0"]), { new: [], fixed: [], faster: [] });
  const h = loadHighlights();
  assert.ok(curatedFor(h, nextVersion("0.4.0", ["release: Afterglow 1.0"])), "highlights.json needs a 1.0.0 entry");
  const s = summarize(["feat: a", "release: Afterglow 1.0"], curatedFor(h, "1.0.0"));
  assert.equal(s.total, 1);
  assert.deepEqual(s.highlights, h["1.0.0"].map((l) => l.trim()));
});

test(".releaserc.json: release -> major, feat/fix unchanged, release hidden in the notes", () => {
  const rc = JSON.parse(readFileSync(join(ROOT, ".releaserc.json"), "utf8"));
  const rules = Object.fromEntries(rc.plugins[0][1].releaseRules.map((r) => [r.type, r.release]));
  assert.equal(rules.release, "major");
  assert.equal(rules.feat, "minor");
  assert.equal(rules.fix, "patch");
  assert.equal(rules.perf, "patch");
  assert.equal(rules.revert, "patch");
  assert.equal(rules.chore, false);
  const types = rc.plugins[1][1].presetConfig.types;
  assert.equal(types.find((t) => t.type === "release").hidden, true);
  assert.equal(types.find((t) => t.type === "feat").section, "New");
});
