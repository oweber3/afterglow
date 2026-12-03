"""The macOS implementation of the platform boundary (see afterglow/platform/__init__.py).

Names and signatures match afterglow/platform/windows/__init__.py. Each
function imports its module only when called, so choosing this package loads
nothing heavy (PyObjC) by itself. The plan and what is still open:
docs/mac-port.md.

- media.py: Apple Music through AppleScript (section 2.1).
- monitors.py: CoreGraphics (section 2.4).
- System audio (section 2.3, option C): the desktop app captures it and sends
  the samples in over the `/audio-in` WebSocket; create_audio_source returns
  that feed (afterglow/audiofeed.py). Without the app (./run.sh alone) the
  feed has no device and the backend reports `audio: "unavailable"`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any


def create_media_reader() -> Any:
    import AppKit  # noqa: F401  (PyObjC: fail here, so the boundary falls back, not at every read)
    import Foundation  # noqa: F401

    from .media import MediaReader

    return MediaReader()


def apple_music_installed() -> bool | None:
    from .media import apple_music_installed as _installed

    return _installed()


def detect_monitors() -> list[dict[str, Any]]:
    from .monitors import detect_monitors as _detect

    return _detect()


def enable_dpi_awareness() -> None:
    """Nothing to do: macOS gives every process real (point and pixel) sizes."""


def create_audio_source() -> Any:
    """The samples the desktop app sends in (afterglow/audiofeed.py)."""
    from ...audiofeed import FEED

    return FEED


def audio_from_app() -> bool:
    """System audio comes from the desktop app's /audio-in feed, not from this process."""
    return True


def stdin_read_pending(timeout_s: float | None = None) -> bool:
    """The stdin probe works around a Windows-only hang (windows/process.py); not needed here."""
    return False


def cache_dir(name: str = "") -> Path:
    """~/Library/Caches/Afterglow[/name]."""
    path = Path.home() / "Library" / "Caches" / "Afterglow"
    return path / name if name else path
