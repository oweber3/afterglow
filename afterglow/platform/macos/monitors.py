"""Detect connected monitors on macOS (CoreGraphics through PyObjC; no permission needed).

docs/mac-port.md section 2.4. Each monitor dict has the same keys as the
Windows one (afterglow/platform/windows/monitors.py).

Coordinates: macOS lays displays out in points. Electron reports the same
points as `bounds` and the backing scale as `scaleFactor`, and on anything but
Windows electron/lib/match.js compares backend monitors with
`bounds x scaleFactor`. So each monitor here is its own point rectangle times
its own scale: the two sides always agree, mixed Retina setups included.

The id is the display's EDID maker letters and model number plus a hash of
maker, model and serial number (the display's unit number when it reports no
serial), so it survives reboots and other monitors coming and going.
"""

from __future__ import annotations

import hashlib
from typing import Any


def edid_maker(vendor: int) -> str:
    """CGDisplayVendorNumber (the EDID manufacturer id, e.g. 0x0610) -> "APP"."""
    letters = [(vendor >> 10) & 0x1F, (vendor >> 5) & 0x1F, vendor & 0x1F]
    if not all(1 <= c <= 26 for c in letters):
        return "UNK"
    return "".join(chr(ord("A") + c - 1) for c in letters)


def monitor_id(vendor: int, model: int, serial: int, unit: int) -> str:
    key = f"{vendor}:{model}:{serial}" if serial else f"{vendor}:{model}:unit{unit}"
    return f"{edid_maker(vendor)}{model & 0xFFFF:04X}-{hashlib.sha1(key.encode()).hexdigest()[:6]}"


def monitor_entry(*, vendor: int, model: int, serial: int, unit: int, name: str, main: bool,
                  x: float, y: float, width: float, height: float, scale: float,
                  rotation: float) -> dict[str, Any]:
    """One monitor dict from a display's CoreGraphics facts (point bounds)."""
    w, h = round(width * scale), round(height * scale)
    return {
        "id": monitor_id(vendor, model, serial, unit),
        "name": name,
        "primary": bool(main),
        "x": round(x * scale),
        "y": round(y * scale),
        "width": w,
        "height": h,
        "rotation": int(round(rotation)) % 360,
        "orientation": "portrait" if h > w else "landscape",
        "scale": round(scale, 2),
    }


def _names() -> dict[int, str]:
    """Display id -> the name macOS shows ("Built-in Retina Display", "DELL U2720Q")."""
    try:
        from AppKit import NSScreen

        out = {}
        for s in NSScreen.screens():
            num = s.deviceDescription().get("NSScreenNumber")
            if num is not None:
                out[int(num)] = str(s.localizedName())
        return out
    except Exception:  # names are cosmetic: never fail detection over one
        return {}


def detect_monitors() -> list[dict[str, Any]]:
    """Active monitors sorted left-to-right, top-to-bottom (mirrors counted once)."""
    import Quartz as Q

    err, ids, count = Q.CGGetActiveDisplayList(32, None, None)
    if err:
        raise OSError(err, "CGGetActiveDisplayList failed")
    names = _names()
    found: dict[str, dict[str, Any]] = {}
    for i, d in enumerate(ids[:count]):
        if Q.CGDisplayMirrorsDisplay(d):  # a mirror of another display: same picture
            continue
        b = Q.CGDisplayBounds(d)
        mode = Q.CGDisplayCopyDisplayMode(d)
        scale = 1.0
        if mode is not None and Q.CGDisplayModeGetWidth(mode):
            scale = Q.CGDisplayModeGetPixelWidth(mode) / Q.CGDisplayModeGetWidth(mode)
        builtin = bool(Q.CGDisplayIsBuiltin(d))
        entry = monitor_entry(
            vendor=int(Q.CGDisplayVendorNumber(d)), model=int(Q.CGDisplayModelNumber(d)),
            serial=int(Q.CGDisplaySerialNumber(d)), unit=int(Q.CGDisplayUnitNumber(d)),
            name=names.get(int(d)) or ("Built-in Display" if builtin else f"Display {i + 1}"),
            main=bool(Q.CGDisplayIsMain(d)),
            x=b.origin.x, y=b.origin.y, width=b.size.width, height=b.size.height,
            scale=scale, rotation=Q.CGDisplayRotation(d),
        )
        found.setdefault(entry["id"], entry)
    return sorted(found.values(), key=lambda m: (m["x"], m["y"]))


def main() -> None:
    """Quick manual check: python -m afterglow.platform.macos.monitors"""
    import json

    print(json.dumps(detect_monitors(), indent=2))


if __name__ == "__main__":
    main()
