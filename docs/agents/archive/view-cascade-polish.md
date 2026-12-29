# Task: view-cascade-polish (make Cascade look good)

For any coding agent. Read CLAUDE.md first; its rules apply. You built the Cascade lyric view (web/views/cascade/); it has been merged into `main` and added to the app's view list. It works and follows the brief, but it looks plain: on screen it reads as large white text with an underline. This pass is about making it look designed and alive. The original brief, docs/agents/view-cascade.md, still applies in full (rules, checks, both screen sizes, lyric-driven motion as a pure function of lyric position, `?still=1`, reduced motion).

## Where to work
Your existing worktree `..\afterglow-view-cascade`, branch `view-cascade`. First bring it up to date: `git merge main`. Own only web/views/cascade/ and tests/test_cascade.mjs. Do not merge into main, do not push. Commit on your branch and report.

## What is weak now (from screenshots at 2560x1440 and 1080x1920)
1. Flat and monochrome. Sung words are plain white, the word being sung barely stands out, and the track colour hardly appears. Nothing has depth.
2. Small and off-centre. In landscape the block sits in the upper half with the lower half empty; in portrait a four-word line becomes four small one-word rows in the middle third of a tall screen.
3. In portrait, mid-song, the words looked gray rather than white (they seemed dimmed while still the active line). Find out why and fix it: the active line must be at full brightness until it actually leaves.
4. The underline is a uniform thin bar: it shows progress but adds nothing.
5. The previous line's echo is almost as large as the active line and competes with it.
6. No visible reaction to the music.

## What to do
1. Scale and placement: the active block should own the screen. Size the type so the block spans about 70 to 80 percent of the width in landscape and about 82 to 88 percent in portrait, and place the block's vertical centre a little above the screen's centre (around 45 percent), leaving room below for the echo. In portrait prefer two or three words per row at a large size over one word per row; only use one word per row when the words are long. Keep the stair-step, and make each step a clear, deliberate indent (about one em).
2. The word being sung: fill it with a gradient from `track.color` to a lighter tint of it, add a soft glow in the same colour behind it, and give it a slight lift and scale (about 1.04) while it is current, easing back as the next word starts. Its drop-in should feel weighty: fall, squash on landing, one clear rebound.
3. Words already sung: not flat white. Keep them bright but let them carry a faint tint toward the palette (alternate rows may lean toward `track.palette[1]` and `[2]`), and step their brightness very slightly by age so the eye is led to the newest word.
4. Depth: give the whole active block a subtle 3D tilt (a few degrees of rotateX/rotateY with perspective, drifting very slowly as an idle effect, frozen by `?still=1`, off with reduced motion), and a soft shadow/glow under each row so the text feels like it sits above the background.
5. Underline: make it a luminous trace. A gradient from `track.palette` colours with a bright head that sits under the word being sung, a short fading tail behind the head, and the already-drawn part dimmer than the head. When a row completes, a quick shimmer runs along its underline once.
6. Landing ripple: when a word lands, a small ring of light spreads from under it along the underline and fades (transform and opacity only). Stronger on the last word of a line.
7. Background: no longer pure black. A very soft radial glow in `track.color`, large and dim, centred behind the active block, breathing gently with `audio.level` and lifting a little on `audio.beat`; with no audio it sits still. It must stay subtle enough that the screen still reads as dark.
8. The echo: clearly secondary. About 55 percent of the active size, about 22 percent opacity, slightly blurred, tilted back a little further than the active block, set below it with clear space between them. It sinks further and fades out as the next line completes.
9. Line change: the old block should fall away with some life: rows leave one after another, a few tens of milliseconds apart, top row first, each rotating back slightly as it sinks into the echo position; the new line's first word must never be covered by it.
10. Music reactivity that can be seen but never shakes the text: on `audio.beat` the current word's glow flares and the background lifts; `audio.level` drives the underline head's brightness.
11. The title card for songs without timed lyrics should use the same treatment (gradient title, dim artist, the glow behind), not plain dim text.

Keep: layout measured once per line (no layout reads per frame), words built from `wordTimings(line)` with syllable grouping, next frame scheduled at the top of the frame function, transform/opacity/filter only, 60 fps at 2560x1440.

## Checking
Mock on port 8862 from your worktree, as before. Capture and look at, at exactly 2560x1440 and 1080x1920: a short line, the longest line, a four-word line in portrait (two rows expected), paused frames at word start + 0, 40, 80, 120, 200, 300 ms, a row completing (shimmer), a line change at −100, 0, +100, +250 ms, the echo, a gap, each lyrics status, `?still=1`, `?motion=reduced`, and three different tracks (the mock's three tracks have different colours) to check the colour treatment works for a purple, an orange and a teal. Compare against your earlier screenshots and be honest about whether it now looks designed. Measure fps in a HEADED browser at 2560x1440 for 10 s. `node --test tests/test_*.mjs` must pass. Stop the mock by its port only; never use port 8765; no real lyrics anywhere; do not commit screenshots.

## Final report
What changed, before/after in a sentence each, fps numbers, anything you tried and rejected, and anything still weak.
