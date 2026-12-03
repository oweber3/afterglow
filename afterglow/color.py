"""Pick the album's accent color and a small palette from cover art."""

from __future__ import annotations

import colorsys
import io

from PIL import Image

FALLBACK_COLOR = "#8a8aff"
MIN_CLUSTER_FRACTION = 0.02  # ignore specks smaller than 2% of the image
GRAYSCALE_CHROMA = 0.12  # below this the cover is effectively colorless
MIN_BRIGHTNESS = 0.55  # every color must stay visible on a black screen


def _hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*(max(0, min(255, round(c))) for c in rgb))


def _chroma(rgb: tuple[int, int, int]) -> float:
    return (max(rgb) - min(rgb)) / 255


def _visible(rgb: tuple[int, int, int]) -> tuple[float, float, float]:
    h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in rgb))
    v = max(v, MIN_BRIGHTNESS)
    return tuple(c * 255 for c in colorsys.hsv_to_rgb(h, s, v))  # type: ignore[return-value]


def _distinct(a: tuple[int, int, int], b: tuple[int, int, int]) -> bool:
    ha, sa, _ = colorsys.rgb_to_hsv(*(c / 255 for c in a))
    hb, sb, _ = colorsys.rgb_to_hsv(*(c / 255 for c in b))
    hue_gap = min(abs(ha - hb), 1 - abs(ha - hb)) * 360
    rgb_gap = sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5
    return hue_gap > 25 or rgb_gap > 90 or abs(sa - sb) > 0.35


def extract_colors(image_bytes: bytes) -> tuple[str, list[str]]:
    """Return (accent color, palette of 3) as #rrggbb strings."""
    try:
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception:
        return FALLBACK_COLOR, [FALLBACK_COLOR] * 3
    img.thumbnail((96, 96))
    q = img.quantize(colors=12, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette() or []
    counts = q.getcolors() or []
    total = sum(n for n, _ in counts) or 1

    clusters = []
    for n, idx in counts:
        frac = n / total
        if frac < MIN_CLUSTER_FRACTION:
            continue
        rgb = (pal[idx * 3], pal[idx * 3 + 1], pal[idx * 3 + 2])
        clusters.append((frac, rgb))
    if not clusters:
        return FALLBACK_COLOR, [FALLBACK_COLOR] * 3

    # Dominant *and* saturated: a big colorful area beats a tiny vivid speck
    # and beats a big gray area.
    def score(c: tuple[float, tuple[int, int, int]]) -> float:
        frac, rgb = c
        return (frac**0.5) * _chroma(rgb)

    ranked = sorted(clusters, key=score, reverse=True)
    if _chroma(ranked[0][1]) < GRAYSCALE_CHROMA:
        ranked = sorted(clusters, key=lambda c: c[0], reverse=True)

    picked: list[tuple[int, int, int]] = []
    for _, rgb in ranked:
        if all(_distinct(rgb, p) for p in picked):
            picked.append(rgb)
        if len(picked) == 3:
            break

    accent = _visible(picked[0])
    palette = [_hex(_visible(p)) for p in picked]
    # Pad with shades of the accent so the palette always has 3 entries.
    h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in accent))
    shades = [(h, s, min(1.0, v * 1.15)), ((h + 0.06) % 1, s, v * 0.85)]
    while len(palette) < 3:
        hh, ss, vv = shades[len(palette) - 1]
        palette.append(_hex(tuple(c * 255 for c in colorsys.hsv_to_rgb(hh, ss, max(vv, MIN_BRIGHTNESS)))))
    return _hex(accent), palette
