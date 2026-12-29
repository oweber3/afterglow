# Check a built installer end to end without touching your own Afterglow settings:
#
#   .\packaging\test-install.ps1 [-Setup <path>] [-MockPort 8913] [-BackendPort 8914]
#
# 1. Installs silently into a temporary folder (per user, no admin rights).
# 2. Starts the installed app's bundled backend alone on -BackendPort, with APPDATA and
#    LOCALAPPDATA pointed at temporary folders, and checks that it serves the web pages and
#    reads and writes config.json in the per-user location (not the install folder).
# 3. Starts the installed app against the mock feed on -MockPort (from this checkout's .venv)
#    in full screen for about 20 seconds, then with its home window for about 8 seconds; it
#    quits by itself each time. Checks that it saves its preferences per user.
# 4. Uninstalls silently and checks that the folder, the shortcuts and the registry entries
#    are gone. Removes anything the test itself left behind.
#
# Needs the development Python environment (.venv, for the mock) and Node. Never uses port
# 8765. Do not run it while the installed Afterglow is running.
param(
    [string]$Setup = "",
    [int]$MockPort = 8913,
    [int]$BackendPort = 8914,
    [int]$QuitAfterMs = 20000
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$failures = New-Object System.Collections.Generic.List[string]
function Say($t) { Write-Host "== $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   ok: $t" -ForegroundColor Green }
function Bad($t) { Write-Host "   FAILED: $t" -ForegroundColor Red; $failures.Add($t) }
function PortBusy($port) { [bool](netstat -ano | Select-String -Pattern "127\.0\.0\.1:$port\s.*LISTENING") }
function Answers($url) {
    try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 $url; return $r.StatusCode } catch { return 0 }
}
function WaitFor($what, $seconds, [scriptblock]$cond) {
    $end = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $end) { if (& $cond) { return $true }; Start-Sleep -Milliseconds 300 }
    return $false
}

if ($MockPort -eq 8765 -or $BackendPort -eq 8765) { throw "Port 8765 belongs to the real app; pick other ports." }
foreach ($p in @($MockPort, $BackendPort)) { if (PortBusy $p) { throw "Port $p is in use." } }
if (Get-Process -Name Afterglow -ErrorAction SilentlyContinue) { throw "An installed Afterglow is running; quit it first." }
if (-not $Setup) {
    $found = Get-ChildItem (Join-Path $PSScriptRoot "out") -Filter "Afterglow-Setup-*.exe" -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $found) { throw "No setup file in packaging\out. Build it first: .\packaging\build.ps1" }
    $Setup = $found.FullName
}
$python = Join-Path $root ".venv\Scripts\python.exe"
if (-not (Test-Path $python)) { throw "The development Python environment (.venv) is needed for the mock feed." }

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$tmp = Join-Path $env:TEMP "afterglow-install-test-$stamp"
$installDir = Join-Path $tmp "install"
$fakeRoaming = Join-Path $tmp "Roaming"
$fakeLocal = Join-Path $tmp "Local"
New-Item -ItemType Directory -Force $tmp, $fakeRoaming, $fakeLocal | Out-Null

# What exists before the test, so only the test's own leftovers are removed.
$startMenuLnk = Join-Path ([Environment]::GetFolderPath("Programs")) "Afterglow.lnk"
$desktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Afterglow.lnk"
$userData = Join-Path ([Environment]::GetFolderPath("ApplicationData")) "Afterglow"  # Electron's own data (real APPDATA)
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$before = @{
    startMenu = Test-Path $startMenuLnk
    desktop = Test-Path $desktopLnk
    userData = Test-Path $userData
}
$runBefore = @((Get-Item $runKey).Property)

Write-Host "setup:   $Setup ($([math]::Round((Get-Item $Setup).Length / 1MB, 1)) MB)"
Write-Host "install: $installDir"

# -- 1. install ------------------------------------------------------------------------------
Say "Installing silently"
$t0 = Get-Date
# /D= must be last and unquoted (NSIS rule).
$p = Start-Process -FilePath $Setup -ArgumentList "/S", "/D=$installDir" -PassThru -Wait
$exe = Join-Path $installDir "Afterglow.exe"
if ($p.ExitCode -eq 0 -and (Test-Path $exe)) { Ok "installed in $([math]::Round(((Get-Date) - $t0).TotalSeconds, 1)) s" } else { Bad "install (exit $($p.ExitCode), exe present: $(Test-Path $exe))"; throw "Install failed; nothing else to check." }
$backendExe = Join-Path $installDir "resources\backend\afterglow-backend.exe"
if (Test-Path $backendExe) { Ok "bundled backend present" } else { Bad "bundled backend missing" }
if (Get-Process -Name Afterglow -ErrorAction SilentlyContinue) { Bad "the silent install started the app" } else { Ok "the silent install did not start the app" }
$newRun = @((Get-Item $runKey).Property | Where-Object { $runBefore -notcontains $_ })
if ($newRun.Count -eq 0) { Ok "nothing registered to run at Windows startup" } else { Bad "new startup entries: $($newRun -join ', ')" }

# -- 2. the bundled backend alone ----------------------------------------------------------------
Say "Bundled backend alone on port $BackendPort (APPDATA and LOCALAPPDATA in $tmp)"
$userCfg = Join-Path $fakeRoaming "Afterglow\config.json"
New-Item -ItemType Directory -Force (Split-Path $userCfg) | Out-Null
# A marker the backend must read (offset) and keep (unknown key) when it writes the file.
'{ "lyrics_offset_ms": -123, "install_test_marker": "keep me" }' | Set-Content -Encoding Ascii $userCfg
$psi = New-Object System.Diagnostics.ProcessStartInfo $backendExe, "backend --port $BackendPort"
$psi.UseShellExecute = $false
$psi.CreateNoWindow = $true
$psi.WorkingDirectory = Split-Path $backendExe
$psi.RedirectStandardInput = $true   # the guard stops the backend when this pipe closes
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.EnvironmentVariables["APPDATA"] = $fakeRoaming
$psi.EnvironmentVariables["LOCALAPPDATA"] = $fakeLocal
$psi.EnvironmentVariables.Remove("AFTERGLOW_CONFIG")
$bp = [System.Diagnostics.Process]::Start($psi)
$bOut = $bp.StandardOutput.ReadToEndAsync()
$bErr = $bp.StandardError.ReadToEndAsync()
$t0 = Get-Date
if (WaitFor "backend" 60 { (Answers "http://127.0.0.1:$BackendPort/") -ne 0 }) {
    Ok "answers http://127.0.0.1:$BackendPort/ after $([math]::Round(((Get-Date) - $t0).TotalSeconds, 1)) s"
    if ((Answers "http://127.0.0.1:$BackendPort/views/kinetic/") -eq 200) { Ok "serves the bundled web pages (/views/kinetic/)" } else { Bad "/views/kinetic/ not served" }
    $settings = node -e @"
const ws = new WebSocket('ws://127.0.0.1:$BackendPort/ws');
const t = setTimeout(() => { console.log('timeout'); process.exit(1); }, 10000);
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.type === 'settings') { console.log(JSON.stringify(m)); clearTimeout(t); ws.close(); process.exit(0); } };
ws.onerror = () => { console.log('ws error'); process.exit(1); };
"@
    if ("$settings" -match '"lyrics_offset_ms":-123') { Ok "read the per-user config.json (lyrics_offset_ms -123 in the settings message)" } else { Bad "per-user config not read: $settings" }
    Start-Sleep -Seconds 3
    $saved = Get-Content -Raw $userCfg | ConvertFrom-Json
    if ($saved.install_test_marker -eq "keep me" -and $null -ne $saved.port -and $null -ne $saved.monitors) { Ok "wrote the per-user config.json (defaults and monitors added, unknown key kept)" } else { Bad "per-user config not written as expected" }
    if (Test-Path (Join-Path $installDir "config.json")) { Bad "a config.json appeared in the install folder" }
    if (Get-ChildItem -Recurse -Filter config.json (Join-Path $installDir "resources") -ErrorAction SilentlyContinue) { Bad "a config.json appeared under resources" } else { Ok "no config.json in the install folder" }
} else {
    Bad "the bundled backend did not answer within 60 s"
}
$bp.StandardInput.Close()  # like the app quitting
if ($bp.WaitForExit(10000)) { Ok "stopped when its stdin closed (exit $($bp.ExitCode))" } else { Bad "did not stop within 10 s of stdin closing"; taskkill /PID $bp.Id /T /F | Out-Null }
$backendLog = $bOut.Result + $bErr.Result
$backendLog | Set-Content -Encoding UTF8 (Join-Path $tmp "backend.log")
if ($backendLog -match [regex]::Escape($userCfg)) { Ok "its log names the per-user config.json" }
if (PortBusy $BackendPort) { Bad "port $BackendPort still in use" }

# -- 3. the installed app against the mock ----------------------------------------------------
Say "Installed app against the mock on port $MockPort (full screen for about $([math]::Round($QuitAfterMs / 1000)) s)"
$mockOut = Join-Path $tmp "mock.log"
$mock = Start-Process -FilePath $python -ArgumentList "mock\feed.py", "--port", "$MockPort" -WorkingDirectory $root `
    -WindowStyle Hidden -PassThru -RedirectStandardOutput $mockOut -RedirectStandardError (Join-Path $tmp "mock.err.log")
try {
    if (-not (WaitFor "mock" 30 { (Answers "http://127.0.0.1:$MockPort/") -ne 0 })) { throw "the mock did not start on port $MockPort" }
    # Don't cover the screens while a development copy (electron.exe) is showing them.
    if (-not (WaitFor "electron.exe" 900 { -not (Get-Process -Name electron -ErrorAction SilentlyContinue) })) {
        throw "a development copy of Afterglow (electron.exe) kept running for 15 minutes; skipped the app check"
    }
    # Runs the installed app (start: fullscreen | home) until it quits by itself; returns its log.
    function RunApp($start, $quitMs, $name) {
        $saveEnv = @{}
        $envs = @{ AFTERGLOW_PORT = "$MockPort"; AFTERGLOW_QUIT_AFTER_MS = "$quitMs"; AFTERGLOW_START = $start; APPDATA = $fakeRoaming; LOCALAPPDATA = $fakeLocal; AFTERGLOW_MOCK = "1"; AFTERGLOW_APP_STATE = $userCfg; AFTERGLOW_CONFIG = $null }
        foreach ($k in $envs.Keys) { $saveEnv[$k] = [Environment]::GetEnvironmentVariable($k, "Process"); [Environment]::SetEnvironmentVariable($k, $envs[$k], "Process") }
        $appLog = Join-Path $tmp "$name.log"
        try {
            $app = Start-Process -FilePath $exe -PassThru -RedirectStandardOutput $appLog -RedirectStandardError (Join-Path $tmp "$name.err.log")
            $null = $app.Handle  # keeps the exit code readable
        } finally {
            foreach ($k in $saveEnv.Keys) { [Environment]::SetEnvironmentVariable($k, $saveEnv[$k], "Process") }
        }
        $limit = [math]::Ceiling($quitMs / 1000) + 30
        $titles = @()
        $end = (Get-Date).AddSeconds($limit)
        while (-not $app.HasExited -and (Get-Date) -lt $end) {
            $titles += @(Get-Process -Name Afterglow -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | ForEach-Object { $_.MainWindowTitle })
            Start-Sleep -Milliseconds 500
        }
        if ($app.HasExited) { Ok "quit by itself (exit $($app.ExitCode))" } else { Bad "still running after $limit s; ending it"; taskkill /PID $app.Id /T /F | Out-Null }
        if ($titles.Count) { Ok "window titles seen: $((($titles | Sort-Object -Unique) -join ', '))" }
        Start-Sleep -Seconds 2
        if (Get-Process -Name afterglow-backend -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$installDir*" }) { Bad "a bundled backend is still running" }
        return (Get-Content -Raw $appLog -ErrorAction SilentlyContinue)
    }

    $log = RunApp "fullscreen" $QuitAfterMs "app-fullscreen"
    if ($log -match "already answers on port $MockPort") { Ok "used the running mock (no backend of its own)" } else { Bad "did not report using the mock" }
    if ($log -match "feed connected") { Ok "connected to the feed" } else { Bad "no feed connection in its log" }
    $opened = ([regex]::Matches("$log", "opened .* window: ")).Count
    if ($opened -gt 0) { Ok "opened $opened full-screen window(s)" } else { Bad "no full-screen windows opened" }
    if ($log -match "bye") { Ok "shut down cleanly" } else { Bad "no clean shutdown in its log" }

    Say "Installed app with its home window (about 8 s)"
    $log = RunApp "home" 8000 "app-home"
    if ($log -match "starting with the home window" -and $log -notmatch "opened .* window: ") { Ok "opened the home window only" } else { Bad "home window run did not look right" }
    if ($log -match "bye") { Ok "shut down cleanly" } else { Bad "no clean shutdown in its log" }
    $prefsUser = Join-Path $fakeRoaming "Afterglow\config.json"
    $stray = @(Get-ChildItem -Recurse -Filter "config.json" $installDir -ErrorAction SilentlyContinue)
    if ($stray.Count) { Bad "the app wrote config.json into the install folder ($($stray[0].FullName))" }
    elseif ((Test-Path $prefsUser) -and ((Get-Content -Raw $prefsUser) -match '"intro_seen": true')) { Ok "the app saved its preferences (desktop_app) in the per-user config.json, not the install folder" }
    else { Bad "the app's preferences were not saved in the per-user config.json" }
} catch {
    Bad "app check: $($_.Exception.Message)"
} finally {
    if (-not $mock.HasExited) { taskkill /PID $mock.Id /T /F | Out-Null }
}
if (PortBusy $MockPort) { Bad "port $MockPort still in use" } else { Ok "mock stopped, port $MockPort free" }

# -- 4. uninstall -----------------------------------------------------------------------------
Say "Uninstalling silently"
$uninst = Join-Path $installDir "Uninstall Afterglow.exe"
if (Test-Path $uninst) {
    Start-Process -FilePath $uninst -ArgumentList "/S" -Wait
    # The uninstaller copies itself to a temp folder and finishes from there.
    if (WaitFor "uninstall" 90 { -not (Test-Path $exe) }) { Ok "app removed" } else { Bad "Afterglow.exe still there after 90 s" }
    Start-Sleep -Seconds 2
} else { Bad "no uninstaller at $uninst" }
$left = @(Get-ChildItem -Force $installDir -ErrorAction SilentlyContinue)
if (-not (Test-Path $installDir) -or $left.Count -eq 0) { Ok "install folder gone or empty" } else { Bad "install folder still has: $(($left | Select-Object -ExpandProperty Name) -join ', ')" }
if (-not $before.startMenu -and (Test-Path $startMenuLnk)) { Bad "Start menu shortcut left; removing it"; Remove-Item -Force $startMenuLnk } else { Ok "no Start menu shortcut left" }
if (-not $before.desktop -and (Test-Path $desktopLnk)) { Bad "desktop shortcut left; removing it"; Remove-Item -Force $desktopLnk } else { Ok "no desktop shortcut left" }
$uninstKeys = @(Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -eq "Afterglow" })
if ($uninstKeys.Count -eq 0) { Ok "no entry left in Installed apps" } else { Bad "an Installed apps entry is left" }
$newRun = @((Get-Item $runKey).Property | Where-Object { $runBefore -notcontains $_ })
if ($newRun.Count -eq 0) { Ok "no startup entry left" } else { Bad "startup entries left: $($newRun -join ', ')" }

# Electron keeps its own browser data in the real %APPDATA%\Afterglow; remove what this test created.
if (-not $before.userData -and (Test-Path $userData)) { Remove-Item -Recurse -Force $userData -ErrorAction SilentlyContinue; Write-Host "   removed the test run's $userData" }
Write-Host "logs: $tmp"

Write-Host ""
if ($failures.Count -eq 0) { Write-Host "All checks passed." -ForegroundColor Green; Remove-Item -Recurse -Force (Join-Path $tmp "Roaming"), (Join-Path $tmp "Local") -ErrorAction SilentlyContinue; exit 0 }
Write-Host "$($failures.Count) check(s) failed:" -ForegroundColor Red
$failures | ForEach-Object { Write-Host " - $_" }
exit 1
