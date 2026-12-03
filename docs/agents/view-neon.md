# Task: view-neon

Branch: `view-neon` (rename your worktree's branch if needed: `git branch -m view-neon`).

Owns: web/views/neon/. Nothing else. Read docs/agents/views-common.md and docs/agents/motion-common.md first; all of both applies (lyric-driven motion is a pure function of lyric position; `?still=1`; reduced motion). This is an original Afterglow theme: design it yourself, do not imitate any existing product or real sign.

Concept: the current line is a neon sign on a dark wall. The line is set in 1-3 centred rows of large rounded type drawn as glass tubes: unlit words are dim grey tube outlines; each word switches on as it is sung, with a quick strike (a 2-step flicker over about 120 ms, then steady) and a layered glow in track.color (inner bright core, wide soft bloom; use text-shadow or stacked blurred copies, animating only opacity/transform/filter). The current word is brightest; already-lit words settle to about 75% and may alternate between the three track.palette colours row by row. A faint coloured wash from the lit tubes falls on the wall behind (a large blurred radial glow whose strength follows how many words are lit). On a line change the old sign switches off (quick fade with one flicker) and the new unlit outline fades in. Gaps: sign off, only a very faint wall texture/vignette. Instrumental/not_found/plain/loading: title and artist as a small steadily lit sign. Nothing playing: plain dark wall.

Keep the flicker deterministic (a fixed pattern as a function of time since the word's start, not random per frame) and gentle: no strobing; with reduced motion, words simply fade on.

Mock port for this task: 8832 (http://127.0.0.1:8832/views/neon/). Measure frame rate with a HEADED browser (headless is software-rendered). Stop your mock by its port only.
