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