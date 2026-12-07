# Final Mac check of GPU fixes

Measured 6 December 2026 on the M2 MacBook Air (16 GB, macOS 27.2.1), from `origin/develop` at `49cbd9073d7115167bad1bb53c9d7b8db96e33c8`, running `npm start` with the real backend and Music playing, on AC power. One built-in display was reported as 3840 × 2486 at 2x; the earlier Mac results in [results.md](results.md) report 2880 × 1864. The owner confirms the display was on More Space for both runs; the earlier resolution difference was not a change in the chosen display setting. Substantial other activity limits direct comparisons.

Each entry is the mean of 30 one-second `ioreg` Device Utilization samples after a 20-second settle. CPU is the mean of 30 one-second `top` samples, percent of one core, for the source Electron GPU process and WindowServer. Both runs are shown separately. Glow was Orbit at border 6; Full quality was used for the on/off comparison, and glow was on for the quality comparison. Zero readings were retained (the Album Full glow-on runs and one Cascade Balanced run included isolated zeros). Whole-GPU utilization includes every app, and WindowServer alone was typically around 47–51% CPU, rising to 61% in one Glass run. These are not clean, isolated GPU measurements.

| View | Quality | Glow | Whole GPU % (runs 1 / 2) | GPU process CPU % (1 / 2) | WindowServer CPU % (1 / 2) |
|---|---|---|---:|---:|---:|
| Aura | Full | On | 80.6 / 81.1 | 26.5 / 26.2 | 49.2 / 49.5 |
| Aura | Full | Off | 80.2 / 79.3 | 19.9 / 19.9 | 47.3 / 47.4 |
| Album | Full | On | 85.1 / 83.3 | 19.1 / 19.5 | 50.4 / 50.8 |
| Album | Full | Off | 86.5 / 86.1 | 4.6 / 4.6 | 48.8 / 49.2 |
| Aura | Balanced | On | 81.1 / 81.3 | 25.7 / 28.6 | 49.9 / 50.1 |
| Album | Balanced | On | 86.2 / 86.0 | 15.3 / 14.3 | 48.8 / 49.3 |
| Cascade | Full | On | 81.5 / 81.6 | 26.1 / 28.0 | 51.3 / 51.4 |
| Cascade | Balanced | On | 76.1 / 80.4 | 20.1 / 21.4 | 48.9 / 48.7 |
| Glass | Full | On | 80.1 / 79.8 | 18.3 / 18.4 | 50.1 / 49.8 |
| Glass | Balanced | On | 75.6 / 81.5 | 17.6 / 16.3 | 48.4 / 61.4 |

The earlier Mac comparison supplied for this check was Aura around 73% whole GPU with glow on versus 57% off, and Album GPU-process CPU around 30% versus 9%. Here Album's process used about 19% versus 5%, but Aura's whole-GPU on/off readings barely differed, at about 81% versus 80%. The heavy WindowServer/background load means these numbers cannot establish a like-for-like improvement in whole-GPU use. Balanced reduced GPU-process CPU for Album and Cascade; Aura and Glass showed little clear change. The Glass Balanced whole-GPU runs differ by nearly six points and its second WindowServer sample was particularly busy.

## Behaviour checks

| Check | Result | Note |
|---|---|---|
| Fully covered full-screen lyrics: GPU near idle | Not checked | Pending a fully covering window and an idle baseline. |
| Auto: battery → Balanced, AC → Full | Not checked | The cable was unplugged and reconnected; the battery hardware reported disconnected and then connected, but `pmset` still reported AC while unplugged. The resolved quality and frame cap were not observable, so the transition is unverified. |
| Orbit, Pulse and Drift, border 6: clean edges and corners, no flicker | Not checked | Requires a visual check of the separate screen-edge overlay. |
| Glow pulses to music | Inconclusive | The local audio feed produced 241 updates in eight seconds, with changing levels and beat events. The owner saw pulsing and thought Pulse might be reacting, but its timing did not clearly follow a specific beat. Capture works; beat-synchronous appearance was not confirmed. |

## Follow-up: idle and hidden Aura (7 December 2026)

On the same M2 MacBook Air, AC power, the built-in display was set to **More Space**, as in the earlier runs. The source build at `49cbd90` ran with Music playing, Full quality, and Orbit glow at 6 px. Other visible apps were quit for the idle run; Finder and the Codex session remained running. Music was reopened for the view runs. Each row is one run after a 20-second settle, with 30 one-second `ioreg` samples and the mean of 30 `top` CPU samples (% of one core). Zero GPU samples were retained.

| Condition | Whole GPU % | Afterglow GPU process CPU % | WindowServer CPU % |
|---|---:|---:|---:|
| Afterglow quit, idle | 11.8 | — | 31.7 |
| Aura, glow on | 79.8 | 32.4 | 69.4 |
| Aura, glow off | 78.6 | 19.9 | 59.0 |
| Album, glow on | 84.2 | 17.0 | 63.5 |
| Album, glow off | 84.6 | 5.0 | 56.7 |
| Aura, glow on; Finder Fill over most of display | 82.6 | 25.7 | 60.1 |
| Aura, glow on; Finder full screen in another Space | 79.0 | 15.8 | 83.8 |

Whole-GPU on/off differences were +1.3 points for Aura and −0.4 points for Album (rounding applied to the unrounded means). The GPU-process CPU was lower with glow off for both. Whole-GPU use remained high while the views ran despite closing the other visible apps, and WindowServer remained busy. These are single runs and the whole-GPU counter includes all processes.

The **same-Space fully covered-window check remains unverified**: Finder's Fill left parts of the screen uncovered. Native full-screen Finder occupied a separate macOS Space; while Aura was hidden there, whole-GPU use did not drop near the 11.8% idle baseline. That observation is not a substitute for placing an opaque window over every part of Aura in the same Space, and the busy WindowServer complicates attribution.
