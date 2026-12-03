#!/bin/bash
# Build the Afterglow Mac app: packaging/out/Afterglow-<version>-<arch>.dmg
# (and the app itself in packaging/out/mac-<arch>/Afterglow.app, or mac/ on Intel).
#
#   ./packaging/build.sh
#   ./packaging/build.sh --skip-backend   # reuse the frozen backend (only the Electron side changed)
#
# build.ps1's twin. Steps: a Python build environment with pinned versions
# (packaging/.venv-build), the backend frozen with PyInstaller (no Python needed
# on the target Mac), the app icon, then the Electron app packaged and ad-hoc
# signed by electron-builder into a .dmg. Builds for this Mac's CPU (Apple
# Silicon or Intel). Needs Python 3.12 (python3.12, e.g. from python.org), Node
# 24 and an internet connection the first time (pip and npm downloads, the
# Electron zip). No Apple Developer account: ad-hoc signed, not notarized.
# Everything it writes is git-ignored.
set -euo pipefail

skip_backend=0
for arg in "$@"; do
  case "$arg" in
    --skip-backend) skip_backend=1 ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

started=$(date +%s)
pack="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$pack")"
out="$pack/out"
electron="$root/electron"
venv="$pack/.venv-build"
py="$venv/bin/python"
dist="$out/backend"
exe="$dist/afterglow-backend/afterglow-backend"

case "$(uname -m)" in
  arm64) arch=arm64; appdir="$out/mac-arm64" ;;
  x86_64) arch=x64; appdir="$out/mac" ;;
  *) echo "unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

step() { printf '\n\033[36m== %s\033[0m\n' "$1"; }
die() { echo "build.sh: $*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || die "this builds the Mac app; on Windows use packaging/build.ps1"
cd "$root"
mkdir -p "$out"

# Smoke tests of the frozen backend, run with the build Python (it keeps the
# backend's stdin an open pipe, as the app does: when stdin closes, the guard
# stops the backend at once). 1. `backend --help` loads its code. 2. The Apple
# Music reader's AppleScript helper (`afterglow-backend --macos-script-host`,
# PyObjC inside the frozen build) answers 1 + 1; no other app is involved, so
# there is no permission prompt.
smoke_test() {
  "$py" - "$exe" <<'PY' || die "the frozen backend failed its smoke test"
import json, subprocess, sys, threading
exe = sys.argv[1]
p = subprocess.Popen([exe, "backend", "--help"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                     stderr=subprocess.STDOUT, text=True)
timer = threading.Timer(60, p.kill)
timer.start()
text = p.stdout.read()  # stdin stays open until the output is complete
p.wait()
timer.cancel()
p.stdin.close()
if p.returncode != 0 or "--config" not in text:
    sys.exit(f"--help failed (exit code {p.returncode}):\n{text}")
h = subprocess.Popen([exe, "--macos-script-host"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                     stderr=subprocess.PIPE, text=True)
try:
    out, err = h.communicate(json.dumps({"id": 1, "source": "return 1 + 1"}) + "\n", timeout=60)
except subprocess.TimeoutExpired:
    h.kill()
    sys.exit("the AppleScript helper did not answer within 60 s")
reply = json.loads(out.splitlines()[0]) if out.strip() else {}
if h.returncode != 0 or reply.get("value") != 2:
    sys.exit(f"the AppleScript helper answered {out!r} (exit code {h.returncode}):\n{err}")
print("backend --help and the AppleScript helper both work")
PY
}

if [ "$skip_backend" = 0 ]; then
  step "Python build environment ($venv)"
  if [ ! -x "$py" ]; then
    command -v python3.12 >/dev/null 2>&1 || die "Python 3.12 is required (python3.12 must work; install it from python.org)"
    python3.12 -m venv "$venv"
  fi
  "$py" -m pip install --quiet --disable-pip-version-check -r "$pack/requirements-build-mac.txt"

  step "Web files (only those tracked by git)"
  stage="$out/stage"
  rm -rf "$stage"
  mkdir -p "$stage/web"
  if [ -e "$root/.git" ] && command -v git >/dev/null 2>&1 && tracked=$(git -C "$root" ls-files -- web 2>/dev/null) && [ -n "$tracked" ]; then
    n=0
    while IFS= read -r f; do
      [ -f "$root/$f" ] || continue
      mkdir -p "$stage/$(dirname "$f")"
      cp "$root/$f" "$stage/$f"
      n=$((n + 1))
    done <<< "$tracked"
    echo "$n files"
  else
    echo "not a git checkout: copying web/ as it is"
    cp -R "$root/web/." "$stage/web/"
  fi

  step "App icon"
  node "$pack/make-icon.js" --icns

  step "Freezing the backend (PyInstaller)"
  rm -rf "$dist"
  AFTERGLOW_WEB_DIR="$stage/web" "$py" -m PyInstaller "$pack/afterglow-backend.spec" \
    --noconfirm --clean --log-level WARN --distpath "$dist" --workpath "$out/pyinstaller"
  [ -x "$exe" ] || die "PyInstaller finished but $exe is missing"
  smoke_test
  echo "frozen backend OK: $exe"
else
  [ -x "$exe" ] || die "--skip-backend: no frozen backend in packaging/out/backend yet. Run without --skip-backend once."
  [ -f "$electron/build/icon.icns" ] || node "$pack/make-icon.js" --icns
fi

step "Electron app and disk image (electron-builder)"
cd "$electron"
npm install --no-audit --no-fund
rm -rf "$appdir"
# Ad-hoc signing (mac.identity "-" in electron/package.json): no certificate.
npx --no-install electron-builder --mac dmg "--$arch" --publish never

version=$(node -p "require('./package.json').version")
dmg="$out/Afterglow-$version-$arch.dmg"
app="$appdir/Afterglow.app"
[ -f "$dmg" ] || die "electron-builder finished but $dmg is missing"
[ -d "$app" ] || die "electron-builder finished but $app is missing"
codesign --verify --deep --strict "$app" || die "the app's signature does not verify"
[ -x "$app/Contents/Resources/backend/afterglow-backend" ] || die "the backend is not in the app"

mb() { du -sk "$1" | awk '{printf "%.1f MB", $1 / 1024}'; }
secs=$(( $(date +%s) - started ))
printf '\n\033[32mDone in %dm%02ds: %s (%s); app %s (%s)\033[0m\n' \
  $((secs / 60)) $((secs % 60)) "$dmg" "$(mb "$dmg")" "$app" "$(mb "$app")"
