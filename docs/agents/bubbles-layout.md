# Task: bubbles-layout

Branch: `bubbles-layout` (rename your worktree's branch if needed: `git branch -m bubbles-layout`).

Owns: web/views/bubbles/. Nothing else. Read docs/agents/views-common.md and docs/agents/view-bubbles.md first; everything there still applies. The view already exists and works; this is a layout change only.

Problem: at 1080x1920 portrait only 4 bubbles show and the top two-thirds of the screen is empty.

Change: scale with the screen shape.
- Portrait (height > width): up to 7 bubbles visible, bubble text about 1.3x its current portrait size, so the conversation fills roughly the lower 75% of the screen once enough lines have played.
- Landscape: unchanged, up to 4 bubbles.
- The newest bubble always sits at the bottom; older ones slide up and fade, the oldest most faded. Place cards and typing dots count toward the space but must never push the newest bubble off the bottom or the oldest into the song header.
- Long lines that wrap to 2-3 rows at the larger size must still fit; reduce the bubble count before letting anything overlap the header.
- Re-layout on resize/orientation change.

Mock port for this task: 8807 (http://127.0.0.1:8807/views/bubbles/). Check with Playwright at exactly 1080x1920 and 2560x1440, late in a track (so the maximum number of bubbles is showing), on a place-card line and on a gap line; look at the screenshots; no console errors. Do not commit screenshots.
