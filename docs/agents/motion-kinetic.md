# Task: motion-kinetic

Branch: `motion-kinetic` (rename your worktree's branch if needed: `git branch -m motion-kinetic`).

Owns: web/views/kinetic/. Nothing else. Read docs/agents/motion-common.md first; all of it applies.

- Each word enters with scale 0.6 → 1.08 → 1, blur 8px → 0, opacity 0 → 1, and a small upward drift (about 20 px at 1440p; scale it with the viewport), over about 250 ms.
- Previous words move up and shrink with a spring rather than jumping.
- Letters of long words (8+ letters) stagger in, about 15 ms each.
- The icon pops in about 80 ms after its word, with a little rotation (e.g. −12° → 0 with overshoot).
- On a new line, the old words fall away and fade over about 200 ms.

Mock port for this task: 8821 (http://127.0.0.1:8821/views/kinetic/).
