# Windows laptop measurement run: progress

Branch `perf/windows-laptop`, cut from `origin/develop` at `648ceed`. Raw JSON stays outside the
repo in `%TEMP%\afterglow-perf\` (not committed, not deleted: the lead checks the tables against it).

Machine: AMD Ryzen 9 6900HX (16 threads), AMD Radeon RX 6800S (ANGLE/D3D11), 39.2 GB RAM,
Windows 11 Home build 10.0.26300, on AC power (Balanced plan), sleep and screen-off off.

## Runs

| # | Run | State | JSON |
|---|---|---|---|
| 1 | views, Full | done, both runs | `views-full-1.json`, `views-full-2.json` |
| 2 | views, Balanced | done, both runs | `views-balanced-1.json`, `views-balanced-2.json` |
| 3 | multi, glow on / off | done, both runs each | `multi-glow-1/2.json`, `multi-noglow-1/2.json` |
| 4 | app | done, both runs (home window only) | `app-1.json`, `app-2.json` |
| 5 | startup `--real --view aura` | done, both sessions | `startup-1.json`, `startup-2.json` |
| 6 | backend | done, both runs | `backend-1.json`, `backend-2.json` |
| 7 | soak, 5 looks | running (pass 1 of 2) | `soak-1.json` |
| 8 | battery | not started | |

Runs finish in series, never two at once. Each measurement is ~30 s per row on this machine, so a
`views` pass takes about 10 minutes.

## Key numbers so far (total CPU %, one core = 100)

Full run 1: map 85.0, notifications 41.9, bubbles 34.0, cascade 29.8, ribbon 29.2, aura 28.9,
constellation 27.6, kinetic 27.4, liquid 19.6, lens 18.8, glass 15.6, floating 15.4, eclipse 13.6,
neon 12.3, album 8.8, blank page 0.8.

Balanced run 1: map 46.7, aura 47.4, notifications 21.4, cascade 18.8, kinetic 18.0, bubbles 17.1,
ribbon 16.8, constellation 15.9, lens 13.7, liquid 12.7, glass 11.3, floating 10.8, neon 9.5,
eclipse 9.0, album 8.7, blank page 0.5.

First finding to confirm with the repeat runs: Balanced roughly halves every look, but Aura goes
the other way (28.9 % at Full, 47.4 % at Balanced; its GPU-process CPU rises from 18.4 % to 37.6 %
and GPU 3D from 17.7 % to 31.8 %).

## Notes

- `npm run views` needed no `--real` or `--channel`: the Playwright Chromium ran normally and the
  mock's own page sizes are set by the tool, so the laptop's screen layout does not matter here.
- The second run of each pair, and every later run, is timed against these numbers; differences
  over 15 % are flagged in the report.
- One `views --quality balanced` pass died after the `glass` row with `TypeError: fetch failed`
  (the run's own mock connection), before its JSON was written. The rerun completed; the failed
  attempt left no numbers and is not in the tables.
- `app` and `startup` need `ELECTRON_RUN_AS_NODE` unset for the child, or `electron.exe` behaves
  like plain Node and rejects `--remote-debugging-port`. This shell has it set to 1, so every
  Electron run here is started with `env -u ELECTRON_RUN_AS_NODE ...`. Nothing in the repo changed.
- `npm run app` against the mock opened its home window only (781x641, centred on 1707x1067), no
  view or glow windows: the mock's three made-up monitors do not match this laptop's single screen,
  and `app` has no `--real`. Its settings window did not open either (`openSettings()` had no
  effect on the home window). The full-screen app is measured through `startup --real`.

## Multi (glow on / off), total CPU % of one core

Glow on 266.8 / 268.9; glow off 168.6 / 169.5. GPU process 95.8 / 95.9 vs 62.9 / 64.2. Renderer
private memory 1480 / 1483 MB vs 789 / 778 MB.

## Runs 4-6, in a line each

- app (home window only): Browser 1.43/1.45 %, GPU 0.50/0.51 %, Network 0.02 %, Tab 0.30 %;
  265-275 MB private across the four processes. No view windows (mock monitors do not match).
- startup --real --view aura: warm view paint 1.84-1.85 s, cold 2.89 s; settings paint 154-167 ms
  warm; Electron 289-292 MB (main 78, GPU 126, utility 14, renderer 73), backend 54 MB,
  578-662 MB with the settings window open.
- backend: 0.36/0.46 % (mock), 0.31/0.44 % (real, no client), 0.23/0.00 % (real, one client);
  private 45.6 / 46.3 / 52.1 MB. Apple Music was not open, so it was an idle backend.

## Runs 7-8

- soak: both passes done (`soak-1.json`, `soak-2.json`). Heap slopes 0.02-0.10 MB/min (no JS
  leak), DOM identical between passes (bubbles 298→438, cascade 338→432, ribbon 309→296),
  renderer private memory up 0.13-2.65 MB/min in both passes (worth a longer soak).
- battery (step 8): **skipped by the owner** rather than unplug the laptop. Nothing measured,
  nothing estimated; the report says so.
- extra, not one of the numbered runs: Aura alone, mock paused, at Full and Balanced
  (`aura-paused-full.json`, `aura-paused-balanced.json`). 11.6 % vs 11.4 % total, so Aura's
  Balanced regression comes from the playing lyrics, not the colour fields.

## Check

`docs/perf/windows-laptop/verify.py` re-reads every table in the report from the JSON:
432 numbers, 0 mismatches. Run it with the JSON folder present (`AFTERGLOW_PERF_JSON` overrides the
default `%TEMP%\afterglow-perf`).
