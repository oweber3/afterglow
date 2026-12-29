# Task: docs-update

Branch: `docs-update`. Owns: `README.md` and `electron/README.md`. Nothing else (not electron/overlay/README.md, which another task is updating; not docs/).

Read first: docs/agents/overnight-common.md, then `git log --oneline -40` on main and the merge commits from tonight (each "Merge ..." commit message summarises a task), docs/agents/*.md specs named in those merges, README.md, electron/README.md, packaging/README.md, tests/perf/README.md, tests/latency/README.md, docs/mac-port.md, and the code where you need to confirm a fact.

Bring both READMEs up to date with everything merged tonight, accurately and briefly, in the existing style (plain, short sentences). Check every claim against the code. Do not rename or remove anything in "Message format v1" (you may add the fields that were added tonight if a task forgot them, marked "(added)").

Known gaps to fix (find any others):
- README top "Status" line and the Roadmap: the glow overlay exists (orbit and pulse), and so do the home window, installer, customization options. Update both.
- Requirements: Python is needed only for the development setup, not for the installed app.
- Setup and run / Desktop app: the app now opens a home window first ("Start full screen"); Esc or the corner "Exit full screen" control returns to it; `npm start` against the real backend keeps going straight to full screen until the "Start in full screen" setting is changed once (check electron/main.js / lib/appstate.js for the exact rule); the new Ctrl+Alt+F hotkey.
- Install section (added by the installer task): check it is complete and points at packaging/README.md.
- `config.json` location: repo root in development, `%APPDATA%\Afterglow\config.json` for the installed app; the `desktop_app` key (written by the app only).
- `audio` message: capture now runs only while at least one client is connected AND a song is loaded (track not null) (afterglow/server.py `create_app`); say so.
- `status` message: the added fields `playing`, `apple_music_open`, `apple_music_installed` (check they are documented).
- Tests section: add the latency test (tests/latency), performance measurements (tests/perf), visual tests (tests/visual), with one line each and a pointer to their READMEs.
- Project layout: add `afterglow/platform/`, `packaging/`, `electron/home/`, `tests/perf`, `tests/latency`, `tests/visual`, `docs/mac-port.md`; `web/shared/framecap.js` and `prefs.js`.
- A short "Mac" paragraph pointing to docs/mac-port.md (not supported yet; plan there).
- electron/README.md: the settings window contents (new rows: text size, accent colour, place card, glow presets, start in full screen, closing quits), the home window, Esc/exit control, Ctrl+Alt+F, the tray changes, the packaged backend and per-user config (Backend section and Files list), and remove anything now wrong (e.g. "opens a full-screen view on each monitor" at start).

No code changes. Commit only the two READMEs. In your report list each section you changed and anything you found that looks wrong in the code (as "Requested changes").
