# Task: motion-constellation

Branch: `motion-constellation` (rename your worktree's branch if needed: `git branch -m motion-constellation`).

Owns: web/views/constellation/. Nothing else. Read docs/agents/motion-common.md first; all of it applies. This view draws on a canvas, so "stroke-dashoffset" below means drawing the line partially, from the previous node toward the new one.

- Each new node blooms: scale 0 → 1.3 → 1, with a brief glow flash in track.color.
- Its connecting line draws itself from the previous node over about 200 ms, and only then does the word label fade in.
- The camera drifts slowly (a few percent of the screen, over tens of seconds); idle background stars twinkle.
- Fix the crossing lines: when laying out a line's nodes, place each new node so its link does not cross existing links where possible (try several seeded candidates per node and keep the first with no crossing and no overlap; fall back to the fewest crossings). The layout must stay deterministic per line and viewport, centred, and filling about 80% of the screen as it does now. Links must not pass through other nodes' labels where avoidable.

Mock port for this task: 8823 (http://127.0.0.1:8823/views/constellation/).
