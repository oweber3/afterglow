# Task: overlay

Branch: `overlay` (rename your worktree's branch if needed: `git branch -m overlay`).

Owns: electron/overlay/. Nothing else. Read electron/README.md and the electron main process code first; use its getEnabledDisplays() export. If the main process needs a line added to load your module, list it under "Requested changes".

- One transparent, frameless, always-on-top window per enabled display, ignoring the mouse (setIgnoreMouseEvents(true, {forward: true})), skipping the taskbar, and never taking focus.
- A 4–8 px gradient border (configurable) in track.palette with an outer glow, animated on the GPU (transform/opacity only), under 2% CPU.
- Brightness follows audio.level with smoothing, with a short flare on beat. Colors cross-fade over 800 ms on track change. Fade out after 5 s paused. Works with no `audio` messages at all (steady glow).
- Use ../../web/shared/client.js for the feed.
- Document in electron/overlay/README.md how it behaves over exclusive full-screen games.
- Tests: node --test for the pure logic (level smoothing, flare, fade timers); then run it with AFTERGLOW_MOCK=1 and report what you saw.
