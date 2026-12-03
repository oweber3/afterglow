# Packaging: the Windows installer

One command builds `packaging\out\Afterglow-Setup-<version>.exe` (the version is `electron/package.json`'s):

```powershell
.\packaging\build.ps1              # everything
.\packaging\build.ps1 -SkipBackend # reuse the frozen backend (only the Electron side changed)
```

Run it directly in a PowerShell window. In Windows PowerShell 5.1, redirecting its output (`*>&1`, `2>&1`, `| Out-File`) makes the tools' normal progress messages on stderr stop the build; to capture a log, use `Start-Process powershell -ArgumentList "-File packaging\build.ps1" -RedirectStandardOutput build.log -RedirectStandardError build.err -Wait -NoNewWindow` instead.

Needs Python 3.12 (`py -3.12`), Node 24, no admin rights and no code-signing certificate. The first build downloads its tools (pip packages, npm packages, the Electron zip, NSIS); later builds take about a minute. Everything it writes is git-ignored: `packaging\out\`, `packaging\.venv-build\`, `electron\build\icon.ico` and `electron\build\icon.png`.

## What it does

1. **Python build environment** `packaging\.venv-build` with the exact versions in `requirements-build.txt` (the backend's packages plus PyInstaller). Change a version there, rebuild and test to update.
2. **Web files**: a copy of `web\` holding only the files tracked by git (so nothing local or private ends up in the installer).
3. **Icon**: `make-icon.js` draws `electron\build\icon.ico` from the logo in `electron\lib\logo.js` (an arc of light on a dark rounded square), on every build, `-SkipBackend` included. It is the icon of `Afterglow.exe`, the installer, the uninstaller, the Start menu and desktop shortcuts and the backend. It also writes `electron\build\icon.png` (1024 px), the source for a future macOS app icon.
4. **Backend**: PyInstaller freezes `electron\backend_guard.py` with the `afterglow` package, its libraries and the web files into `packaging\out\backend\afterglow-backend\` (one folder, starts faster than one file); recipe in `afterglow-backend.spec`. A quick `--help` run checks that it starts.
5. **App and installer**: electron-builder (settings in the `build` section of `electron\package.json`) packages the Electron app with the frozen backend in `resources\backend\` and writes the NSIS installer. `electron\build\installer.nsh` removes the "Launch at Windows startup" entry on uninstall.

## The installed app

| | |
|---|---|
| Installs to | `%LOCALAPPDATA%\Programs\Afterglow` (per user, no admin rights; one-click install, then it opens) |
| Shortcuts | Start menu and desktop, "Afterglow" |
| Settings | `%APPDATA%\Afterglow\config.json` (also Electron's own browser data, in the same folder) |
| Caches | `%LOCALAPPDATA%\Afterglow` |
| Backend | `resources\backend\afterglow-backend.exe backend --port N --config <settings file>`, started hidden by the app, stops when the app goes away |
| Startup | "Launch at Windows startup" registers `<install folder>\Afterglow.exe --launched-at-login` |
| Uninstall | Installed apps → Afterglow, or `"%LOCALAPPDATA%\Programs\Afterglow\Uninstall Afterglow.exe"`; keeps settings and caches |

The setup file is unsigned: Windows SmartScreen shows "Windows protected your PC". Click **More info** → **Run anyway**, and only for a file you built yourself or trust.

There is no mock feed in the installed app. To try it against the mock, start the mock from a development copy first and point the app at it (it then uses that server instead of starting its own backend):

```powershell
.venv\Scripts\python mock\feed.py --port 8913          # in the repo, leave it running
$env:AFTERGLOW_PORT = "8913"; $env:AFTERGLOW_QUIT_AFTER_MS = "60000"
& "$env:LOCALAPPDATA\Programs\Afterglow\Afterglow.exe"
```

## Testing a build

```powershell
.\packaging\test-install.ps1     # newest setup file in packaging\out; ports 8913 (mock) and 8914 (backend)
```

It installs silently into a temporary folder, starts the bundled backend alone with `APPDATA` / `LOCALAPPDATA` pointed at temporary folders (checks that it serves the pages and reads and writes the per-user `config.json`, never one in the install folder), runs the installed app against the mock in full screen for about 20 seconds and then with its home window for about 8 (it quits by itself; checks that its own preferences land in the per-user `config.json`), uninstalls silently and checks that the folder, shortcuts, Installed apps entry and startup entry are gone. It removes anything it left behind and prints where its logs are. It needs the development `.venv` (for the mock) and must not run while the installed Afterglow is open.

The same steps by hand:

```powershell
$setup = (Get-ChildItem packaging\out\Afterglow-Setup-*.exe)[0].FullName
$dir = "$env:TEMP\afterglow-try"
Start-Process $setup -ArgumentList "/S", "/D=$dir" -Wait          # /D= last, unquoted
# ... try it (see above) ...
Start-Process "$dir\Uninstall Afterglow.exe" -ArgumentList "/S" -Wait
```

What only a person can check: the SmartScreen prompt and the normal (not silent) install, the app with real Apple Music, and "Launch at Windows startup" across a sign-out and sign-in (the tests never turn it on).
