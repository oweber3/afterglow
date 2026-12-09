"""Compute the latest desired fade and journal the pre-sync light state."""

import json
import math
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .colour import clamp_gamut
from .model import Inventory, Playback
from .show import FADE_MS, FAST_BEAT_S, Beat, looks, mode  # noqa: F401  (FADE_MS: kept for importers)

HUE_LEAD_S = 0.10  # a command takes about this long to show on a Hue lamp
HUE_HOLD_S = 0.12  # a pulse stays up this long before easing back
HUE_BUDGET_PER_S = 8  # commands a second for beats (the bridge takes about 10)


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


def hue_per_beat(period: float | None) -> int:
    """How many Hue lamps can flash on one beat: two commands each (up, then
    the ease back) within the bridge's budget."""
    if not period:
        return HUE_BUDGET_PER_S
    every = 2 if period < FAST_BEAT_S else 1  # show.py: a fast beat pulses every other time
    return max(1, math.floor(HUE_BUDGET_PER_S * period * every / 2))


def fades(inventory: Inventory, playback: Playback, settings: dict[str, Any],
          selected: set[str], beat: Beat | None = None, at: float = 0.0, *,
          slots: int | None = None) -> list[Fade]:
    """The command for each selected lamp at time `at` (when it will land).

    `beat` and `at` drive the beat modes (afterglow/lights/show.py). `slots`:
    all lamps of all providers (default: these), so the colours are spread
    across the whole room; these lamps are the first slots."""
    lamps = sorted(selected)
    count = max(len(lamps), slots or 0)
    period = beat.period if beat is not None and beat.locked(at) else None
    shown = looks(count, playback, settings, beat, at, hold=HUE_HOLD_S,
                  limited=len(lamps), per_beat=hue_per_beat(period))
    bodies = {}
    for rid, look in zip(lamps, shown):
        x, y = clamp_gamut(look.colour.xy, inventory.lamps[rid].gamut)
        bodies[rid] = {"on": {"on": True}, "color": {"xy": {"x": x, "y": y}},
                       "dimming": {"brightness": round(max(1.0, look.level * 100), 1)},
                       "dynamics": {"duration": look.fade_ms}}

    # Use a grouped write only when it produces precisely the same fade on all
    # its lamps. This also prevents touching white-only lamps and double writes
    # when a room and an overlapping zone or individual lamp are selected.
    # Never while following the beat: a group takes one command a second.
    commands = []
    for target in inventory.targets:
        if (mode(playback, settings) != "off" or target.id not in settings["lights_targets"]
                or not target.group or not target.all_colour or not target.members):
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
