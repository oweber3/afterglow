# PyInstaller recipe for the installed app's backend (run by packaging/build.ps1).
#
# One-folder build (starts faster than one-file): afterglow-backend\afterglow-backend.exe
# plus its _internal\ folder. The entry point is electron\backend_guard.py, which in a
# frozen build runs the backend in-process and stops it when the desktop app goes away.
# web\ is bundled next to the afterglow package (_internal\web), where server.py looks.
#
# AFTERGLOW_WEB_DIR: the web folder to bundle (build.ps1 passes a copy holding only the
# files tracked by git); default: the repo's web\.
import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = Path(SPECPATH).resolve().parent
WEB = Path(os.environ.get("AFTERGLOW_WEB_DIR") or ROOT / "web")
ICON = ROOT / "electron" / "build" / "icon.ico"

hidden = (
    collect_submodules("afterglow")
    # uvicorn picks its loop / HTTP / WebSocket implementations by name at run time.
    + collect_submodules("uvicorn")
    + ["websockets.legacy", "websockets.asyncio.server", "httptools", "watchfiles"]
)

a = Analysis(
    [str(ROOT / "electron" / "backend_guard.py")],
    pathex=[str(ROOT)],
    datas=[(str(WEB), "web")] + collect_data_files("soundcard"),
    hiddenimports=hidden,
    excludes=["tkinter", "pytest", "IPython", "matplotlib", "test", "unittest.test"],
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
    icon=str(ICON) if ICON.exists() else None,
    upx=False,
)
coll = COLLECT(exe, a.binaries, a.datas, name="afterglow-backend", upx=False)
