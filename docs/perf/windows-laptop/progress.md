# Windows laptop measurement run: progress

Branch `perf/windows-laptop`, cut from `origin/develop` at `648ceed`. Raw JSON stays outside the
repo in `%TEMP%\afterglow-perf\` (not committed, not deleted: the lead checks the tables against it).

Machine: AMD Ryzen 9 6900HX (16 threads), AMD Radeon RX 6800S (ANGLE/D3D11), 39.2 GB RAM,
Windows 11 Home build 10.0.26300, on AC power (Balanced plan), sleep and screen-off off.

## Runs

| # | Run | State | JSON |
|---|---|---|---|
| 1 | views, Full | done, run 1 of 2 | `views-full-1.json` |
| 2 | views, Balanced | done, run 1 of 2 | `views-balanced-1.json` |
| 1b | views, Full | running | `views-full-2.json` |
| 2b | views, Balanced | not started | `views-balanced-2.json` |
| 3 | multi, glow on / off | not started | |
| 4 | app | not started | |
| 5 | startup `--real --view aura` | not started | |
| 6 | backend | not started | |
| 7 | soak, 5 looks | not started | |
| 8 | battery | not started | |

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
