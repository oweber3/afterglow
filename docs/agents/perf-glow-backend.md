# Task: perf-glow-backend

Branch: `perf-glow-backend`. Owns: `afterglow/audio.py`, `tests/test_audio.py`. Nothing else. The overlay part (item 1 below) moved to the glow-polish task: do NOT change electron/overlay/ and skip item 1. If you need a change in engine.py or server.py, describe it exactly under "Requested changes". Use `npm run backend` from tests/perf for before/after numbers.

Read first: docs/agents/overnight-common.md, docs/agents/overnight-orchestrator.md section 1, electron/overlay/README.md and all of electron/overlay/, afterglow/audio.py, afterglow/server.py and afterglow/engine.py (read only: how audio capture is started and stopped), tests/perf/README.md.

Goal: the glow overlay and the backend use as little processor, graphics and memory as they can without the glow looking or reacting any differently.

## Measured on this PC (desktop app against the mock, 60 s; % of one core)
- Each glow overlay window: main thread 1.6% busy, renderer process 4.6%, 61 style recalcs/s, 60 painted frames/s, about 45 MB. Three overlays (one per monitor). The whole app's GPU process: about 60% of a core and 0.9-1.2 GB private memory (views plus overlays).
- Backend (real, idle: nothing playing): no client 0.13% CPU / 46 MB private; **with one client connected: 0.77% CPU but 409 MB private** (working set 90 MB). Something allocates a lot when the first client connects; probably audio capture. Not confirmed.

## What to look at
1. The overlay: does it paint 60 frames a second even when the glow is static (paused, silence, glow off, or a monitor whose overlay shows nothing)? If so, stop rendering when nothing changes (and resume instantly when it does). Check how much of its cost is the GPU (a large full-screen transparent window re-composited every frame is expensive: if the glow is only a border, make sure only the border area is drawn/updated). Keep its existing 60 fps cap.
2. Backend memory on client connect: find out what makes private memory jump to about 400 MB (use tracemalloc or the process's memory over time; compare with `audio_enabled: false` via a temp config). If it is audio capture buffers or a library's allocation, reduce it if that is safe; if it is just reserved, not committed-and-used memory, say so with evidence.
3. Audio capture running when nothing needs it: today it runs while at least one client is connected. Views that do not use `audio` messages still count as clients. Find which clients actually use audio (the overlay does; check which views do by searching web/views for `onAudio`/`"audio"`) and report whether a cheap protocol-compatible way to capture only when needed exists (for example a client message opting out, or capturing only while something is playing). If the change belongs in engine.py or server.py, describe it exactly under "Requested changes" rather than editing those files; you may implement the audio.py side (e.g. a pause/resume API) with tests.
4. Measure before and after: `cd tests/perf; npm install; npm run app` and `npm run backend` (ports 8900, 8902, 8903, 9300, 9301; if another task is running the tool or the Electron app, wait and retry; never run two copies at once). Put both tables in your report. Use port 8917 for any mock of your own.

Nothing may look or react differently: run the app against the mock (Electron rules in overnight-common.md) and compare screenshots of the glow (orbit and pulse) before and after; `cd electron; npm test` and `.venv\Scripts\python -m pytest` pass.
