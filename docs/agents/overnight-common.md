# Overnight run: rules for every task

These apply to every task spec written for the overnight run (on top of CLAUDE.md). The owner is asleep: make every decision yourself, write it down in your report, and carry on. Never ask a question and wait.

## Setup in your worktree
- Rename your branch to the task name first: `git branch -m <task-name>`.
- Python: `py -3.12 -m venv .venv` then `.venv\Scripts\python -m pip install -r requirements-dev.txt` (in your worktree, not the main checkout).
- Electron: `cd electron; npm install` if you need to run it. Visual / Playwright folders: `npm install` there (Chromium is already downloaded for this user; `npx playwright install chromium` only if it is missing).
- Never edit anything in the main checkout (`C:\Users\pecka\OneDrive\Documents\GitHub\afterglow` itself); work only in your worktree.

## Ports and processes
- Port 8765 belongs to the owner's real app. Never start, stop, connect to or probe anything on it.
- Use only the ports named in your spec. Stop what you started by its port or its PID, never by killing all python, node or electron processes.
- Leave nothing running when you finish (check with `netstat -ano | findstr :<port>`).

## The desktop app (Electron)
- It holds a single-instance lock: only one copy of the Afterglow Electron app can run on this PC at a time, and other tasks may be running it. Before you start it, check `tasklist /FI "IMAGENAME eq electron.exe"`; if a copy is running that you did not start, wait a minute and try again (up to 15 minutes), then give up on that check and say so. Never end someone else's Electron process.
- Always run it against the mock on your own port (`$env:AFTERGLOW_MOCK="1"; $env:AFTERGLOW_PORT="<port>"`) and with `$env:AFTERGLOW_QUIT_AFTER_MS` set (at most 180000), so it covers the monitors only briefly and always quits by itself. Never run it against the real backend and never on 8765.
- Playwright can drive it (`_electron.launch` from the `playwright` package) when you need screenshots of its windows.

## Browsers and measuring
- Headless Chromium is software-rendered and runs requestAnimationFrame on a timer: its frame rates and CPU numbers are meaningless. Anything about frame rate, CPU or GPU is measured HEADED. Screenshots for appearance can be headless.
- The owner's monitors run at 240 Hz; a headed browser on them does too.
- Screenshots for checking appearance are taken at exactly 2560x1440 and 1080x1920 (deviceScaleFactor 1). Look at them yourself. Never commit screenshots; keep them in a temp folder outside the repo.

## Do not
- Push, publish, or contact any outside service beyond what the app already does.
- Control Apple Music (no play, pause, skip, seek), unless your spec gives a narrow exception.
- Touch the owner's `config.json`, anything under `%LOCALAPPDATA%\Afterglow`, or the folders next to the repo. If you run the real backend (only if your spec says so), set `LOCALAPPDATA` to a temp folder for that process so its caches go there.
- Change the kinetic view's design, revive the "living cover" idea, add any new unofficial data source, or start the Mac port or local lyric alignment.
- Rename or remove anything in message format v1 (README.md). Adding fields or message types is fine when your spec allows it.

## Finishing
- Run every suite that could be affected (`.venv\Scripts\python -m pytest`, `node --test tests/test_*.mjs`, `cd electron; npm test`) and say the counts. All must pass.
- Commit only the files you own, by explicit path, with a clear message. Do not merge into main; the orchestrator does that.
- Final message, short and plain: what you built, how to run it, what you checked and how (numbers, screenshots looked at), test counts, anything you are unsure of, and "Requested changes" for files you do not own.
