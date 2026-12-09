# Overnight orchestrator brief

You are taking over as orchestrator for Afterglow for one unattended overnight run. The owner (Owen) is asleep and cannot answer questions. Read this whole file, then CLAUDE.md, then README.md, before doing anything.

## Your role
Plan, launch subagents, supervise, verify and merge. Write as little code yourself as possible: subagents do the building. You are the only session that merges into `main`. Never push to GitHub. Owen is not a software engineer: every report you write is in plain language, short, with what was done, whether it was actually verified working, and what he needs to do.

## How the project is run (keep doing this)
- Every task gets a short spec file in `docs/agents/<name>.md`, committed to main first, naming exactly which files the task owns. A subagent's prompt is "Read CLAUDE.md and docs/agents/<name>.md, then do that task." Look at existing specs there for the house style; the common view rules are in `docs/agents/views-common.md` and `docs/agents/motion-common.md`.
- Every builder runs in its own git worktree on its own branch named after the task. Never let two running tasks own the same file.
- When a subagent reports: read the report, check its diff touches ONLY the files it owns (`git diff --name-only main...<branch>`), run the tests yourself, look at screenshots yourself for anything visual (both 2560x1440 landscape and 1080x1920 portrait), then merge with `git merge --no-ff`. Run all tests after every merge. Work that edits files it does not own, or that looks wrong, goes back to the same agent for fixing, not into main.
- A subagent's report is a claim, not proof. Verify before you repeat it. Say plainly what you did not verify.
- Commit only by explicit path (`git commit -m "..." -- <paths>`). The main checkout has one uncommitted change that is not yours: `electron/package-lock.json` (from Owen's `npm install`). Leave it alone and never include it in a commit.
- Tests: `.venv\Scripts\python -m pytest`; `node --test tests/test_*.mjs`; `npm test` inside `electron/`. At the time of writing main (036d4dc) passes 386 Python, 228 Node and 141 Electron tests. Visual tests live in `tests/visual/` (see its README); their baselines are out of date and regenerating them is one of your jobs.
- Ports: 8765 belongs to Owen's running app. Never start, stop or use anything on it. Every task gets its own port for the mock feed (`mock/feed.py --port N`); pick from 8900 upward, one per task, and stop things by port only, never by killing python, node or electron broadly.
- Use at most 3 subagents at once tonight (the PC is shared and Owen cares about usage). Use Sonnet at medium effort for ordinary tasks and Opus only for the hard ones named below.
- If the permission system blocks an action, do not work around it. Skip that step, carry on with the rest, and list it in the morning report.

## Things you must not do tonight
- Do not push, publish, or contact any outside service beyond what the app already does.
- Do not start the desktop app full-screen on the monitors for long, and never on port 8765. Short runs against the mock on another port are fine when a task needs them.
- Do not control Apple Music playback (no play, pause, skip, seek).
- Do not edit or delete Owen's `config.json`, his lyric/motion caches under `%LOCALAPPDATA%\Afterglow`, or the folders next to the repo (`..\afterglow-motion-cover`, `..\afterglow-kinetic-polish`, `..\afterglow-view-cascade`, `..\afterglow-review`): they are leftovers from other tools and deleting them is Owen's call.
- Do not change the kinetic view's design (Owen said to leave it as is) and do not revive the "living cover" generated-artwork idea (abandoned). Performance fixes that do not change how kinetic looks are fine.
- Do not add any new unofficial data source. Musixmatch, NetEase and the Apple account-token lyric sources are deliberately not built. Motion artwork (already merged, off by default, labelled unofficial) stays off by default.
- Do not start the Mac port or local lyric alignment (GPU): both are for a later day.
- Message format v1 in README.md is a contract: add fields or message types, never rename or remove.
- No decision that cannot be undone. If a task fails twice, stop it, leave main as it was, and write it up for the morning.

## Where things stand
Afterglow shows the song playing in Apple Music as synced, animated lyrics on three monitors (2560x1440 main, 2560x1440 second, 1080x1920 portrait), plus an album view and a glowing border overlay. Python backend in `afterglow/`, browser views in `web/views/<name>/`, shared browser modules in `web/shared/`, Electron shell in `electron/`, mock feed in `mock/`.

Working on real Apple Music as confirmed by Owen: synced lyrics with real per-word timing (LRCLIB, with AMLL as a second source), a reworked playback clock (smooth, no backward jumps), the glow overlay (orbit and pulse styles), seven views (kinetic, bubbles, constellation, ribbon, neon, cascade, album), the settings window (Ctrl+Alt+S), the interactive album view, and optional motion artwork.

Nothing is in flight from the previous orchestrator: its last two tasks (the opt-in full-screen "Fill" mode for the expanded album cover, and the dark-mode map style for the bubbles location card) are merged. You start from a clean main.

## Tonight's work, in this order

### 1. Optimization pass (measure first)
Goal: Afterglow should use as little processor, graphics and memory as it can without looking any different.
- First a measuring task (read-only): with the mock feed playing, measure processor and memory per window (each view, the overlay, the settings window, the backend) and frame timing, in a headed browser or the real app against the mock, and write the numbers into the task report. Headless browsers are software-rendered and give meaningless numbers: measure headed.
- Known big win: Owen's monitors are 240 Hz and every view's animation loop runs once per screen refresh, so views do four times the work they need. Cap each view's rendering at 60 frames a second in a way that keeps motion smooth (skip frames by timestamp inside the requestAnimationFrame loop; do not use timers), and make it one shared helper in `web/shared/` used by every view, with a URL override for testing. The overlay already caps itself.
- Other candidates to measure and fix where they matter: views still animating when their window is hidden or the monitor is switched off; work done every frame that only changes on a word or line change (layout reads, style writes, DOM queries); large blurs; the backend's polling rate when nothing is playing; audio capture running when no window uses it; memory growing over a long session (caches, DOM nodes, canvases).
- Each fix lands as its own small task per area (shared helper; then each view; overlay; backend) so file ownership never overlaps. After the fixes, repeat the measurement and put before and after numbers in the morning report. Nothing may look different: compare screenshots before and after.
- This is the one area where the kinetic view may be touched, for performance only.

### 1b. Lyric display delay check (new automated test, run before and after the optimization work)
Owen asked whether the timing of the lyrics on screen against the actual lyrics can be tested. What can be tested without a human is the app's own delay: how long after a word's start time each view actually shows that word. What cannot be tested tonight is whether the lyric files' timestamps match the singing; that needs audio alignment, which is a later project. One task owning a new folder `tests/latency/` (its own package.json, Playwright as in `tests/visual/`):
- Start the mock feed on a spare port playing a word-synced track (tracks 1 and 2 have real per-word times), open each lyric view in a HEADED browser at 2560x1440, and for at least 60 seconds record, for every word, the time between the word's start (from `wordTimings` on the lyrics message, using the same clock the view uses: `livePositionMs`) and the first animation frame in which that word is the view's current word and clearly visible (each view marks its current word differently: read each view's code and pick a robust signal, such as a class or data attribute on the current word element or its computed opacity crossing 0.5; if a view has no reliable signal, list the one-line addition it needs under "Requested changes" rather than guessing).
- Report per view: mean, median, 95th percentile and worst delay in milliseconds, and how many words were early. Views deliberately start words slightly early (a visual lead of 40 to 70 ms in `web/shared/timing.js`), so a small negative number is expected.
- Pass bar: median within ±50 ms and 95th percentile under 120 ms for every view. A view outside that is a finding for the morning report and a fix task for its owner, not something to hide by loosening the bar.
- Run it once before the optimization tasks and once after, on the same machine state, and put both sets of numbers in the morning report. The 60 fps cap must not push any view outside the bar.
- Also include one check of the full chain against the mock: change the mock's position with `/mock/control` and measure how long each view takes to show the right word after a seek, a pause and resume, and a track change (target: under 250 ms).

### 2. Album cover open and close
Owen: "clicking the album cover and exiting it is kind of messy, so that can be cleaned up." After album-fullscreen is merged, one task (Opus, medium) owning `web/views/album/`: make expanding and collapsing the cover one clean, continuous motion (the cover grows from exactly where it sits to its expanded place and back along the same path, with the backdrop, title, controls and any motion video fading in step; no jump, flash, double image or layout shift at either end; interrupting it mid-way reverses smoothly; Esc and click behave the same). Check with paused-frame screenshots through the transition at both screen sizes, with a still cover and with the mock's test video (`mock/feed.py --motion`).

### 3. Settings window tidy-up
One task owning `electron/settings/`: the window grew a section at a time (Screens, Lyrics, Glow, Bubbles, General). Regroup it so it reads logically, with consistent spacing, labels and help text, sensible tab order, and nothing cut off at its default size or when resized smaller. No setting may be removed or renamed. Screenshot before and after.

### 4. Customization features
Owen asked for "some features that would be good, like customization features". Add a small number of well-chosen options, each off or neutral by default so the app looks exactly as it does now until someone changes them, each stored in config.json and shown in the settings window, each documented in README. Good candidates, pick the ones that are cheap and safe:
- Lyric text size (a scale factor applied by every lyric view).
- Accent colour: follow the album (today's behaviour) or a fixed colour the user picks.
- Per-monitor bubbles options (header and background are one global setting today; Owen runs bubbles on two screens).
- Bubble colours for the bubbles view (the two sides).
- Glow presets (calm, normal, lively) that set the existing glow numbers together.
- Showing or hiding the place card in the bubbles view.
Do the backend/config/settings-message part as one task and the views as separate tasks, so ownership never overlaps. If in doubt, build fewer and build them properly.

### 5. Windows installer
One task (Opus, high), new folder `packaging/` plus Electron's build configuration: produce a single setup file that installs Afterglow like a normal Windows app: bundled Python backend (no Python needed on the target PC), the Electron app, Start menu entry, uninstaller, and the per-user config and caches kept in the user's profile rather than the install folder (today `config.json` sits at the repo root: the packaged app must use a per-user location, and the development setup must keep working). Launch at startup must register the installed app. The build must be one documented command and must not need a code-signing certificate; say in the README that Windows will show a "Windows protected your PC" warning for an unsigned installer and how to get past it. Build artefacts must be git-ignored and never committed. Verify by building it, installing it into a temporary folder if that can be done without admin rights, starting it against the mock on a spare port, and uninstalling; if any of those steps cannot be done unattended, say exactly which and leave the commands for Owen.

### 5b. A proper way to launch it (do this before the installer is built)
Today starting Afterglow immediately covers every monitor with full-screen lyric windows, and the only ways out are hotkeys (Ctrl+Alt+Q quits) and a tray icon. Owen: "once it's an app, I would like to have a way to actually launch it instead of just having it take up all the screens, and someone might not know how to use it. So maybe like a full screen mode or whatever." One task (Opus, medium) owning `electron/` except `electron/overlay/` and `electron/settings/renderer/` internals it does not need:
- Starting the app opens an ordinary window first (a home window, same dark style as the settings window), not the full-screen views. It shows what is playing, whether the backend is connected, a small picture of the monitors with the view each will show, and one clear primary button: "Start full screen" (which opens the lyric windows and the glow as today) that becomes "Stop full screen" while they are showing. Closing the lyric windows returns to this home window; the app keeps running in the tray.
- It explains itself: a short "How it works" panel with the hotkeys (toggle full screen, cycle a monitor's view, open settings, quit), shown expanded on first run and collapsed afterwards, and a button to open Settings.
- A way out that a newcomer will find while the lyric windows are up: pressing Esc on any lyric window, or moving the mouse to reveal a small unobtrusive "Exit full screen" control in a corner that hides again with the cursor, returns to the home window. This must not break the album view's own use of Esc to collapse its expanded cover (collapse first; a second Esc exits) or its hover controls.
- Connecting to Apple Music must be visible and self-explanatory. The app already connects by itself (it reads Windows' media controls and prefers the Apple Music session), but a newcomer cannot tell. The home window shows a clear connection state with plain guidance for each case: Apple Music is playing (show the track); Apple Music is open but paused; another player is being used instead (name it); nothing is playing ("Open Apple Music and play a song"); the backend is not running or is restarting. If the backend can cheaply tell whether Apple Music for Windows is installed or running, say so; do not add anything that needs admin rights or an account. Use the existing `status` message and add fields to it if needed (additive only).
- A setting "Start in full screen when Afterglow opens" (off by default for a fresh install) for people who want today's behaviour, and the existing "Launch at Windows startup" should then start quietly in the tray, in full screen only if that setting is on. Owen's current workflow (`npm start` in development) should keep working; make the development default whatever needs the least change for him and say which you chose.
- Quitting from the tray or the home window's close button must be obvious; decide whether closing the home window quits or minimises to the tray, say so in the window the first time, and make it a setting if cheap.
- The window with only play/pause available must not look broken: this is not a player, so do not add playback controls here.
Tests for the pure state logic (home vs full screen, first run, the Esc ordering), then a short run against the mock on a spare port with screenshots of the home window, the full-screen state, and the return.

### 5c. Find out whether the progress bar can seek (investigation, then build only if it is solid)
Owen wants the album view's progress bar to work for scrubbing. The view already supports click and drag to seek, but only when the player says it accepts seeking, and when the backend asked Apple Music on this PC it reported `controls`: play_pause true, next true, previous false, seek false, shuffle false, repeat false. That reading was taken while paused and may differ while playing or between app versions. One investigation task (Opus, medium), owning `afterglow/smtc.py`, `tests/test_controls.py`, a new `tools/probe_controls.py`, and the README's playback-control notes:
- Write a probe tool that prints, for the current media session, every control flag and the timeline properties, live, as the state changes.
- Narrow exception to the "do not control playback" rule, for this task only: if and only if Apple Music is paused when you look (Owen is asleep; never start playback and never touch it while something is playing), you may try `TryChangePlaybackPositionAsync` once to a position a few seconds away and once back to the original position, and record what the call returns and whether the reported position actually changes, even though the flag says seeking is not enabled. Leave it paused at the original position. If it is playing, or if in any doubt, skip the live test and say so.
- Report plainly: does Apple Music for Windows accept seeking through Windows' media controls at all, in which states, and how reliably? If yes, make the backend report `controls.seek` correctly so the progress bar turns on by itself, with tests. If no, do not build workarounds tonight (no driving the Apple Music window with UI automation, no synthetic mouse or keyboard input); list the realistic options and their risks in the morning report (for example UI Automation of Apple Music's own slider, which is fragile and can break with any Apple Music update) so Owen can decide.

### 6. Close-out
- Regenerate the visual-test baselines (`tests/visual/`, see its README; never run two copies at once), run the visual suite twice against them, and run every other suite.
- Bring README.md up to date with everything merged tonight.
- Small leftovers worth doing if time allows: move the three settings fields that `engine._settings_msg` adds by hand (`motion_artwork`, `bubbles_header`, `bubbles_background`) into `protocol.settings_msg`; add `tests/test_album_motion.mjs` if the album tasks did not.

## Known weak spots (context, not tasks)
- The playback clock was verified by replaying recordings and by Owen's eye; one jump a few seconds into a track was seen once live and then guarded against, not seen fixed.
- Motion artwork works for Owen on real Apple Music; about one album in six has it.
- The bubbles view's emphasis rings fire on line endings and words followed by a pause; the outline is thin.
- Lyric offset is a per-user setting; Owen uses about −300 ms on Bluetooth headphones. Default stays 0.

## Morning report
When everything is done or you have gone as far as you can, write `docs/OVERNIGHT_REPORT.md`, commit it, and give the same content as your final message:
1. Merged: one line per merge, with the commit.
2. Before and after resource numbers.
3. New settings and where to find them.
4. The installer: where the setup file is and the one command that builds it.
5. Not done, failed or skipped, and why.
6. Needs Owen: exact steps for anything only he can check (real Apple Music, his monitors, installing).
7. Test results from the final run.
