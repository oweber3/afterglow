"""Bring a rendered room into the Vinyl look: the render's pictures and numbers in, web files out.

    python -m tools.vinyl_room <folder with the renders and scene.json>

Writes web/views/vinyl/room/*.webp (each plate whole and at half size, and the light over the pile,
which is soft enough for a quarter) and web/views/vinyl/scene.js.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

LOOK = Path(__file__).resolve().parent.parent / "web" / "views" / "vinyl"


def main(source: Path) -> None:
    scenes = json.loads((source / "scene.json").read_text(encoding="utf-8"))
    room = LOOK / "room"
    room.mkdir(exist_ok=True)
    for name, scene in scenes.items():
        size = (scene["width"], scene["height"])
        plate = Image.open(source / f"{name}-plate.png").convert("RGB")
        light = Image.open(source / f"{name}-pilelight.png").convert("RGB")
        for picture, share, file, quality in (
            (plate, 1, f"{name}.webp", 90),
            (plate, 2, f"{name}-small.webp", 90),
            (light, 4, f"{name}-pile.webp", 88),
        ):
            to = (size[0] // share, size[1] // share)
            out = picture if picture.size == to else picture.resize(to, Image.Resampling.LANCZOS)
            out.save(room / file, "WEBP", quality=quality, method=6)
            print(f"{file}: {to[0]}x{to[1]}, {(room / file).stat().st_size // 1024} KB")
    (LOOK / "scene.js").write_text(
        "// The numbers the room was rendered with. Written by tools/vinyl_room.py; don't edit.\n"
        "// Metres, z up, the wall at y = 0 and the desk at z = 0; safe and lyrics in plate pixels.\n"
        f"export const SCENES = {json.dumps(scenes, indent=2)};\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
