# Mac check 3

Measured 7 December 2026 on the M2 MacBook Air, macOS 27.2.1, with the built-in display left at More Space. Source: `origin/develop` at `a63adafb1a8b965d48a539b0ee9be1edf632883a`, started from `electron` with `npm start`; Music was playing. Python 3.12.10 and the existing Electron dependencies were used; the installed Node was 26.3.1 (the README specifies Node 24). Glow was on, Orbit at 6 px. The GPU-process figure is the mean of 30 one-second `top` samples after a 20-second settle, percent of one CPU core. The battery run had a 30-second settle. Whole-GPU `ioreg` Device Utilization is the mean of 30 one-second samples, including zeros; it includes other processes and is unreliable on this Mac.

| Condition | Afterglow GPU process CPU % | Whole GPU % | Result / limitation |
|---|---:|---:|---|
| Aura, Full, AC | 33.7 | 75.9 | Full screen, glow on. |
| Aura fully covered, same Space | — | — | Not measured. Finder was constrained to bounds 0,38–1920,1163 on the 1920×1243 display; the alternate accessibility resize was denied. Full coverage was not established. |
| Aura, Auto, battery | 35.5 | 88.8 | `pmset` reported battery before and after sampling. Auto was selected; its resolved quality was not observed. |
| Kinetic, album colours, Balanced, AC | 27.0 | 80.4 | Full screen, glow on; AC confirmed before and after sampling. |

The single battery run did not show the expected CPU reduction compared with the Full-quality AC run. These are single runs with different songs and system activity, and the app's resolved Auto quality was not verified, so they do not establish why. No conclusion about the cover fix can be drawn without an entirely covering same-Space window.

| Edge glow at 6 px | Visual result |
|---|---|
| Orbit | Owner: clean edges and corners; no flicker. |
| Pulse | Owner: clean edges and corners; no flicker. |
| Drift | Owner: clean edges and corners; no flicker. |
