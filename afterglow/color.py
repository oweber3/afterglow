"""Pick the album's accent color and a small palette from cover art."""

from __future__ import annotations

import colorsys
import io

from PIL import Image, ImageStat

FALLBACK_COLOR = "#8a8aff"
MIN_CLUSTER_FRACTION = 0.02  # ignore specks smaller than 2% of the image
GRAYSCALE_CHROMA = 0.12  # below this the cover is effectively colorless
MIN_BRIGHTNESS = 0.55  # every color must stay visible on a black screen
SIDE_SAMPLE_COUNT = 6
SIDE_STRIP_FRACTION = 0.12


def _hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*(max(0, min(255, round(c))) for c in rgb))


def _chroma(rgb: tuple[int, int, int]) -> float:
    return (max(rgb) - min(rgb)) / 255


def _visible(rgb: tuple[float, float, float]) -> tuple[float, float, float]:
    h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in rgb))
    v = max(v, MIN_BRIGHTNESS)
    return tuple(c * 255 for c in colorsys.hsv_to_rgb(h, s, v))  # type: ignore[return-value]


def _distinct(a: tuple[int, int, int], b: tuple[int, int, int]) -> bool:
    ha, sa, _ = colorsys.rgb_to_hsv(*(c / 255 for c in a))
    hb, sb, _ = colorsys.rgb_to_hsv(*(c / 255 for c in b))
    hue_gap = min(abs(ha - hb), 1 - abs(ha - hb)) * 360
    rgb_gap = sum((x - y) ** 2 for x, y in zip(a, b)) ** 0.5
    return hue_gap > 25 or rgb_gap > 90 or abs(sa - sb) > 0.35


def _span(i: int, count: int, size: int) -> tuple[int, int]:
    """Pixel range [lo, hi) for sample `i` of `count` along an axis of length `size`."""
    lo = min(size - 1, round(i * size / count))
    hi = min(size, max(lo + 1, round((i + 1) * size / count)))
    return lo, hi


def _sample_sides(img: Image.Image, count: int = SIDE_SAMPLE_COUNT) -> dict[str, list[str]]:
    """Sample `count` glow-fit colors along each edge, ordered clockwise around the screen."""
    w, h = img.size
    dx = max(1, round(w * SIDE_STRIP_FRACTION))
    dy = max(1, round(h * SIDE_STRIP_FRACTION))

    def avg(box: tuple[int, int, int, int]) -> str:
        mean = ImageStat.Stat(img.crop(box)).mean
        return _hex(_visible((mean[0], mean[1], mean[2])))

    top = [avg((x0, 0, x1, dy)) for i in range(count) for x0, x1 in (_span(i, count, w),)]
    right = [avg((w - dx, y0, w, y1)) for i in range(count) for y0, y1 in (_span(i, count, h),)]
    bottom = [avg((x0, h - dy, x1, h)) for i in range(count - 1, -1, -1) for x0, x1 in (_span(i, count, w),)]
    left = [avg((0, y0, dx, y1)) for i in range(count - 1, -1, -1) for y0, y1 in (_span(i, count, h),)]
    return {"top": top, "right": right, "bottom": bottom, "left": left}


def _palette_from_image(img: Image.Image) -> tuple[str, list[str]]:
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


def _open_thumbnail(image_bytes: bytes) -> Image.Image | None:
    try:
        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    except Exception:
        return None
    img.thumbnail((96, 96))
    return img


def extract_colors(image_bytes: bytes) -> tuple[str, list[str]]:
    """Return (accent color, palette of 3) as #rrggbb strings."""
    img = _open_thumbnail(image_bytes)
    if img is None:
        return FALLBACK_COLOR, [FALLBACK_COLOR] * 3
    return _palette_from_image(img)


def extract_palette_sides(image_bytes: bytes, count: int = SIDE_SAMPLE_COUNT) -> dict[str, list[str]] | None:
    """Return clockwise edge colors {"top","right","bottom","left"} or None if unreadable."""
    if count < 1:
        raise ValueError("count must be >= 1")
    img = _open_thumbnail(image_bytes)
    return _sample_sides(img, count) if img is not None else None


def extract_cover_colors(image_bytes: bytes, count: int = SIDE_SAMPLE_COUNT) -> tuple[str, list[str], dict[str, list[str]] | None]:
    """Return (accent color, palette of 3, side palettes or None) in one decode."""
    if count < 1:
        raise ValueError("count must be >= 1")
    img = _open_thumbnail(image_bytes)
    if img is None:
        return FALLBACK_COLOR, [FALLBACK_COLOR] * 3, None
    color, palette = _palette_from_image(img)
    return color, palette, _sample_sides(img, count)
