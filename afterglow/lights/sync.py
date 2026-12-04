"""Compute the latest desired fade and journal the pre-sync light state."""

import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .colour import clamp_gamut, srgb_to_xy
from .model import Inventory, Playback

FADE_MS = {"slow": 4000, "medium": 2000, "fast": 800}


class RateLimit:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.next_bridge = 0.0
        self.next_group: dict[str, float] = {}

    def delay(self, kind: str, rid: str) -> float:
        group = self.next_group.get(rid, 0.0) if kind == "grouped_light" else 0.0
        return max(0.0, max(self.next_bridge, group) - self.clock())

    def record(self, kind: str, rid: str) -> None:
        now = self.clock()
        self.next_bridge = now + 0.1
        if kind == "grouped_light":
            self.next_group[rid] = now + 1.0


@dataclass
class Fade:
    kind: str
    rid: str
    members: tuple[str, ...]
    body: dict[str, Any]


def selected_lamps(inventory: Inventory, target_ids: list[str]) -> set[str]:
    selected = set(target_ids)
    return {rid for t in inventory.targets if t.id in selected for rid in t.members
            if rid in inventory.coloured}


def source_colours(playback: Playback, settings: dict[str, Any]) -> tuple[str, ...]:
    """The colours lamps take in turn. The first is the main colour."""
    source = settings["lights_source"]
    if source == "album":
        return (playback.accent, *playback.palette[:3])
    if source == "fixed":
        return (settings["lights_color"],)
    accent = settings["accent_color"]
    return (playback.accent if accent == "album" else accent,)


def base_brightness(playback: Playback, settings: dict[str, Any]) -> float:
    """Brightness in percent before the per-colour floor."""
    dim = 0.3 if not playback.playing and settings["lights_dim_on_pause"] else 1.0
    return settings["lights_brightness"] * 100 * dim


def colour_floor(luminance: float, settings: dict[str, Any]) -> float:
    """Dark album colours are shown dimmer, but never fully dark."""
    return max(0.25, min(1.0, luminance / 0.06)) if settings["lights_source"] == "album" else 1.0


def fades(inventory: Inventory, playback: Playback, settings: dict[str, Any],
          selected: set[str]) -> list[Fade]:
    colours = source_colours(playback, settings)
    brightness = base_brightness(playback, settings)
    duration = FADE_MS[settings["lights_speed"]]
    samples = [srgb_to_xy(colour) for colour in colours]
    bodies = {}
    for i, rid in enumerate(sorted(selected)):
        xy, luminance = samples[i % len(samples)]
        x, y = clamp_gamut(xy, inventory.lamps[rid].gamut)
        floor = colour_floor(luminance, settings)
        bodies[rid] = {"on": {"on": True}, "color": {"xy": {"x": x, "y": y}},
                       "dimming": {"brightness": round(brightness * floor, 2)},
                       "dynamics": {"duration": duration}}

    # Use a grouped write only when it produces precisely the same fade on all
    # its lamps. This also prevents touching white-only lamps and double writes
    # when a room and an overlapping zone or individual lamp are selected.
    commands = []
    for target in inventory.targets:
        if (target.id not in settings["lights_targets"] or not target.group
                or not target.all_colour or not target.members):
            continue
        member = bodies.get(target.members[0])
        if member and all(bodies.get(rid) == member for rid in target.members):
            commands.append(Fade("grouped_light", target.group, target.members, member))
            for rid in target.members:
                del bodies[rid]
    commands.extend(Fade("light", rid, (rid,), body) for rid, body in bodies.items())
    return commands


class Journal:
    """Per-bridge cache file. Commit the original state before any write."""

    def __init__(self, path: Path):
        self.path = path
        try:
            states = json.loads(path.read_text("utf-8"))
        except FileNotFoundError:
            states = {}
        if not isinstance(states, dict) or any(not isinstance(s, dict) for s in states.values()):
            raise ValueError("invalid light snapshot")
        self.states: dict[str, dict[str, Any]] = states

    def store(self, states: dict[str, dict[str, Any]]) -> None:
        if states:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            with tmp.open("w", encoding="utf-8") as stream:
                json.dump(states, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(tmp, self.path)
        else:
            self.path.unlink(missing_ok=True)
        self.states = states
