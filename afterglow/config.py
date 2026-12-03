"""config.json: host/port, lyrics offset, motion/audio switches, and the monitor -> view map.

The file lives at the repo root, is created on first run, and is safe to edit
by hand. Every write re-reads the file first and changes only the keys it
owns, so hand edits made while Afterglow runs are not thrown away.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import threading
from pathlib import Path
from typing import Any, Callable

from .protocol import VIEWS

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PATH = ROOT / "config.json"

DEFAULTS: dict[str, Any] = {
    "host": "127.0.0.1",
    "port": 8765,
    "lyrics_offset_ms": 0,
    "all_monitors_enabled": True,
    "reduced_motion": False,
    "audio_enabled": True,
    "monitors": {},
}

OFFSET_LIMIT_MS = 10_000


def default_view(monitor: dict[str, Any]) -> str:
    """Initial view for a monitor seen for the first time.

    Matches the intended setup: main screen = kinetic, portrait screen =
    bubbles, any other screen = album art.
    """
    if monitor.get("primary"):
        return "kinetic"
    if monitor.get("orientation") == "portrait":
        return "bubbles"
    return "album_art"


def _normalize(data: dict[str, Any]) -> dict[str, Any]:
    out = {**DEFAULTS, **data}
    if not isinstance(out.get("monitors"), dict):
        out["monitors"] = {}
    for entry in out["monitors"].values():
        if entry.get("view") not in VIEWS:
            entry["view"] = "off"
        entry["enabled"] = bool(entry.get("enabled", True))
    try:
        off = int(out["lyrics_offset_ms"])
    except (TypeError, ValueError):
        off = 0
    out["lyrics_offset_ms"] = max(-OFFSET_LIMIT_MS, min(OFFSET_LIMIT_MS, off))
    for key in ("all_monitors_enabled", "reduced_motion", "audio_enabled"):
        out[key] = bool(out[key])
    return out


class Config:
    def __init__(self, path: Path = DEFAULT_PATH) -> None:
        self.path = path
        self._lock = threading.Lock()
        self.data = self._read()
        if not self.path.exists():
            self._write(self.data)

    def _read(self) -> dict[str, Any]:
        if not self.path.exists():
            return _normalize({})
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                raise ValueError("top level must be an object")
            return _normalize(raw)
        except (OSError, ValueError) as e:
            backup = self.path.with_suffix(".json.bad")
            shutil.copyfile(self.path, backup)
            log.error("config.json is invalid (%s); saved a copy to %s and using defaults", e, backup.name)
            return _normalize({})

    def _write(self, data: dict[str, Any]) -> None:
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, self.path)

    def update(self, change: Callable[[dict[str, Any]], None]) -> dict[str, Any]:
        """Re-read the file, apply `change`, save, and return the new data."""
        with self._lock:
            data = self._read()
            change(data)
            data = _normalize(data)
            if data != self.data or not self.path.exists():
                self._write(data)
            self.data = data
            return data

    # -- convenience ---------------------------------------------------------
    @property
    def lyrics_offset_ms(self) -> int:
        return self.data["lyrics_offset_ms"]

    @property
    def reduced_motion(self) -> bool:
        return self.data["reduced_motion"]

    @property
    def audio_enabled(self) -> bool:
        return self.data["audio_enabled"]

    def set_lyrics_offset(self, ms: int) -> int:
        def change(d: dict[str, Any]) -> None:
            d["lyrics_offset_ms"] = int(ms)

        return self.update(change)["lyrics_offset_ms"]

    def register_monitors(self, monitors: list[dict[str, Any]]) -> dict[str, Any]:
        """Add newly seen monitors with a default view; refresh stored names."""

        def change(d: dict[str, Any]) -> None:
            entries = d.setdefault("monitors", {})
            for m in monitors:
                entry = entries.get(m["id"])
                if entry is None:
                    entries[m["id"]] = {
                        "name": m["name"],
                        "view": default_view(m),
                        "enabled": True,
                    }
                else:
                    entry["name"] = m["name"]

        return self.update(change)

    def reload(self) -> dict[str, Any]:
        with self._lock:
            self.data = self._read()
            return self.data
