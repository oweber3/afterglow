# Packaging: the Windows installer and the Mac app

Windows: `packaging\build.ps1` (below). Mac: `packaging/build.sh` ([further down](#the-mac-app)). Both freeze the backend with the same PyInstaller recipe (`afterglow-backend.spec`) and package the app with electron-builder (the `build` section of `electron/package.json`).

## The Windows installer

One command builds `packaging\out\Afterglow-Setup-<version>.exe` (the version is `electron/package.json`'s):

```powershell
.\packaging\build.ps1              # everything
.\packaging\build.ps1 -SkipBackend # reuse the frozen backend (only the Electron side changed)
.\packaging\build.ps1 -Version 0.0.1 # stamp another version, to try updates ("Trying an update" below)
```

Run it directly in a PowerShell window. In Windows PowerShell 5.1, redirecting its output (`*>&1`, `2>&1`, `| Out-File`) makes the tools' normal progress messages on stderr stop the build; to capture a log, use `Start-Process powershell -ArgumentList "-File packaging\build.ps1" -RedirectStandardOutput build.log -RedirectStandardError build.err -Wait -NoNewWindow` instead.

Needs Python 3.12 (`py -3.12`), Node 24, no admin rights and no code-signing certificate. The first build downloads its tools (pip packages, npm packages, the Electron zip, NSIS); later builds take about a minute. Everything it writes is git-ignored: `packaging\out\`, `packaging\.venv-build\`, `electron\build\icon.ico` and `electron\build\icon.png`.

### What it does

1. **Python build environment** `packaging\.venv-build` with the exact versions in `requirements-build.txt` (the backend's packages plus PyInstaller). Change a version there, rebuild and test to update.
2. **Web files**: a copy of `web\` holding only the files tracked by git (so nothing local or private ends up in the installer).
3. **Icon**: `make-icon.js` draws `electron\build\icon.ico` from the logo in `electron\lib\logo.js` (an arc of light on a dark rounded square), on every build, `-SkipBackend` included. It is the icon of `Afterglow.exe`, the installer, the uninstaller, the Start menu and desktop shortcuts and the backend. It also writes `electron\build\icon.png` (1024 px), the source for a future macOS app icon.
4. **Backend**: PyInstaller freezes `electron\backend_guard.py` with the `afterglow` package, its libraries and the web files into `packaging\out\backend\afterglow-backend\` (one folder, starts faster than one file); recipe in `afterglow-backend.spec`. A quick `--help` run checks that it starts.
5. **What's new**: `whatsnew.mjs <version>` writes `electron\whatsnew.json` (git-ignored): for every `v*` tag, and for the version being built, the hand-written lines in `packaging\highlights.json`, or without them the first 4 `feat:` subjects since the tag before (1 `fix:` when there is no feat), plus how many other feat / fix / perf changes the release page lists (docs/VERSIONING.md). A version with features but no highlights gets a `::warning::` line, never a failed build. It needs the tags and history, so every workflow that builds checks out with `fetch-depth: 0`; with no tags it stops the build. Build scripts run it on every build (Mac too); outside a git checkout it is skipped and the app has no notes.
6. **App and installer**: electron-builder (settings in the `build` section of `electron\package.json`) packages the Electron app with the frozen backend in `resources\backend\` and writes the NSIS installer. `electron\build\installer.nsh` removes the "Launch at Windows startup" entry on uninstall, and the updater's folder with the update that was waiting to install (`%LOCALAPPDATA%\afterglow-electron-updater`); settings, caches and logs are kept.

### The installed app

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
$env:AFTERGLOW_MOCK = "1"; $env:AFTERGLOW_PORT = "8913"; $env:AFTERGLOW_QUIT_AFTER_MS = "60000"
& "$env:LOCALAPPDATA\Programs\Afterglow\Afterglow.exe"
```

### Testing a build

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

## Publishing a release

Releases are automatic: pushing `main` runs `.github/workflows/release.yml`,
which tests, picks the version from the commit messages, builds the Windows
installer and both Mac disk images on GitHub's machines and publishes the release (see "Branches, bugs and
releases" in CLAUDE.md). Which version that is comes from
`packaging/semrel-version.cjs`, a small semantic-release plugin listed in
`.releaserc.json`: it writes what semantic-release picked to `next-version.txt`,
so the workflow reads a file instead of a line of the log (the log prints every
commit subject, and a subject written to look like the version line used to win).

The website's download buttons fetch the newest release's files directly
(`https://github.com/oweber3/afterglow/releases/latest/download/<name>`), so
every release carries its installers under the same names, without the
version: **`Afterglow-Setup.exe`** (Windows), **`Afterglow-Mac.dmg`** (Apple
silicon Mac) and **`Afterglow-Mac-Intel.dmg`** (Intel Mac). release.yml renames
the builds to those names before uploading.

The two Mac images come from two jobs, because `build.sh` builds for the Mac it
runs on: `build-mac` on `macos-latest` (Apple Silicon) and `build-mac-intel` on
`macos-15-intel` (GitHub's x86_64 macOS image, which replaced the retired
`macos-13`; GitHub says it is the last Intel image, supported until about
August 2027, after which the Intel build has to go). The Intel build is the
slowest, so the release does not wait for it: the builds start while the tests
run, the release is published (once the tests passed) with the Windows and
Apple Silicon files, and the `attach-intel` job adds `Afterglow-Mac-Intel.dmg`
and `Afterglow-Mac-Intel.zip` to it a few minutes later, then reads the release
back with the manifest it just replaced and compares both files with the ones it
built, byte for byte. If the Intel build fails, the release stays without
those files and the run shows the failed job. The Intel image has not been tried
on a real Intel Mac.

### What the app's updater needs

The Windows app updates itself with electron-updater (see "Updates" in
[electron/README.md](../electron/README.md)), which reads **`latest.yml`** from
the latest release: the new version, the installer's file name, size and
SHA-512. So every release also carries `latest.yml` and
**`Afterglow-Setup.exe.blockmap`** (lets a later update download only the parts
that changed; without it the updater downloads the whole installer).

- electron-builder writes both, next to the installer, because
  `build.win.publish` in electron/package.json names this repo
  (`provider: github`); the same setting puts `resources\app-update.yml` into
  the app, which tells it where to look. build.ps1 runs it with
  `--publish never`, so electron-builder never uploads anything itself:
  semantic-release does, in release.yml's publish job, only after both builds
  succeeded.
- electron-builder names the installer `Afterglow-Setup-<version>.exe`, and
  `latest.yml` says so. release.yml runs `node packaging/updater-files.mjs
  release-files <version>`, which renames the installer and the blockmap to
  `Afterglow-Setup.exe` / `Afterglow-Setup.exe.blockmap`, rewrites
  `latest.yml` to match, and fails the release if the version, name, size or
  SHA-512 in `latest.yml` don't match the file.
- The Mac app installs updates itself (see "Updates" in electron/README.md).
  build.sh writes the app a second time as `Afterglow-<version>-<arch>-mac.zip`
  (`ditto`, which keeps the signature intact); updater-files.mjs renames them to
  **`Afterglow-Mac.zip`** / **`Afterglow-Mac-Intel.zip`** and writes
  **`latest-mac.json`** (version, and each zip's CPU, name, size and SHA-512,
  checked with the app's own parser). Publishing carries the Apple Silicon zip
  (required) and a `latest-mac.json` listing only it; release.yml's
  attach-intel job stages the Intel disk image, zip and updated manifest
  as `*.incoming`. It keeps the previous assets under `*.previous` until it
  verifies the replacements. Downloads can fail between renames. If a run
  stops during a swap, rerun the job with the same artifact to repair names
  and verify the release. An Intel Mac that finds no Intel entry waits for it for three
  hours after publishing, then (the Intel build failed) offers "Open download
  page" for that version. The Mac app asks GitHub's API for the latest release,
  then reads `latest-mac.json` from it; missing for a moment (being replaced)
  means "check again later".
- The release must stay a normal published release (not a draft or
  pre-release) on this public repo: the updater only looks at the latest one,
  with no token.

### How a release is published (and what to do when it is not)

`semantic-release` creates the release as a **draft** and uploads the six files
into it, and `node packaging/release-check.mjs publish` (`release.yml`'s publish
job) makes it a published release — but only after reading that draft back: its
own `latest-mac.json` and `latest.yml` through GitHub's asset API (a draft's
files are not on `/releases/download`), every required file under the right
name, GitHub's size — and digest, where the API returns one — against the files
it checked before uploading, and `latest-mac.json` naming the zip that is there.
It then asks GitHub to publish the draft, retries a refused request or one
GitHub accepted but did not apply (five attempts, growing pause), and reads the
release back to see `draft: false`. The issues and pull requests the release's
commits say they close (`Closes #12`) are commented on after that, not by
`@semantic-release/github` (`successCommentCondition: false` in
`.releaserc.json`: that comment would link a draft nobody can open).

Every release also carries **`SHA256SUMS.txt`**, which the local check writes from
the files it just validated: one line per required file, `<sha256>  <name>`. It is
not one of the names the site or either updater reads, so it is extra — but it is
the only record of `Afterglow-Mac.dmg`, which neither `latest.yml` nor
`latest-mac.json` mentions. The `promote` job below reads it.

If the publish step still fails while the draft is complete and the tag is
pushed, **do not delete the tag**: no later run would find anything new to
release, and the upload is fine. Publish it by hand instead:

1. GitHub > **Actions** > **Release** > **Run workflow**, branch `main`.
2. In `promote_tag`, the tag of that release: `v` and its version, for example
   `v0.4.1`. Leave it empty for a normal release run.
3. **Run workflow**. The `promote` job finds that draft, checks the same files,
   reads the draft's own `SHA256SUMS.txt` and checks every required file against
   it — GitHub's `digest` where the API returns one, the downloaded bytes where it
   does not, which is the only check `Afterglow-Mac.dmg` gets — and downloads the
   draft's Mac zip(s) and Windows installer through the asset API
   to verify their SHA-512 against `latest-mac.json` and `latest.yml` too, and
   checks GitHub's current latest release:
   if a newer release is already published, it publishes with `make_latest=false`
   (so `latest` never moves backward) and checks that tag directly instead of
   `/releases/latest`; otherwise it publishes normally and checks it is the
   newest published release. It then comments on the issues and pull requests the
   commits since the previous `v*` tag in its ancestry say they fix, and prints a
   notice if the optional Intel Mac files are not attached (`promote` skips
   attaching them, so attach the original run's `mac-intel` artifact with
   `node packaging/release-check.mjs attach-intel <that folder> <version>` if needed).
   Running it on a release that is already published changes nothing.

A draft with no `SHA256SUMS.txt` cannot be promoted at all (nothing would vouch for
its disk image), and the normal run does not publish one without it: the draft's own
copy has to list those files' hashes. That leaves a draft from before the file
existed, and the way out is the one below, deleting the draft and the tag and
running the release again.

A draft whose *files* are wrong is the other case, and the failing step says
which file: delete that draft release and the tag on GitHub, then run the
workflow again. No run deletes anything by itself.

### Trying an update

After a release that has `latest.yml` is published (check its Assets on
GitHub), see an update arrive on a Windows PC:

1. Build an older version: `.\packaging\build.ps1 -Version 0.0.1` (writes
   `packaging\out\Afterglow-Setup-0.0.1.exe`; package.json is not changed).
2. Quit Afterglow if it is running, then run that setup file. This replaces
   the installed Afterglow (your settings are kept).
3. Open Afterglow, then Settings > General: it says "Afterglow version 0.0.1".
   Within about a minute (or click **Check for updates**) it says "Downloading
   version x.y.z…", then "Version x.y.z is ready", with **Restart now**; the
   home window shows the same note and the tray menu "Restart to update to
   x.y.z".
4. Click **Restart now**. Afterglow closes, installs silently and opens again
   (give it about 20 seconds). Settings > General now shows the release's
   version. (Or quit it instead: it installs the next time Afterglow starts,
   before the window opens.)
5. Also try: untick **Install updates automatically** and repeat from step 2:
   it only says "Version x.y.z is available", with **Download update**. And
   with the network off, **Check for updates** says "Couldn't check for
   updates"; a check you didn't ask for says nothing.

What happened is in the app's log lines starting `updates:` and `updater:`
(start `Afterglow.exe` from a terminal to see them).

### Trying a Mac update

Needs two releases made after the Mac updater was added (the older app has
to have it), both signed with the certificate below. On the Mac:

1. Install the older one: download `Afterglow-Mac.dmg` from its release page
   (Releases on GitHub, not the latest), drag Afterglow to Applications, open
   it (System Settings > Privacy & Security > **Open Anyway** the first time).
2. Grant its permissions: let it control Music (play something), and allow
   audio capture if it asks. Check System Settings > Privacy & Security >
   Automation shows Afterglow > Music on.
3. Settings > General shows the old version; within a minute (or **Check for
   updates**) it says "Downloading version x.y.z…", then "Version x.y.z is
   ready", with **Restart now** (the home window and the menu bar menu say it
   too).
4. Click **Restart now**. Afterglow closes and opens again within a few
   seconds; Settings > General shows the new version. No Open Anyway this
   time, and Music keeps working with no new permission prompt.
5. Also try: untick **Install updates automatically**, then Quit when an
   update is ready: the next start is the new version. Run it from the disk
   image (not copied): Settings says it has to be in Applications, with
   **Open download page**.

What happened is in `~/Library/Caches/com.afterglow.desktop.update/update.log`
and in the app's `updates:` log lines (`open -n /Applications/Afterglow.app
--stdout /tmp/afterglow.log`). To check a build's signature:
`codesign -d -r- /Applications/Afterglow.app` must show `certificate root`
or `certificate leaf`, not `cdhash`.

### Mac signing certificate

macOS keeps an app's permissions (controlling Music, audio capture) only while
its signature says it is the same app. An ad-hoc signature names the exact
build, so every update used to lose them. Signed with one certificate, every
version is "the same app", and the Mac updater installs only versions signed
with it. A paid Apple Developer ID isn't needed for this: a free self-signed
certificate does it (macOS still asks for **Open Anyway** once, on the first
download; updates installed by the app itself don't, because nothing quarantines
them).

One-time setup, on the Windows PC:

1. `powershell -ExecutionPolicy Bypass -File packaging\make-mac-cert.ps1`. It
   writes `%USERPROFILE%\Afterglow-mac-signing\` (outside the repository): the
   certificate with its key (`afterglow-mac-signing.p12`, valid 25 years), its
   password, and the text for GitHub; and it prints what goes where.
2. On GitHub: the repository > Settings > Secrets and variables > Actions >
   New repository secret: `MAC_CERT_P12_BASE64` (the text it copied to the
   clipboard) and `MAC_CERT_PASSWORD` (the password it printed).
3. Save the `.p12` and the password in a password manager, then delete the
   folder's text file. Never commit any of them.

build.sh then imports it into a temporary keychain and signs through
`packaging/mac-sign.js` (electron-builder's `mac.sign` hook: electron-builder
won't pick an untrusted identity itself, codesign signs with it fine); the
build fails if the result isn't certificate-signed. Without the secrets (a
local build, a fork) it signs ad hoc as before. The first release signed with
the certificate asks for the permissions once more (the old ad-hoc copy can't
vouch for it); after that they stay. Losing the certificate means doing that
once more, with a new one (`make-mac-cert.ps1 -Force`), and that one update has
to be downloaded by hand.

To try an installer before releasing, run the "Windows build" workflow by hand
from the Actions tab on any branch, then download its `windows-installer`
artifact (`gh run download <run id> --name windows-installer`). For the Mac,
the "Mac build" workflow (`.github/workflows/mac-build.yml`) does the same with
both disk images: artifacts `mac-apple-silicon` and `mac-intel`
(`gh workflow run "Mac build" --ref <branch>`, then
`gh run download <run id> --name mac-intel`).

## Afterglow Dev (the develop branch, installed)

A second app, **Afterglow Dev**, for trying what is on `develop` day to day without releasing it. It installs next to Afterglow and keeps everything apart: its own install folder, shortcuts and uninstall entry, its settings in `%APPDATA%\Afterglow Dev\config.json` (it starts with the first-time setup), its backend on port 8766 (Afterglow keeps 8765), and its own "Launch at Windows startup" entry. The window shows a "Dev build" tag. Both can run at once, but the global hotkeys belong to whichever started first.

- **Built** by `.github/workflows/dev-build.yml` on every push to `develop`: all tests, then `build.ps1 -Channel dev -Version X.Y.Z-dev.N` (one patch above the latest release, N = the run number, so every build is newer than the last). `packaging/dev-config.mjs` makes its electron-builder config from the normal one.
- **Published** to the `dev-build` prerelease on GitHub, replacing its files each time: `Afterglow-Dev-Setup.exe`, its `.blockmap` and `dev.yml` (electron-builder names the updater file after the `-dev` in the version). A prerelease is never the latest release, so the site's download buttons and the normal app's updater never see it.
- **First install:** https://github.com/oweber3/afterglow/releases/download/dev-build/Afterglow-Dev-Setup.exe (Windows SmartScreen warns, as for the normal installer: More info > Run anyway). After that it updates itself like Afterglow does.
- **Locally:** `.\packaging\build.ps1 -Channel dev -Version 0.2.1-dev.1` (add `-SkipBackend` to reuse the last frozen backend).

**On the Mac (Apple Silicon).** The same workflow builds **Afterglow Dev.app** at the same time (job `build-mac`: `./packaging/build.sh --channel dev --version X.Y.Z-dev.N`, the same version as Windows), signed with the Afterglow certificate like releases (the `MAC_CERT_*` secrets; ad hoc without them). It has its own bundle id (`com.afterglow.desktop.dev`), so macOS keeps its permissions apart from Afterglow's, and its own settings and port as on Windows.

- **Published** by job `publish-mac`, only once the Windows job passed the tests and published: `Afterglow-Dev-Mac.dmg` (first install), `Afterglow-Dev-Mac.zip` and `dev-mac.json` (written by `node packaging/updater-files.mjs --mac-dev`), on the same `dev-build` prerelease. None of these names is a release's, and nothing else reads them. The zip goes up before `dev-mac.json`; a Mac Dev app that checks in between finds a file that doesn't match and simply tries again at its next check. A re-run of an older run's job never replaces a newer build: both dev jobs ask GitHub with `node packaging/release-check.mjs dev-publish` (the Mac adds `--manifest dev-mac.json`) and compare run numbers, so `0.2.1-dev.100` is newer than `0.2.2-dev.99`, and a manifest that could not be read fails the run instead of looking like a first publish. A manifest that is gone while the build's own files are there is the same failure, not a first publish: that page is a newer run mid upload (`gh release upload --clobber` removes `dev.yml` / `dev-mac.json` before putting it back) or one whose manifest upload failed, so an older run does not publish over it. `Afterglow-Dev-Setup.exe`, `Afterglow-Dev-Mac.zip` and `Afterglow-Dev-Mac.dmg` all count as that build's files.
- **If the Mac build fails**, Windows is published all the same; the prerelease keeps the last Mac build, and the Mac Dev app stays on it until a later build succeeds.
- **Updates:** the Mac Dev app reads `dev-mac.json` (never the latest release) and installs the zip itself, exactly as Afterglow does with a release ("Updates" in `electron/README.md`); its downloads go to `~/Library/Caches/com.afterglow.desktop.update-dev`. Afterglow itself never looks at the prerelease.
- **First install:** https://github.com/oweber3/afterglow/releases/download/dev-build/Afterglow-Dev-Mac.dmg. Open it, drag **Afterglow Dev** to Applications, and open it from there (the first time: System Settings > Privacy & Security > **Open Anyway**, as for Afterglow). Only a copy in Applications updates itself.
- **No Intel Mac Dev build** (it would add the slowest job to every push); an Intel Mac uses releases.
- **Locally:** `./packaging/build.sh --channel dev --version 0.2.1-dev.1` (add `--skip-backend` to reuse the last frozen backend).

## The Mac app

One command builds `packaging/out/Afterglow-<version>-arm64.dmg` (on an Intel Mac `-x64`) and the app itself, `packaging/out/mac-arm64/Afterglow.app` (Intel: `packaging/out/mac/`):

```bash
./packaging/build.sh                # everything
./packaging/build.sh --skip-backend # reuse the frozen backend (only the Electron side changed)
```

It builds for the Mac it runs on (Apple Silicon or Intel, not both); releases build each on its own kind of Mac ("Publishing a release" above). Needs Python 3.12 (`python3.12`, for example from python.org), Node 24, no Apple Developer account and no certificate. The first build downloads its tools (pip packages, npm packages, the Electron zip, the disk image tool), so it takes longer the first time on a Mac; a build from a fresh clone took about 1 minute on an Apple Silicon Mac that had those downloads cached, and later builds take about the same. Everything it writes is git-ignored: `packaging/out/`, `packaging/.venv-build/` and `electron/build/icon.icns`. The disk image is about 145 MB, the app about 305 MB on disk (Electron about 245 MB, the frozen backend about 56 MB).

### What it does

The same steps as `build.ps1`:

1. **Python build environment** `packaging/.venv-build` with the exact versions in `requirements-build-mac.txt` (the backend's packages with PyObjC instead of winrt, plus PyInstaller).
2. **Web files**: a copy of `web/` holding only the files tracked by git.
3. **Icon**: `make-icon.js --icns` draws `electron/build/icon.icns` (the same glowing ring, on Apple's icon grid).
4. **Backend**: PyInstaller freezes the backend into `packaging/out/backend/afterglow-backend/` (same `afterglow-backend.spec`; on a Mac it adds `afterglow/platform/macos` and PyObjC). Two smoke tests: `afterglow-backend backend --help`, and the Apple Music reader's AppleScript helper, which the frozen backend starts as `afterglow-backend --macos-script-host`, must answer a script (`return 1 + 1`, which asks no other app and shows no prompt).
5. **App and disk image**: electron-builder packages the app with the frozen backend in `Afterglow.app/Contents/Resources/backend/`, signs the whole app (no hardened runtime; with the Afterglow certificate when `MAC_CERT_P12_BASE64` and `MAC_CERT_PASSWORD` are set, see "Mac signing certificate", else ad hoc: `mac.identity: "-"`) and writes the `.dmg`. The script then checks the signature (`codesign --verify --deep --strict`), prints its designated requirement, and writes `Afterglow-<version>-<arch>-mac.zip` for the updater.

### The built app

| | |
|---|---|
| Install | Open the `.dmg` and drag Afterglow to Applications (or run `packaging/out/mac-arm64/Afterglow.app` where it is) |
| Bundle id | `com.afterglow.desktop` (the Automation permission is stored under it) |
| Settings | `~/Library/Application Support/Afterglow/config.json` (also Electron's own browser data, in the same folder) |
| Caches | `~/Library/Caches/Afterglow` |
| Backend | `Afterglow.app/Contents/Resources/backend/afterglow-backend backend --port N --config <settings file>`, started by the app; it starts its AppleScript helper (`afterglow-backend --macos-script-host`) and both stop when the app quits, or when it is force-quit (their stdin closes) |
| Open at login | Settings → General → "Open at login" registers the app itself as a login item (System Settings → General → Login Items); it then starts quietly in the menu bar |
| Uninstall | Quit it, drag Afterglow from Applications to the Trash; settings and caches stay in the folders above |

**Opening it the first time.** The app is ad-hoc signed and not notarized (that needs a paid Apple Developer account). An app you built yourself on this Mac opens normally. A copy downloaded or copied from elsewhere carries the quarantine flag and macOS refuses it ("Afterglow" can't be opened / "Apple could not verify ..."). Click **Done**, then open **System Settings → Privacy & Security**, scroll to the message about Afterglow and click **Open Anyway**, then confirm with your password or Touch ID. Do this only for a copy you built or trust. (Right-click → Open no longer skips the check on current macOS.)

**The Automation prompt.** The first time Afterglow reads Music, macOS asks: *"Afterglow" wants access to control "Music"*, with the reason from the app's `NSAppleEventsUsageDescription`. Click **Allow**; without it Afterglow can't see what is playing (the home window says so). To change your mind later: System Settings → Privacy & Security → Automation → Afterglow → Music. Releases are signed with the Afterglow certificate, so the answer stays across updates; an ad-hoc build (a local build without the certificate) is asked again after each new build.

There is no mock feed in the built app. To try it against the mock, start the mock from a development copy first; the app then uses it instead of starting its own backend:

```bash
.venv/bin/python mock/feed.py --port 8913     # in the repo, leave it running
```

```bash
open -n packaging/out/mac-arm64/Afterglow.app --env AFTERGLOW_MOCK=1 --env AFTERGLOW_PORT=8913 --env AFTERGLOW_QUIT_AFTER_MS=60000
```

### Testing a build

There is no automated install test on the Mac yet (`test-install.ps1` is Windows only). By hand, with Music open (the app never starts Music itself):

```bash
open -n packaging/out/mac-arm64/Afterglow.app --env AFTERGLOW_PORT=8921 --stdout /tmp/afterglow.log --stderr /tmp/afterglow.err
```

Launch it with `open` (not by running `Contents/MacOS/Afterglow` from a terminal), so macOS treats Afterglow, not the terminal, as the app asking to control Music. Use a port other than 8765 if a development backend is running. The log shows the backend starting from `Contents/Resources/backend`, the settings file in Application Support and the track Music is playing; the home window shows it under Now playing. Quit with ⌘Q, then check nothing is left: `pgrep -lf afterglow-backend` prints nothing.

What only a person can check: the Open Anyway flow on a downloaded copy, the Automation prompt on a Mac that has never allowed Afterglow, and Open at login across a log out and log in.
