# Task: kinetic-polish (make the kinetic view look and feel great)

This brief is written for any coding agent (Claude, Codex, Gemini). Read CLAUDE.md in the repo root first: its rules apply to you. The most important ones: you own ONLY the files named below; never merge into `main`; never push; commit on your own branch and hand back a report.

## Where to work
Your own git worktree and branch, never the main checkout (other agents are working there):
```
git worktree add ..\afterglow-kinetic-polish -b kinetic-polish main
cd ..\afterglow-kinetic-polish
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```
Branch: `kinetic-polish`. Commit there and stop; the orchestrator checks and merges.

## What you own
web/views/kinetic/ (index.html, kinetic.css, kinetic.js, spring.js, and new files in that folder) and tests/test_kinetic.mjs (new). Nothing else. Do not edit web/shared/, other views, afterglow/, electron/, mock/, README.md or docs/. Anything needed elsewhere goes under "Requested changes" in your report.

## Background
Afterglow shows the song playing in Apple Music as animated, synced lyrics on several monitors. Each lyric style is a view in web/views/<name>/: plain ES modules, no build step, no npm packages. The kinetic view is the one on the owner's main 2560x1440 monitor: the word being sung is shown huge in the centre in the track's colour, with the previous one or two words of the line stacked above it, smaller and dimmer; a small icon appears beside a word that has one; new words spring in; on a new line the old words fall away.

Read before writing code:
- web/views/kinetic/ (all of it) and docs/agents/view-kinetic.md, docs/agents/motion-kinetic.md (what it was built to do).
- docs/agents/views-common.md and docs/agents/motion-common.md: the rules every view follows. All apply: two screen sizes, 60 fps, `[` and `]` offset keys, every lyrics status, `?still=1`, reduced motion, and lyric-driven animation as a pure function of lyric position (computed each frame from `ag.livePositionMs()` minus the word's or line's start; no timers or CSS transitions started on "word changed"; a paused frame shows the animation frozen mid-flight).
- web/shared/client.js (`ag.track.color`, `ag.track.palette`, `ag.audio` with `level` 0..1 and `beat`, `ag.settings.reduced_motion`, `ag.livePositionMs()`), web/shared/timing.js (`wordTimings(line)`, `currentWord`, `timingAt`), web/shared/icons.js (`loadIconData()`, `iconFor(word)`), web/shared/cursor.js.
- Since this view was written, many songs gained real per-word timestamps (`line.words`). `wordTimings(line)` then returns exact times, one entry per word. Always build words from `wordTimings(line)`.

## What is weak now
1. It only looks backward. You see the current word and what was just sung, never what is coming, so the eye has nothing to anticipate and each word is a surprise.
2. Every word is treated the same. A throwaway "the" lands with the same weight as the word the line is built around.
3. Colour is thin: the current word is the track colour, the older words are a grayish tint, and the rest of the screen is flat black with nothing reacting.
4. Motion is correct but polite: a pop, then stillness. No sense of momentum between words.
5. Icons are small and easy to miss.

## What to build (our own design: do not copy any existing product's look)
1. A word reel with anticipation. Centre: the word being sung, huge. Above: the previous word (and faintly the one before it), smaller and dimmer, drifting up. Below: the NEXT word of the line, small, dim and slightly blurred, waiting. When the word changes, the reel advances as one connected motion: the next word rises from below, grows, sharpens and brightens into the centre while the old current word shrinks up into the "previous" slot. One spring drives the whole reel so it reads as a single mechanism. Show no "next" word after the last word of a line; show the next line's first word there only in the last 400 ms before that line starts, and only when the lines are back to back.
2. Emphasis for the words that land hard. Write a small pure function `isEmphasised(words, i, line)` in its own module in your folder (with tests in tests/test_kinetic.mjs): true for the last word of a line; for a word followed by a real pause before the next word (with real word times: a gap of about 300 ms or more, or a word held noticeably longer than the line's median word; with estimated timing: only the last word, or a word ending in a comma, dash, period, exclamation or question mark); at most one emphasised word per roughly 600 ms. An emphasised word arrives as an inverted block: a solid rounded rectangle in the track colour with the word knocked out in near-black, slightly larger than a normal word, landing with a heavier spring (bigger overshoot, a small squash) and sending one soft ring of light outward from the block that fades over about half a second. Normal words stay as coloured text. The block relaxes back to coloured text as the word moves up to the "previous" slot.
3. Momentum between words. During the hand-over give the moving words a slight forward skew (a few degrees, like italic leaning into the motion) and directional motion blur (a short vertical blur that clears as the word settles), so fast passages feel fast. Long words (8 or more letters) keep their letter stagger. Size each word to fit: a long word must never clip at the screen edge at either screen size.
4. Colour everywhere, still dark. All words live in the track's colour family: current at full `track.color`, previous words a dimmer tint of it (not gray), the waiting word dimmer still. Behind the reel, a large soft radial glow in `track.color` that breathes gently with `audio.level` and lifts on `audio.beat`; it must stay subtle (the screen still reads as black). On an emphasised word the glow flares briefly.
5. Icons that count. When `iconFor(word)` returns an icon, show it beside the current word at about 60 percent of the word's height, tinted in the track colour, arriving a beat after the word with a spring and a small rotation; when the word moves up, the icon shrinks with it and fades. Icons are SVG files (web/shared/icons/); tint them with CSS mask or by inlining the SVG, never by filter hacks that blur.
6. Line changes. The old line's reel falls away downward and fades, clear of the centre before the new line's first word is readable (start the exit about 150 ms before the next line when lines are back to back). After the last word of a line, during the wait for the next line, the final word should not just sit there: let it settle, dim a little, and drift slowly, so a held line feels alive.
7. Gaps and the time before the first line: only the faint glow, slowly breathing. No timed lyrics (loading, plain, instrumental, not_found): title and artist, centred, in the track colour family, with the same glow. Nothing playing: plain black.
8. Reduced motion (setting, media query or `?motion=reduced`): no skew, blur, ring, squash or reel travel; words cross-fade in place over about 120 ms; emphasis is shown by the inverted block alone, without movement. `?still=1` freezes the breathing glow and idle drift.

## Rules that are easy to miss
- Schedule the next animation frame at the top of your frame function so one exception cannot stop the view.
- Animate only transform, opacity and filter; measure text once per line (and on resize), never inside the per-frame loop.
- The audio-driven parts (glow, flare) may use live audio messages; everything tied to words is lyric-position driven.
- Everything sized from the viewport; must look right at exactly 2560x1440 landscape and 1080x1920 portrait. No console errors or warnings.
- Call `autoHideCursor()` as today; keep `[` and `]`.

## Checking your work
- Mock feed from your worktree on port 8863: `.venv\Scripts\python mock\feed.py --port 8863`, then http://127.0.0.1:8863/views/kinetic/ . Mock tracks 1 and 2 have real per-word times and fast sections, track 0 has line timing only; drive it with `POST /mock/control` (see mock/README.md). The mock's lyrics contain few words with icons: check icons with words that web/shared/data/icons.json contains (pick a mock line that has one, or temporarily test with your own line; do not edit the mock).
- With a real browser (Playwright in a temp folder outside the repo) at exactly 2560x1440 and 1080x1920, capture and look at: the reel mid-line (previous, current and next all visible), paused frames of a hand-over at word start + 0, 40, 80, 120, 200, 300 ms, an emphasised word's arrival and its ring over the same times, a long word, a word with an icon, a fast section frame by frame, a line change at −150, 0, +100, +250 ms, a held last word, a gap, each lyrics status, three tracks (three different colours), `?still=1`, `?motion=reduced`. Be honest in your report about whether it looks designed.
- Frame rate in a HEADED browser at 2560x1440 for 10 s while playing (headless is software-rendered): average fps and share of frames over 33 ms.
- `node --test tests/test_*.mjs` from your worktree must pass.
- Stop your mock by killing only the process listening on port 8863. Never kill python or node broadly; never use port 8765 (the owner's running app). No real song lyrics in any file; do not commit screenshots.

## Final report
What you built, how to see it, what you checked and did not, fps numbers, anything you tried and rejected, known weaknesses, and "Requested changes" for anything outside your files.
