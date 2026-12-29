# Task: motion-cover

This brief is written for any coding agent (Claude, Codex, Gemini). Read CLAUDE.md in the repo root first: its rules apply to you. The most important ones: you own ONLY the files named below; never merge into `main`; never push; commit on your own branch and hand back a report.

## Where to work
Work in your own git worktree and branch, never in the main checkout (other agents are working there):
```
git worktree add ..\afterglow-motion-cover -b motion-cover main
cd ..\afterglow-motion-cover
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements-dev.txt
```
Branch: `motion-cover`. When done, commit there and stop. The orchestrator checks the branch and merges it.

## What you own
web/views/album/ (every file in it). Nothing else. Do not edit web/shared/, afterglow/, electron/, mock/, tests/, README.md or anything under docs/ (other agents own those right now). If you need a change elsewhere, do not make it: describe it under "Requested changes" in your final report.

## Background
Afterglow is a Windows app that shows the song playing in Apple Music on several monitors. The album view (web/views/album/: index.html, album.css, album.js, motion.js) is a full-screen "now playing" page: cover art with a soft glow, title, artist, progress bar, playback controls, a lyrics panel and a toolbar. Clicking the cover expands it to fill the screen (a spring animation, with a blurred enlarged copy of the art behind it and the title and artist overlaid at the bottom); clicking again or pressing Esc collapses it. Read these first:
- web/views/album/ (all four files)
- docs/agents/views-common.md and docs/agents/motion-common.md (rules for every view: both screen sizes, 60 fps, `?still=1`, reduced motion)
- web/shared/client.js (the feed client the view already uses: `ag.track` with `art_url`, `color`, `palette`; `ag.audio` with `level` 0..1 and `beat`; `ag.playback`; `ag.settings.reduced_motion`)
- README.md, section "Message format v1" (the contract; you are not changing it)

## What the owner wants
In Apple Music, tapping the cover of some albums opens a larger cover that moves (Apple's "motion artwork"). The owner wants that feeling in Afterglow's expanded cover. Apple's real motion videos are not available to this app (Windows only gives us the still cover), so build our own: a reactive, living version of the still cover that works for every album. It is our own design; do not imitate Apple's branding or any specific Apple animation.

## What to build
A "living cover" effect for the expanded cover, rendered on the GPU from the still art:
1. Render the cover through a WebGL canvas (the art is same-origin, served at `track.art_url`, so it can be used as a texture) placed exactly where the expanded cover image is. Fall back silently to the plain image if WebGL is unavailable or the image fails to load.
2. Motion, all subtle and continuous, never seasick:
   - slow parallax/depth: a gentle drift and zoom of the image (a few percent), as if the camera were floating; a soft displacement driven by the image's own luminance so brighter areas seem to sit nearer;
   - a liquid shimmer: a very low-amplitude flow distortion that travels slowly across the art, strongest away from the centre so faces and text in the middle stay readable;
   - light: a soft sheen that sweeps across slowly, tinted with `track.color`, plus a faint vignette breathing in `track.palette` colours;
   - music reactive: overall intensity follows the smoothed `audio.level` (use the same smoothing idea as the existing breathing glow in album.js/motion.js), with a small springy push on `audio.beat` (zoom about +1 to 1.5 percent, sheen brightening, settling within about 300 ms). With no audio messages it runs on a slow gentle cycle.
   - the blurred background copy behind the expanded cover drifts slowly the other way and pulses a little with the music.
3. Track change while expanded: cross-fade the old and new cover over 600 ms (matching the existing cross-fade), with no flash of an empty canvas.
4. Normal (collapsed) cover: unchanged by default. Add a toolbar toggle "Living cover" (a small round icon button with a tooltip and aria-label, in the existing toolbar style) that also turns a much subtler version of the effect on for the collapsed cover. Remember the choice in localStorage per monitor, the same way the Lyrics pill does.
5. Paused: the effect eases to a near standstill within about a second (the existing paused dimming stays). `?still=1`: frozen at a fixed phase, so screenshots are repeatable. Reduced motion (`settings.reduced_motion`, the CSS media query, or `?motion=reduced`): no effect at all, plain image.
6. Performance: 60 fps at 2560x1440 with the lyrics panel open, on an ordinary GPU; render the canvas at the displayed size times devicePixelRatio (cap at 2), stop the render loop entirely when the page is hidden or the effect is off, and release textures on track change. No new dependencies: plain WebGL (or WebGL2) and ES modules, no build step, no npm packages.
7. Everything already in the view keeps working: controls, seek bar, lyrics panel, toolbar, idle fade after 3 s, keyboard keys, expand/collapse with click and Esc, cover cross-fade, breathing glow.

## A hook for real motion video later (do not fetch anything now)
Structure the code so the expanded cover's media comes from one small function, e.g. `coverMediaFor(track)` returning `{ kind: "living", imageUrl }` today. If a track ever carries an optional `motion_url` field (a looping video the backend might supply later), return `{ kind: "video", url }` and show it in a muted, looping, inline `<video>` in place of the canvas, falling back to the living cover if it fails to play. Implement and test that path with a local test video only (generate one yourself or use a data/blob URL; do not download anything from Apple or any other service, and do not add any network calls).

## Checking your work
- Run the mock feed from your worktree on port 8861: `.venv\Scripts\python mock\feed.py --port 8861`, then open http://127.0.0.1:8861/views/album/ . The mock sends audio at 30 Hz with a beat every 500 ms and solid-colour placeholder art; a solid colour shows almost nothing through a distortion effect, so for visual checks also point the view at a real picture: drop any image you generate yourself (a gradient with shapes and text) into the mock's art for a test run, or temporarily override the texture URL from the browser console. Do not commit test images, and never commit real album art.
- Drive the mock with `POST /mock/control` (see mock/README.md): track change, pause, playing.
- Use a real browser (Playwright installed in a temp folder outside the repo is fine) at exactly 2560x1440 and 1080x1920: collapsed, expanded, expanded with the lyrics panel open, track change while expanded, paused, `?still=1`, `?motion=reduced`, WebGL disabled (fallback), and the video path. Look at the screenshots. No console errors.
- Measure frame rate in a HEADED browser at 2560x1440 for 10 s with the effect running (headless is software-rendered and meaningless): report average fps and the share of frames over 33 ms.
- Run the repo's tests from your worktree to make sure nothing else broke: `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest`.
- Stop your mock when done by killing only the process listening on port 8861. Never kill python or node processes broadly, and never use port 8765 (the real app).

## Final report
What you built, how to see it, what you checked and what you did not, frame-rate numbers, known limitations, and "Requested changes" for anything outside web/views/album/. Note: the visual-test baselines for the album view will need regenerating by the orchestrator; do not touch tests/visual/.
