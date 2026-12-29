"""sRGB conversion and projection onto the nearest point in a Hue gamut."""

import math

from .model import Gamut, Point

# Screen colours are gamma-encoded; an LED's light is linear in the value sent. Without
# this, mid-tones come out too light (purple turns lilac) and oranges turn yellow.
GAMMA = 2.2


def led_value(value: float, gain: float = 1.0) -> int:
    """A screen channel (0-255) as the value to send an RGB LED. A channel that is
    on never rounds down to off, so a dim colour keeps its hue."""
    v = max(0.0, min(255.0, float(value)))
    sent = round(255 * (v / 255) ** GAMMA * gain)
    return max(1, sent) if v and gain > 0 else sent

GAMUTS: dict[str, Gamut] = {
    "A": ((0.704, 0.296), (0.2151, 0.7106), (0.138, 0.08)),
    "B": ((0.675, 0.322), (0.409, 0.518), (0.167, 0.04)),
    "C": ((0.692, 0.308), (0.17, 0.7), (0.153, 0.048)),
}


def _linear(channel: int) -> float:
    c = channel / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def srgb_to_xy(colour: str) -> tuple[Point, float]:
    """Hue's wide RGB to XYZ matrix. Return chromaticity and relative luminance."""
    r, g, b = (_linear(int(colour[i:i + 2], 16)) for i in (1, 3, 5))
    x = r * 0.664511 + g * 0.154324 + b * 0.162028
    y = r * 0.283881 + g * 0.668433 + b * 0.047685
    z = r * 0.000088 + g * 0.072310 + b * 0.986039
    total = x + y + z
    return ((x / total, y / total) if total else (0.3127, 0.3290)), y


def clamp_gamut(point: Point, gamut: Gamut | None) -> Point:
    if gamut is None:
        return point
    px, py = point
    edges = list(zip(gamut, (*gamut[1:], gamut[0])))
    # The point is inside when it is on the same side of all three directed edges.
    sides = [(bx - ax) * (py - ay) - (by - ay) * (px - ax)
             for (ax, ay), (bx, by) in edges]
    if min(sides) >= 0 or max(sides) <= 0:
        return point
    nearest = []
    for (ax, ay), (bx, by) in edges:
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length)) if length else 0
        nearest.append((ax + t * dx, ay + t * dy))
    return min(nearest, key=lambda p: math.dist(p, point))
