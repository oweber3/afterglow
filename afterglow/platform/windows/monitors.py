"""Detect connected monitors (Windows, no admin needed).

(Moved here from afterglow/monitors.py, which is now a shim; logic unchanged.)

Uses QueryDisplayConfig, which gives each active display's desktop position
and size in physical pixels, its rotation, and the monitor's own EDID name
("Acer XB271HU", ...). The id is built from the EDID maker/product code plus a
hash of the device path, so it stays the same across reboots and when other
monitors are plugged in or out.
"""

from __future__ import annotations

import ctypes
import hashlib
import sys
from ctypes import wintypes
from typing import Any

if sys.platform != "win32":  # pragma: no cover
    raise ImportError("monitors.py only runs on Windows")

user32 = ctypes.WinDLL("user32", use_last_error=True)
shcore = ctypes.WinDLL("shcore")

QDC_ONLY_ACTIVE_PATHS = 0x2
ERROR_SUCCESS = 0
ERROR_INSUFFICIENT_BUFFER = 122
DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE = 1
DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME = 2
MONITOR_DEFAULTTONEAREST = 2
MDT_EFFECTIVE_DPI = 0

# DISPLAYCONFIG_ROTATION: 1 = 0°, 2 = 90°, 3 = 180°, 4 = 270°
_ROTATION_DEG = {1: 0, 2: 90, 3: 180, 4: 270}


class LUID(ctypes.Structure):
    _fields_ = [("LowPart", wintypes.DWORD), ("HighPart", wintypes.LONG)]


class RATIONAL(ctypes.Structure):
    _fields_ = [("Numerator", ctypes.c_uint32), ("Denominator", ctypes.c_uint32)]


class PATH_SOURCE_INFO(ctypes.Structure):
    _fields_ = [
        ("adapterId", LUID),
        ("id", ctypes.c_uint32),
        ("modeInfoIdx", ctypes.c_uint32),
        ("statusFlags", ctypes.c_uint32),
    ]


class PATH_TARGET_INFO(ctypes.Structure):
    _fields_ = [
        ("adapterId", LUID),
        ("id", ctypes.c_uint32),
        ("modeInfoIdx", ctypes.c_uint32),
        ("outputTechnology", ctypes.c_uint32),
        ("rotation", ctypes.c_uint32),
        ("scaling", ctypes.c_uint32),
        ("refreshRate", RATIONAL),
        ("scanLineOrdering", ctypes.c_uint32),
        ("targetAvailable", wintypes.BOOL),
        ("statusFlags", ctypes.c_uint32),
    ]


class PATH_INFO(ctypes.Structure):
    _fields_ = [
        ("sourceInfo", PATH_SOURCE_INFO),
        ("targetInfo", PATH_TARGET_INFO),
        ("flags", ctypes.c_uint32),
    ]


class REGION2D(ctypes.Structure):
    _fields_ = [("cx", ctypes.c_uint32), ("cy", ctypes.c_uint32)]


class VIDEO_SIGNAL_INFO(ctypes.Structure):
    _fields_ = [
        ("pixelRate", ctypes.c_uint64),
        ("hSyncFreq", RATIONAL),
        ("vSyncFreq", RATIONAL),
        ("activeSize", REGION2D),
        ("totalSize", REGION2D),
        ("videoStandard", ctypes.c_uint32),
        ("scanLineOrdering", ctypes.c_uint32),
    ]


class TARGET_MODE(ctypes.Structure):
    _fields_ = [("targetVideoSignalInfo", VIDEO_SIGNAL_INFO)]


class SOURCE_MODE(ctypes.Structure):
    _fields_ = [
        ("width", ctypes.c_uint32),
        ("height", ctypes.c_uint32),
        ("pixelFormat", ctypes.c_uint32),
        ("position", wintypes.POINTL),
    ]


class DESKTOP_IMAGE_INFO(ctypes.Structure):
    _fields_ = [
        ("PathSourceSize", wintypes.POINTL),
        ("DesktopImageRegion", wintypes.RECTL),
        ("DesktopImageClip", wintypes.RECTL),
    ]


class _MODE_UNION(ctypes.Union):
    _fields_ = [
        ("targetMode", TARGET_MODE),
        ("sourceMode", SOURCE_MODE),
        ("desktopImageInfo", DESKTOP_IMAGE_INFO),
    ]


class MODE_INFO(ctypes.Structure):
    _fields_ = [
        ("infoType", ctypes.c_uint32),
        ("id", ctypes.c_uint32),
        ("adapterId", LUID),
        ("u", _MODE_UNION),
    ]


class DEVICE_INFO_HEADER(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_uint32),
        ("size", ctypes.c_uint32),
        ("adapterId", LUID),
        ("id", ctypes.c_uint32),
    ]


class TARGET_DEVICE_NAME(ctypes.Structure):
    _fields_ = [
        ("header", DEVICE_INFO_HEADER),
        ("flags", ctypes.c_uint32),
        ("outputTechnology", ctypes.c_uint32),
        ("edidManufactureId", ctypes.c_uint16),
        ("edidProductCodeId", ctypes.c_uint16),
        ("connectorInstance", ctypes.c_uint32),
        ("monitorFriendlyDeviceName", ctypes.c_wchar * 64),
        ("monitorDevicePath", ctypes.c_wchar * 128),
    ]


assert ctypes.sizeof(PATH_INFO) == 72
assert ctypes.sizeof(MODE_INFO) == 64

user32.GetDisplayConfigBufferSizes.argtypes = [
    ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(ctypes.c_uint32)
]
user32.GetDisplayConfigBufferSizes.restype = wintypes.LONG
user32.QueryDisplayConfig.argtypes = [
    ctypes.c_uint32,
    ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(PATH_INFO),
    ctypes.POINTER(ctypes.c_uint32), ctypes.POINTER(MODE_INFO),
    ctypes.c_void_p,
]
user32.QueryDisplayConfig.restype = wintypes.LONG
user32.DisplayConfigGetDeviceInfo.argtypes = [ctypes.POINTER(DEVICE_INFO_HEADER)]
user32.DisplayConfigGetDeviceInfo.restype = wintypes.LONG
user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
user32.MonitorFromPoint.restype = wintypes.HMONITOR
shcore.GetDpiForMonitor.argtypes = [
    wintypes.HMONITOR, ctypes.c_int, ctypes.POINTER(wintypes.UINT), ctypes.POINTER(wintypes.UINT)
]


def enable_dpi_awareness() -> None:
    """Make Windows report real pixel sizes/DPI to this process."""
    try:
        # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except (AttributeError, OSError):
        pass


def _edid_maker(code: int) -> str:
    # EDID packs three 5-bit letters, stored big-endian.
    code = ((code & 0xFF) << 8) | (code >> 8)
    letters = [(code >> 10) & 0x1F, (code >> 5) & 0x1F, code & 0x1F]
    if not all(1 <= c <= 26 for c in letters):
        return "UNK"
    return "".join(chr(ord("A") + c - 1) for c in letters)


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


user32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MONITORINFO)]
user32.GetMonitorInfoW.restype = wintypes.BOOL


def _desktop_rect(x: int, y: int) -> tuple[int, int, int, int] | None:
    """Monitor rectangle as the desktop sees it (already rotated).

    QueryDisplayConfig's source size is unrotated on some drivers (seen on a
    portrait-mounted 1920x1080 panel), so the size comes from here.
    """
    hmon = user32.MonitorFromPoint(wintypes.POINT(x, y), MONITOR_DEFAULTTONEAREST)
    info = MONITORINFO()
    info.cbSize = ctypes.sizeof(MONITORINFO)
    if not hmon or not user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
        return None
    r = info.rcMonitor
    if (r.left, r.top) != (x, y):
        return None
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def _scale_at(x: int, y: int) -> float:
    try:
        hmon = user32.MonitorFromPoint(wintypes.POINT(x, y), MONITOR_DEFAULTTONEAREST)
        dx, dy = wintypes.UINT(), wintypes.UINT()
        if shcore.GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, ctypes.byref(dx), ctypes.byref(dy)) == 0:
            return round(dx.value / 96, 2)
    except OSError:
        pass
    return 1.0


def _query() -> tuple[ctypes.Array, ctypes.Array, int]:
    for _ in range(5):
        n_paths, n_modes = ctypes.c_uint32(), ctypes.c_uint32()
        rc = user32.GetDisplayConfigBufferSizes(
            QDC_ONLY_ACTIVE_PATHS, ctypes.byref(n_paths), ctypes.byref(n_modes)
        )
        if rc != ERROR_SUCCESS:
            raise OSError(rc, "GetDisplayConfigBufferSizes failed")
        paths = (PATH_INFO * n_paths.value)()
        modes = (MODE_INFO * n_modes.value)()
        rc = user32.QueryDisplayConfig(
            QDC_ONLY_ACTIVE_PATHS, ctypes.byref(n_paths), paths,
            ctypes.byref(n_modes), modes, None,
        )
        if rc == ERROR_SUCCESS:
            return paths, modes, n_paths.value
        if rc != ERROR_INSUFFICIENT_BUFFER:  # displays changed mid-query: retry
            raise OSError(rc, "QueryDisplayConfig failed")
    raise OSError(ERROR_INSUFFICIENT_BUFFER, "display config kept changing")


def detect_monitors() -> list[dict[str, Any]]:
    """Return active monitors sorted left-to-right, top-to-bottom.

    Coordinates are physical pixels on the Windows virtual desktop; the
    primary monitor's top-left is (0, 0).
    """
    paths, modes, count = _query()
    found: dict[str, dict[str, Any]] = {}
    for i in range(count):
        path = paths[i]
        src_idx = path.sourceInfo.modeInfoIdx
        if src_idx >= len(modes) or modes[src_idx].infoType != DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE:
            continue
        sm = modes[src_idx].u.sourceMode
        x, y, w, h = sm.position.x, sm.position.y, sm.width, sm.height
        rect = _desktop_rect(x, y)
        if rect:
            x, y, w, h = rect
        elif _ROTATION_DEG.get(path.targetInfo.rotation, 0) in (90, 270) and w > h:
            w, h = h, w

        tn = TARGET_DEVICE_NAME()
        tn.header.type = DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME
        tn.header.size = ctypes.sizeof(TARGET_DEVICE_NAME)
        tn.header.adapterId = path.targetInfo.adapterId
        tn.header.id = path.targetInfo.id
        name, device_path, maker, product = "", "", "UNK", 0
        if user32.DisplayConfigGetDeviceInfo(ctypes.byref(tn.header)) == ERROR_SUCCESS:
            name = tn.monitorFriendlyDeviceName
            device_path = tn.monitorDevicePath
            maker = _edid_maker(tn.edidManufactureId)
            product = tn.edidProductCodeId
        key = device_path or f"{path.targetInfo.adapterId.LowPart}:{path.targetInfo.id}"
        mon_id = f"{maker}{product:04X}-{hashlib.sha1(key.lower().encode()).hexdigest()[:6]}"
        if mon_id in found:  # cloned/mirrored output: same monitor, keep one
            continue
        found[mon_id] = {
            "id": mon_id,
            "name": name or f"Display {i + 1}",
            "primary": x == 0 and y == 0,
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "rotation": _ROTATION_DEG.get(path.targetInfo.rotation, 0),
            "orientation": "portrait" if h > w else "landscape",
            "scale": _scale_at(x + w // 2, y + h // 2),
        }
    return sorted(found.values(), key=lambda m: (m["x"], m["y"]))


def main() -> None:
    """Quick manual check: python -m afterglow.monitors"""
    import json

    enable_dpi_awareness()
    print(json.dumps(detect_monitors(), indent=2))


if __name__ == "__main__":
    main()
