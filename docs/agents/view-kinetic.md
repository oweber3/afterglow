# Task: view-kinetic

Branch: `view-kinetic` (rename your worktree's branch if needed: `git branch -m view-kinetic`).

Owns: web/views/kinetic/. Nothing else. Read docs/agents/views-common.md first; all of it applies.

Black background. The current word is huge and bold, with the previous 1–2 words of the line stacked above it, smaller and dimmer. New words pop in (scale 0.85→1, about 120 ms, ease-out). A small icon appears beside a word that has one: use iconFor() from ../../shared/icons.js if that file exists on your branch, otherwise write a local stub in your folder with the same signature that returns null. Highlights use track.color. Fade to empty during gaps. Instrumental or not_found: dim, centered title and artist.
