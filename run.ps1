# Start Afterglow. Creates the Python environment on first run.
#   .\run.ps1            start the server
#   .\run.ps1 -Open      start and open the test page in your browser
#   .\run.ps1 -Verbose   log every timing sample
param([switch]$Open, [switch]$Verbose)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$py = ".\.venv\Scripts\python.exe"

if (-not (Test-Path $py)) {
    Write-Host "First run: creating Python environment..."
    py -3.12 -m venv .venv
    if (-not $?) { throw "Python 3.12+ is required (install from python.org, then rerun)." }
    & $py -m pip install --quiet --upgrade pip
    & $py -m pip install --quiet -r requirements.txt
}

$argsList = @("-m", "afterglow")
if ($Open) { $argsList += "--open" }
if ($Verbose) { $argsList += "--verbose" }
& $py @argsList
