"""Each lyric view's own look options (album_layout, lens_tilt, ...).

They are listed once, in web/shared/data/viewoptions.json ("options"): the views, the in-screen
quick panel and the settings window read the same list, so a new option is added there only.
This module reads it for config.json and the `settings` message. The web folder always sits
next to the afterglow package (in the repo, and bundled in the installed app: see
packaging/afterglow-backend.spec), where server.py serves it from too.

Kinds:
  choice  one of `values` (a list of [value, label]).
  toggle  true or false.
  color   one of `values`, or a fixed colour "#rrggbb" (lowercase).
A missing or invalid value means `default`, which is always the view's look from before the
option existed.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

SPEC_PATH = Path(__file__).resolve().parent.parent / "web" / "shared" / "data" / "viewoptions.json"
KINDS = ("choice", "toggle", "color")
_KEY = re.compile(r"^[a-z]+_[a-z_]+$")
_HEX_COLOR = re.compile(r"^#[0-9a-f]{6}$")


def _check(key: str, spec: Any) -> dict[str, Any]:
    """One option's spec, checked so a broken list fails at start-up, not at a client's edit."""
    if not _KEY.match(key) or not isinstance(spec, dict) or spec.get("kind") not in KINDS:
        raise ValueError(f"viewoptions.json: bad option {key!r}")
    kind = spec["kind"]
    default = spec.get("default")
    if kind == "toggle":
        if not isinstance(default, bool):
            raise ValueError(f"viewoptions.json: {key} needs a true/false default")
        return {"kind": kind, "default": default, "values": ()}
    values = spec.get("values")
    if (not isinstance(values, list) or not values
            or not all(isinstance(v, list) and len(v) == 2 and isinstance(v[0], str) for v in values)):
        raise ValueError(f"viewoptions.json: {key} needs [value, label] pairs")
    allowed = tuple(v[0] for v in values)
    if default not in allowed:
        raise ValueError(f"viewoptions.json: {key}'s default is not one of its values")
    return {"kind": kind, "default": default, "values": allowed}


def view_names(path: Path = SPEC_PATH) -> tuple[str, ...]:
    """The views the list knows (its "views" keys: album, bubbles, ...), in the list's order."""
    data = json.loads(path.read_text(encoding="utf-8"))
    views = data.get("views") if isinstance(data, dict) else None
    if not isinstance(views, dict) or not all(isinstance(v, str) and v.isalpha() for v in views):
        raise ValueError("viewoptions.json: no \"views\"")
    return tuple(views)


def load(path: Path = SPEC_PATH) -> dict[str, dict[str, Any]]:
    """{key: {"kind", "default", "values"}} in the list's order."""
    data = json.loads(path.read_text(encoding="utf-8"))
    options = data.get("options") if isinstance(data, dict) else None
    if not isinstance(options, dict):
        raise ValueError("viewoptions.json: no \"options\"")
    return {key: _check(key, spec) for key, spec in options.items()}


VIEW_OPTIONS: dict[str, dict[str, Any]] = load()
VIEW_NAMES: tuple[str, ...] = view_names()
VIEW_OPTION_DEFAULTS: dict[str, Any] = {key: spec["default"] for key, spec in VIEW_OPTIONS.items()}


def validate(key: str, value: Any) -> tuple[bool, Any]:
    """Strict check for a client's set_settings value: (ok, value)."""
    spec = VIEW_OPTIONS[key]
    if spec["kind"] == "toggle":
        return isinstance(value, bool), value
    if not isinstance(value, str):
        return False, None
    if value in spec["values"]:
        return True, value
    if spec["kind"] == "color" and _HEX_COLOR.match(value):
        return True, value
    return False, None


def lenient(key: str, value: Any) -> Any:
    """A value from a hand-edited config.json: an upper-case colour is lowered, anything
    else invalid falls back to the default."""
    if VIEW_OPTIONS[key]["kind"] == "color" and isinstance(value, str) and _HEX_COLOR.match(value.lower()):
        value = value.lower()
    ok, v = validate(key, value)
    return v if ok else VIEW_OPTIONS[key]["default"]
