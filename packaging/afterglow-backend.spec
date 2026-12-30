# PyInstaller recipe for the installed app's backend (run by packaging/build.ps1 on
# Windows and packaging/build.sh on a Mac).
#
# One-folder build (starts faster than one-file): afterglow-backend\afterglow-backend.exe
# plus its _internal\ folder. The entry point is electron\backend_guard.py, which in a
# frozen build runs the backend in-process and stops it when the desktop app goes away.
# web\ is bundled next to the afterglow package (_internal\web), where server.py looks.
#
# On a Mac the same folder holds afterglow-backend (no .exe), plus the Mac platform code
# and PyObjC; the Apple Music reader starts this same executable again as
# `afterglow-backend --macos-script-host` (its AppleScript helper process).
#
# AFTERGLOW_WEB_DIR: the web folder to bundle (build.ps1 passes a copy holding only the
# files tracked by git); default: the repo's web\.
#
# Only the files the app serves are bundled: webdata.py next to this spec lists
# them (it leaves out the development test page and the two app icons that no
# page loads), so web\ can hold a debug page a developer runs from the repo
# without it shipping.
import os
import sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

sys.path.insert(0, str(SPECPATH))  # webdata.py, beside this spec
import webdata  # noqa: E402

ROOT = Path(SPECPATH).resolve().parent
WEB = Path(os.environ.get("AFTERGLOW_WEB_DIR") or ROOT / "web")
# Every license the backend ships with, full texts included (tools/build_notices.py writes it).
# It lands at the root of the frozen folder, _internal\THIRD-PARTY-NOTICES.txt.
NOTICES = ROOT / "THIRD-PARTY-NOTICES.txt"
MAC = sys.platform == "darwin"
ICON = ROOT / "electron" / "build" / "icon.ico"

hidden = (
    collect_submodules("afterglow")
    # uvicorn picks its loop / HTTP / WebSocket implementations by name at run time.
    + collect_submodules("uvicorn")
    + ["websockets.legacy", "websockets.asyncio.server", "httptools", "watchfiles"]
)
if MAC:
    # afterglow/platform/macos imports PyObjC inside functions; uvicorn uses uvloop there.
    hidden += ["objc", "Foundation", "AppKit", "Quartz", "CoreFoundation", "uvloop"]
    # bleak picks its backend at run time (afterglow/lights/bluetooth.py imports it lazily).
    hidden += collect_submodules("bleak.backends.corebluetooth") + ["CoreBluetooth", "libdispatch"]
else:
    hidden += collect_submodules("bleak.backends.winrt")
hidden += ["bleak"]

a = Analysis(
    [str(ROOT / "electron" / "backend_guard.py")],
    pathex=[str(ROOT)],
    datas=webdata.datas(WEB) + [(str(NOTICES), ".")] + collect_data_files("soundcard"),
    hiddenimports=hidden,
    excludes=["tkinter", "pytest", "IPython", "matplotlib", "test", "unittest.test"]
    + (["winrt"] if MAC else ["afterglow.karaoke"]),
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="afterglow-backend",
    console=True,  # started hidden by the app (windowsHide); stdout/stderr go to the app's log
    icon=str(ICON) if ICON.exists() and not MAC else None,  # the Mac app's icon is the .app's
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="afterglow-backend", upx=False)
