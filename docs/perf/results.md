# Performance results (perf/optimization-run)

Before and after the optimisation run, measured the same way as [baseline.md](baseline.md) (same laptop, same tools in `tests/perf`, Apple Music playing). Nothing looks or behaves differently: every change was checked with screenshots, and reduced motion and the frame cap work as before.

## The fixes

| Commit | What changed | Measured gain |
|---|---|---|
| `perf: Aura uses far less CPU and GPU while a song plays` | The sung word's glow fades by opacity on a hidden copy of the word instead of a `text-shadow` transition, which was painted again every frame | 1x: total CPU 96.7 → 32.8 %, GPU 3D 32 → 13 %. 2x: renderer 41.6 → 18.7 %, GPU process 47.1 → 27.2 % |
| `perf: Lens uses far less CPU and GPU while the wheel turns` | Each word sits on its own layer (`will-change: transform`), so its scale changes without painting its glow again | 1x: total CPU 54.2 → 21.0 %, GPU 3D 20.7 → 8.8 % |
| `perf: Cascade keeps fewer layers while a song plays` | The per-word glow, the ripples and the underline's head and shimmer leave the page (`display: none`) while their opacity is 0 | 139 → 93 layers. 1x: total CPU 34.3 → 30.7 %. 2x: renderer + GPU threads 38.7 → 34.3 % |
| `perf: Bubbles no longer stutters when a place card appears` | `mapSpec` works out the map's edges once and tests its grid cells without allocating | The frame that makes a card: 35 → 13 ms. A dense map: 2.9 → 0.5 ms. Frames over 33 ms in 20 s at 2x: 6 → 3 |
| `perf: lyrics lookups for a new song start a quarter second sooner` | The backend builds its TLS settings once and shares them between HTTP clients | A new HTTP client: 245 → 0.1 ms of CPU, on every new song's lyrics lookup (about a tenth of the backend's busy samples in a minute with one song change; the commit message says a sixth, which overstates it) |
| `test: perf tool measures start-up, Electron memory, GPU load and backgrounds` | `npm run startup`, GPU 3D % per view, `--bg`, `--motion`, `--paused`, `--channel`, `--client-seconds` | (tooling) |

How each was checked:

- **Aura:** screenshots at six lyric positions, at 1x and 2x, before and after: identical at 1x, at most 2 of 255 colour levels apart at 2x. Layout unchanged: the copies are zero-width and the word cannot break from them.
- **Lens:** a review found that a word entering small and growing into the centre looked soft during live playback at 2x: its layer keeps the scale it was first drawn at. Fixed in a follow-up commit (`refactor: Lens draws each new word's first frame at full size`): a new word's first frame is drawn at full size and unseen (opacity 0, one frame), then takes its real size. Live 2x screenshots of the centre word now look as sharp as without the layer, and the gain stays (GPU 3D 7 % at 1x, the raster worker about 1 %).
- **Cascade:** `still=1` screenshots at six positions are pixel-identical at 1x and 2x.
- **Bubbles:** the generated map data is byte-identical over 1,440 map and mood specs; a sha256 fingerprint test now pins it.
- **Backend:** the shared context verifies certificates and host names (`CERT_REQUIRED`, `check_hostname`); a test checks every lookup uses it.

## Tried or considered, and dropped

- Cascade: removing `will-change` from each word's base, glow and lit layers. Fewer layers, but the words were then re-rasterised on the GPU every frame (GPU main thread 9.8 → 18 %).
- Cascade: removing `will-change: filter` from rows and words. No change (their filters are already cleared when not blurring).
- Backend: polling the audio device every 20 ms instead of 10 ms (considered, not tried): it would delay the level and beat data the views animate to.

## Desktop app and backend (no change needed)

- **Start-up** (real backend, mean of 3): feed connected 2.4 s, first view painted 2.9 s. No fix this run.
- **Settings window** over Aura: first paint 175-189 ms, preview ready about 275 ms, wheel scrolling at 60 fps, before and after the Aura fix. This laptop does not show the slowness seen on the Mac; that item has moved to the lead's branch `perf/settings-aura`.
- **Electron memory:** about 1.1 GB private across 5 processes, mostly the GPU process (560-1100 MB, varying between runs); main 81 MB, renderers 89 MB.
- **Backend:** about 4 % of a core with one client. Private memory rose in steps at song changes over 10 minutes (69.5 → 75.1 MB). No unbounded cache found in `afterglow/`; the 30-minute soak meant to settle it was stopped unfinished.

## Not done (later)

- **Aura, lines with no spaces** (from the review): `.w` now has `white-space: nowrap` (it keeps a word's hidden shadow and glow copies on the same line as its letters). A lyric line with no spaces (Chinese, Japanese, Thai, or one very long made-up token) is one `.w`, so it no longer wraps and can run past the screen edges. A small fix: give such words (no-space scripts, or very long words) the old single `text-shadow` look and normal wrapping, and keep the copies for the rest. The owner rated it unimportant; not done.
- **Electron's GPU-process memory** (560-1100 MB): see whether the glow overlay's full-screen surface can be smaller or released while a full-screen view covers it.
- **Start-up:** the feed connects 2.4 s after launch; profile the backend's imports (py-spy showed import work at start) and Electron's window creation.
- **Backend memory steps at song changes:** run `npm run backend -- --client-seconds 3600` to see whether they level off.
- **Cascade:** the remaining cost is spread (tilted 3D block, `#bg-glow` at 1.6 screens, the per-word layers that animate). A bigger cut needs a design change.
- **Bubbles:** one 67 ms gap in 20 s remains at 2x (also in the baseline); no main-thread task over 33 ms shows in a trace, so it is a compositor/GPU present miss.
- **A full after-pass of every view** in all four backgrounds: the owner will measure after the release. The numbers above are per fix.

## What costs most, per view (for a future Power saver)

From the traces, the background passes in [baseline.md](baseline.md) and each view's code; only Aura's, Lens's and Cascade's effects were measured one by one:

| View | Main costs | What a Power saver could turn off |
|---|---|---|
| aura | the colour-field canvas and grain at 60 fps; the glass song card (backdrop blur); the word glow (now cheap) | grain, the drifting field (hold it still), the card's blur |
| lens | glowing words on a 3D wheel; scaling them each frame (now on layers) | the glow (`lens_text=plain`) |
| cascade | about 90 layers per line block, 3D tilt, `#bg-glow` (1.6 screens), blurred rows and words as they enter and leave | the entry/exit blur, `#bg-glow`, the idle tilt |
| ribbon, constellation | canvas drawing every frame; ambient motion keeps them at 10-12 % even paused | ambient motion while paused |
| kinetic, bubbles, glass, neon, album, floating | mostly the fixed 60 fps cost (about 6 points for presenting frames) | 30 fps |
| every view | the blurred-art or album-art background adds 3-5 points; live album art about as much again; at 2x every effect costs about four times the pixels | still cover instead of live art, 1x resolution, 30 fps |

## Mac (M2 Air, dpr 2) after render-pass

The owner's MacBook Air (M2, 8 cores, 16 GB, 2880x1864 built-in screen, on AC power), after `perf/render-pass` reached `develop`. Every view, full screen, one at a time, in a fresh headed Chromium, at `--dpr 2` — four times the pixels of a 1x run, which is what a Retina screen really draws.

```
npm run views -- --dpr 2 --quality full        # x3
npm run views -- --dpr 2 --quality balanced    # x2
npm run multi -- --dpr 2 --throttle 1          # once, three views + glow
```

`--quality` is new (this branch): it appends `?quality=full` or `?quality=balanced` to every view URL, which wins over the setting ([web/shared/quality.js](../../web/shared/quality.js)), so both levels can be measured back to back on one machine. Without it the Mac would only ever be measured at Balanced, because that is what "auto" resolves to here.

Both levels were run twice; the Full figures disagreed by more than 10 % on several rows, so Full was run a third time and the **median of three** is shown (Balanced: median of two, which agreed within 4 % nearly everywhere). Raw JSON for every run was kept with the session notes, not in the repo.

CPU is percent of **one** core, as everywhere else in this document; "CPU %" is renderer + GPU process + browser. **GPU 3D %** is the whole GPU (`ioreg` "Device Utilization %"), and **rend. MB** is the renderer's resident size, which is what macOS gives without root: compare these with other Mac runs, not with the Windows tables. The idle GPU was 0 % between runs, and a blank page measured 0.6 % CPU / 0.3 % GPU.

| View | CPU % Full | CPU % Balanced | GPU 3D % Full | GPU 3D % Balanced | fps Full | fps Balanced | rend. MB Full | rend. MB Balanced |
|---|---|---|---|---|---|---|---|---|
| (blank page) | 0.6 | 0.6 | 0.3 | 0.2 | 61 | 61 | 255 | 255 |
| album | 22.6 | 16.7 | **70.2** | 39.6 | 60 | 60 | 318 | 316 |
| **aura** | **47.2** | **45.2** | **42.5** | **41.4** | 60 | 60 | 390 | 378 |
| bubbles | 34.4 | 29.7 | 23.2 | 12.9 | 60 | 60 | 405 | 388 |
| **cascade** | **49.0** | 33.9 | **47.2** | 26.9 | 60 | 60 | 380 | 352 |
| constellation | 39.7 | 31.4 | 41.9 | 22.2 | 60 | 60 | 519 | 509 |
| floating | 27.5 | 20.1 | 14.1 | 7.3 | 60 | 60 | 305 | 301 |
| glass | 23.4 | **25.8** | 39.1 | **40.6** | 60 | 60 | 329 | 328 |
| kinetic | 33.5 | 28.2 | 42.1 | 29.1 | 60 | 60 | 347 | 331 |
| lens | 27.4 | 22.5 | 26.4 | 21.7 | 60 | 60 | 357 | 338 |
| neon | 18.4 | 12.5 | 39.5 | 20.6 | 60 | 60 | 310 | 307 |
| ribbon | 45.2 | 26.8 | 30.2 | 15.4 | 60 | 60 | 381 | 363 |

`fps` is the `requestAnimationFrame` rate the page saw; the built-in screen is 60 Hz. Every view held 60 and dropped **no** frame over 20 ms at either level, with one exception: `lens` reached 56 fps with 8.3 % of frames over 20 ms (95th percentile 33 ms) in one of its three Full runs.

What it looks like beside the earlier numbers from this laptop (before this work):

| View | Earlier Mac run | After, Full | After, Balanced |
|---|---|---|---|
| aura | GPU process 35.1 %, whole GPU 45 % | 31.1 % / 42.5 % | 30.5 % / 41.4 % |
| album | whole GPU about 68 % | 11.3 % / 70.2 % | 7.0 % / 39.6 % |
| cascade | unchanged by the earlier fixes (no dpr 2 figure) | 31.0 % / 47.2 % | 19.7 % / 26.9 % |
| bubbles | unchanged by the earlier fixes (no dpr 2 figure) | 17.0 % / 23.2 % | 14.6 % / 12.9 % |

(The pairs are GPU-process CPU / whole-GPU use, the two columns the earlier run quoted.)

So the render-pass work leaves Aura about where it was at Full (45 → 42.5 % of the GPU) and Album about where it was at Full (68 → 70 %), and the roughly 40 % cuts that the fixes bought are bought by **Balanced**, not by Full: Balanced is what halves Album (39.6 %), Cascade (26.9 %), Constellation (22.2 %) and Neon (20.6 %).

### Three things that make these numbers what they are

> **Correction (7 December 2026):** the "painted/s" column counts Chrome's `EndActivateToSubmitCompositorFrame` events, which fire about twice per real frame. "120 compositor frames a second" below is really about 60, one per screen refresh; Chrome's `DrawFrame` count is the real rate. Comparisons between runs still hold (both sides are doubled), and Album's real doubling (two out-of-phase 30 Hz clocks) was fixed separately. Fixes from this round, re-measured with `DrawFrame`: Aura at Balanced 52 -> 21 frames/s, the player bar up at Balanced 52 -> 29.

- **Paint rate, not pixels, decides the whole-GPU column.** At Full, album, cascade, constellation and ribbon submit **120 compositor frames a second** — twice the 60 Hz display — and their GPU use follows that rate. Album is the clearest case: one Full run submitted 30 frames/s and cost 36 % of the GPU, two submitted 120/s and cost 70 % and 76 %, with an identical DOM (323 nodes, 5 canvases) and heap every time. Balanced pins all four to 30/s (album 39.6 %, cascade 26.9 %). That is the 30 fps ambient cap doing its job, and it means these views are paying for painting more often than the screen can show.
- **Balanced does nothing for aura or glass.** Aura: 42.5 % of the GPU at Full, 41.4 % at Balanced, with CPU 47.2 → 45.2. Glass: 39.1 % at Full, 40.6 % at Balanced, CPU 23.4 → 25.8, i.e. slightly *more* at Balanced. Both draw their cost full-size at either level (Aura's colour field and grain are redrawn every frame at 60 fps; Glass's backdrop blur is not a soft effect layer the scale applies to).
- **The hidden rows do not work on macOS.** `kinetic (hidden tab)` and `kinetic (minimized)` were measured in every pass with the page still `visible` and rAF at 53-57, so the CDP calls that hide it (a tab brought to front, `Browser.setWindowBounds` minimized) are no-ops there. Their numbers are left out above on purpose: they say nothing about the views' hidden behaviour, and nothing about `perf: pause lyric view animations while hidden`.

Noise: `sys CPU%` ranged 8-46 % across these runs (an agent session and the WindowServer share the machine, and the whole-GPU figure counts every program), and the Full runs drifted upwards over the session where the Balanced ones did not. Read differences under about 10 % here as no difference.

### Verdict: can Auto be Full on Macs?

**Frame rate: yes, Full is smooth on this Mac for every view.** All eleven held 60 fps with no dropped frames at dpr 2; only Lens slipped once, to 56 fps, in one of three passes.

**Power: no, not as it stands.** Full is expensive to run on a laptop: Album holds **70 % of the whole GPU** and the next six views sit near 40 % for as long as a song plays. The views that are not reasonable on power at Full, worst first:

1. **album — 70.2 % GPU** (76 % in the worst run). Not CPU (22.6 %): it repaints its five canvases at 120 compositor frames/s, twice what the display can show. Balanced halves it to 39.6 % purely by capping that rate at 30, which is the cheapest large win available here.
2. **cascade — 47.2 % GPU, 49.0 % CPU** (the highest CPU of any view). Every word keeps its own blurred layer, plus the 3D tilt and `#bg-glow` at 1.6 screens, all paid at four times the pixels. Balanced halves it (26.9 % / 33.9 %), which fits the blur being the cost. It still drops no frames at Full, so this is heat and battery, not stutter.
3. **aura — 42.5 % GPU, 47.2 % CPU, and Balanced barely helps** (41.4 % / 45.2 %). The colour field and grain canvas redraw every frame whatever the level, so halving the soft layers' resolution saves almost nothing.
4. **kinetic 42.1 %, constellation 41.9 %, neon 39.5 %** — all roughly 40 % at Full, and all roughly halved by Balanced (29.1 / 22.2 / 20.6), i.e. ambient motion drawn at 60 fps instead of 30.
5. **glass — 39.1 % GPU and Balanced gives nothing back** (40.6 %, CPU even a little higher). If Glass is the view a user leaves open, the quality setting is not the lever for it.

Everything else is comfortable at Full: ribbon 30.2 %, lens 26.4 %, bubbles 23.2 %, floating 14.1 %.

Two consequences worth recording before anyone flips the default:

- Moving Auto to Full would roughly double the GPU cost of album, cascade, constellation, neon, kinetic and ribbon on this Mac, and change nothing for aura or glass — the two views where the current Balanced default already costs about 41 % of the GPU.
- Three views open at once, at the **Mac default** (auto → Balanced, `npm run multi -- --dpr 2 --throttle 1`: bubbles, kinetic, album, each 1707x1067 plus a glow page) still holds 60 fps with no frame over 33 ms, and costs 72.4 % of the whole GPU and 82.7 % of a core. Balanced is not a small number on this machine either.

If the goal is that a MacBook on battery stays cool and quiet, Full is not ready on this evidence; the biggest single win would come from album's 120 frames/s at Full, which is a repaint-rate question rather than an effect-resolution one.