"""The Windows implementation of the platform boundary (see afterglow/platform/__init__.py).

Each function imports its module only when called, so choosing this package
loads nothing heavy (winrt, ctypes, numpy) by itself.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any


def create_media_reader() -> Any:
    from .media import MediaReader
    from .volume import SessionVolume

    return MediaReader(volume=SessionVolume())


def apple_music_installed() -> bool | None:
    from .media import apple_music_installed as _installed

    return _installed()


def detect_monitors() -> list[dict[str, Any]]:
    from .monitors import detect_monitors as _detect

    return _detect()


def enable_dpi_awareness() -> None:
    from .monitors import enable_dpi_awareness as _enable

    _enable()


def create_audio_source() -> Any:
    from .audio import LoopbackCapture

    return LoopbackCapture()


def audio_from_app() -> bool:
    """This process captures system audio itself (WASAPI loopback)."""
    return False


def stdin_read_pending(timeout_s: float | None = None) -> bool:
    from . import process

    return process.stdin_read_pending(process.STDIN_PROBE_S if timeout_s is None else timeout_s)


def cache_dir(name: str = "") -> Path:
    """%LOCALAPPDATA%\\Afterglow\\cache[\\name] (the PC's own habit since the first version)."""
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    path = Path(base) / "Afterglow" / "cache"
    return path / name if name else path
