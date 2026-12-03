# Afterglow: rules for every session
- Message format v1 in README.md is the contract. Fields and message types may be added, never renamed or removed.
- You own ONLY the files named in your task. Never create or edit anything else. If you need a change elsewhere, write it up under "Requested changes" in your final message.
- Step 1 (the backend core) has passed. Its files (afterglow/, tests/test_core.py, tools/, run.ps1, web/test/, README.md) are ordinary project files now: editable by whichever task is given them, off limits to every other task.
- Never commit docs/reference/, album art, cached lyrics, or real song lyrics. Test data uses original, made-up lyrics.
- Windows 11, Python 3.12+ (venv in .venv per worktree: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`), Node 24.
- Layout: the Python backend package is afterglow/ at the repo root. Python tests are tests/test_*.py (pytest). JavaScript tests are tests/test_*.mjs (node --test). Browser code is under web/ (views in web/views/<name>/, shared modules in web/shared/). The desktop app is electron/ (tests: `npm test` there). The mock feed is mock/feed.py.
- Port 8765 belongs to the real backend. Tests and development use other ports, and stop what they start by port, never by killing all python or electron processes.
- Include tests. Run them before committing. Commit when done, with a clear message. Never push.
- Final message: what you built, how to run it, test results, requested changes.
