# Task: visual-tests

Branch: `visual-tests` (rename your worktree's branch if needed: `git branch -m visual-tests`).

Owns: tests/visual/ (including its own package.json for Playwright). Nothing else.

- Playwright: start mock/feed.py, then load every view in web/views/ at 2560x1440 and 1080x1920 at fixed mock positions (instrumental intro, mid-line, gap, a line naming a place, a track change) and compare screenshots against baselines committed in tests/visual/. Read mock/README.md for how to control the mock; if it can't be put at a fixed position deterministically, list what you need under "Requested changes" and work around it (e.g. freeze Date.now in the page).
- Also check: no console errors, the page reconnects after the mock restarts, and every lyrics status renders sensibly.
- Views that don't exist yet are skipped, not failed. One command runs everything; document it in tests/visual/README.md.
- Baselines contain only mock data (made-up lyrics, solid-color art).
