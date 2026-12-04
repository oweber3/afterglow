# How Afterglow version numbers work

Afterglow uses **Semantic Versioning** (SemVer), and the number is picked automatically
from the commit messages. Nobody types a version number by hand: when `develop` is
released to `main`, the Release workflow (`.github/workflows/release.yml`) runs
[semantic-release](https://semantic-release.gitbook.io/), which reads every commit
message since the last release, picks the next number, tags it (`v0.5.0`), writes the
release notes and publishes the installers. The version lives only in that tag.

## The three parts: MAJOR.MINOR.PATCH

Take `0.4.0` as an example.

| Part | Example | What it means for someone using Afterglow |
|---|---|---|
| **MAJOR** | **0**.4.0 → **1**.0.0 | Something they rely on changed in a way they must notice or redo: settings reset, a view removed, an older Windows or macOS no longer supported. |
| **MINOR** | 0.**4**.0 → 0.**5**.0 | Something new they can see and use: a new view, a new option, a new window. Nothing they had stops working. |
| **PATCH** | 0.4.**0** → 0.4.**1** | The same app, but better: a bug fixed, or something faster. Nothing new to learn. |

When one part goes up, the parts to its right go back to 0 (0.4.3 → 0.5.0 → 1.0.0).
One release can hold many changes: it takes the biggest kind among them. A release
with one new feature and ten fixes is a MINOR release.

## Which commit changes which part

Every commit message starts with a **type**, then a colon, then what changed, written
for users, because it becomes a line of the release notes on GitHub:

```
fix: lyrics stay in time after the PC sleeps
```

| Type | Use it for | Version | In the release notes under |
|---|---|---|---|
| `feat:` | something new users can see | MINOR (0.**x**.0) | **New** |
| `fix:` | a bug fixed | PATCH (0.0.**x**) | **Fixed** |
| `perf:` | the same thing, faster or lighter | PATCH (0.0.**x**) | **Faster** |
| `revert:` | undoing an earlier change | PATCH (0.0.**x**) | **Reverted** |

(`release:`, the MAJOR type, has its own section below.)

Afterglow examples from real releases:

- `feat: new Glass view: your lyrics on a glass card that drifts and tilts in 3D` → 0.4.0 to 0.5.0
- `fix: the floating lyrics window remembers a move made just before Windows closes it` → 0.4.0 to 0.4.1
- `perf: Settings shows every view's picture the moment it opens` → 0.4.0 to 0.4.1

A scope in brackets is allowed and doesn't change anything: `fix(home): ...`.

## What doesn't release

These types are for changes users don't notice. They never publish a release on their
own, and they never appear in the release notes or in "What's new":

| Type | Use it for |
|---|---|
| `docs:` | documentation, the website text |
| `test:` | tests only |
| `refactor:` | code reorganised, nothing changes for users |
| `build:` | packaging, dependencies, build scripts |
| `ci:` | GitHub workflows |
| `chore:` | anything else behind the scenes |
| `style:` | formatting only |

If everything since the last release is of these types, pushing to `main` publishes
nothing. Merge commits (`Merge feat/...`) are ignored.

A guard checks this: `tests/test_commit_subjects.mjs` fails if any commit since the last
release (merges aside) doesn't start with one of the types above. Reword such a commit
before it reaches `develop`.

## A deliberate MAJOR release: `release:`

Breaking changes alone never give a MAJOR number here (see below). The only way to
get one is a commit of type `release:`. It is for a deliberate milestone such as 1.0,
and it is **the owner's decision only**: nobody adds it on their own.

| Type | Use it for | Version | In the release notes under |
|---|---|---|---|
| `release:` | a deliberate milestone, owner decision only | MAJOR (**x**.0.0) | nowhere (hidden) |

Make it as the last commit before releasing, empty so it changes no files:

```
git commit --allow-empty -m "release: Afterglow 1.0"
```

From 0.4.0 that releases **1.0.0**. The commit itself isn't a note line; the release
notes list the other commits as usual, and "What's new" shows the `1.0.0` entry of
`packaging/highlights.json`, so write it first (see "Where the version shows").
Any later `release:` commit goes to the next MAJOR (1.x.y to 2.0.0).

## Breaking changes

A **breaking change** is one where a user has to do something, or loses something,
after updating. For Afterglow, for example:

- settings that are reset or no longer read (say `config.json` keys renamed, so
  people pick their views again);
- a view, window or hotkey removed;
- an older Windows or macOS version no longer supported (say dropping macOS 13);
- Afterglow no longer working with something it used to (a music player it followed).

Mark it with `!` after the type, or with a `BREAKING CHANGE:` line at the end of the
commit message, saying what users must do:

```
feat!: views are set per monitor model, so each screen's view is picked again

BREAKING CHANGE: the views picked before 1.0 are not kept.
```

**How this repository handles it today (read this):** the release rules in
`.releaserc.json` decide the version from the type alone. semantic-release only
falls back to its own "breaking means MAJOR" rule when none of the repository's rules
match a commit, and every type has a rule here. So at the moment a `feat!:` still gives
a MINOR release and a `fix!:` a PATCH release, while the release notes do list it under
"Breaking changes". That suits a 0.x app: SemVer allows anything to change before 1.0,
and a MINOR release is the usual way to ship a breaking change under 0.x. Still mark
breaking changes, so they are announced and so they count once 1.0 exists.

To make breaking changes go to the next MAJOR (needed after 1.0.0), add this as the
first entry of `releaseRules` in `.releaserc.json`:

```json
{ "breaking": true, "release": "major" }
```

From 0.x that rule would make the next breaking change release **1.0.0**, which is why
it should only be added together with the 1.0 decision below.

## When should 1.0.0 happen?

This is the owner's decision. Recommendation: go to 1.0.0 when Afterglow is something
you would tell anyone to install and rely on: installs and updates work on Windows and
on the Mac without hand-holding, settings carry across updates, and you are ready to
promise that anything breaking from then on is announced with a MAJOR number.

How to do it, when you decide: add the rule above to `.releaserc.json`, then release a
commit such as `feat!: Afterglow 1.0` with a `BREAKING CHANGE:` line describing what
1.0 means for users. After that, MAJOR numbers are only for breaking changes.

## Where the version shows

- **Release names and tags:** `v0.4.0` on GitHub. The download files keep fixed names
  (`Afterglow-Setup.exe`, `Afterglow-Mac.dmg`), so the website's buttons always get the
  latest; the version is inside them.
- **The app:** Settings → General shows it next to **Check for updates**, and the home
  window shows it next to **What's new** in "How it works" (the (?) button).
- **What's new:** after an update the home window shows a short summary of every
  version since the one the user last saw: 3-6 lines each, then "and N more fixes and
  improvements" and **See everything that changed**, which opens that version's
  release page on GitHub (the full list). The lines are written by hand in
  `packaging/highlights.json`; a version without any gets its first 4 `feat` subjects
  instead (or 1 fix when it has no features). `packaging/whatsnew.mjs` writes it at
  build time. It's always reachable from "How it works" and the tray menu.
- **Before releasing, add the version's highlights to packaging/highlights.json:**
  3-6 short lines, written for users, under the version the release will get. Builds
  print a warning, and the tests a reminder, when a version with new features has
  none; neither ever stops a release.
- **Afterglow Dev** (built from `develop`) uses versions like `0.4.1-dev.12`: just
  above the last release, then the build number. They are never releases.
