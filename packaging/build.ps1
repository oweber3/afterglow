# Build the Afterglow Windows installer: packaging\out\Afterglow-Setup-<version>.exe
#
#   .\packaging\build.ps1
#   .\packaging\build.ps1 -Version 0.0.1   (an older version, to try updates)
#   .\packaging\build.ps1 -Channel dev -Version 0.2.1-dev.5
#       Afterglow Dev (packaging\out\Afterglow-Dev-Setup.exe), which installs next to
#       Afterglow and updates from the develop branch's builds: packaging/dev-config.mjs
#
# Steps: a Python build environment with pinned versions (packaging\.venv-build),
# the backend frozen with PyInstaller (no Python needed on the target PC), the
# app icon, then the Electron app packaged by electron-builder into a per-user
# NSIS installer. Needs Python 3.12 (py -3.12), Node 24 and an internet
# connection the first time (pip and npm downloads). No admin rights, no
# code-signing certificate. Everything it writes is git-ignored.
param(
    # Skip freezing the backend and reuse packaging\out\backend (faster when only the Electron side changed).
    [switch]$SkipBackend,
    # Stamp this version instead of electron/package.json's, without changing the file. For trying
    # updates: install a build with an older version (say 0.0.1) and it updates itself to the
    # latest GitHub release (see "Updates" in packaging/README.md).
    [ValidatePattern('^\d+\.\d+\.\d+(-dev\.\d+)?$')]
    [string]$Version,
    # "dev": build Afterglow Dev instead (packaging/dev-config.mjs).
    [ValidateSet('stable', 'dev')]
    [string]$Channel = 'stable'
)

$ErrorActionPreference = "Stop"
$started = Get-Date
$root = Split-Path -Parent $PSScriptRoot
$pack = $PSScriptRoot
$out = Join-Path $pack "out"
$electron = Join-Path $root "electron"
$venv = Join-Path $pack ".venv-build"
$py = Join-Path $venv "Scripts\python.exe"

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)" } }

Set-Location $root
New-Item -ItemType Directory -Force $out | Out-Null

if (-not $SkipBackend) {
    Step "Python build environment ($venv)"
    if (-not (Test-Path $py)) {
        py -3.12 -m venv $venv
        Check "Creating the Python 3.12 environment (is Python 3.12 installed? py -3.12 must work)"
    }
    & $py -m pip install --quiet --disable-pip-version-check -r (Join-Path $pack "requirements-build.txt")
    Check "pip install"

    Step "Web files (only those tracked by git)"
    $stage = Join-Path $out "stage"
    if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
    $webStage = Join-Path $stage "web"
    New-Item -ItemType Directory -Force $webStage | Out-Null
    $tracked = @()
    if ((Test-Path (Join-Path $root ".git")) -and (Get-Command git -ErrorAction SilentlyContinue)) {
        $ErrorActionPreference = "Continue"  # git's stderr must not stop the script (Windows PowerShell 5.1)
        $tracked = @(git -C $root ls-files -- web 2>$null)
        if ($LASTEXITCODE -ne 0) { $tracked = @() }
        $ErrorActionPreference = "Stop"
    }
    if ($tracked.Count -gt 0) {
        foreach ($f in $tracked) {
            $src = Join-Path $root $f
            if (-not (Test-Path $src -PathType Leaf)) { continue }
            $dst = Join-Path $stage $f
            New-Item -ItemType Directory -Force (Split-Path -Parent $dst) | Out-Null
            Copy-Item $src $dst
        }
        Write-Host "$($tracked.Count) files"
    } else {
        Write-Host "not a git checkout: copying web\ as it is"
        Copy-Item -Recurse (Join-Path $root "web\*") $webStage
    }

    Step "App icon"
    node (Join-Path $pack "make-icon.js")
    Check "make-icon.js"

    Step "Freezing the backend (PyInstaller)"
    $dist = Join-Path $out "backend"
    if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
    $env:AFTERGLOW_WEB_DIR = $webStage
    & $py -m PyInstaller (Join-Path $pack "afterglow-backend.spec") --noconfirm --clean --log-level WARN `
        --distpath $dist --workpath (Join-Path $out "pyinstaller")
    Check "PyInstaller"
    Remove-Item Env:\AFTERGLOW_WEB_DIR

    $exe = Join-Path $dist "afterglow-backend\afterglow-backend.exe"
    # Smoke test: the frozen backend loads its code and prints its options. Its
    # stdin must be an open pipe (as when the app starts it): when stdin closes,
    # the guard stops the backend at once.
    $psi = New-Object System.Diagnostics.ProcessStartInfo $exe, "backend --help"
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $proc = [System.Diagnostics.Process]::Start($psi)
    $errTask = $proc.StandardError.ReadToEndAsync()
    $help = $proc.StandardOutput.ReadToEnd()
    if (-not $proc.WaitForExit(60000)) { $proc.Kill(); throw "The frozen backend did not answer --help within 60 s" }
    $proc.StandardInput.Close()
    if ($proc.ExitCode -ne 0 -or $help -notmatch "--config") { throw "The frozen backend does not start:`n$help`n$($errTask.Result)" }
    Write-Host "frozen backend OK: $exe"
} else {
    if (-not (Test-Path (Join-Path $out "backend\afterglow-backend\afterglow-backend.exe"))) {
        throw "-SkipBackend: no frozen backend in packaging\out\backend yet. Run without -SkipBackend once."
    }
    # Always redraw the icon, so a changed logo never ships with an old icon.ico.
    node (Join-Path $pack "make-icon.js")
    Check "make-icon.js"
}

Step "What's new notes (packaging/whatsnew.mjs)"
# The app's "What's new" (electron/whatsnew.json, git-ignored), from the same commit
# messages the release reads. Needs the tags: workflows check out with fetch-depth 0.
$notes = Join-Path $electron "whatsnew.json"
$stamped = if ($Version) { $Version } else { (Get-Content (Join-Path $electron "package.json") -Raw | ConvertFrom-Json).version }
if ((Test-Path (Join-Path $root ".git")) -and (Get-Command git -ErrorAction SilentlyContinue)) {
    node (Join-Path $pack "whatsnew.mjs") $stamped $notes
    Check "whatsnew.mjs"
} else {
    Write-Host "not a git checkout: the app is built without What's new notes"
    if (Test-Path $notes) { Remove-Item -Force $notes }
}

Step "Electron app and installer (electron-builder)"
Push-Location $electron
try {
    npm ci --no-audit --no-fund
    Check "npm ci"
    foreach ($old in @("win-unpacked")) {
        $p = Join-Path $out $old
        if (Test-Path $p) { Remove-Item -Recurse -Force $p }
    }
    $env:CSC_IDENTITY_AUTO_DISCOVERY = "false"  # no code-signing certificate: build unsigned
    # --publish never: electron-builder only writes the updater's files (latest.yml, the
    # .blockmap, resources\app-update.yml); the Release workflow uploads them.
    $builderArgs = @("--win", "nsis", "--x64", "--publish", "never")
    if ($Channel -eq 'dev') {
        $devConfig = Join-Path $out "builder-dev.json"
        node (Join-Path $pack "dev-config.mjs") config $devConfig
        Check "dev-config.mjs"
        $builderArgs += @("--config", $devConfig)
    }
    if ($Version) { $builderArgs += "-c.extraMetadata.version=$Version" }
    npx --no-install electron-builder @builderArgs
    Check "electron-builder"
} finally {
    Remove-Item Env:\CSC_IDENTITY_AUTO_DISCOVERY -ErrorAction SilentlyContinue
    Pop-Location
}

$built = if ($Version) { $Version } else { (Get-Content (Join-Path $electron "package.json") -Raw | ConvertFrom-Json).version }
$setup = if ($Channel -eq 'dev') { Join-Path $out "Afterglow-Dev-Setup.exe" } else { Join-Path $out "Afterglow-Setup-$built.exe" }
if (-not (Test-Path $setup)) { throw "electron-builder finished but $setup is missing" }
$mb = [math]::Round((Get-Item $setup).Length / 1MB, 1)
$mins = [math]::Round(((Get-Date) - $started).TotalMinutes, 1)
Write-Host ""
Write-Host "Done in $mins min: $setup ($mb MB)" -ForegroundColor Green
