"""Compatibility shim: the Windows media reader moved to afterglow/platform/windows/media.py.

This module IS that module (same object), so every old import and every
monkeypatch of its names keeps working. New code: use afterglow.platform.
"""

import sys

from .platform.windows import media as _media

sys.modules[__name__] = _media
