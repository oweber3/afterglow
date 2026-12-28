#!/bin/bash
# Build the independent Launch Services app that owns Music's private tap.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
case "${1:-}" in
  arm64) target=arm64 ;;
  x64) target=x86_64 ;;
  *) echo "Usage: bash packaging/build-karaoke.sh arm64|x64 [stable|dev]" >&2; exit 2 ;;
esac
case "${2:-stable}" in
  stable) bundle_id=com.afterglow.desktop.karaoke ;;
  dev) bundle_id=com.afterglow.desktop.dev.karaoke ;;
  *) exit 2 ;;
esac
app="$root/packaging/out/karaoke/$1/Afterglow Karaoke.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS"
xcrun clang++ -arch "$target" -mmacosx-version-min=14.2 -std=c++17 -O2 -Wall -fobjc-arc \
  "$root/native/macos/karaoke.mm" "$root/native/macos/isolation.mm" \
  -framework Foundation -framework CoreAudio -framework AudioToolbox \
  -o "$contents/MacOS/AfterglowKaraoke"
cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Afterglow Karaoke</string>
<key>CFBundleDisplayName</key><string>Afterglow Karaoke</string>
<key>CFBundleIdentifier</key><string>$bundle_id</string>
<key>CFBundleExecutable</key><string>AfterglowKaraoke</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.2</string>
<key>LSUIElement</key><true/>
<key>NSAudioCaptureUsageDescription</key>
<string>Afterglow Karaoke processes Apple Music audio to lower the singer. Audio stays on your Mac and is never saved.</string>
</dict></plist>
PLIST
codesign --force --sign - "$app"
codesign --verify --strict "$app"
