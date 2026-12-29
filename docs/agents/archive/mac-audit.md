# Task: mac-audit

Branch: `mac-audit`. Owns: a new `docs/mac-port.md`. Nothing else. Read-only investigation: do not change any code.

Read first: docs/agents/overnight-common.md, README.md, electron/README.md, then the whole codebase as needed (afterglow/, electron/, web/, mock/, tools/, run.ps1, requirements*.txt, tests/).

The owner will eventually run Afterglow on a Mac (Apple Music on macOS). He was told "it all has to be run on a Mac"; that is only partly true. Write `docs/mac-port.md`, in plain language for a non-engineer, short, with exact steps, covering:

1. **What already works on any computer** (views, shared browser modules, lyric lookup, the clock, protocol, server, mock, most tests): list it, with evidence (no Windows-only imports or APIs).
2. **Every Windows-only piece**, file by file and function by function: reading the now-playing track and position (Windows media controls, `winsdk`/`winrt` or whatever is used), album art thumbnails, system audio capture (WASAPI loopback), monitor detection (EDID, Win32 APIs), config/cache paths (`%LOCALAPPDATA%`), launch at startup, Electron specifics (window flags, taskbar, tray, hotkeys like Ctrl+Alt), `run.ps1`, the installer (if `packaging/` exists by the time you read), tests that only run on Windows. For each: what the macOS equivalent is (e.g. Apple Music via AppleScript/`osascript` or the MediaRemote private framework, with their trade-offs; system audio via ScreenCaptureKit or a virtual audio device such as BlackHole, needing a permission prompt; monitors via Electron's `screen` API or CoreGraphics), how hard it is, and what it needs (permissions, signing).
3. **What can be prepared on the Windows PC now** without a Mac, and what can only be done and tested on a Mac. Propose a concrete code structure: a small platform boundary (for example `afterglow/platform/` with a `windows` implementation of a media reader, audio capture, monitor list and paths, and the rest of the backend importing only the interface), the exact files that would move, and the tests that would prove the Windows behaviour is unchanged. Estimate the size of that refactor.
4. **Step-by-step for the owner on the Mac** (install Python 3.12 and Node 24, clone, venv, run the mock and the views in a browser to see that the shared parts work, then what the Mac-specific work involves), and what a Mac build and its signing/notarization need (an Apple Developer account for distribution; unsigned local builds and how Gatekeeper treats them).

Keep it accurate: check each claim against the code (cite file paths). Say plainly where you are unsure. No port needed. Commit only docs/mac-port.md.
