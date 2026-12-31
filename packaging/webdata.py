"""Which files of web/ the installed app's backend carries (AG81).

The frozen backend bundles web/ next to the afterglow package
(packaging/afterglow-backend.spec), and afterglow/server.py serves that folder
as the site root: every file in it can be loaded by a look. So the bundle is
the web tree minus the development-only files below, measured against the
tree rather than copied wholesale.

Kept apart from the spec so tests can check the list without PyInstaller
(tests/test_packaging_web.py).
"""

from __future__ import annotations

from pathlib import Path

# Development-only paths, relative to web/. Everything else in the tree is
# served to a user at some point.
EXCLUDED = (
    # The debug page at /test/ (README "Test page"): a developer's tool,
    # linked from no look, with its own inline script. A look never loads it.
    "test",
    # The app icon, written into this folder by packaging/make-icon.js for
    # electron/build/ and the tray: a build input, read by no page (the tray
    # and the windows use logo-*.png and mark.svg, and Electron carries its
    # own copy from electron/package.json's extraResources).
    "shared/logo/icon.ico",
    "shared/logo/icon.icns",
)


def files(root: str | Path) -> list[str]:
    """Every file of the web tree, as sorted posix paths relative to it."""
    root = Path(root)
    return sorted(path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file())


def excluded(rel: str) -> bool:
    """True for a development-only file (see EXCLUDED)."""
    return any(rel == item or rel.startswith(item + "/") for item in EXCLUDED)


def bundled(root: str | Path) -> list[str]:
    """The files the frozen backend carries, as sorted posix relative paths."""
    return [rel for rel in files(root) if not excluded(rel)]


def datas(root: str | Path) -> list[tuple[str, str]]:
    """PyInstaller `datas` entries: each bundled file, into web/<its folder>.

    server.py looks for web/ next to the afterglow package (`_internal/web`
    in a frozen build), which is where the "web" prefix puts them.
    """
    root = Path(root)
    entries = []
    for rel in bundled(root):
        parent = Path(rel).parent.as_posix()
        dest = "web" if parent == "." else f"web/{parent}"
        entries.append((str(root / rel), dest))
    return entries
