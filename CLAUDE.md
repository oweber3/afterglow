# Afterglow: rules for every session
- Message format v1 in README.md is the contract. Fields may be added, never renamed or removed.
- You own ONLY the files named in your task. Never create or edit anything else. If you need a change elsewhere, write it up under "Requested changes" in your final message.
- Off limits unless you own them: every existing file in afterglow/ (smtc, clock, color, protocol, server, engine, config, monitors, trackinfo, __main__, __init__), tests/test_core.py, tools/measure_drift.py, run.ps1, web/test/, web/shared/client.js, web/shared/timing.js, web/shared/afterglow-client.js, mock/, README.md, .gitignore, requirements-dev.txt.
- Never commit docs/reference/, album art, cached lyrics, or real song lyrics. Test data uses original, made-up lyrics.
- Windows 11, Python 3.12+ (venv in .venv per worktree: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install -r requirements-dev.txt`), Node 24.
- Layout: the Python backend package is afterglow/ at the repo root. Python tests are tests/test_*.py (pytest). JavaScript tests are tests/test_*.mjs (node --test). Browser code is under web/.
- Include tests. Run them before committing. Commit when done, with a clear message. Never push.
- Final message: what you built, how to run it, test results, requested changes.
