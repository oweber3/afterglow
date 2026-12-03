# Task: perf-measure

Branch: `perf-measure`. Owns: `tests/perf/` (new folder: its own package.json, scripts, README.md). Nothing else.

Read first: docs/agents/overnight-common.md, docs/agents/overnight-orchestrator.md section 1, tests/visual/ (how it starts the mock and drives Playwright; copy its approach), mock/README.md, electron/README.md.

Goal: a repeatable measurement of how much processor, graphics and memory Afterglow uses, so the orchestrator can run it before and after tonight's optimization work and compare. You build the tool and do one trial run; the official runs are done later by the orchestrator, so make the tool easy to run with one command per mode and make its output easy to compare (print a table and write a JSON file to a path given on the command line, default in %TEMP%).

## What to measure

1. **Views in a headed browser** (`npm run views`): start the mock on port 8900 (`.venv\Scripts\python mock\feed.py --port 8900`, track 1, playing, positioned in a lyric section; reposition with `/mock/control` before each view so every view sees the same lyrics). For each view folder in `web/views/` open it in HEADED Chromium at a 2560x1440 viewport (deviceScaleFactor 1; window placed on the main monitor) and after a 3 s settle record for 20 s:
   - main-thread busy time per second for the page (CDP `Performance.getMetrics` deltas: TaskDuration, ScriptDuration, LayoutDuration, RecalcStyleDuration; LayoutCount, RecalcStyleCount per second),
   - processor time per second of the renderer process, the GPU process and the browser process (CDP `SystemInfo.getProcessInfo` cpuTime deltas on a browser session), shown as % of one core,
   - frames: requestAnimationFrame callbacks per second, and how many frames the page actually painted (if you can get it, e.g. from a `PerformanceObserver` or CDP tracing; say what you used), frame interval median, p95 and share over 20 ms,
   - JS heap used (`Performance.getMetrics` JSHeapUsedSize), DOM node count (`Memory.getDOMCounters`), and the number of canvas elements.
   One view open at a time; close it before the next. Also measure one view (kinetic) with the page hidden (another tab in front, or the window minimized) to see whether it keeps working when not visible.
2. **Memory soak** (`npm run soak`, takes longer, a `--minutes N` option, default 5 per view): each view for N minutes with the mock playing through track changes (it moves to the next track on its own); sample JS heap, DOM nodes and renderer memory every 30 s and report the start, end and slope.
3. **Desktop app** (`npm run app`): start the real Electron app from this worktree against the mock on port 8902 (see the Electron rules in overnight-common.md: mock mode, AFTERGLOW_QUIT_AFTER_MS at most 180000, wait if another copy runs). It opens one full-screen window per monitor plus the glow overlay. Attach over the Chrome DevTools Protocol (start Electron with `--remote-debugging-port=<9300+>`, or Playwright `_electron.launch`) and record for 60 s the same per-window numbers as above (main-thread busy time per page target, which works for each view window, the overlay windows and the settings window if you open it with its hotkey or `window.afterglow.openSettings()`), plus total CPU and memory per Electron process (type: browser, GPU, renderer, utility). Map windows to processes as well as you can and say how. Settings window: open it once during the run and measure it for 20 s.
4. **Backend** (`npm run backend`): CPU % and memory (private bytes) of the Python process, sampled every second for 60 s, in three states: the mock (only for reference); and the real backend `python -m afterglow --port 8903` started from your worktree with `LOCALAPPDATA` set to a temp folder (so it never touches the owner's caches) and with no client connected, then with one client connected (open the test page headless). Do not control Apple Music; measure it in whatever state it is in and record that state (the backend logs it; the `track` message tells you). Stop it by its PID.

Print one table per mode (rows: view or window; columns: the numbers above) and write all raw numbers to the JSON file. A `--views kinetic,bubbles` option to measure only some views. A `--fps-cap` passthrough that appends a URL query (for example `?fps=0`) to every view URL, for testing the frame cap that a later task adds.

## Checks
- Run each mode once (soak with `--minutes 1`) and put the full output tables in your final report: these are the first real numbers the owner will see, and the orchestrator uses them to choose the optimization work. Add a short "what stands out" list (for example: which views use most CPU or GPU, whether hidden pages keep animating, whether memory grows).
- README.md in tests/perf explains each command, what each number means, and how long each mode takes.
- No changes outside tests/perf. Ports 8900, 8902, 8903 and debugging ports 9300-9310 only.
