# Task: cursor

Branch: `cursor` (rename your worktree's branch if needed: `git branch -m cursor`).

Owns: web/shared/cursor.js (new), tests/test_cursor.mjs (new), and in each of the six views (web/views/kinetic, bubbles, constellation, album, ribbon, neon) only the lines needed to remove any permanent cursor hiding and to call the shared helper. Change nothing else in the views.

Problem: at least one view hides the mouse cursor permanently (`cursor: none`), so the mouse disappears for good over that monitor.

Wanted, in every view: the cursor is visible on load and whenever the mouse moves; it hides only after 2 s with no mouse movement over that window, and shows again at once on any movement (mousemove, mousedown, wheel). Leaving the window clears the timer.

- web/shared/cursor.js: ES module exporting `autoHideCursor({ idleMs = 2000, target = document.documentElement } = {})`. It toggles a class (`cursor-idle`) on the target and injects one style rule (`.cursor-idle, .cursor-idle * { cursor: none !important; }`). It also dispatches a `afterglow:idle` CustomEvent on window with `detail: { idle: true|false }` on each change, and returns `{ isIdle(), dispose() }`, so a view can later fade its own controls with the same timer. `idleMs` is overridable per call. No dependencies. Safe to import in Node (no top-level DOM access).
- Each view: import it by relative path (../../shared/cursor.js) and call it once at start-up. Remove every `cursor: none` (CSS or JS) from the views.
- tests/test_cursor.mjs (node --test) with a small fake document/window and fake timers: visible at start, idle after 2 s, visible again on movement, timer restarts, dispose removes listeners, event fired once per change.
- Check in a real browser against the mock on port 8841 (`.venv\Scripts\python mock\feed.py --port 8841`), each of the six views: computed cursor on the page body is not `none` after load and after a mouse move, is `none` 2.2 s after the last move, and returns on the next move; no console errors. Stop the mock by its port only.

Run `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest` before committing (one mock test, test_control_endpoint, is known to be flaky and is being fixed elsewhere; rerun if only that one fails).
