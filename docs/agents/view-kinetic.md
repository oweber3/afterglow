# Task: view-kinetic

Branch: `view-kinetic` (rename your worktree's branch if needed: `git branch -m view-kinetic`).

Owns: web/views/kinetic/. Nothing else. Read docs/agents/views-common.md first; all of it applies.

Black background. The current word is huge and bold, with the previous 1–2 words of the line stacked above it, smaller and dimmer. New words pop in (scale 0.85→1, about 120 ms, ease-out). A small icon appears beside a word that has one: use iconFor() from ../../shared/icons.js. Highlights use track.color. Fade to empty during gaps. Instrumental or not_found: dim, centered title and artist.

Mock port for this task: 8801 (view URL: http://127.0.0.1:8801/views/kinetic/).
