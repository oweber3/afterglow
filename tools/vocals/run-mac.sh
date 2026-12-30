#!/bin/bash
# From a checkout or the standalone source bundle. No administrator privileges.
set -eu
cd "$(dirname "$0")/../.."
if [[ "$(uname -s)" != Darwin ]]; then
    echo "Run this launcher on macOS 14.2 or newer." >&2
    exit 1
fi
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != --specialist ) ]]; then
    echo "Usage: bash tools/vocals/run-mac.sh [--specialist]" >&2
    exit 1
fi
py=.venv/bin/python
if [[ ! -x "$py" ]]; then
    python3.12 -m venv .venv
fi
"$py" -c 'import tkinter' || { echo "Install Python 3.12 with Tk support." >&2; exit 1; }
if ! "$py" -c 'import numpy, sounddevice, soundfile, soxr' 2>/dev/null; then
    "$py" -m pip install -r tools/vocals/requirements-mac.txt
fi
if [[ ${1:-} == --specialist ]]; then
    if ! "$py" -c 'import onnx, onnxruntime' 2>/dev/null; then
        "$py" -m pip install -r tools/vocals/requirements-mac-model.txt
    fi
    "$py" -m tools.vocals.models --specialist
fi
helper=".venv/Vocal Level Tap.app/Contents/MacOS/VocalLevelTap"
isolation=.venv/vocal-isolation.dylib
if [[ ! -x "$helper" || tools/vocals/mac/tap.mm -nt "$helper" ||
      tools/vocals/mac/stereo.h -nt "$helper" || tools/vocals/mac_build.py -nt "$helper" ||
      native/macos/tap.h -nt "$helper" || native/macos/stereo.h -nt "$helper" ||
      ! -f "$isolation" || tools/vocals/mac/isolation.mm -nt "$isolation" ||
      native/macos/isolation.mm -nt "$isolation" ||
      tools/vocals/mac_build.py -nt "$isolation" ]]; then
    "$py" -m tools.vocals.mac_build
fi
exec "$py" -m tools.vocals
