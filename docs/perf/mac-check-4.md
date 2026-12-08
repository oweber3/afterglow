# Mac performance check 4 — partial report

Measured on 8 December 2026 from `origin/develop` at `b50bcae46382d9e60cf724e8a89d5ed836670c85`, on the owner's M2 MacBook Air, macOS 27.2.1 (26B131), Python 3.12.10 and Node 24.23.0 via nvm. AC power; Music playing. The display was not changed: the previously confirmed More Space setting reports 1920 × 1243 logical points, 3840 × 2486 backing pixels at 2×, and a nominal 60.0024 Hz. System Profiler identifies a 2880 × 1864 Retina panel. A real backend runs on port 8904 and DevTools on 9300. Audio capture was run in-process to confine its Electron profile to the audit directory; capture reported running. This differs from the usual development helper's separate process and must be considered in resource comparisons. Settings and caches are isolated; no application source was modified.

CPU is percent of one core, from 30 `ps` samples approximately one second apart after a 20-second settle. Renderer CPU sums all renderer processes, including the glow and in-process audio page. Page main-thread busy time uses CDP TaskDuration over the 60-second frame pass and includes the recorder's overhead. CPU/GPU mW is system-wide power, not app-only. Music was checked at each run's beginning and end. Frame intervals are requestAnimationFrame callback intervals, not an independent measurement of pixels presented: Balanced deliberately draws at 30 fps, and the callback logger itself still runs at the display refresh rate. Dropped intervals are those above 25 ms (1.5 × the 60 Hz refresh interval); 1% low is the inverse 99th-percentile interval. Long tasks exceed 50 ms. Raw files are under `mac-check-4/`; temporary profiles, caches, downloaded Node, song data and artwork must not be committed.

## Idle baseline

Two matched CPU/power runs with Music playing and Afterglow closed followed 20-second settles. WindowServer CPU was 33.1 / 33.5%; Music CPU 7.4 / 7.3%. Using samples whose timestamps fall within the first 30 seconds of each CPU run, CPU power was 573.5 / 415.1 mW and GPU power 289.4 / 297.1 mW (29 / 30 power samples, respectively; sampler boundaries can be slightly over a second). CPU power differs by more than 15%, so it is noisy and the first run does not contain all 30 matched power samples. Whole-GPU Device Utilization from ioreg is deliberately excluded.

## Preliminary resources

| Look | Quality | Glow | Run | Main CPU % | GPU-process CPU % | Renderer CPU % | Page main busy % |
|---|---|---|---:|---:|---:|---:|---:|
| Notifications | Full | On | 1 / 2 | 2.7 / 2.5 | 20.6 / 24.0 | 39.0 / 34.2 | 18.7 / 18.1 |
| Notifications | Balanced | On | 1 / 2 | 2.9 / 3.0 | 18.1 / 17.8 | 26.2 / 24.9 | 11.8 / 12.5 |
| Kinetic | Full | On | 1 / 2 | 3.0 / 3.1 | 28.3 / 25.9 | 15.4 / 15.7 | 3.7 / 3.5 |
| Aura | Full | On | 1 / 2 | 4.1 / 3.5 | 29.5 / 32.4 | 20.7 / 20.0 | 4.9 / 5.4 |
| Aura | Balanced | On | 1 / 2 | 3.6 / 2.2 | 30.0 / 39.4 | 18.6 / 9.5 | 3.5 / 2.3 |
| Glass | Full | On | 1 / 2 | 4.4 / 4.2 | 23.0 / 23.3 | 19.7 / 19.5 | 3.7 / 4.0 |
| Glass | Balanced | On | 1 / 2 | 3.7 / 3.7 | 20.2 / 19.6 | 17.8 / 16.9 | 3.5 / 3.4 |

Full GPU-process CPU differs by about 16.5% relative to the lower run; flag this comparison. The full matrix was not completed; no ranking of all looks is justified. Music tracks changed during the session, which also limits direct comparisons.

## Preliminary smoothness

| Look | Quality | Run | Callback fps | 1% low fps | Intervals >25 ms | Longest ms | Long tasks |
|---|---|---:|---:|---:|---:|---:|---:|
| Notifications | Full | 1 / 2 | 60.0 / 59.7 | 53.8 / 56.5 | 0 / 0.22% | 18.7 / 84.3 | 0 / 0 |
| Notifications | Balanced | 1 / 2 | 60.0 / 60.0 | 56.5 / 56.5 | 0 / 0% | 17.8 / 17.7 | 0 / 0 |
| Kinetic | Full | 1 / 2 | 60.0 / 60.0 | 56.5 / 53.8 | 0 / 0% | 18.7 / 18.7 | 0 / 0 |
| Aura | Full | 1 / 2 | 60.0 / 60.0 | 56.5 / 56.8 | 0 / 0.03% | 17.8 / 34.2 | 0 / 0 |
| Aura | Balanced | 1 / 2 | 46.0 / 26.6 | 12.0 / 10.0 | 13.58 / 54.57% | 101.0 / 116.7 | 0 / 0 |
| Glass | Full | 1 / 2 | 60.0 / 60.0 | 56.5 / 56.8 | 0 / 0% | 17.7 / 17.8 | 0 / 0 |
| Glass | Balanced | 1 / 2 | 60.0 / 60.0 | 56.5 / 53.8 | 0 / 0% | 17.8 / 18.7 | 0 / 0 |

An earlier Full pass recorded a 183.4 ms interval, while its repeat's longest was 18.8 ms; neither showed a long task. These are intermittent gaps, not enough evidence to name a cause. Aura Balanced had irregular callback intervals in both runs, ranging up to 101 / 116.7 ms, and the runs differ by much more than 15%. This logger records display callbacks, not the intentional 30 fps drawing rate; there were no >50 ms page main-thread tasks. GPU-process CPU was higher than in Full, while system GPU power was 1,990 / 1,971 mW versus 1,700 / 2,047 mW in Full, with substantial variation. This does not establish a reduction in GPU power or the cause of the gaps.

The full-look ranking, 10-minute RSS, complete interaction-hitch measurements, battery transition, two 30-minute soak runs, and Home comparison were not completed.

## Tracing the apparent 120 frames/s

The previous report already cautions that `EndActivateToSubmitCompositorFrame` can double count ([results.md](results.md)). In two fresh ten-second Notifications Full traces, one renderer recorded 600 `DrawFrame` events in both traces, but 600 then 1,200 submission-begin events; another recorded 555 / 556 `DrawFrame` events and 555 / 557 submission-begin events. Thus the 120/s event count is not by itself proof that 120 frames were presented. The renderer-to-window mapping has not yet been confirmed. The historical counting code is `tests/perf/lib/common.mjs:111-117`; Notifications already steps its backdrop in the view loop (`web/views/notifications/notifications.js:273-280`) rather than starting a separate backdrop loop (`web/shared/backdrop.js:346-347`). Further tracing is needed before attributing its higher main-thread CPU.

## Settings over Aura

With Aura Full and glow on, two runs each waited 20 seconds after opening Settings, then recorded 60 seconds of Settings frame callbacks while sending 100 synthetic scroll-wheel events. Median input-event dispatch delay was 30.5 / 30.8 ms, 95th percentile 31.9 / 32.0 ms; median time from the event timestamp to the next animation callback was 30.6 / 30.9 ms, 95th percentile 32.0 / 32.2 ms. Settings callback rates were 60.0 / 59.9 fps, over-25-ms intervals 0.06 / 0.17%, longest 34 / 50 ms, and no >50 ms long tasks. These are injected scroll-event timings in Chromium, not physical mouse-to-photon latency; other controls and appearance at startup were not measured. The first, superseded run contained an erroneous input-to-frame calculation and is retained separately with `pre-timing-fix` in its name.

## System power, matched to each run

These are system-wide CPU / GPU power in milliwatts, not power attributable to Afterglow. Each entry uses the first 30 one-second `powermetrics` samples timestamped at or after the start of that run's 60-second frame pass; background applications, Music, WindowServer and the sampler are included. Both 30-sample values are shown.

| Look | Quality | CPU mW (1 / 2) | GPU mW (1 / 2) |
|---|---|---:|---:|
| Notifications | Full | 1,562 / 1,239 | 3,130 / 4,746 |
| Notifications | Balanced | 859 / 980 | 1,634 / 1,566 |
| Aura | Full | 793 / 891 | 1,700 / 2,047 |
| Aura | Balanced | 1,287 / 1,598 | 1,990 / 1,971 |
| Glass | Full | 823 / 901 | 1,876 / 2,062 |
| Glass | Balanced | 818 / 831 | 1,977 / 1,877 |
| Kinetic | Full | 1,201 / 1,028 | 2,252 / 1,942 |

Run-to-run differences exceed 15%, relative to the lower reading, for Notifications Full CPU and GPU, Aura Full GPU, Aura Balanced CPU, and Kinetic Full CPU and GPU. In Notifications Full, GPU power differs by 52%; source of this variation is unconfirmed. Balanced Notifications was substantially lower in these runs, but the power figures are not isolated app measurements and tracks changed during the session. The system power baseline was also variable.

## Same-Space cover

Two Kinetic Full runs used a separate, opaque, always-on-top, simple-full-screen Electron window. Both the cover's display and its reported window bounds were `(0, 0, 1920, 1243)` in the same Space. Music was playing at the start and end of both runs. The lyric page reported `visible` throughout, and the recorder received 3,687 / 3,651 callbacks during approximately 60 seconds under the cover. Afterglow GPU-process CPU averaged 26.9 / 23.7%, versus 28.3 / 25.9% in the uncovered Kinetic runs; renderers averaged 14.8 / 16.2% versus 15.4 / 15.7%. This indicates that the page did not pause in this test. The independent on-screen visual inspection was interrupted, so the actual front-to-back stacking was not confirmed; the result is not conclusive proof of complete visual occlusion. A first attempt had a constrained `(0, 38, 1920, 1125)` cover and was discarded. The intended pause path is `electron/lib/windows.js:116` and `web/shared/visibility.js:23`.

## Findings and suggested follow-up

The order below is limited to the four looks actually sampled; it is not a ranking of all available looks.

1. **Notifications is the largest measured page-main-thread cost.** Full used 18.1–18.7% versus Kinetic's 3.5–3.7% and Aura's 4.9–5.4%. Notifications rebuilds the feed and, when its frame key changes, clears and paints its canvas (`web/views/notifications/notifications.js:303`, `web/views/notifications/notifications.js:321`, `web/views/notifications/notifications.js:325`); filtered card drawing is in `web/views/notifications/paint.js:403`. These are plausible costs, not a confirmed CPU profile. Suggested: profile those operations and cache or skip unchanged drawing where timing permits — **keeps the look** if the resulting output is equivalent.
2. **Aura Balanced showed the worst observed uneven pacing.** The page logged intervals up to 101 / 116.7 ms and 13.58 / 54.57% over 25 ms, with no recorded >50 ms main-thread task. `web/views/aura/aura.js:269` already gates the field at 30 fps in Full and Balanced; Balanced reduces field resolution (`web/views/aura/aura.js:60`) and steps record rotation (`web/views/aura/aura.js:283`). These facts do not identify the bottleneck. Suggested: trace compositor, GPU and system load during repeated matched-song runs, then reduce redundant raster or compositing work while preserving timing — **keeps the look** if equivalent; reducing blur, resolution or motion further would **change the look**.
3. **The apparent 120 compositor frames/s is at least partly a counting problem.** One renderer had 1,200 submission-begin trace events versus 600 DrawFrame events in 10 seconds; see the trace section. Suggested: use per-renderer DrawFrame or presented-frame metrics and map processes to windows before diagnosing a second rendering loop — **keeps the look**.
4. **The floating window's power-rule lead has a clear source-level explanation, but was not tested live.** Its distinct preload is selected at `electron/floating/index.js:172` and exposes only `afterglowFloating` (`electron/floating/preload.js:11`); the quality code reads `window.afterglow.power` (`web/shared/quality.js:73`) and otherwise falls back to platform and pixel density (`web/shared/quality.js:57`). Suggested: provide the same power bridge to the floating page and verify AC/battery changes — **keeps the look**, while changing Auto's selected quality as intended.
5. **The progress line does not unconditionally write every frame.** Source inspection shows the loop runs while the bar is visible and playing or dragging (`web/shared/controlbar.js:1317`); normal updates use the quality gate and skip movement under half a device pixel (`web/shared/controlbar.js:1297`). Dragging can update every callback. This was not independently measured at runtime. If profiling finds remaining cost, consider stopping unnecessary callbacks when the fill cannot change — **keeps the look** if movement and drag behavior remain equivalent.

Settings over Aura produced median synthetic wheel-dispatch delays of 30.5 / 30.8 ms and frame gaps of at most 34 / 50 ms; these do not establish whether all Settings interactions feel responsive. Suggestions above are hypotheses or design directions; none were implemented.

## Scope completed and not completed

Completed: repository setup on `perf/mac-check-4` from the fetched commit; two idle CPU and system-power captures with Music; two runs each of Notifications, Aura and Glass at Full and Balanced, and Kinetic Full, all with glow on and AC; two 10-second Notifications compositor traces; two Settings scroll-input checks over Aura; two full-bounds same-Space cover attempts; source inspection of the player progress and floating power bridge; and raw CPU, frame, power and selected wakeup/energy-impact captures. No application code was changed. The development app used in-process audio capture, rather than its normal separate helper; the app's caches and settings were isolated under the audit directory. The initial nonisolated helper trial was stopped; no measurement from it was used.

Stopped at the owner's request: Kinetic Balanced; Bubbles, Constellation, Ribbon, Neon, Cascade, Lens, Liquid, Album, Eclipse and Map at both qualities; glow-off comparisons and a full ranking; verified lyric-to-audio synchronization; controlled lyric-line, song-change, look-switch, startup and launch-animation hitch measurements; verified same-Space visual stacking; unplugged Auto resolution and battery smoothness; 10-minute per-process RSS comparison; CPU, frame-time and memory trends over two 30-minute soak runs; and the Home-open comparison. Wakeup and energy-impact columns were captured for the later Glass and Kinetic runs; no 10-minute change was measured. The initial idle CPU run overlapped a compilation and was invalid; two clean CPU baselines and then two additional CPU/power baselines were taken. Power sampling was stopped after the owner asked to finish. No changes or fixes were made to app source.
