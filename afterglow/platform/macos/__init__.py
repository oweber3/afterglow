"""macOS implementation of the platform boundary: STUBS ONLY.

Nothing here is implemented: it was prepared on a Windows PC, where macOS code
cannot be run or tested. Every function raises NotImplementedError, which
afterglow/platform/__init__.py catches and answers with a harmless fallback
(nothing playing, no audio, no monitors, the old cache path), so the backend
starts. Fill these in on a Mac; the plan is docs/mac-port.md (sections 2 and 4).
Names and signatures must match afterglow/platform/windows/__init__.py.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

_WHERE = "docs/mac-port.md"


def _todo(what: str) -> NotImplementedError:
    return NotImplementedError(f"macOS {what} is not written yet: see {_WHERE}")


def create_media_reader() -> Any:
    """TODO(mac): Apple Music reader (docs/mac-port.md section 2.1)."""
    raise _todo("media reader")


def apple_music_installed() -> bool | None:
    """TODO(mac): is the Music app present (docs/mac-port.md section 2.1)."""
    raise _todo("Apple Music check")


def detect_monitors() -> list[dict[str, Any]]:
    """TODO(mac): CoreGraphics monitor list (docs/mac-port.md section 2.4)."""
    raise _todo("monitor detection")


def enable_dpi_awareness() -> None:
    """TODO(mac): probably nothing to do (docs/mac-port.md section 2.4)."""
    raise _todo("DPI awareness")


def create_audio_source() -> Any:
    """TODO(mac): system audio capture, or none (docs/mac-port.md section 2.3)."""
    raise _todo("system audio capture")


def stdin_read_pending(timeout_s: float | None = None) -> bool:
    """TODO(mac): almost certainly just `return False` (docs/mac-port.md section 2.6)."""
    raise _todo("stdin probe")


def cache_dir(name: str = "") -> Path:
    """TODO(mac): ~/Library/Caches/Afterglow[/name] (docs/mac-port.md section 2.5)."""
    raise _todo("cache folder")
