# Task: eclipse-view

You work in your own checkout of branch `feat/eclipse-look` (already prepared for you). Make a branch `feat/eclipse-view` from it and commit there. Never push. Port: 8932.

Python setup in your checkout: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`. Mock: `.venv\Scripts\python mock\feed.py --port 8932`; stop it by its port when done.

Read first: CLAUDE.md, docs/design.md, docs/agents/views-common.md, docs/agents/eclipse-contract.md (the spec; follow it exactly), and **docs/mockups/desk-suite.html**, the approved mock-up: open it in a browser, try every setup, flow on/off and each album. Then read how a current view is built: web/views/aura/ and web/views/album/ (song colours, cover, backdrop, player bar), web/shared/client.js, timing.js, prefs.js, quality.js, framecap.js, visibility.js, cursor.js, controlbar.js, optionstore.js.

## Owns
A new folder web/views/eclipse/ and new tests tests/test_eclipse_*.mjs. Nothing else, not even to register the view: the eclipse-wiring task registers it, adds the `eclipse_flow` option and passes the `suite` URL parameter, at the same time as you. The mock does not know `eclipse` yet; open the folder directly at http://127.0.0.1:8932/views/eclipse/ and test other setups by adding a hand-written `?suite=...` parameter (see the contract).

## Build
The look in the mock-up, made real and better:
- **Space** (all roles): a WebGL fragment shader like the mock-up's: a slowly drifting nebula, stars, and the eclipse (black disc, thin bright rim, tilted swirling accretion ring whose near half passes in front of the disc), all coloured from the song's colours the way other views get them (fall back to the amber/eclipse tokens when there is no cover). Drawn in desktop coordinates from the `suite` data so the scene lines up across screens; each window draws only its own rectangle. Colours cross-fade over about 1.5 s on a track change. The corona and ring brighten briefly on each new line.
- **lyrics** role: current line big in the lower third, auto-shrinking to fit 86% of the width, next line smaller and dimmer under it; a soft rise/fade on line change; word highlighting when word timing exists, like other views; prefs (text scale, accent) like other views.
- **cover** role: portrait screen: cover on top, title, artist, progress with elapsed/remaining, level meter at the bottom; landscape: cover left, details right (as in the mock-up). The meter uses the `audio` message level when available and a calm idle motion otherwise.
- **space** role: no text.
- Every lyrics status, nothing playing (the space stays, with a quiet "Nothing playing" on the lyrics screen), track change mid-line, `[`/`]` offset keys, the player bar like other views, reduced motion (no swirl/drift; cross-fades only).
- Performance: this is the heaviest look we will have, and Macs have struggled with heavy views. Use quality.js tiers: on Balanced render the shader at half resolution (upscaled) and cap at 30 fps through framecap.js; on Full use device resolution up to 2x and 60 fps. Pause rendering when hidden (visibility.js). No per-frame allocations in the render loop.
- Original visuals only; no real lyrics, covers or logos in code or tests.

## Checks
- Pure logic (suite parsing, flow decision, eclipse placement from the contract, text fitting) in small modules with tests in tests/test_eclipse_*.mjs, covering every setup in the mock-up (your desk, two monitors, monitor + TV, one screen) and bad/missing `suite` data.
- Against the mock, in a real browser (Playwright in a temp folder outside the repo), screenshot at 2560x1440 and 1080x1920 with suite data for each role and setup; also a combined check: render each screen of the "your desk" setup at its own size and lay the screenshots side by side to confirm the eclipse lines up across the frame. Look at every screenshot yourself and fix what's wrong. Measure fps headed for 10 s at 2560x1440 on both quality tiers. Do not commit screenshots.
- `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest` pass.

Commit: `feat: Eclipse look: album-coloured space, lyrics and cover across your screens` (plus `test:` commits as needed).
Final message: what you built, how to run it, test results with fps numbers, Requested changes.
