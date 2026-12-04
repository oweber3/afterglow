# Performance baseline (develop at 9ec5be4, 4 December 2026)

What Afterglow cost before the optimisation run on `perf/optimization-run`. Everything was measured on one laptop with the tools in `tests/perf` (raw JSON for every table is kept with the run notes, not in the repo). [results.md](results.md) has the numbers after each fix.

**Machine:** a laptop with a Ryzen 9 6900HX (8 cores), Radeon 680M + RX 6800S, 2560x1600 screen at 150 % (the page sees 1707x1067), Windows 11, on AC power. Views run in Edge (Chromium), which is what Electron uses, full screen at 60 Hz. Apple Music was playing real music for the backend and app measurements.

All CPU figures are percent of **one** core (100 = one core fully busy). "Total CPU" is the view's renderer + the GPU process + the browser process. **GPU 3D** is Windows' "GPU Engine 3D" utilisation for the whole machine (about 1.7 % with nothing on screen); it is noisy from run to run by 2-4 points.

## Views (1x, full screen)

`npm run views -- --channel msedge --seconds 15 --frame-seconds 6`, once per row group: `--bg art` (the blurred art background), `--bg cover --motion` (the album-art background with live album art), and each again with `--paused`. Mock track 1 at 31 s, so every view sees the same lines.

| View | Playing, blurred art: CPU % | GPU 3D % | Playing, album art + live art: CPU % | GPU 3D % | Paused, blurred: CPU % | Paused, album art: CPU % | Renderer MB |
|---|---|---|---|---|---|---|---|
| (blank page) | 0.7 | 1.7 | 0.8 | 1.7 | 0.7 | 0.7 | 36 |
| album | 13.6 | 7.3 | 18.7 | 13.6 | 3.2 | 9.0 | 75 |
| **aura** | **96.7** | **32.4** | **93.4** | **30.1** | 13.2 | 13.2 | 121 |
| bubbles | 29.1 | 9.2 | 28.5 | 10.3 | 6.7 | 6.7 | 135 |
| **cascade** | **34.3** | 13.3 | **38.3** | 17.3 | 15.9 | 16.5 | 128 |
| constellation | 24.0 | 10.1 | 28.1 | 14.7 | 10.4 | 11.1 | 111 |
| floating | 15.2 | 3.7 | 14.9 | 3.7 | 1.1 | 1.1 | 59 |
| glass | 18.1 | 11.6 | 21.0 | 16.2 | 3.1 | 3.2 | 66 |
| kinetic | 27.7 | 14.1 | 31.2 | 17.9 | 3.3 | 3.4 | 88 |
| **lens** | **54.2** | **20.7** | **58.3** | **24.8** | 3.2 | 3.3 | 114 |
| neon | 13.1 | 8.8 | 17.1 | 13.6 | 3.5 | 3.5 | 63 |
| ribbon | 29.7 | 10.5 | 33.6 | 15.3 | 11.9 | 11.8 | 122 |
| kinetic, hidden tab | 2.8 | 1.8 | 5.8 | 1.9 | | | 74 |
| kinetic, minimised | 4.3 | 2.1 | 8.0 | 2.0 | | | 51 |

Every view kept 60 frames a second. Paused views fall to about 3 % except the ones with ambient motion by design (aura, cascade, ribbon, constellation: 10-16 %; they draw at the 30 fps quiet cap). The album-art background with live art adds about 3-5 points. Hidden or minimised, a view costs almost nothing.

### At 2x (a Retina-class screen)

`npm run multi -- --channel msedge --views V --dpr 2 --size 1280x800 --seconds 20 --throttle 1`, one view per run, with its glow page:

| View | Renderers % | GPU process % | Total % | GPU 3D % | Frames over 33 ms in 20 s |
|---|---|---|---|---|---|
| aura | 41.6 | 47.1 | 89.4 | 25.2 | 0 |
| cascade | 14.0 | 18.8 | 33.5 | 15.7 | 0 |
| bubbles | 10.5 | 12.1 | 23.3 | 5.1 | 6 (longest 67 ms; 116 ms with the CPU throttled 4x) |

## Desktop app

`npm run startup -- --real --runs 3` (the real backend with a temp config and caches, so nothing of the owner's is used; the mock's three made-up monitors don't match this laptop's screen, so the mock opens no view window here). Times in ms from spawning Electron; settings times from asking for the window.

| | Mean of 3 |
|---|---|
| Feed connected | 2443 |
| View page starts loading | 2470 |
| View's first paint (view ready) | 2923 |
| Settings window: first paint | 176 |
| Settings window: snapshot shown | 242 |
| Settings window: live preview ready | 259 |
| Electron private memory, 5 processes | 1143 MB (975-1240) |
| ... with the settings window open | 1245 MB |
| Python backend private memory | 76 MB |

Electron's memory by process (one run): GPU process 559 MB, main 81 MB, renderers 89 MB, utility 14 MB. The GPU process's share swings between runs (560-1100 MB): it is most likely graphics-driver and surface memory for the full-screen 2560x1600 windows rather than anything the pages hold (not investigated further).

**Settings over Aura** (`--view aura`, the owner's report of a slow settings window on the Mac): first paint 189 ms, preview ready 278 ms, and scrolling the settings page with the wheel ran at 60 fps (95th percentile 17.0 ms, one frame over 33 ms in three runs). This laptop shows no slowness; on the Mac the cost was Aura itself holding the GPU (see the 2x table).

## Backend (Python)

`npm run backend -- --channel msedge --seconds 60 --client-seconds 600`, Apple Music playing real songs:

| State | CPU mean % | CPU median % | CPU max % | Private MB |
|---|---|---|---|---|
| Mock (reference), no client | 0.4 | 0.0 | 3.1 | 45.7 |
| Real backend, no client | 2.1 | 0.0 | 62.9 (start-up) | 64.9 |
| Real backend, one client, 10 minutes | 4.0 | 3.1 | 36.8 | 69.5 at start, 75.1 at end |

Memory rose in steps at song changes (69.5, 72.6, 74.5, 75.1 MB); a 30-minute soak in results.md checks whether it levels off.

## Where the time goes (profiles)

Chromium traces (per-thread self time, composited layers and their reasons) and py-spy, ranked by cost:

1. **Aura's glow (about 60 points of total CPU at 1x).** The sung word's glow faded in and out as a `text-shadow` transition. Chromium cannot animate a text-shadow on the compositor, so it re-rasterised the large blurred glow every frame: at 2x the raster worker ran at 26-28 % and the GPU main thread at about 31 %. With the transition removed in a test, the GPU main thread fell to about 10 %. The glass card is not the cost.
2. **Lens's glowing words (about 30 points).** Lens sets each word's scale every frame while the wheel turns, and the word plus its three-layer glow were painted again each time (raster worker 16.7 % at 2x). Removing the glow in a test, or giving the word its own layer, both took GPU 3D from 19 % to 7-10 %.
3. **Cascade's layers.** 139 layers (99 drawing), most kept by `will-change` on parts that are invisible most of the time (each word's glow and ripple, the underline's head and shimmer). Each layer costs on every frame (PaintArtifactCompositor, commit, property pushes) whether it draws or not. The rest is spread out: the tilted 3D line block, `#bg-glow` (about 1.6 screens, about 2 points of GPU), the per-word layers that do animate.
4. **Bubbles' stalls.** Not rendering: when a bubble with a place card appeared, `mapSpec` in `placecard.js` built the little map by testing about 24,000 grid cells and, for each, rebuilt the map's edges (`Math.min(...xs)`) and a new point. One frame took 25-35 ms, about half of it garbage collection.
5. **Backend: TLS set-up per lyrics lookup.** Each new `httpx.AsyncClient` loads the certificate store again (245 ms of CPU); `fetch_lyrics` makes one for every new song. About a tenth of the backend's busy samples over a minute with one song change. The rest of the steady cost is the audio capture and analysis (already tuned: it reads only pending packets).
6. **Fixed per-frame cost.** Any view that animates at 60 fps pays about 6 points for presenting frames (swap and present in the GPU process); neon (13 %) is close to that floor.
