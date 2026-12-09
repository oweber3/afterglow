# Task: eclipse-wiring

You work in your own checkout of branch `feat/eclipse-look` (already prepared for you). Make a branch `feat/eclipse-wiring` from it and commit there. Never push. Port for anything you start: 8931.

Python setup in your checkout: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`. Electron tests: `npm test` in electron/ (run `npm ci` there first if node_modules is missing).

Read first: CLAUDE.md, docs/agents/eclipse-contract.md (the spec you implement; follow it exactly), and how the Map view was registered: `git show 491e859^2 --stat` and its diffs to electron/lib/views.js, afterglow/protocol.py, mock/feed.py, web/shared/controlbar.js, web/shared/data/viewoptions.json, electron/settings/renderer/model.mjs, electron/settings/renderer/viewoptions.mjs, electron/home/renderer/model.mjs, electron/home/renderer/previews.mjs, electron/home/renderer/look.css and the tests they touched.

## Owns
Everything outside web/views/eclipse/ that Eclipse needs. In particular:
- Registration of the `eclipse` view everywhere Map is registered (view lists, labels, settings and Home models, Home preview tile, protocol, mock, controlbar cycle, README's view list and option table, tests that list every view). Place it right after `map` in every list. Home tile colours: `#ff8a5c`, `#c2452d`, `#2a0906`.
- The `eclipse_flow` option in web/shared/data/viewoptions.json, exactly as in the contract, plus whatever config/README entries options need (follow `map_tilted`).
- A new pure module electron/lib/suite.js: `assignRoles(displays)` (the Roles section of the contract) and `isTvDisplay(display)`, plus `suiteParam(entries, monitorId)` that builds the JSON for the URL. Unit tests in electron/test/suite.test.js covering: 1, 2 and 3 screens, a portrait screen, primary not showing Eclipse, all portrait, a TV by name, a TV by size, ties.
- Wiring in electron/lib/views.js / electron/lib/windows.js (or controller.js, whichever is cleanest) so each window showing `eclipse` gets the `&suite=` parameter described in the contract, and the URL changes only when that window's suite data changes. Monitor names and physical sizes: use what the layout/`monitors` message already carries (`name`, `physical`); if the physical size in inches is not available, only use the name rule and say so in your final message.
- Tests for the URL wiring (electron/test/), and update any test that enumerates views.

Do NOT create or edit anything under web/views/eclipse/ (another task builds the view at the same time). Do not change docs/agents/eclipse-contract.md. If the contract can't be implemented as written, stop and explain why in your final message instead of changing it.

## Done means
- `npm test` in electron/, `node --test tests/test_*.mjs` and `.venv\Scripts\python -m pytest` all pass.
- Commit(s) on `feat/eclipse-wiring`: `feat: Eclipse, a look that spreads across your screens` for the registration, plus any `test:`/`refactor:` commits you need.
- Final message: what you built, test results, anything in the contract you could not do, Requested changes.
