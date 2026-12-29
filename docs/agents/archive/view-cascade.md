# Task: view-cascade (a new lyric style)

This brief is written for any coding agent (Claude, Codex, Gemini). Read CLAUDE.md in the repo root first: its rules apply to you. The most important ones: you own ONLY the files named below; never merge into `main`; never push; commit on your own branch and hand back a report.

## Where to work
Work in your own git worktree and branch, never in the main checkout (other agents are working there):
```
git worktree add ..\afterglow-view-cascade -b view-cascade main
cd ..\afterglow-view-cascade
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```
Branch: `view-cascade`. When done, commit there and stop. The orchestrator checks the branch and merges it, and adds the view to the app's view list (that needs files you do not own, so do not do it yourself).

## What you own
web/views/cascade/ (a new folder; every file in it) and tests/test_cascade.mjs (new, optional). Nothing else. Do not edit web/shared/, other views, afterglow/, electron/, mock/, README.md or docs/. If you need a change elsewhere, describe it under "Requested changes" in your final report.

## Background
Afterglow is a Windows app that shows the song playing in Apple Music as animated, synced lyrics on several monitors. Each lyric style is a "view": a folder web/views/<name>/ with an index.html and its own JS/CSS, plain ES modules, no build step, no npm packages. There are five lyric views already (kinetic, bubbles, constellation, ribbon, neon) plus an album view. You are adding a sixth lyric view called `cascade`. It must be an original design: do not imitate any existing product, and do not copy another view's look.

Read these before writing code:
- docs/agents/views-common.md and docs/agents/motion-common.md: the rules every view follows. All of both apply to you (two screen sizes, 60 fps, `[` and `]` offset keys, every lyrics status, `?still=1`, reduced motion, lyric-driven animation as a pure function of lyric position).
- README.md, section "Message format v1": the data the view receives. You are not changing it.
- web/shared/client.js: `new AfterglowClient()`; state `ag.track` (title, artist, `color`, `palette` of 3 colours), `ag.playback`, `ag.lyrics`, `ag.syncedLines`, `ag.audio` (`level` 0..1, `beat`), `ag.settings` (`reduced_motion`); `ag.livePositionMs()` is the lyric position to use (it already includes the user's offset, the clock's rate and a guard against backward jumps); `ag.setOffset(ms)`; events via `ag.on(name, fn)`.
- web/shared/timing.js: `currentLine(lines, posMs)`, `wordTimings(line)`, `currentWord(line, posMs)`, `timingAt(lines, posMs)`. Many songs now carry real per-word timestamps (`line.words`), and `wordTimings(line)` returns one entry per server word in that case, which may be a syllable or contain two words. ALWAYS build your word elements from `wordTimings(line)`, never by splitting the line text on spaces yourself; where consecutive entries have no whitespace between them in the line text, render them as one unbroken word (web/views/bubbles/bubbles.js has a small `wordGroups` function showing how).
- web/shared/cursor.js: call `autoHideCursor()` once at start-up, as every view does.
- Two existing views as examples of structure, not style: web/views/kinetic/ and web/views/neon/ (each has a small `spring.js`; write your own in your folder).

## The design: "Cascade"
The current line builds up on screen word by word as a staggered cascade of text, and finished lines sink away below it.
- Layout: the current line is set large in 1 to 4 rows, left-aligned as a block that is centred on screen, each row indented a little further than the one above (a stair-step), sized to fit: long lines get more rows or smaller type, never clipped. Portrait uses more, shorter rows than landscape. Words wrap only between real words.
- Word arrival: each word drops into place from slightly above with weight: it falls a short distance, lands with a small squash (scaleY about 0.9, scaleX about 1.06) and springs back, with opacity 0 to 1 and a blur clearing. The word being sung is in `track.color` with a soft glow; words already sung settle to white; words not yet sung are not shown at all (the line builds, it is not pre-laid-out in outline). Reserve each word's space from the start so earlier words never shift when later ones arrive.
- A thin underline in a `track.palette` colour draws itself under each row, left to right, in step with the words in that row, so progress through the line is visible at a glance.
- Line change: the finished line sinks down and back (translate down, scale to about 0.8, fade to about 25%) and stays visible below as one dim "echo" of the previous line while the new line builds above it; the echo before that fades out completely. Lines that start back to back must not collide: begin the old line's exit shortly before the next line starts, and make sure the old line is clear of the new line's area before the new words are readable.
- Music reactivity (subtle): on `audio.beat` the current word gets a small extra pulse, and the underline brightens with `audio.level`. With no audio messages, none of this happens and the view still looks finished.
- Gaps (lines with empty text) and the time before the first line: the screen holds only a faint, slowly breathing horizontal line in `track.color` at the place the next line's first row will start.
- No timed lyrics (loading, plain, instrumental, not_found): the track title and artist, set in the same stair-step style, dim and static. Nothing playing (`track` is null): a plain black screen.
- Colours: black background; text white; accents from `track.color` and `track.palette`. Type: a bold, clean sans-serif from the system font stack ("Segoe UI Variable Display", "Segoe UI", system-ui); do not load web fonts.

## Rules that are easy to miss
- All lyric-driven motion (word drop, squash, underline, line sink) is computed each frame from `ag.livePositionMs()` minus the word's or line's start time, never from timers or CSS transitions started on "word changed". When playback is paused 100 ms into a word, the frame must show that word 100 ms into its drop. Seeking backward or forward must always show the right frame.
- Schedule the next animation frame at the top of your frame function, so an exception in one frame can never stop the view.
- `?still=1` freezes the idle effects (the breathing line) at a fixed phase. Reduced motion (`ag.settings.reduced_motion`, the CSS media query, or `?motion=reduced`): no drop, squash, blur or pulse; words simply fade in over about 120 ms.
- Animate only transform, opacity and filter. Do not read layout (offsetWidth, getBoundingClientRect) inside the per-frame loop: measure once when a line is laid out and on resize.
- `[` and `]` change the lyrics offset by ∓/± 50 ms via `ag.setOffset`.
- Size everything from the viewport (vmin, vw, vh, clamp). It must look right at exactly 2560x1440 landscape and 1080x1920 portrait.
- No console errors or warnings.

## Checking your work
- Run the mock feed from your worktree on port 8862: `.venv\Scripts\python mock\feed.py --port 8862`, then open http://127.0.0.1:8862/views/cascade/ . Mock tracks 1 and 2 have real per-word times, track 0 has line timing only; drive it with `POST /mock/control` (track, position_ms, playing, lyrics_status; see mock/README.md).
- With a real browser (Playwright installed in a temp folder outside the repo is fine) at exactly 2560x1440 and 1080x1920, capture and look at: a short line, the longest line, a line mid-build, paused frames at word start + 0, 40, 80, 120, 200 and 300 ms, a line change at −100, 0, +100 and +250 ms on back-to-back lines, a gap, each lyrics status, nothing playing, `?still=1`, `?motion=reduced`. Look at every frame and fix what is wrong.
- Measure frame rate in a HEADED browser at 2560x1440 for 10 s while playing (headless is software-rendered and meaningless): report average fps and the share of frames over 33 ms.
- Run `node --test tests/test_*.mjs` from your worktree to make sure nothing else broke.
- Stop your mock when done by killing only the process listening on port 8862. Never kill python or node processes broadly, and never use port 8765 (the owner's running app). Do not commit screenshots, and never put real song lyrics in any file.

## Final report
What you built, how to see it, what you checked and what you did not, frame-rate numbers, known limitations, and "Requested changes" for anything outside your files.
