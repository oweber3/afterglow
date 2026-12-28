#!/bin/bash
# Build the Afterglow Mac app: packaging/out/Afterglow-<version>-<arch>.dmg
# (and the app itself in packaging/out/mac-<arch>/Afterglow.app, or mac/ on Intel),
# plus Afterglow-<version>-<arch>-mac.zip, the same app for the in-app updater.
#
#   ./packaging/build.sh
#   ./packaging/build.sh --skip-backend   # reuse the frozen backend (only the Electron side changed)
#   ./packaging/build.sh --channel dev --version 0.2.1-dev.5
#       Afterglow Dev (Afterglow Dev.app, Afterglow-Dev-<version>-<arch>.dmg and
#       -mac.zip), which installs next to Afterglow and updates from the develop
#       branch's builds: packaging/dev-config.mjs. --version stamps that version
#       instead of electron/package.json's, without changing the file.
#
# build.ps1's twin. Steps: a Python build environment with pinned versions
# (packaging/.venv-build), the backend frozen with PyInstaller (no Python needed
# on the target Mac), the app icon, then the Electron app packaged and signed
# by electron-builder into a .dmg. Builds for this Mac's CPU (Apple Silicon or
# Intel). Needs Python 3.12 (python3.12, e.g. from python.org), Node 24 and an
# internet connection the first time (pip and npm downloads, the Electron zip).
# No Apple Developer account, not notarized. Signing: with MAC_CERT_P12_BASE64
# and MAC_CERT_PASSWORD set (release.yml passes the GitHub secrets; made by
# make-mac-cert.ps1) the app is signed with that self-signed certificate, so
# its permissions survive updates; without them, ad hoc as before.
# Everything it writes is git-ignored.
set -euo pipefail

skip_backend=0
channel=stable
version_arg=""
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-backend) skip_backend=1 ;;
    --channel) [ $# -ge 2 ] || { echo "--channel needs stable or dev" >&2; exit 2; }; channel="$2"; shift ;;
    --version) [ $# -ge 2 ] || { echo "--version needs X.Y.Z or X.Y.Z-dev.N" >&2; exit 2; }; version_arg="$2"; shift ;;
    -h|--help) sed -n '2,24p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$channel" in
  stable) prefix=Afterglow; appname=Afterglow ;;
  dev) prefix=Afterglow-Dev; appname="Afterglow Dev" ;;
  *) echo "--channel must be stable or dev, not $channel" >&2; exit 2 ;;
esac
if [ -n "$version_arg" ] && ! [[ "$version_arg" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-dev\.[0-9]+)?$ ]]; then
  echo "--version must be X.Y.Z or X.Y.Z-dev.N, not $version_arg" >&2; exit 2
fi
# The app picks where it updates from by its version (lib/updates.js): a Dev
# app needs a -dev.N version, and only a Dev app may have one.
case "$channel:$version_arg" in
  dev:*-dev.*) ;;
  dev:*) echo "--channel dev needs --version X.Y.Z-dev.N" >&2; exit 2 ;;
  stable:*-dev.*) echo "a -dev.N version is for --channel dev" >&2; exit 2 ;;
esac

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

# The signing certificate, if given: a temporary keychain holding it, removed
# when the script ends. packaging/mac-sign.js signs with it.
sign_args=()
keychain=""
p12=""
cleanup_keychain() {
  if [ -n "$p12" ]; then rm -f "$p12"; fi
  if [ -n "$keychain" ]; then security delete-keychain "$keychain" 2>/dev/null || true; fi
}
trap cleanup_keychain EXIT
if [ -n "${MAC_CERT_P12_BASE64:-}" ]; then
  step "Signing certificate"
  [ -n "${MAC_CERT_PASSWORD:-}" ] || die "MAC_CERT_P12_BASE64 is set but MAC_CERT_PASSWORD is not"
  keychain="$out/afterglow-signing.keychain-db"
  kc_pass="$(uuidgen)"
  p12="$(mktemp "$out/cert.XXXXXX")"
  security delete-keychain "$keychain" 2>/dev/null || true
  if ! printf '%s' "$MAC_CERT_P12_BASE64" | base64 -D > "$p12" 2>/dev/null; then
    printf '%s' "$MAC_CERT_P12_BASE64" | base64 --decode > "$p12" || { rm -f "$p12"; die "MAC_CERT_P12_BASE64 is not base64"; }
  fi
  security create-keychain -p "$kc_pass" "$keychain"
  security set-keychain-settings -lut 21600 "$keychain"
  security unlock-keychain -p "$kc_pass" "$keychain"
  if ! security import "$p12" -f pkcs12 -k "$keychain" -P "$MAC_CERT_PASSWORD" -T /usr/bin/codesign >/dev/null; then
    rm -f "$p12"
    die "could not import the certificate (wrong MAC_CERT_PASSWORD?)"
  fi
  rm -f "$p12"
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$kc_pass" "$keychain" >/dev/null
  # codesign looks for the certificate in the search list too.
  search=()
  while IFS= read -r k; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k#\"}"; k="${k%\"}"
    if [ -n "$k" ]; then search+=("$k"); fi
  done < <(security list-keychains -d user)
  security list-keychains -d user -s "$keychain" ${search[@]+"${search[@]}"}
  # The certificate is self-signed, so find-identity marks it not trusted
  # (CSSMERR_TP_NOT_TRUSTED); codesign signs with it all the same.
  sign_id=$(security find-identity -p codesigning "$keychain" | awk '/^ *[0-9]+\) [0-9A-F]+ /{print $2; exit}')
  [ ${#sign_id} = 40 ] || die "the certificate in MAC_CERT_P12_BASE64 has no code-signing identity"
  echo "signing with certificate $sign_id"
  export AFTERGLOW_MAC_SIGN_IDENTITY="$sign_id" AFTERGLOW_MAC_KEYCHAIN="$keychain"
  sign_args=("-c.mac.sign=$pack/mac-sign.js")
else
  echo "no MAC_CERT_P12_BASE64: signing ad hoc (macOS asks for its permissions again after each update)"
fi

step "What's new notes (packaging/whatsnew.mjs)"
# The app's "What's new" (electron/whatsnew.json, git-ignored), from the same commit
# messages the release reads. Needs the tags: workflows check out with fetch-depth 0.
if [ -n "$version_arg" ]; then stamped="$version_arg"; else stamped=$(node -p "require('$electron/package.json').version"); fi
if [ -e "$root/.git" ] && command -v git >/dev/null 2>&1; then
  node "$pack/whatsnew.mjs" "$stamped" "$electron/whatsnew.json" || die "whatsnew.mjs failed"
else
  echo "not a git checkout: the app is built without What's new notes"
  rm -f "$electron/whatsnew.json"
fi

step "Electron app and disk image (electron-builder)"
bash "$pack/build-karaoke.sh" "$arch" "$channel"
cd "$electron"
npm ci --no-audit --no-fund
rm -rf "$appdir"
# mac.identity "-" in electron/package.json: ad hoc, unless sign_args hands the
# signing to packaging/mac-sign.js (the certificate above).
builder_args=(--mac dmg "--$arch" --publish never)
if [ "$channel" = dev ]; then
  node "$pack/dev-config.mjs" config "$out/builder-dev.json"
  builder_args+=(--config "$out/builder-dev.json")
fi
if [ -n "$version_arg" ]; then builder_args+=("-c.extraMetadata.version=$version_arg"); fi
CSC_IDENTITY_AUTO_DISCOVERY=false npx --no-install electron-builder "${builder_args[@]}" ${sign_args[@]+"${sign_args[@]}"}

if [ -n "$version_arg" ]; then version="$version_arg"; else version=$(node -p "require('./package.json').version"); fi
dmg="$out/$prefix-$version-$arch.dmg"
app="$appdir/$appname.app"
[ -f "$dmg" ] || die "electron-builder finished but $dmg is missing"
[ -d "$app" ] || die "electron-builder finished but $app is missing"
codesign --verify --deep --strict "$app" || die "the app's signature does not verify"
[ -x "$app/Contents/Resources/backend/afterglow-backend" ] || die "the backend is not in the app"
karaoke="$app/Contents/Helpers/Afterglow Karaoke.app"
codesign --verify --strict "$karaoke" || die "the Karaoke helper is missing or its signature does not verify"
# Check that the embedded helper starts without opening audio devices or a tap.
if [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 15 ]; then
  "$karaoke/Contents/MacOS/AfterglowKaraoke" --check || die "the Karaoke helper cannot start"
  "$karaoke/Contents/MacOS/AfterglowKaraoke" --probe ||
    echo "Apple voice isolation is unavailable on this build host (Karaoke will be hidden there)"
fi
# Printed as "designated => ..." or, when implied, "# designated => ...".
requirement=$(codesign -d -r- "$app" 2>&1 | sed -n 's/^#* *designated => //p')
echo "designated requirement: $requirement"
if [ -n "$keychain" ]; then
  case "$requirement" in
    *cdhash*|"") die "signed with the certificate, but the requirement is not stable: $requirement" ;;
  esac
fi

# The in-app updater's copy (lib/updates.js): ditto keeps the framework
# symlinks, extended attributes and the signature intact.
zip="$out/$prefix-$version-$arch-mac.zip"
rm -f "$zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
[ -s "$zip" ] || die "could not write $zip"

mb() { du -sk "$1" | awk '{printf "%.1f MB", $1 / 1024}'; }
secs=$(( $(date +%s) - started ))
printf '\n\033[32mDone in %dm%02ds: %s (%s); %s (%s); app %s (%s)\033[0m\n' \
  $((secs / 60)) $((secs % 60)) "$dmg" "$(mb "$dmg")" "$zip" "$(mb "$zip")" "$app" "$(mb "$app")"
