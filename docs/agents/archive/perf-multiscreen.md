# Task: perf-multiscreen (runs on the owner's laptop)

This task runs on a different computer from the lead session. GitHub is the only link between them: you start from `origin/develop`, and you hand your work back by pushing your own branch. You never push `develop` or `main` (see "Branches, bugs and releases" in CLAUDE.md, the rule for work on another computer).

## 0. One-time setup on the laptop (the owner does this, or you guide them through it)
1. Install Git, Python 3.12, Node 24 and the Claude desktop app (signed in).
2. Clone the repository and open the folder in Claude Code:
   `git clone https://github.com/oweber3/afterglow.git`, then `cd afterglow`, `git checkout develop`, `git pull`.
3. Python: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`.
4. Node: `cd electron; npm ci; cd ..`, and `npm ci` in `tests/perf/`, `tests/latency/` and `tests/visual/` if you use them.
5. Make your branch: `git checkout -b perf/multi-screen origin/develop`.

## 1. The problem
A tester on an **Apple M1 Mac with three screens** says it is good, but every now and then the lyrics stutter: they freeze for a moment, then jump ahead to catch up. On the owner's PC with one screen it runs fine. Two possible causes, and it may be both:
- **The screens fall behind:** each screen is its own view window animating every frame, the glow is another window, and blur effects (`backdrop-filter`, `filter: blur`) are expensive on smaller GPUs. Three of everything adds up.
- **The position arrives late, then snaps:** on a Mac the backend asks the Music app for the playback position through AppleScript (`afterglow/platform/`), which is slow and has no timestamp of its own. A late or slow reply can make the lyric clock jump forward when it corrects (`afterglow/clock.py`, `web/shared/timing.js`).

Don't guess: measure first, then fix what the numbers show.

## 2. Read first
`CLAUDE.md`, `docs/agents/overnight-common.md` (Electron and port rules), `docs/agents/perf-measure.md` and `tests/perf/README.md` (the existing measuring tool), `docs/agents/latency.md` and `tests/latency/README.md`, `docs/agents/frame-cap.md` and `web/shared/framecap.js`, `docs/agents/perf-views.md`, `docs/mac-port.md` (the Mac reader and its timing), `electron/README.md`, `afterglow/clock.py`, `web/shared/timing.js`, `web/shared/client.js`, and each view in `web/views/`.

## 3. Measure (before changing anything)
1. Run three view windows at once, like three screens (the mock feed on its own port, e.g. 8950; Electron in mock mode or three browser windows), with a mix of views (e.g. Bubbles, Kinetic and Album) and the glow on. Make the laptop act more like a weak machine: Chrome DevTools-style CPU throttling (Playwright CDP `Emulation.setCPUThrottlingRate`, 4x), and test on battery / power-saver too.
2. Record per window: frame times (how many frames over 33 ms, longest stall), CPU and GPU use, and memory. Use and extend `tests/perf/`.
3. Record lyric-clock corrections: how often the displayed position jumps and by how much (add a debug counter in the client or timing code if needed). Then simulate the Mac reader: a position source with no timestamp, 50-300 ms reply delay and jitter, and replies that occasionally take 1 s. Use the existing replay tools (`tools/replay_samples.py`, `tools/measure_drift.py`) where they fit.
4. Write the numbers down (a table in your final report) before any fix.

## 4. Fix, in order of what the numbers show
Likely candidates; only do what the measurements justify:
- Views that are mostly still render far below 60 fps (the frame cap already exists: make sure every view and the glow use it, and drop to a lower rate when nothing moves).
- Cheaper blur: avoid large or animated `backdrop-filter`/`filter: blur` areas, use pre-blurred images or smaller blurred layers, and switch to a lighter look automatically when frame times stay high.
- Work done once per screen that could be done once overall (album colours, artwork decoding, lyric layout) in the backend or a shared place.
- Clock: smooth corrections (ease small errors over a few hundred ms instead of snapping; only snap for real seeks or large errors), and on Mac stamp each AppleScript reply with the midpoint of its request and reply time and ignore replies that took too long.
- An automatic "lighter mode" when the app detects it is struggling, rather than a setting people have to find.
Every view must still look the same at normal speed (compare with `tests/visual/`; that suite already has about 16 timing-based failures on `develop`, so compare against `develop`, don't chase those).

## 5. Checks before you hand back
- The same measurements again, with the before/after table.
- `node --test "tests/*.mjs"`, `.venv\Scripts\python -m pytest`, `cd electron; npm test` all pass.
- A review by a different model: Codex GPT-6.2 Sol at **medium** effort (or a Claude model other than the one that wrote the code). Fix what's real.
- Port 8765 belongs to the real app. Use your own ports and stop only what you start, by port.

## 6. Models
Claude Opus at **medium** effort does the work. Codex GPT-6.2 Sol at **medium** effort reviews, or acts as a second opinion on a hard bug. Never use Hydrogen/Antigravity, Claude Fable or Codex GPT-6.2 Astra.

## 7. Hand back
- Commits follow Conventional Commits, for users, e.g. `perf: smoother lyrics on several screens and older Macs`.
- `git push -u origin perf/multi-screen` (this branch only).
- Final message for the owner: what you measured (before/after table), what you changed, test results, anything that still needs a real M1 Mac to confirm. The lead session on the main PC will fetch the branch, review it, and merge it.
