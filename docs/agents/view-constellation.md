# Task: view-constellation

Branch: `view-constellation` (rename your worktree's branch if needed: `git branch -m view-constellation`).

Owns: web/views/constellation/. Nothing else. Read docs/agents/views-common.md first; all of it applies.

Drawn on a canvas. Each word of the current line becomes a 4-point star node with its word label, joined to the previous word by a thin line. Nodes are placed by a seeded random walk: stable for a given line, clear of the edges, not overlapping. The current word is large and bright with an accent dot in track.color; earlier words shrink and dim. On a new line, the old constellation fades over about 400 ms. Faint background stars. Sharp on high-DPI screens (scale the canvas by devicePixelRatio).

Mock port for this task: 8803 (view URL: http://127.0.0.1:8803/views/constellation/).
