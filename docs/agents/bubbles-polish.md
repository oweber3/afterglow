# Task: bubbles-polish

Branch: `bubbles-polish` (rename your worktree's branch if needed: `git branch -m bubbles-polish`).

Owns: web/views/bubbles/ (all files) and tests/test_bubbles_words.mjs, tests/test_bubbles_layout.mjs (new, optional). Nothing else.

Read first: docs/agents/views-common.md, docs/agents/motion-common.md, docs/agents/view-bubbles.md, docs/agents/bubbles-layout.md, docs/agents/motion-bubbles.md, then all of web/views/bubbles/. The view is a chat-thread lyric view: lines arrive as message bubbles alternating left (gray) and right (blue), words fill in as they are sung, a place card can appear above a bubble, typing dots show during gaps, and a song header (cover dot, title, artist) sits at the top. Everything lyric-driven is a pure function of lyric position (paused frames freeze mid-animation); keep that rule for everything you add.

The owner has watched it on real music on a 1080x1920 portrait monitor and wants three things.

## 1. Move the conversation up so it is roughly centred
Today the newest bubble sits at the very bottom of the screen and the thread grows upward, so the action is at the bottom edge. Change the anchor: place the thread so that a full stack (7 bubbles in portrait, 4 in landscape, typical two-row bubbles) is vertically centred on the screen, with the newest bubble at the bottom of that stack. The anchor is fixed: it must not re-centre as bubbles come and go (no vertical jumping at the start of a song when there are only one or two bubbles; they simply sit at the anchor and the stack grows upward from it). In portrait that puts the newest bubble's bottom edge somewhere around 72 to 78 percent of the height; in landscape around 66 to 72 percent; tune by eye so a full thread looks centred, and make sure the oldest bubble still clears the header (or the top edge when the header is off). Keep the horizontal centring as it is.

## 2. Header options
The top of the screen can show one of four things: `song` (today's cover dot, title and artist), `clock` (the current time, large and light, with the date small under it; 12/24-hour follows the system locale via Intl.DateTimeFormat; updates on the minute, no seconds), `both` (clock with the song title and artist small under it), or `none` (nothing; the thread may use the freed space but the anchor rule above still applies).
- Choose it with `?header=song|clock|both|none` in the URL, or with a small control in the view: on mouse movement a discreet pill appears near the top right ("Header: Song ▾", cycling through the four on click, with a tooltip and aria-label), and fades out with the cursor after 2 s idle (use the `afterglow:idle` event from web/shared/cursor.js, which the view already calls). Remember the choice in localStorage per monitor, keyed the same way the album view keys its Lyrics pill (read web/views/album/album.js to match it). The URL parameter wins over the stored value.
- Also honour an optional `settings.bubbles_header` field from the feed if it is ever present (same four values), with the stored local choice winning over it; the backend does not send it today.
- Changing the option cross-fades the header (about 250 ms); the thread does not move.
- The clock is wall-clock driven, which is fine (it is not lyric motion); with `?still=1` it shows a fixed time (10:09) so screenshots are repeatable.

## 3. Better message animations
Make the thread feel like a polished chat app. Known weaknesses to fix, plus general polish:
- Arrival: for about 100 ms a new bubble overlaps the one above it while that one is still sliding up. Start the older bubbles' slide slightly before the new bubble appears (lead it by about 80 to 120 ms of lyric time, when the gap between lines allows) and let the new bubble rise into the space from just below its final position (a short upward travel of about half its height plus the scale-from-tail spring), so nothing overlaps at any frame.
- Fast lines: when two lines start less than about 600 ms apart the earlier bubble snaps to its settled position. Blend instead: carry the unfinished spring's position and velocity into the next move, or shorten the springs proportionally, so fast sections flow.
- The oldest bubble's exit: fade and shrink slightly as it leaves, never pop.
- A subtle "delivered" beat when a line finishes: the bubble settles from its sung emphasis to its resting look with a tiny ease (no text label, no icons).
- Typing dots: appear with the same rise as a bubble, and morph out as the next bubble arrives in the same place rather than vanishing.
- Place card: enters with its bubble as one unit (card slightly ahead), not separately.
- Keep: the per-word pop, the bounce of the active bubble on each word (only the active bubble bounces; the owner asked for exactly that), word-by-word fill, and the word grouping for syllable-timed lyrics.
- Reduced motion: plain fades as today. `?still=1` freezes idle effects as today.

## Checking
Mock on port 8892 (`.venv\Scripts\python mock\feed.py --port 8892`; tracks 1 and 2 have real per-word times and fast sections, track 0 is line-only). With a real browser (Playwright in a temp folder outside the repo) at exactly 1080x1920 and 2560x1440: a full thread late in a track (is it centred?), the first two bubbles of a track (no jumping), each header option, the header control visible and idle-hidden, a line arrival as paused frames at line start −120, −60, 0, +60, +120, +200, +350 ms (no overlap at any frame), a fast section frame by frame, a gap with typing dots turning into a bubble, a place-card line, the oldest bubble leaving, `?motion=reduced`, `?still=1`. Look at every frame. Then watch it playing in a HEADED browser at both sizes and measure fps for 10 s at 2560x1440 (average and share of frames over 33 ms). No console errors. `node --test tests/test_*.mjs` must pass. Stop the mock by its port only. Do not commit screenshots.

Report what you changed, the anchor positions you settled on, how each header option looks, and anything you were not happy with.
