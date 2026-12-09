# Task: motion-bubbles

Branch: `motion-bubbles` (rename your worktree's branch if needed: `git branch -m motion-bubbles`).

Owns: web/views/bubbles/. Nothing else. Read docs/agents/motion-common.md first; all of it applies. Keep the layout rules in docs/agents/bubbles-layout.md (7 bubbles portrait, 4 landscape, newest at the bottom).

- A new bubble springs in from its tail corner (transform-origin at the tail; scale 0.3 → 1 with overshoot, about 350 ms), like a chat message arriving.
- Words inside fade in one by one with a slight blur clearing.
- Existing bubbles slide up with a spring, not a linear slide.
- The map card drops in from above with a soft bounce.
- Typing dots pulse in a staggered wave.

Mock port for this task: 8822 (http://127.0.0.1:8822/views/bubbles/).
