# Overnight report, 3 December 2026

Everything from the brief got done except one live check: it needs Apple Music open, and it was closed all night. I also did both things you asked for in chat before bed: Mac preparation, and better glow borders with a Pulse style that actually reacts to the music. Nothing was pushed, and every task's changes were checked by me before merging. All tests pass (numbers at the end).

## 1. Merged (main, in order)

| Commit | What |
|---|---|
| f723535 | Settings window regrouped (Screens, Lyrics, Look, Glow, General), scrolls when small |
| ae4e5fd | Visual-test baselines refreshed (adds the cascade view) |
| 395ac54 | New settings: text size, accent colour, place-card switch, glow presets (backend, mock, settings window) |
| cfd2cdf | Seek investigation: `tools/probe_controls` (read-only probe, guarded seek test) |
| 664cf84 | `tests/perf`: measuring tool (views, long run, desktop app, backend) |
| efd1426 | `tests/latency`: lyric display delay test (steady playback, plus seek / pause / track change) |
| 4bdca60 | Shared 60 fps cap for animations (`web/shared/framecap.js`, `?fps=0` turns it off) |
| 5827220 | `docs/mac-port.md`: what is Windows-only and the Mac plan |
| 363b192 | Home window first, Start/Stop full screen, Esc or a corner button to exit, Apple Music connection guidance, quiet start at sign-in |
| caca014 | 60 fps cap in kinetic, ribbon, constellation; constellation's word label no longer late |
| 7d6e2b5 | 60 fps cap in bubbles, cascade, neon |
| 13ac38a + 13b9207 | Windows installer (`packaging/build.ps1`), with settings kept in your user profile |
| 7a9f41f + ea8ab38 | Backend memory fix (409 MB → about 51 MB) and no audio capture while nothing is playing |
| 3baab42 | Album view: 60 fps cap, and the cover opens and closes as one smooth, reversible motion |
| 0102077 | The lyric views follow text size, accent colour and the place-card switch |
| afeb85e | Mac prep: Windows-only backend code moved behind one boundary (no change on Windows) |
| bbec8a2 | README and electron/README brought up to date |
| 6883d76 | Glow: Pulse breathes and kicks with the music; refined borders; cheaper orbit |
| 699ad22 | Glow follows the fixed accent colour |

Each task has a spec in `docs/agents/<name>.md`; the shared rules for tonight are in `docs/agents/overnight-common.md`.

## 2. Speed and memory, before → after

Measured on this PC with the same tool, mock song playing. CPU is % of one processor core (lower is better); "total" is the page + graphics + browser. The screen refreshes about 181 times a second here (yours 240), and every view was redrawing on every refresh; now they redraw at most 60 times a second, which looks the same.

**Each view on its own (headed browser, 2560x1440):**

| View | Before total | After total | Frames drawn per second |
|---|---|---|---|
| album | 19.4% | 10.9% | 181 → 60 |
| bubbles | 29.2% | 17.2% | 85 → 32 |
| cascade | 40.1% | 19.4% | 328 → 60 |
| constellation | 30.9% | 15.2% | 364 → 60 |
| kinetic | 35.5% | 17.3% | 72 → 26 |
| neon | 13.9% | 8.9% | 51 → 22 |
| ribbon | 40.4% | 17.8% | 363 → 60 |

**The desktop app (3 screens + glow, 60 s):**

| | Before | After |
|---|---|---|
| Graphics process | 59.7% | 34.1% |
| Kinetic / album / bubbles windows | 8.3 / 8.0 / 11.1% | 5.1 / 4.9 / 6.6% |
| Each glow window | 4.6% | 5.0% (a little more work for the nicer corners) |
| Whole app, roughly | about 104% of a core | about 69% of a core |
| Graphics memory | about 0.9-1 GB | about 1 GB (unchanged) |

**Backend** (Apple Music closed, so idle): with one window connected, 0.77% CPU and 409 MB → 0.08% and 51 MB. The memory was a maths library reserving 32 MB per processor thread; it now uses one thread, and the audio results are the same. Audio capture now stops while nothing is loaded in the player.

**Lyric timing** (how long after a word starts each view shows it; pass = middle value within ±50 ms and 95% of words under 120 ms):

| View | Before (median / 95%) | After |
|---|---|---|
| kinetic | 18 / 59 ms | 27 / 61 ms |
| bubbles | −6 / 71 | 2 / 80 |
| constellation | **240 / 245 (failed)** | 13 / 54 |
| ribbon | −36 / 73 | −35 / 80 |
| neon | −37 / 4 | −29 / 8 |
| cascade | −2 / 39 | 6 / 40 |

All pass now. Constellation was showing each word's label a quarter of a second late; that was fixed. The 60 fps cap adds at most about 10 ms. After a seek, a pause/resume and a song change, every view shows the right word within 90 ms (target 250 ms). The views already show words a little early on purpose (the 40–70 ms lead), which is why some numbers are negative.

Hidden or minimised windows already drop to about 1 frame a second (about 3% CPU), so there was nothing to fix there.

## 3. New settings and where to find them

Open Settings with the **Settings** button in the new home window or **Ctrl+Alt+S**. With the defaults the app looks exactly as before.

- **Lyrics → Text size:** 75% to 150% for every lyric view.
- **Look → Accent colour:** "Follow the album" (as before) or "Fixed colour", with a picker and swatches. The lyric views and the glow follow it; the album view keeps the album's colours.
- **Look → Show the place card:** the Bubbles city card on or off.
- **Glow → Preset:** Calm / Normal / Lively, which set thickness, brightness and beat sensitivity together. Normal is today's values.
- **General → Start in full screen when Afterglow opens**, and **Closing the Afterglow window quits** (off = it hides to the tray).

I picked those four customization options and left out per-monitor Bubbles options and bubble colours, to build fewer properly.

## 4. The installer

- **Build it:** `.\packaging\build.ps1`. Run it directly in a PowerShell window; it takes about a minute after the first time.
- **The setup file is here now:** `packaging\out\Afterglow-Setup-0.1.0.exe` (133 MB), built from the final code.
- **What I verified:**
  - It installs for your account only, with no admin rights and no Python needed.
  - It adds a Start menu entry and an uninstaller.
  - It keeps settings in `%APPDATA%\Afterglow\config.json`.
  - I installed it silently into a temp folder, ran its bundled backend and the installed app against the mock, and uninstalled it. All 29 checks passed, twice.
- **One gotcha:** in Windows PowerShell 5.1, redirecting the build's output into a file breaks it. It works fine run directly; the workaround is in `packaging/README.md`.

## 5. Not done, failed or skipped

- **Does Apple Music accept seeking? Still unknown.** Apple Music was closed all night, so the probe found no player and the live test was skipped. Nothing was controlled. The progress bar stays as it was until we know. Your steps are in section 6.
- **Visual baselines:** regenerating them after all the view changes produced no differences (every change stayed within tolerance). The suite then passed twice.
- **Desktop app "before" numbers** come from the measuring task's first run on unchanged code. Main had moved on by the time I could repeat them myself, so the noise there is a bit higher.
- **Long memory run:** the 5-minute-per-view memory check was only run as a 1-minute trial. It showed no leak, but that is too short to be sure.
- **Not tested:**
  - Windows on a monitor that is switched off.
  - The album open/close inside the desktop app (it was checked in the browser).
  - Anything at your 240 Hz refresh rate; this PC's browser runs at about 181 Hz.
- **Album open/close, two small weak spots:** on the portrait screen in "Fit" with a tall motion video, the closing video shows slightly taller than the cover for the first part of the close. With reduced motion on, the controls swap halfway through the short fade.
- **Glow:** very pale album colours still give a pastel border line in orbit. Pulse's loudness range was tuned for typical music levels; worth a look on real songs.
- **Mac:** prep only, as agreed. No Mac code was written because none of it can be run here.

## 6. Needs Owen

1. **Seek test (2 minutes).** Open Apple Music, play a song, then **pause** it. In the repo run:
   ```powershell
   .venv\Scripts\python -m tools.probe_controls --try-seek --seconds 60
   ```
   If the `seek_away` line says `returned: true` and `moved: true`, Apple Music accepts seeking, and turning on the progress bar for it is a small follow-up. If not, the options and risks are in the seek-probe report (summary: driving Apple Music's own slider is fragile and can break with any update; my advice is to accept it).
2. **Try it on your setup** (`cd electron; npm start`):
   - `npm start` still goes straight to full screen, as before, until you change "Start in full screen" once.
   - Then check: the home window, Esc and the top-left "Exit full screen" button, Ctrl+Alt+F, the new settings, and the album cover opening and closing at 240 Hz.
   - Switch the glow to **Pulse** and play something with a beat; it should now visibly swell and kick.
3. **Try the installer:** run `packaging\out\Afterglow-Setup-0.1.0.exe`. Windows will say "Windows protected your PC"; click More info → Run anyway. Run either the installed app or `npm start`, not both, since both use port 8765. "Launch at Windows startup" with the installed app across a sign-out was not tested.
4. **Your uncommitted `electron/package-lock.json`:** it differed from the committed file only in line endings. The installer task commits a new lockfile, so I set your copy aside with `git stash`; it is the stash named "Owen's uncommitted electron/package-lock.json ...". Nothing is lost. You can drop it with `git stash drop` once you've looked.
5. **Mac decisions, when you get to it** (details in `docs/mac-port.md`):
   - How to read Apple Music on the Mac: AppleScript (recommended) or the private MediaRemote framework.
   - Whether the first Mac version can go without the beat-reactive glow.
6. **Housekeeping, your call:**
   - Tonight's task worktrees are under `.claude\worktrees\`. Everything in them is merged, so they can be cleaned up.
   - Three Python processes from before tonight are still running: mock feeds on ports 8861 and 8863, and an `attached-cover-link.py` on 8862. I left them alone.

## 7. Final test results (main, 699ad22 plus this report)

- Python: **435 passed**
- JavaScript (`node --test tests/test_*.mjs`): **260 passed**
- Electron (`npm test`): **197 passed**, 0 skipped
- Visual suite: **197 passed, twice**, against the baselines (screenshots, motion frames, reconnect, console errors, frame rate)
- Lyric delay: **all six views pass**. Seek / pause / track change: **all pass**.
- Installer: built from the final code; the install test passed all checks.

Nothing of tonight's is left running.
