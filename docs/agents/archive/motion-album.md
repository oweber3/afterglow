# Task: motion-album

Branch: `motion-album` (rename your worktree's branch if needed: `git branch -m motion-album`).

Owns: web/views/album/. Nothing else. Read docs/agents/motion-common.md first; all of it applies (this view has no lyric-driven animation, so its effects are wall-clock ones and must honour `?still=1`).

- On track change the cover springs in (scale 0.92 → 1 with a slight overshoot) while the glow colour cross-fades (keep the existing 600 ms cross-fade of cover and colours).
- A subtle breathing glow behind the cover tied to audio.level: the glow's opacity/scale follows the smoothed level from `audio` messages (the mock sends them at 30 Hz), with a small extra pulse on beat. With no audio messages (the real backend does not send them yet) fall back to a slow, gentle sine breath. Keep it subtle: the glow must never flicker or pump.

Mock port for this task: 8824 (http://127.0.0.1:8824/views/album/).
