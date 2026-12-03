# Motion pass: rules for every view

The view already exists and works. This task adds motion to it. Read docs/agents/views-common.md and your view's original spec (docs/agents/view-<name>.md) first; everything there still applies (both screen sizes, no console errors, `[`/`]` keys, every lyrics status).

## Feel
- Spring physics, not linear easing or plain ease-out: a slight overshoot, then settle. Use a damped spring of about stiffness 300, damping 20, mass 1 (closed-form solution as a function of elapsed time; write a small `spring(tMs)` helper in your folder that returns 0→1 with overshoot).
- Animate only transform, opacity and filter: blur(). Nothing that triggers layout. Hold 60 fps at 2560x1440.

## Determinism (this is how the visual tests capture mid-animation frames)
- Every lyric-driven animation (word enter, previous words moving, line change, node bloom, line draw, bubble spring-in, word fade) must be a pure function of the lyric position: elapsed = livePositionMs() − the word's/line's start_ms. Do not start timers or CSS transitions on "word changed" events. Result: when playback is paused 100 ms into a word, the frame shows the animation frozen 100 ms in; seeking backwards or forwards always shows the right frame.
- Wall-clock time is allowed only for things with no lyric time: track-change effects, pause/resume dimming, idle effects (twinkle, camera drift, typing-dot wave, breathing glow).
- `?still=1` in the URL freezes all wall-clock idle effects at a fixed phase (track-change effects jump straight to their end state), so screenshots are repeatable.

## Reduced motion
- Reduced motion is on when ANY of these is true: the `settings` message has `reduced_motion: true` (the backend will add this field from config.json later; treat a missing field as false), the CSS media query prefers-reduced-motion matches, or the URL has `?motion=reduced`.
- When on: no scale overshoot, no blur, no drift, no stagger, no camera movement; use short opacity fades (about 120 ms) only.

## Checking your work
- Start the mock on the port named in your task. Pause it (`POST /mock/control` with playing false) at word start + 0, 60, 120, 200, 300 ms for a few words and at a line change ± 100 ms, screenshot each with Playwright at 2560x1440 and 1080x1920, and look at the frames in order: the motion must read as the spec describes. Also run it playing and confirm it looks right in motion and there are no console errors.
- Measure frame rate while playing at 2560x1440 for 10 s (requestAnimationFrame timestamps): report average fps and the share of frames over 33 ms.
- Do not commit screenshots. A reference screen recording may be supplied later for comparison; work from the written spec for now.
