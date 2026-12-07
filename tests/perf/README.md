# Afterglow performance measurements

One command per mode. Each prints tables and writes every raw number to a JSON file, so a run before and a run after an optimisation can be compared line by line.

```powershell
cd tests\perf
npm install                 # once (Chromium is installed already: `npm run setup` if it is missing)
npm run views               # about 7 min
npm run soak                # 7 views x 5 min = about 38 min (`-- --minutes 1` for a quick look)
npm run app                 # about 2.5 min
npm run backend             # about 3.5 min
npm run multi               # about 1 min: several screens at once (see below)
npm run startup             # about 1 min per run: app start-up, Electron memory, settings window
```

The repo's Python venv (`.venv` at the repo root) must exist. Close other heavy programs first: the tables include "sys CPU%" (whole-PC load while measuring) so you can see when something else was running. Do not touch the mouse or keyboard during a run: the browser windows are full screen on the main monitor.

## Options

| Option | Modes | Meaning |
|---|---|---|
| `--out FILE` | all | where to write the JSON (default `%TEMP%\afterglow-perf-<mode>-<time>.json`) |
| `--views a,b` | views, soak | only these views (default: every folder in `web/views/`) |
| `--fps-cap fps=0` | views, soak | append `?fps=0` to every view URL (to test the frame cap a later task adds) |
| `--seconds N` | views, app, backend | length of the measuring window (views 20, app 60, backend 60 per state) |
| `--frame-seconds N` | views, app | length of the frame pass (default 10) |
| `--settle N` | views | seconds to wait after the page loads before measuring (default 3) |
| `--minutes N` | soak | minutes per view (default 5); `--sample-seconds N` sample spacing (default 30) |
| `--no-hidden`, `--no-baseline` | views | skip the hidden-kinetic rows / the blank-page row |
| `--settings-seconds N`, `--no-settings` | app | length of the settings-window measurement (20) / skip it |
| `--channel msedge` | views, soak, multi, backend | use the installed Edge instead of Playwright's Chromium (when that one can't run, e.g. blocked by a security policy) |
| `--dpr N` | views | device pixel ratio (default 1; 2 = a Retina Mac screen, four times the pixels) |
| `--bg X` | views | the background query for every view (`art`, `cover`, `color`, `black`) |
| `--quality full\|balanced` | views | append `?quality=full` or `?quality=balanced` to every view URL (`web/shared/quality.js`), which wins over the setting: compare the two on one machine |
| `--motion` | views | turn on the mock's moving album art (needs `ffmpeg` on PATH) |
| `--paused` | views | measure with the mock paused (each view's paused look) |
| `--port N` | views | the mock's port (default 8900) |
| `--client-seconds N` | backend | length of the one-client state (default: `--seconds`), for a long memory soak |

Ports used: mock 8900 (views, soak, backend reference), 8950 (multi), Electron's mock 8902, real backend 8903 (backend) and 8904 (startup `--real`), DevTools 9300 and Node inspector 9301. Nothing touches 8765.

## On a Mac

`views` and `multi` run on macOS too (run them with `AFTERGLOW_PYTHON` pointing at a venv Python if `.venv` is elsewhere). CPU figures come from Chromium itself and mean the same as on Windows. Two columns are measured differently: "GPU 3D%" is IOAccelerator's "Device Utilization %" from `ioreg` (the whole GPU, all programs), and "rend. private MB" is the resident size from `ps` (macOS gives no private-bytes figure without root), so compare Mac runs only with Mac runs. Use `--dpr 2` to measure what a Retina screen really draws. `app`, `startup` and `backend` are still Windows-only.

## What each mode does

### views
For each view (and a blank page and kinetic hidden, as references) it starts a fresh headed Chromium, full screen on the primary monitor (the page sees exactly 2560x1440 at devicePixelRatio 1), resets the mock (track 1, "Neon Weather", playing at 31 s, so every view sees the same sung lines), waits 3 s, then:

1. **Counters, 20 s.** Nothing is injected into the page. Chrome DevTools Protocol counters are read before and after.
2. **Frames, 10 s.** A tiny `requestAnimationFrame` recorder is injected and a Chromium trace runs. (Done separately because the recorder and the trace cost some CPU themselves.)

Extra rows: `(blank page)` is an empty page (the browser's own floor); `kinetic (hidden tab)` has another tab in front; `kinetic (minimized)` has the window minimised. Playwright normally switches off Chromium's background throttling; this tool turns it back on so the hidden rows are realistic.

### soak
Each view for N minutes, the mock playing from track 0 and moving on to the next track by itself (tracks are about a minute long). Every 30 s: force a garbage collection, then read JS heap, DOM node count and the renderer processes' private memory. The table gives start, end and the least-squares slope per minute. A steady positive slope in heap or DOM nodes across minutes is a leak; the first sample is taken 3 s after the page loads, so a 1-minute run mostly shows start-up growth and says little about leaks.

### app
Starts the real Electron app from this checkout against the mock on 8902 (`AFTERGLOW_MOCK=1`, quits itself after 180 s; waits up to 15 min if another Electron copy is running, never touches it). It opens one window per monitor plus the glow overlay windows. It attaches over DevTools (port 9300) and the Node inspector (9301, for the process list and the window-to-process map). Then:

1. every window for 60 s;
2. opens the settings window (`window.afterglow.openSettings()`) and measures everything again for 20 s;
3. a 10 s frame pass over all windows.

Windows are mapped to processes with `webContents.getOSProcessId()` (Electron gives each window its own renderer process; if two shared one, the row says so). The second table lists every Electron process: Browser (main), GPU, Network Service, and one "Tab" renderer per window.

### multi
Several screens at once, like a computer with three monitors: one window per view (default `--views bubbles,kinetic,album`) plus a glow page per window (`electron/overlay/renderer`, fed from the mock by a small stand-in for Electron's preload; `--no-glow` to leave it out), all open and animating together in one headed browser. Each window is its own renderer process, as in Electron. The windows overlap on the primary monitor; Playwright's own flags keep covered windows rendering, so each still costs what a screen of its own would.

| Option | Meaning |
|---|---|
| `--throttle N` | CPU throttling per page (CDP `Emulation.setCPUThrottlingRate`, default 4: act like a weaker machine; 1 = off). Throttled "renderers%" is inflated by the throttling itself: compare main busy% and the frame columns instead |
| `--dpr N` | device pixel ratio (2 = a Retina screen: four times the pixels, which is what blur and compositing pay for) |
| `--size WxH` | each window's size (default 1707x1067) |
| `--paused` | the mock paused (the views' paused look and its cost) |
| `--seconds N`, `--settle N` | measuring window (30) / wait after loading (4) |
| `--channel msedge` | use the installed Edge instead of Playwright's Chromium (when that one can't run, e.g. blocked by a security policy) |
| `--port N`, `--label TEXT` | the mock's port (default 8950) / the row's name |

Views mode also reports **GPU 3D%** (see multi) for each view.

Per window: main busy%, script%, style+layout%, rAF/s, frames over 33 ms (a visible stutter at 60 fps; total and per minute), the longest frame interval and the 99th percentile, JS heap. For the whole browser: renderer / GPU-process / browser CPU, renderer private memory, whole-PC CPU, and **GPU 3D%**: the Windows "GPU Engine" 3D utilisation counter summed over all processes, averaged over the run (the real GPU load, which the GPU process's CPU time doesn't show).

### startup
Starts Electron from this checkout N times (`--runs`, default 3; the first is a cold start), full screen, DevTools on 9300, and times from the moment it was spawned: the feed connecting (main-process log), the view page starting to load, its first paint and its load event. After 4 s it reads the private memory of every Electron process (by type: main, GPU, renderer, utility) and of the Python backend, then asks the view page for the settings window (as its gear button does) and times its first paint, its snapshot arriving (the logo gets its picture) and the live preview showing, and reads Electron's memory again.

| Option | Meaning |
|---|---|
| `--real` | the real backend (port 8904, a temp `config.json` via `AFTERGLOW_CONFIG` and a temp `LOCALAPPDATA`: your settings and caches are never used) instead of the mock on 8902. Use it on a computer whose screens don't match the mock's three made-up monitors (the mock's layout then opens no view window) |
| `--view NAME` | switch the screens to that view before opening settings (`set_settings` over the feed), then scroll the settings page down and up with the mouse wheel and time its frames (scroll smoothness: frames, 95th percentile, longest, frames over 33 ms) |

### backend
Python process tree (venv launcher plus the real interpreter), sampled every second for 60 s in three states: the mock with no client (reference); the real backend (`python -m afterglow --port 8903`, `LOCALAPPDATA` pointed at a temp folder that is deleted afterwards, so your caches are never used) with no client; the same with one client (the test page in headless Chromium). Apple Music is not controlled: whatever it is doing is measured, and the player state the backend reported is printed and saved (`notes` in the JSON). The backend is stopped by its PID.

## What the numbers mean

All CPU figures are percent of ONE core (so 100 = one core fully busy; three busy threads can show 300).

| Column | Meaning |
|---|---|
| main busy% | share of the time the page's main thread was running a task (CDP `TaskDuration`) |
| script% / layout% / style% | of that time, JavaScript / layout / style recalculation (`ScriptDuration`, `LayoutDuration`, `RecalcStyleDuration`) |
| layouts/s, styles/s | `LayoutCount`, `RecalcStyleCount` per second |
| renderer% | CPU of the page's renderer process(es) (all threads: main, compositor, raster workers) |
| GPU% | CPU of the GPU process (it composites everything, drives the drivers) |
| browser% | CPU of the browser (UI) process |
| total% | renderer + GPU + browser |
| sys CPU% | whole-PC CPU load during the window (all programs); high values mean the run is noisy |
| rAF/s | `requestAnimationFrame` callbacks per second seen by the recorder (the rate the browser lets the page animate; roughly the screen refresh while visible, 0 while hidden) |
| painted/s | compositor frames the page's process submitted to the GPU per second (trace event `EndActivateToSubmitCompositorFrame`): frames that actually had something new to draw. Can differ from rAF/s: CSS/compositor animations paint without a callback, an idle page paints nothing. It can exceed rAF/s (seen up to 2x on canvas views), so use it to compare runs, not as an exact frame count |
| interval med / p95 / >20 ms % | rAF interval median, 95th percentile, and the share of intervals longer than 20 ms (dropped frames at 60 fps and up) |
| heap MB | JS heap in use (`JSHeapUsedSize`) |
| DOM nodes | live DOM nodes (`Memory.getDOMCounters`) |
| canvases | `<canvas>` elements in the page |
| rend. private MB | private bytes summed over the browser's renderer processes (includes about 40 MB of the browser's own spare renderer; compare with the blank-page row) |
| visible | `document.visibilityState` while measuring (Playwright can make a hidden tab still report "visible"; trust rAF/s: a hidden page drops to about 1 callback per second) |

Notes: the machine's screen refresh as seen by rAF is whatever the monitor and Windows deliver (about 180 to 240 Hz here). GPU% in a browser run includes the browser window's own compositing, so compare views with the blank-page row. Numbers move a few percent between runs; compare runs made in the same state (same programs open) and look at the sys CPU% column.

## Files

```
run.mjs                  command line entry (node run.mjs <mode> ...)
modes/views.mjs, soak.mjs, app.mjs, backend.mjs, multi.mjs
lib/common.mjs           arguments, mock, statistics, tables, process sampling
lib/measure.mjs          headed Chromium counters, recorder and trace
lib/procsampler.ps1      per-process CPU time and memory (PowerShell)
```
