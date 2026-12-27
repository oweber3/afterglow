"""Build the local, ad-hoc signed Core Audio tap app with Apple command line tools."""

from pathlib import Path
import plistlib
import subprocess
import sys

from .models import CACHE

APP = CACHE / "Vocal Level Tap.app"
SOURCE = Path(__file__).with_name("mac") / "tap.mm"
INFO = {
    "CFBundleName": "Vocal Level Tap",
    "CFBundleIdentifier": "com.afterglow.lab.vocal-level-tap",
    "CFBundleExecutable": "VocalLevelTap",
    "CFBundlePackageType": "APPL",
    "CFBundleVersion": "1",
    "LSMinimumSystemVersion": "14.2",
    "LSUIElement": True,
    "NSAudioCaptureUsageDescription":
        "Vocal Level needs the selected player's audio to lower vocals on this Mac. "
        "Audio stays in memory and is never saved or uploaded.",
}


def build(app=APP):
    contents = app / "Contents"
    exe = contents / "MacOS" / INFO["CFBundleExecutable"]
    exe.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["xcrun", "clang++", "-std=c++17", "-O2", "-Wall", "-fobjc-arc",
                    "-mmacosx-version-min=14.2", str(SOURCE), "-framework", "Foundation",
                    "-framework", "CoreAudio", "-o", str(exe)], check=True)
    (contents / "Info.plist").write_bytes(plistlib.dumps(INFO))
    subprocess.run(["codesign", "--force", "--sign", "-", str(app)], check=True)
    subprocess.run(["codesign", "--verify", "--strict", str(app)], check=True)


if __name__ == "__main__":
    if sys.platform != "darwin":
        raise SystemExit("Build this helper on macOS with the Xcode command line tools.")
    build()
    print(f"Built {APP}. Run python -m tools.vocals to open the slider.")
