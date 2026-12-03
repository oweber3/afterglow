# Task: view-ribbon

Branch: `view-ribbon` (rename your worktree's branch if needed: `git branch -m view-ribbon`).

Owns: web/views/ribbon/. Nothing else. Read docs/agents/views-common.md and docs/agents/motion-common.md first; all of both applies (lyric-driven motion is a pure function of lyric position; `?still=1`; reduced motion). This is an original Afterglow theme: design it yourself, do not imitate any existing product.

Concept: the whole current line is set large along a gently curving ribbon (a soft S-curve path across the screen, flatter in landscape, steeper and wrapped onto 2-3 stacked curves in portrait). A band of light in track.color sweeps along the ribbon in time with the words: words already sung are solid white, the current word glows in track.color and lifts slightly off the curve (spring), upcoming words are dim outlines. A thin luminous trail in track.palette runs under the text along the curve and its bright head sits under the current word. On a line change the old ribbon slides off along its own curve while the new one flows in from the other side (about 300 ms, spring). During gaps only the faint trail remains, slowly undulating. Instrumental/not_found/plain/loading: the ribbon alone with the title and artist set small along it. Nothing playing: plain black.

Long lines must fit: scale the type or wrap onto more curves; never clip at the screen edge.

Mock port for this task: 8831 (http://127.0.0.1:8831/views/ribbon/). Measure frame rate with a HEADED browser (headless is software-rendered). Stop your mock by its port only.
