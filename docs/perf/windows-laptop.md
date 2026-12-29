# Afterglow on the owner's Windows laptop

Measured 9 December 2026 on the owner's laptop, branch `perf/windows-laptop` cut from
`origin/develop` at `648ceed`, with the tools in `tests/perf` and nothing in the app or the tool
changed. Raw JSON for every table (and for the runs that failed) is in `%TEMP%\afterglow-perf\` on
that laptop, not in the repo: the lead can check any number here against it. Every figure in the
tables below was re-read from that JSON by [verify.py](windows-laptop/verify.py) — 432 numbers, no
mismatches — so nothing here is typed from memory.

All CPU figures are percent of **one** core: 100 means one core fully busy, so a look at 85 % uses
most of one core out of sixteen. "Total CPU" is the look's own renderer process plus the browser's
GPU process plus its browser process, which is what the tool calls `total%`. "GPU 3D" is Windows'
"GPU Engine 3D" utilisation for the whole machine, averaged over the run; it is noisy by a couple
of points, and in a browser run it also covers the window's own compositing, so compare it with
the blank-page row (2.2 %) rather than with zero.

## Summary

The cheapest look in the set, **Album, costs 8.8 % of one core**. Everything below is against that.

1. **Map, 85 % of one core (9.7× Album, just over twice the next look, a fifth of all fifteen looks
   put together).** It is a 2D canvas
   that redraws the whole visible city — ground, hundreds of building faces, street lines, then the
   route and the chrome — on every animation frame, 60 times a second while a song plays
   (`web/views/map/map.js:236` calls `paintStage`, `web/views/map/stage.js:100`, which calls
   `paintCity`, `web/views/map/city.js:479`). Its main thread is busy 56 % of the time and its
   script time alone is 10.7 points, by far the most of any look (`web/views/map/map.js:328`,
   `startLoop(render)`). Likely fix: keep the painted city in a canvas of its own and blit it,
   repainting only the part the camera moved over, instead of re-rasterising a few thousand
   polygons per frame. **Keeps the look.**
2. **Notifications, 41 % (4.6×).** Same shape, one step smaller: the feed is drawn into a canvas
   every frame from a rebuilt plan (`web/views/notifications/notifications.js:279`,
   `web/views/notifications/feed.js:410`). It is also the most memory-hungry look, 202 MB of
   private renderer memory against Album's 86 MB. Likely fix: repaint the cards only when a card's
   own geometry changes, and blit the rest. **Keeps the look.**
3. **Six text looks cluster between 25 % and 30 % (2.8× to 3.4×):** Cascade 29.9, Ribbon 29.3,
   Aura 29.0, Constellation 27.6, Kinetic 26.3, and Bubbles 24.7-34.0 (its two runs disagree, see
   *Noise*). They are DOM and CSS: their main threads are only 4-10 % busy, so the cost is in the
   browser's GPU process (13-22 points each) — text with two extra copies behind every word for
   shadow and glow (`web/views/aura/aura.css:50-54`, the same pattern in each view's CSS), plus a
   per-bubble or per-line box-shadow. Bubbles is the clearest case: 22 points of GPU-process CPU but
   only 4.9 % of GPU 3D, which reads as the GPU process rasterising on the CPU rather than the GPU
   working. Likely fix: one extra copy instead of two where the second is invisible, and
   `will-change`/`contain` on the lyric stack so a lit word repaints its own layer. **Keeps the
   look** (the shadows stay, they are just drawn once into a layer).
4. **The glow over the screens costs 98 CPU points on five screens** — more than any single look,
   Map included. Five views plus five glow pages cost 266.8 % of one core; the same five
   views without glow cost 168.6 %, and 691 MB of memory go with the difference. Each glow page
   is 7.1-7.5 % main-thread busy on its own. It is one viewport-sized conic gradient per screen
   (`electron/overlay/renderer/overlay.css:2`), rebuilt when the colours or the beat move
   (`electron/overlay/renderer/overlay.mjs:242-277`). Likely fix: cap the glow's own frame rate at
   the beat rate it actually follows (a few times a second), not the screen's. **Keeps the look**
   at normal distance; the border light moves in steps, which is what a beat-synced glow does
   anyway.
5. **Aura at Balanced is a regression: 47.4 % and 52.8 % against 28.9 % and 29.0 % at Full.** It
   is the only look that gets more expensive when the user asks for less. A second experiment says
   where it goes: with the mock **paused** — no word lighting up, everything else running — Aura
   costs the same at both levels, **11.6 % at Full and 11.4 % at Balanced** (GPU process 6.8 vs
   6.6, GPU 3D 14.8 vs 15.2). So the colour fields are not the problem; the *playing* lyrics are.
   At Balanced the words' CSS transitions are turned off and their opacity is written inline every
   frame instead (`web/views/aura/aura.js:215-233`, `html.art-steps` at `web/views/aura/aura.css:123`),
   which repaints text that carries two extra copies behind it for shadow and glow
   (`web/views/aura/aura.css:50-54`), and the repaint lands in the browser's GPU process. Playing
   lyrics cost Aura about 17 points at Full and 36-41 at Balanced. Likely fix: at Balanced, fade
   the words with a compositor-only property (a `transform`/`opacity` on one layer per word) or keep
   the CSS transitions and cap their rate, instead of rewriting opacity on shadowed text. **Keeps
   the look.**

Nothing else is big: Lens 18.8, Liquid 19.6, Glass 15.6, Floating 15.4, Eclipse 13.6, Neon 12.3,
Album 8.8, a blank page 0.8. Hidden or minimised, a look costs 3-5 %.

## Setup

| | |
|---|---|
| Machine | AMD Ryzen 9 6900HX (8 cores, 16 threads), 39.2 GB RAM. The adapter Chromium drew on reports itself as `ANGLE (AMD, AMD Radeon RX 6800S (0x000073EF) Direct3D11 vs_5_0 ps_5_0, D3D11)` |
| Windows | Windows 11 Home, build 10.0.26300 (`os.version()` "Windows 11 Home", `os.release()` 10.0.26300) |
| Display | A full-screen page sees about **1707x1067** CSS pixels, measured: the Electron home window opens at 781x641 at (464, 190), which is 781 centred in 1707 and 641 centred in a 1022-pixel work area (the rest is the taskbar). 1707 is 2560/1.5, so the panel is very likely 2560x1600 at **150 %**, but the tool never prints the physical mode and the PowerShell queries for it were refused, so the resolution itself is inferred from that window, not read. The refresh rate is measured: every view in every run reported `rAF/s` 60.0 with a median interval of 16.70 ms, and the five multi windows 58 |
| Power | On AC (`System.Windows.Forms.SystemInformation.PowerStatus.PowerLineStatus` = Online, battery 78 %), Balanced plan (the only plan on the machine). Sleep and screen-off were already 0 minutes on AC, so nothing was changed |
| Software | Node v24.22.3, Python 3.12.10 in `.venv`, Playwright's bundled Chromium |
| Other programs | None deliberately running. One `python.exe` (22 MB, idle) was already on the machine and was left alone; it is not part of Afterglow's backend (no port of the tool's ranges was in use) |
| Background load | `sys CPU%` on the blank-page row was 14.8 % and 20.7 % in the two Full runs and 15.5 % and 16.8 % in the two Balanced runs; over all rows of a pass it averaged 12.0, 13.7, 12.0 and 14.9 %. Low but not zero. Every table below has its own `sys CPU%` in the raw JSON |

What the tools were told to do: `views` full screen at dpr 1 (so the page gets this laptop's own
1707x1067 logical size, with the device-pixel ratio forced to 1 instead of the screen's 1.5), 20 s
of counters and 10 s of frames per look, mock track 1
at 31 s; `multi` five windows of 1707x1067 at dpr 1, `--throttle 1`, 30 s; `app` and `startup` as
described in each section. Nothing touches port 8765.

### Two things I had to work around

- **`ELECTRON_RUN_AS_NODE=1` in this shell.** It makes `electron.exe` behave like plain Node and
  reject `--remote-debugging-port`, so `npm run app` and `npm run startup` both failed at first
  ("the app opened no windows: ... bad option: --remote-debugging-port=9300"). Every Electron run
  here was started with `env -u ELECTRON_RUN_AS_NODE npm run ...`. No file changed.
- **`npm run app` cannot see this laptop's screen.** It always starts the app against the mock,
  whose three made-up monitors do not match one 2560x1600 panel, so the app opened its home window
  only — no view window and no glow overlay — and `window.afterglow.openSettings()` did nothing
  there. `app` has no `--real` (only `startup` does), so the numbers in *Real app* are the home
  window and the process table, and the full-screen app is measured in *Startup and memory*
  with `startup --real`.

## Every look, ranked

One full-screen Chromium per look, 20 s of counters and 10 s of animation frames, mock track 1 at
31 s. Two runs of each level. Total CPU = renderer + GPU process + browser process. Memory is the
renderer's private bytes (it includes about 40 MB of the browser's spare renderer, see the blank
page). `views` mode does **not** record frames over 33 ms, only the share of animation-frame
intervals over 20 ms and the 95th percentile, so those two are given instead; every look kept 60
frames a second and painted when it had something new.

| Look | Total CPU %, Full (run 1 / run 2) | Total CPU %, Balanced (run 1 / run 2) | GPU 3D %, Full / Bal. (run 1) | Memory MB, Full / Bal. (run 1) | Main thread busy %, Full / Bal. (run 1) | Intervals >20 ms %, Full / Bal. (run 1) |
|---|---|---|---|---|---|---|
| map | 85.0 / 84.4 | 46.7 / 47.4 | 16.5 / 12.9 | 153 / 152 | 56.0 / 32.1 | 0.33 / 1.35 |
| notifications | 41.9 / 39.9 | 21.4 / 21.2 | 20.6 / 11.4 | 202 / 153 | 15.7 / 7.9 | 0.17 / 0.34 |
| bubbles | 34.0 / 24.7 | 17.1 / 17.0 | 4.9 / 3.6 | 154 / 138 | 6.7 / 4.2 | 0.17 / 0.17 |
| cascade | 29.8 / 29.9 | 18.8 / 18.3 | 16.6 / 12.9 | 149 / 126 | 5.9 / 3.6 | 0.17 / 0.17 |
| ribbon | 29.2 / 29.3 | 16.8 / 16.7 | 19.9 / 12.7 | 140 / 139 | 8.0 / 4.6 | 0.17 / 0.17 |
| aura | 28.9 / 29.0 | 47.4 / 52.8 | 17.7 / 31.8 | 119 / 105 | 5.4 / 3.5 | 0.00 / 0.67 |
| constellation | 27.6 / 27.5 | 15.9 / 15.7 | 18.2 / 12.9 | 97 / 96 | 9.5 / 5.9 | 0.00 / 0.33 |
| kinetic | 27.4 / 25.1 | 18.0 / 18.0 | 15.8 / 10.1 | 112 / 97 | 4.1 / 2.8 | 0.33 / 0.00 |
| liquid | 19.6 / 19.7 | 12.7 / 12.4 | 20.9 / 11.9 | 94 / 86 | 6.3 / 3.7 | 0.17 / 0.17 |
| lens | 18.8 / 18.9 | 13.7 / 13.4 | 11.9 / 8.0 | 123 / 103 | 4.1 / 2.7 | 0.17 / 0.00 |
| glass | 15.6 / 15.9 | 11.3 / 11.3 | 15.2 / 12.4 | 91 / 93 | 2.5 / 2.3 | 0.17 / 0.00 |
| floating | 15.4 / 16.0 | 10.8 / 10.3 | 4.3 / 2.8 | 82 / 77 | 2.8 / 2.0 | 0.33 / 0.33 |
| eclipse | 13.6 / 13.7 | 9.0 / 8.9 | 27.5 / 13.4 | 78 / 81 | 2.1 / 1.7 | 0.00 / 0.33 |
| neon | 12.3 / 12.0 | 9.5 / 9.1 | 14.3 / 11.2 | 91 / 84 | 2.1 / 1.7 | 0.00 / 0.00 |
| album | 8.8 / 8.9 | 8.7 / 11.2 | 11.7 / 11.2 | 86 / 86 | 2.1 / 2.1 | 0.00 / 0.00 |
| kinetic (hidden tab) | 3.3 / 3.5 | 3.1 / 3.6 | 2.5 / 2.5 | 92 / 93 | 0.6 / 0.6 | 100 / 100 |
| kinetic (minimised) | 4.6 / 5.2 | 4.3 / 3.5 | 2.9 / 2.8 | 74 / 84 | 0.6 / 0.6 | 100 / 100 |
| (blank page) | 0.8 / 0.6 | 0.5 / 0.6 | 2.2 / 2.2 | 60 / 63 | 0.0 / 0.0 | 0.41 / 0.00 |

The hidden-tab and minimised rows are 100 % ">20 ms" because the browser throttles them to about
one frame a second; that is the tool's own reference row, not a stutter.

### Where each expensive look spends it (Full, run 1)

| Look | Renderer CPU % | GPU process CPU % | Browser CPU % | Script % | Painted frames/s | GPU 3D % | Reads as |
|---|---|---|---|---|---|---|---|
| map | 59.2 | 25.3 | 0.5 | 10.7 | 119.8 | 16.5 | canvas redraw on the main thread |
| notifications | 18.5 | 22.8 | 0.5 | 4.9 | 119.2 | 20.6 | canvas redraw, half of it in the GPU process |
| cascade | 11.3 | 18.0 | 0.5 | 1.3 | 120.1 | 16.6 | compositing and raster of text |
| ribbon | 13.2 | 15.4 | 0.5 | 4.3 | 119.9 | 19.9 | canvas strokes plus compositing |
| bubbles | 11.2 | 22.3 | 0.5 | 1.2 | 22.1 | 4.9 | GPU-process CPU without GPU work: shadows rasterised on the CPU |
| aura | 10.0 | 18.4 | 0.5 | 1.4 | 60.0 | 17.7 | small canvas upscaled plus text |
| constellation | 13.0 | 13.9 | 0.8 | 3.7 | 120.3 | 18.2 | canvas stars on the main thread |
| eclipse | 4.8 | 8.3 | 0.5 | 0.4 | 120.1 | 27.5 | almost all of it real GPU work |

Balanced halves the painted frames of almost every look (60 → 30 a second) and its GPU-process CPU
with them; Aura is the exception on both counts.

### Extra experiment: Aura, paused, at each level

Not one of the numbered runs: Aura alone, mock paused (`--views aura --paused --no-baseline`), once
per level, to find out where Aura's Balanced cost comes from. With nothing playing, the only motion
left is the colour fields and the ambient drift.

| Aura, paused | Total CPU % | GPU process % | Renderer % | Main thread busy % | GPU 3D % |
|---|---|---|---|---|---|
| Full | 11.6 | 6.8 | 4.3 | 2.2 | 14.8 |
| Balanced | 11.4 | 6.6 | 4.3 | 2.2 | 15.2 |

The two levels are the same when nothing is being sung, so the extra 18-24 points at Balanced come
from the playing lyrics, not from the colour fields (which are painted in both of these runs, at
30 fps, and at half resolution at Balanced). Subtract: Aura's playing lyrics cost about 17 points
at Full and 36-41 at Balanced.

## Glow on and off

Five of the most expensive looks at once, one 1707x1067 window each, plus a glow page per window
(electron/overlay/renderer, fed from the mock by the tool's stand-in preload), `--throttle 1`,
30 s, two runs each.

| | Glow on (run 1 / run 2) | Glow off (run 1 / run 2) |
|---|---|---|
| Renderers % | 168.1 / 170.0 | 103.9 / 103.6 |
| GPU process % | 95.8 / 95.9 | 62.9 / 64.2 |
| Browser % | 2.9 / 3.0 | 1.7 / 1.7 |
| **Total % of one core** | **266.8 / 268.9** | **168.6 / 169.5** |
| GPU 3D % (max) | 30.8 (35.1) / 31.1 (36.3) | 24.2 (28.2) / 24.1 (28.6) |
| Renderer private memory MB | 1480 / 1483 | 789 / 778 |
| Frames over 33 ms, all windows | 156 / 103 | 43 / 41 |

So the five glow pages cost about **98-99 CPU points and about 700 MB** on five screens: about
64-66 of the points are in renderers (13 per screen), about 32 in the GPU process (6.5 per screen),
and GPU 3D rises by 6.7 points. Each glow page's own main thread is 7.1-7.5 % busy, which for a
border of light is a lot: it repaints a viewport-sized gradient rather than moving a small quad.

The five looks themselves barely change with glow on (map's main thread 43.4 with glow, 41.8
without), so the two numbers can be subtracted cleanly.

## Real app

`npm run app` against the mock, twice. As noted above, this laptop's screen does not match the
mock's three monitors, so **the app opened only its home window** (781x641) — no view window, no
glow overlay — and its settings window never opened. What the two runs do establish is what the
app costs with nothing drawn:

| Process | Run 1 CPU % | Run 2 CPU % | Private MB (run 1 / run 2) | Working set MB |
|---|---|---|---|---|
| Browser (main) | 1.43 | 1.45 | 72 / 73 | 111 |
| GPU | 0.51 | 0.50 | 152 / 139 | 125 / 105 |
| Network Service (utility) | 0.02 | 0.02 | 12 / 12 | 49 / 49 |
| Tab (the home window's renderer) | 0.30 | 0.30 | 42 / 42 | 99 / 99 |
| **All four** | **2.26** | **2.27** | **278 / 266** | 384 / 364 |

The home window's own main thread is 0.16 % busy and its frame table is 60 frames a second with
nothing painted, so an idle app is close to free; the cost is the four processes existing. With the
settings window asked for (it did not open) the numbers fall to 1.31 / 0.03 / 0.00 / 0.06, i.e.
the same four processes with the home window idle.

The window count and the per-window cost of a real session come from *Glow on and off* instead: a
full-screen view is a renderer process of its own, and its glow is another.

## Startup and memory

`npm run startup -- --real --view aura`, three start-ups per session, twice. The real backend on
port 8904 with a temporary `config.json` and a temporary `LOCALAPPDATA`, so the owner's settings and
caches were not touched. Times are milliseconds from spawning Electron.

| | Feed up | View starts loading | View first paint | Settings paints | Settings filled | Settings preview | Electron MB | Backend MB | +settings MB |
|---|---|---|---|---|---|---|---|---|---|
| Session 1 run 1 (cold) | 1698 | 1722 | 2894 | 377 | 615 | 618 | 292 | 54 | 662 |
| Session 1 run 2 | 1527 | 1551 | 1823 | 162 | 223 | 284 | 289 | 54 | 582 |
| Session 1 run 3 | 1551 | 1575 | 1851 | 154 | 197 | 274 | 291 | 54 | 578 |
| Session 2 run 1 | 1527 | 1550 | 1846 | 162 | 239 | 289 | 290 | 54 | 582 |
| Session 2 run 2 | 1534 | 1561 | 1841 | 167 | 228 | 258 | 291 | 55 | 604 |
| Session 2 run 3 | 1537 | 1562 | 1854 | 161 | 243 | 272 | 291 | 54 | 586 |

A warm start paints the view about **1.84-1.85 s** after Electron was spawned, and the first
(cold) start 2.89 s; the feed connects at about 1.53 s warm. The settings window paints 154-167 ms
after being asked for (377 ms cold) and its live preview appears 274-284 ms after that. Scrolling
the settings page held the 95th percentile at 17.0-17.1 ms — one frame at 60 Hz — with the longest
frame 17.1-33.4 ms, except the cold run's 116.7 ms.

Memory by process type, four seconds in (MB):

| | Session 1 (three runs) | Session 2 (three runs) |
|---|---|---|
| Main | 77.3 / 77.8 / 78.0 | 77 / 78 / 78 |
| GPU process | 125.2 / 126.3 / 125.9 | 126 / 125 / 126 |
| Utility | 14.2 / 14.0 / 14.2 | 14 / 14 / 14 |
| Renderer (sum over the view and glow windows) | 75.6 / 70.9 / 73.0 | 73 / 73 / 73 |
| **All Electron processes (5)** | **292 / 289 / 291** | **290 / 291 / 291** |
| Python backend | 54.3 / 54.4 / 54.2 | 54 / 55 / 54 |
| Electron with the settings window open | 662 / 582 / 578 | 582 / 604 / 586 |

So a full-screen session on one screen is about 291 MB of Electron (of which 126 MB is the GPU
process, which is large for one screen) plus 54 MB of Python; opening Settings adds 287-370 MB.

## Backend

Python process tree sampled every second for 60 s per state, twice.

| State | CPU mean %, run 1 / run 2 | 60 s max CPU % | Private MB (mean), run 1 / run 2 | Working set MB |
|---|---|---|---|---|
| mock feed (reference, no client) | 0.36 / 0.46 | 3.1 / 3.1 | 45.6 / 45.4 | 61.9 / 61.8 |
| real backend, no client | 0.31 / 0.44 | 3.1 / 4.6 | 46.3 / 46.0 | 69.1 / 68.9 |
| real backend, one client (test page) | 0.23 / 0.00 | 3.1 / 0.0 | 52.1 / 52.3 | 77.0 / 77.2 |

The backend is effectively asleep: under half a percent of a core in every state, median 0.00. The
two runs disagree by more than 15 % in relative terms (0.23 against 0.00) but both are at the
resolution of the sampler, and the 3.1-4.6 % maxima are the spikes when the process starts or the
client connects. One client adds about 6 MB private and 8 MB working set. Note what the backend was
doing: the tool printed the player state and **Apple Music was not open** (`"apple_music_open":
false`, `"playing": false`), so this is an idle backend, not one following a song — Apple Music
opening is `app` and `startup` territory, and neither of those measures the backend's poll loop
under real playback.

## Leaks (soak)

Each of the five most expensive looks alone in a full-screen window for 5 minutes, the mock playing
and moving on to the next track by itself (it reached track 4 in every run), a forced garbage
collection and three readings every 30 s: 10 samples. Two runs.

| Look | JS heap MB start → end (slope/min), run 1 / run 2 | DOM nodes start → end (per min), run 1 / run 2 | Renderer private MB start → end (per min), run 1 / run 2 |
|---|---|---|---|
| map | 3.3 → 3.6 (+0.02) / 3.6 → 4.1 (+0.03) | 139 → 139 (0.0) / 139 → 139 (0.0) | 86.7 → 103.3 (+1.33) / 85.6 → 102.0 (+1.97) |
| notifications | 2.0 → 2.6 (+0.06) / 2.0 → 2.5 (+0.06) | 137 → 137 (0.0) / 137 → 137 (0.0) | 79.3 → 95.3 (+1.18) / 82.3 → 100.8 (+2.07) |
| bubbles | 3.3 → 4.2 (+0.10) / 3.3 → 4.2 (+0.09) | 298 → 438 (+4.4) / 298 → 438 (+4.5) | 81.0 → 98.7 (+1.79) / 85.9 → 100.2 (+1.11) |
| cascade | 1.7 → 2.2 (+0.05) / 1.7 → 2.2 (+0.05) | 338 → 432 (+7.6) / 338 → 432 (+7.6) | 77.2 → 80.8 (+0.42) / 79.4 → 82.5 (+0.13) |
| ribbon | 1.8 → 2.1 (+0.02) / 1.8 → 2.2 (+0.03) | 309 → 296 (−3.8) / 309 → 296 (−3.8) | 76.2 → 93.8 (+2.65) / 79.0 → 92.6 (+2.07) |

**No JS heap leak**: every look is within 0.02-0.10 MB/min, which over an hour would be 1-6 MB, and
the two runs agree to within 0.01 MB/min on every look. **No unbounded DOM growth**: Bubbles and Cascade add nodes, but
they add *exactly the same number* in both runs (Bubbles +140, Cascade +94 over three song changes,
about 47 and 31 nodes a song), and Ribbon loses 13 — that is per-song work that is retired on the
next song, not growth per frame. Map and Notifications do not grow their DOM at all.

**Private memory rises in all five looks**, 0.13 to 2.65 MB/min, and it rises in both runs. The
tool's own caveat applies: the first sample is taken 3 s after the page loads, so a 5-minute run
mostly shows start-up growth, and 5 minutes is too short to separate a plateau from a slope. This
is the one thing here worth a longer soak (30 minutes per look) before anyone calls it a leak. If
it were a straight slope, Cascade's 0.13-0.42 MB/min and Ribbon's 2.07-2.65 MB/min would be 8-160 MB
an hour.

## On battery

**Not measured.** The battery runs need the laptop physically unplugged for about ten minutes, and
the owner chose to skip them (asked when everything else was finished). No number in this report
comes from a battery run, and none was estimated. For completeness, what the code *should* do,
read rather than measured: with quality `auto`, `resolveQuality` (`web/shared/quality.js:56-66`)
returns `balanced` whenever `onBattery` is true or the machine reports thermal pressure, and the
power comes from Electron's `powerMonitor.isOnBatteryPower` (`electron/lib/power.js`, which notes
that Windows has no thermal state to read). So on this laptop Auto should switch to Balanced the
moment the charger comes out and back to Full when it goes in, with no hysteresis on the battery
side. The views' own cost cannot change with the charger: `npm run views` runs in a plain browser
with no power bridge, where `powerKnown` is false, so its Full and Balanced rows above are what a
plugged-in and a battery session would each draw.

## Likely causes, in code

Every cost below is from the tables above; the line is where the work happens, read from the
source, not from a profiler.

| Where | Cost (Full) | Code | What looks likely | Suggested fix | Effect on the look |
|---|---|---|---|---|---|
| Map | 85.0 / 84.4 % | `web/views/map/map.js:236` `render()` → `web/views/map/stage.js:100` `paintStage` → `web/views/map/city.js:479` `paintCity`; loop at `web/views/map/map.js:328` | the whole visible city (ground, blocks, hundreds of `building()` fills, street lines) is re-rasterised every frame, at up to `MAX_DPR` 2 (`web/views/map/map.js:55,108`); 56 % main-thread busy, 10.7 points of script | paint the city into an offscreen canvas and blit it, repainting only the strip the camera moved over; keep the route, pins and chrome in the live pass | keeps |
| Notifications | 41.9 / 39.9 % | `web/views/notifications/notifications.js:279` `startLoop`, feed rebuilt in `web/views/notifications/feed.js:410` `buildFeed` | a full canvas repaint per frame from a rebuilt plan; 22.8 points in the GPU process and 202 MB private, the highest memory of any look | keep a per-card cached bitmap and repaint only cards whose geometry changed | keeps |
| Bubbles | 34.0 / 24.7 % | `web/views/bubbles/bubbles.js:1076` `frame()`; `web/views/bubbles/bubbles.css:64` (two shadows per word), `:108`, `:189` (per-bubble shadow and ripple) | GPU-process CPU (22.3 points) with only 4.9 % GPU 3D, which reads as the GPU process rasterising shadows on the CPU rather than the GPU working | put the glow on one layer per bubble (`will-change: transform`), or draw the bubble shadow once into a sprite | keeps |
| Cascade | 29.8 / 29.9 % | `web/views/cascade/cascade.js:785` `frame()`; `web/views/cascade/cascade.css:243` (blurred, screen-blended word layer), `:286` (`#idle-glow`, `blur(0.9vmin)`) | a full-screen blurred, blended layer that changes whenever a word lights; 18.0 points of GPU-process CPU, 120 painted frames a second | keep the blurred layer but let it change at the ambient cap (or only on a line change) instead of on every word | keeps |
| Ribbon | 29.2 / 29.3 % | `web/views/ribbon/ribbon.js:557` `frame()`, canvas at `:46`, glow sprites at `web/views/ribbon/glows.js:20` | the trail plus its glow sprites redrawn per frame at full resolution, 19.9 % GPU 3D | draw the trail into a canvas one frame behind and composite the new segment only | keeps |
| Aura, Balanced | 47.4 / 52.8 % (28.9 / 29.0 at Full) | `web/views/aura/aura.js:215-233` `fadeWords`, `web/views/aura/aura.css:123` `html.art-steps`, `:50-54` the two shadow/glow copies | inline opacity writes on shadowed text every frame, where Full uses CSS transitions on the compositor; measured by the paused experiment (11.6 vs 11.4 %) | drive the fade with a compositor-only property on one layer per word, or keep the transitions and cap their rate | keeps |
| Glow overlay | +98 points over five screens (266.8 vs 168.6) | `electron/overlay/renderer/overlay.css:2` (one viewport-sized conic gradient), rebuilt in `electron/overlay/renderer/overlay.mjs:242-277` | the border gradient is repainted at the screen's rate, not the rate the beat or colour actually changes | cap the glow's frame rate to a few updates a second, matching the beat smoothing | keeps |
| Settings window | +287 to +370 MB | `electron/settings/index.js:50,121,192` (a live preview iframe), `electron/settings/previewcache.js` | the settings window runs the real views live in a preview iframe on top of its own renderer | keep the preview but pause it when it is scrolled out of view | keeps |
| Album | 8.8 % (cheapest) | — | nothing to fix: it is the cheapest look and the reference for every ratio above | — | — |

Nothing in the app was changed to produce this report, and none of the fixes above was implemented.

## Not finished or noisy

- **Battery runs (step 8): not done.** The owner skipped them rather than unplug the laptop; see
  *On battery*.
- **`npm run app` did not see this laptop's screen.** Only the home window opened (781x641), no
  view window and no glow overlay, and the settings window did not open
  (`window.afterglow.openSettings()` had no effect there). `app` has no `--real`, so this could not
  be worked around; the full-screen app was measured with `startup --real` instead. Nothing here
  measures a real three-screen session.
- **Noise: Bubbles moved 27 % between the two Full runs** (34.0 then 24.7). Its GPU-process CPU
  went 22.3 → 13.0 and GPU 3D 4.9 → 5.2 while `sys CPU%` stayed at 14.7 and 15.9, so the second run
  is probably the more trustworthy one; it is the only look where the two Full runs disagree by
  more than 15 %. Its Balanced runs agreed (17.1 / 17.0).
- **Noise: Album's Balanced total moved 8.7 → 11.2 %** (+29 %) between runs, on a look that costs
  under 11 % in total; in absolute terms that is 2.5 points and it did not reproduce.
- **Noise: the backend's CPU means** were 0.23 and 0.00 % for the one-client state; both are at the
  resolution of the 1 s sampler, so the relative difference means nothing.
- **One run failed and was repeated.** A `views --quality balanced` pass died after the `glass` row
  with `TypeError: fetch failed` against its own mock and wrote no JSON; the repeat completed and
  only that is in the tables.
- **`ELECTRON_RUN_AS_NODE=1` had to be unset** for every Electron run (see *Setup*). Both `app`
  attempts before that produced no windows at all and wrote no numbers.
- **The `views` mode does not record frames over 33 ms**, only the share of intervals over 20 ms,
  so the ranked table gives that column instead; the >33 ms counts are in the glow table, which
  comes from `multi`.
- **The whole-PC load was non-zero** (`sys CPU%` 14.8-20.7 % on the blank-page rows, one idle
  `python.exe` that was not mine), so treat differences under about 2 points as noise.
- **Apple Music was not open while the backend was measured** (`"apple_music_open": false`,
  `"playing": false` in the backend JSON), and the `app` runs used the mock, so those numbers are of
  an idle app: no song playing, no lyrics fetched, no motion artwork. The `startup` runs used the
  real backend but the tool does not record what the player was doing, and with nothing playing the
  view opens on its empty state. A session following real music would cost more, and none of these
  numbers covers that.
- **These are one screen at dpr 1.** Every `views` row is 1707x1067 CSS pixels, dpr 1 — this
  laptop's own screen, but not the 2560x1440 the tool's README describes (it sizes its page from
  the display it gets) and not a Retina-class screen. Compare these with a Windows run at the same
  size, not with the Mac results in [mac-final.md](mac-final.md) or [baseline.md](baseline.md),
  which were taken at 2560x1440 or at dpr 2.
