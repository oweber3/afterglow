# Task: album-polish

Branch: `album-polish` (rename your worktree's branch if needed: `git branch -m album-polish`).

Owns: web/views/album/ only (plus a test file tests/test_album_title.mjs). Nothing else. Start only after the motion-cover branch is merged into main: it rewrites the same files (album.js, album.css, index.html, motion.js, expanded-cover.js, living-artwork.js). Read those files as they are on main, docs/agents/views-common.md and docs/agents/motion-common.md first.

Build exactly these two tweaks. Everything else stays as it is today: the toolbar, the Lyrics pill, the times, the layout, the motion.

## 1. Long titles
- The title wraps to at most two lines (`text-wrap: balance`, a two-line clamp with an ellipsis on line 2) instead of one line cut off with "…".
- Take featured-artist credits out of the title and show them on the artist line as "Artist · with X", with the "· with X" part in a dimmer colour. Forms to handle: "(feat. X)", "[feat. X]", "(featuring X)", "(with X)", "[with X]", "(ft. X)" and a trailing "ft. X" / "feat. X" with no brackets. afterglow/lyrics.py already has a regex for this "feat." noise (see clean_title and its patterns): mirror its patterns in JavaScript so the two agree. Do not strip other bracketed parts such as "(Live)" or "(Remastered 2011)". If the artist line already names X, do not repeat it.
- Put the parsing in a small pure function in its own module in web/views/album/ (e.g. title.js exporting `splitTitle(title, artist)` → `{ title, artist, featured }`) so it is testable.
- Apply the same rule to the expanded-cover caption (#bigTitle / #bigArtist).

## 2. Brighter play/pause button
- Play/pause becomes a solid white circle with a dark icon and a soft glow in the track colour (`--accent`).
- Previous and next become plain icons with no circle background, spaced a little wider.
- Shuffle and repeat are unchanged. Hover, focus-visible and pressed states must still read clearly; hidden buttons (unsupported controls) still hide and the row stays centred.

## Checks
- tests/test_album_title.mjs (node --test): each credit form above, case variations, several credits ("feat. A & B"), no credit, "(Live)" untouched, credit already in the artist line, empty/null title. Use made-up titles and artists.
- Against the mock (port 8845) with Playwright at 2560x1440 and 1080x1920: a short title, a title long enough to need two lines, a title that would need three (ellipsis on line 2), a title with a featured credit, the expanded cover with the same, and with only play/pause and next available (use `/mock/control` `controls` to hide the others; that is what Apple Music offers on this PC). Look at the screenshots. No console errors. Stop the mock by its port only.
- `node --test tests/test_*.mjs` and any album test already in the folder must pass.
