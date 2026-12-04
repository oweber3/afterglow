// The versioning standard's cheap guard (docs/VERSIONING.md): every commit since the
// last release (the ones semantic-release will read) is "type: what changed" with a
// type the release understands. Merge commits are skipped. CI checks out the whole
// history (tests.yml fetch-depth 0); without git or tags the history check is skipped.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { subjectProblem, releaseTags, TYPES } from "../packaging/whatsnew.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("subjects the release understands pass", () => {
  for (const s of [
    "feat: Afterglow shows what's new after it updates",
    "fix: lyrics stay in time after the PC sleeps",
    "perf: Settings opens faster",
    "docs: how Afterglow version numbers work",
    "refactor(home): split the model",
    "feat!: settings from 0.x are reset",
    "chore: tidy",
    "test: more cases",
    "ci: fetch the tags",
    "build: pin electron-builder",
    "style: spacing",
    "revert: feat: the Glass view",
    'Revert "feat: new Glass view"',
  ]) assert.equal(subjectProblem(s), null, s);
  for (const t of TYPES) assert.equal(subjectProblem(`${t}: something`), null, t);
});

test("anything else is refused, with the reason", () => {
  for (const s of [
    "Site: download buttons fetch the latest release",
    "fixed the floating window",
    "Fix: capitalised type",
    "feature: wrong word",
    "feat:missing space",
    "feat: ",
    "fixup! feat: something",
    "WIP",
    "",
  ]) assert.ok(subjectProblem(s), s);
  assert.match(subjectProblem("feature: x"), /not a type the release understands/);
  assert.match(subjectProblem("hello"), /type: what changed/);
});

// Commits that already landed with a subject the release can't read. History is never
// rewritten (no force pushes), so the way out is to list the commit here: add the first
// 7+ characters of its hash, with a note. semantic-release simply ignores such commits.
const EXEMPT = [
  // "abc1234", // "Update README.md" (made in the GitHub web editor)
];

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

test("every commit since the last release follows the standard", (t) => {
  let tags;
  try {
    git(["rev-parse", "--git-dir"]);
    tags = releaseTags(ROOT);
  } catch {
    t.skip("not a git checkout");
    return;
  }
  if (!tags.length) {
    t.skip("no v* tags in this checkout (shallow clone)");
    return;
  }
  const last = tags[tags.length - 1];
  const out = git(["log", "--no-merges", "--format=%H %s", `${last}..HEAD`]);
  const bad = [];
  for (const line of out.split(/\r?\n/).filter(Boolean)) {
    const [hash, ...rest] = line.split(" ");
    const why = subjectProblem(rest.join(" "));
    if (why) bad.push(`${hash} "${rest.join(" ")}": ${why}`);
  }
  assert.deepEqual(bad, [], `commit subjects since ${last} that the release can't read (future commits: use a release type; one already on develop: add its hash to EXEMPT in this file; docs/VERSIONING.md):\n${bad.join("\n")}`);
});
