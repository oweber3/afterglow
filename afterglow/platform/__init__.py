"""The platform boundary: everything the backend needs from the operating system.

The rest of afterglow/ imports this package instead of Windows-only modules.
`sys.platform` picks the implementation: afterglow/platform/windows/ on Windows
(the original code, moved), afterglow/platform/macos/ on macOS (Apple Music
through AppleScript, CoreGraphics monitors: docs/mac-port.md). Anything an
implementation hasn't got (NotImplementedError: macOS audio capture; Linux
gets the macOS module, whose PyObjC imports fail) or can't import (ImportError)
gets the harmless fallbacks below, so the backend still starts: nothing
playing, no audio, no monitors.

Importing this package loads nothing platform-specific; each call imports what
it needs. The shared types (MediaSnapshot, the MediaReader protocol) are in
afterglow/platform/base.py.

Functions:
  create_media_reader()   a MediaReader (see base.py)
  apple_music_installed() True / False / None (can't tell)
  detect_monitors()       list of monitor dicts (afterglow/monitors.py's format)
  enable_dpi_awareness()  called once at start-up
  create_audio_source()   an afterglow.audio Source (loopback capture)
  audio_from_app()        True if that source is fed by the desktop app (/audio-in)
  stdin_read_pending(t)   Windows-only stdin probe (see windows/process.py)
  cache_dir(name="")      the per-user cache folder (+ a sub-folder `name`)
"""

from __future__ import annotations

import importlib
import logging
import sys
from pathlib import Path
from typing import Any

from .base import MediaReader, MediaSnapshot, NoAudio, NullMediaReader, no_controls

__all__ = [
    "MediaReader", "MediaSnapshot", "NoAudio", "NullMediaReader", "no_controls",
    "apple_music_installed", "audio_from_app", "cache_dir", "create_audio_source", "create_media_reader",
    "detect_monitors", "enable_dpi_awareness", "implementation_name", "stdin_read_pending",
]

log = logging.getLogger(__name__)

_warned: set[str] = set()


def implementation_name(plat: str | None = None) -> str:
    """The sub-package for a `sys.platform` value."""
    plat = sys.platform if plat is None else plat
    return "windows" if plat == "win32" else "macos"


def _impl() -> Any:
    return importlib.import_module(f"{__name__}.{implementation_name()}")


def _call(name: str, fallback: Any, *args: Any) -> Any:
    try:
        return getattr(_impl(), name)(*args)
    except NotImplementedError as e:
        if name not in _warned:
            _warned.add(name)
            log.info("platform: %s (using the fallback)", e)
        return fallback() if callable(fallback) else fallback
    except ImportError as e:  # e.g. PyObjC not installed on a Mac
        if name not in _warned:
            _warned.add(name)
            log.warning("platform: %s needs a package that isn't installed (%s); using the fallback. "
                        "Install requirements.txt again.", name, e)
        return fallback() if callable(fallback) else fallback


def create_media_reader() -> MediaReader:
    return _call("create_media_reader", NullMediaReader)


def apple_music_installed() -> bool | None:
    return _call("apple_music_installed", None)


def detect_monitors() -> list[dict[str, Any]]:
    return _call("detect_monitors", list)


def enable_dpi_awareness() -> None:
    _call("enable_dpi_awareness", None)


def create_audio_source() -> Any:
    return _call("create_audio_source", NoAudio)


def audio_from_app() -> bool:
    return bool(_call("audio_from_app", False))


def stdin_read_pending(timeout_s: float | None = None) -> bool:
    return bool(_call("stdin_read_pending", False, timeout_s))


def cache_dir(name: str = "") -> Path:
    """The per-user cache folder, or its sub-folder `name`."""
    def legacy() -> Path:  # what every non-Windows run used before the boundary existed
        import os

        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        path = Path(base) / "Afterglow" / "cache"
        return path / name if name else path

    return _call("cache_dir", legacy, name)
