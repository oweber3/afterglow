# Task: latency

Branch: `latency`. Owns: `tests/latency/` (new folder: its own package.json, scripts, README.md). Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/overnight-orchestrator.md section 1b (the full brief for this task: follow it), tests/visual/ (how it starts the mock and drives Playwright; copy its approach), mock/README.md, web/shared/client.js, web/shared/timing.js, and the code of each lyric view (kinetic, bubbles, constellation, ribbon, neon, cascade in web/views/).

Goal: an automated test of the app's own lyric display delay: how long after a word's start time each view actually shows that word.

## What to build
- `npm test` in tests/latency: starts the mock on port 8901 (`.venv\Scripts\python mock\feed.py --port 8901`), playing a word-synced track (1, then 2 if time allows within the run), and for each lyric view opens it in HEADED Chromium at a 2560x1440 viewport and records for at least 60 s.
- Per word: delay = (time of the first animation frame in which that word is the view's current word and clearly visible) − (the time the word started). Measure both in the page's own clock: inject an observer script (Playwright `addInitScript` or `page.evaluate`) that, inside requestAnimationFrame, reads the view's current-word signal and the page's `livePositionMs()`-equivalent (compute it from the same messages the view uses: the `playback` message with `rate`, plus `lyrics_offset_ms`, exactly as web/shared/client.js does; or reach the view's client instance if it is reachable without editing the view). Word start times come from `wordTimings` / the `words` on the lyrics message (without the visual lead in timing.js: we want the delay against the true start, so a lead shows up as a small negative number). State exactly which clock and which signal you used per view.
- Signal per view: read each view's code and pick a robust one (a class or data attribute on the current word element, or its computed opacity crossing 0.5, or for canvas views a value you can read without editing the view). If a view has no reliable signal you can read from outside, do not guess: list the one-line addition it needs (for example `el.dataset.current = "1"`) under "Requested changes" and report that view as not measured.
- Report per view: words measured, mean, median, 95th percentile and worst delay in ms, and how many were early (negative). Pass bar: median within ±50 ms and 95th percentile under 120 ms. Exit non-zero if a measured view fails the bar; never loosen the bar to make a view pass.
- `npm run chain`: the full chain against the mock: change the mock's position with `POST /mock/control` and measure how long each view takes to show the right word after (a) a seek to the middle of a word-synced line, (b) a pause and resume, (c) a track change to the other word-synced track (time until the first lyric word shows correctly once one is due). Target under 250 ms; repeat each 5 times and report median and worst.
- Options: `--views a,b`, `--seconds N`, `--fps-cap Q` (appends a URL query such as `fps=0` to every view URL, for the frame-cap work coming later), `--json <path>` to save raw results (default in %TEMP%).
- README.md: how to run, what the numbers mean, why this measures the app's delay and not whether the lyric files match the singing (that needs audio alignment, a later project), and that it must be run headed on an otherwise quiet machine.

## Checks
- Run both commands once on the current code and put the full result tables in your final report. These are the "before" numbers.
- Ports 8901 (and 8906 if a second mock is truly needed) only. No changes outside tests/latency.
