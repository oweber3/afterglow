# Task: view-album

Branch: `view-album` (rename your worktree's branch if needed: `git branch -m view-album`).

Owns: web/views/album/. Nothing else. Read docs/agents/views-common.md first; all of it applies.

Note: the backend's config calls this view `album_art`; the folder is web/views/album/.

Rounded cover centered (about 55% of the shorter side) with a soft blurred glow in track.palette behind it, then the title (bold), the artist, and a thin progress bar with elapsed and total time. Cover and colors cross-fade over 600 ms on track change. Dim slightly with a pause glyph when paused. Handle art_url = null and duration_ms = null. `?lyrics=1` turns on a fallback for plain lyrics: a slowly scrolling column beside the cover in landscape, or below it in portrait.

Mock port for this task: 8804 (view URL: http://127.0.0.1:8804/views/album/).
