# Task: glow-polish

Branch: `glow-polish`. Owns: `electron/overlay/` (all files, including its tests and README). Nothing else (if you need a change elsewhere, describe it under "Requested changes").

Read first: docs/agents/overnight-common.md, docs/agents/motion-common.md (spring feel, reduced motion), docs/agents/overlay.md, electron/overlay/README.md and all of electron/overlay/, tests/perf/README.md, and the `audio` message in README.md.

The owner, tonight: "Refine the borders around the screen so that they look better too. I would also make the other border one reactive to the music, I forgot what it's called but the one that just glows." The one that "just glows" is the **pulse** style. On paper it already follows the music (brightness follows the audio level, a flare on each beat), but on his real setup it reads as a static glow: the reaction is too subtle to notice. Orbit is the default and he likes it moving; polish it, do not redesign it.

Three parts, committed separately, in this order.

## Part 1: performance (no visible change)
Measured on this PC (desktop app against the mock, 60 s): each glow overlay window 1.6% main-thread busy, renderer process 4.6% of a core, 61 style recalcs/s, 60 painted frames/s, about 45 MB; three overlays. The app's GPU process uses about 60% of a core in total (views and overlays together).
- Check whether it paints when nothing changes, and whether the full-screen transparent window costs GPU compositing beyond the border area; reduce where it is safe. Keep its 60 fps cap (you may switch it to `createGate` from web/shared/framecap.js only if you copy the small function into the overlay, since the overlay cannot import web/shared; not required).
- Measure before and after with `cd tests/perf; npm install; $env:AFTERGLOW_START="fullscreen"; npm run app` (ports 8902, 9300, 9301; another task may be using it or the Electron app: wait and retry, never two copies at once). Report both tables.

## Part 2: pulse reacts visibly to the music
Make pulse clearly, pleasantly music-reactive, so anyone watching sees it breathe with the song and kick on the beats, while staying calm enough to live with for hours:
- The level should drive more than brightness: for example the glow's reach inward (how far the bloom extends) and its intensity together, with a wider dynamic range than now (quiet passages visibly lower, loud choruses visibly fuller), still smoothed by the existing level spring so it never flickers.
- Beats: a visible kick (a brighter, wider flare that rolls in from the edges and settles with the existing spring feel). Optionally a slight travel of the palette colours along the border on beats, if it looks good.
- `glow_beat_sensitivity` keeps scaling the beat part (0 = no beat kicks); `glow_brightness` keeps scaling the whole. The glow presets (Calm / Normal / Lively in the settings window set brightness, beat sensitivity and border width together; see README) must still give a calm Calm and a lively Lively.
- Reduced motion: unchanged (steady glow).
- The overlay's README section "Pulse" describes the new behaviour with its numbers.
- Animate only transform and opacity of pre-painted layers (no repainting gradients or blur radii per frame), as the overlay does now.

## Part 3: refine the borders (both styles)
Make the border itself look more refined. Judge from screenshots at the real screen sizes (2560x1440 and 1080x1920) over a dark lyric view and over the bright album view. Things to look at and improve where they help:
- the edge line: crisp and even, no aliasing or banding, consistent thickness all round including corners;
- the inward glow: a smooth, natural falloff (no visible steps, no hard inner edge, no muddy grey over bright content), and the right amount of it for each border width;
- corners: the glow should turn the corner smoothly (no dark notch, no doubled-up bright spot);
- colour: the palette gradient should flow evenly round the screen with no harsh seams where it wraps; colours should stay vivid on black without clipping to white;
- orbit's comets: heads and tails blend into the border colours (no hard ends), and look good turning corners.
Keep every existing setting working (style, border 4-8 px, brightness, beat sensitivity, enabled) and the default look recognisably the same design, just better finished.

## Checks
Run the app against the mock on port 8918 (Electron rules in overnight-common.md; `$env:AFTERGLOW_START="fullscreen"` so the lyric windows and glow open at once; AFTERGLOW_QUIT_AFTER_MS set). Screenshot the glow before and after Part 3 (each screen; crops of an edge and a corner at full resolution) in orbit and pulse, at border 4, 6 and 8. For Part 2, capture a short sequence (for example 10 frames, 50 ms apart, around a beat in the mock's 500 ms beat pattern) before and after, and report the measured brightness/reach range from quiet to loud. Look at all of them yourself and put the folder path in your report. `cd electron; npm test` passes (the overlay tests included; add tests for any new pure maths).
