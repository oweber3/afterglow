"""The macOS implementation of the platform boundary (see afterglow/platform/__init__.py).

Names and signatures match afterglow/platform/windows/__init__.py. Each
function imports its module only when called, so choosing this package loads
nothing heavy (PyObjC) by itself. The plan and what is still open:
docs/mac-port.md.

- media.py: Apple Music through AppleScript (section 2.1).
- monitors.py: CoreGraphics (section 2.4).
- System audio capture is not written (section 2.3, option A: none for now):
  create_audio_source raises NotImplementedError, and the boundary answers
  with NoAudio, so the backend reports `audio: "unavailable"`.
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
    raise NotImplementedError("macOS system audio capture is not written yet (no beat-reactive glow): "
                              "see docs/mac-port.md section 2.3")


def stdin_read_pending(timeout_s: float | None = None) -> bool:
    """The stdin probe works around a Windows-only hang (windows/process.py); not needed here."""
    return False


def cache_dir(name: str = "") -> Path:
    """~/Library/Caches/Afterglow[/name]."""
    path = Path.home() / "Library" / "Caches" / "Afterglow"
    return path / name if name else path
