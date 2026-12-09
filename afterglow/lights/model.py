"""Provider-neutral light inventory and playback inputs."""

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass(frozen=True)
class Playback:
    track_id: str
    playing: bool
    accent: str
    palette: tuple[str, ...]
    # The cover's true colours with their share of it, strongest first
    # (afterglow/color.py, extract_cover_details). Empty: use accent + palette.
    cover: tuple[tuple[str, float], ...] = ()


@dataclass(frozen=True)
class Bridge:
    id: str
    host: str = field(repr=False)
    name: str = "Hue Bridge"

    def public(self, *, discovered: bool = False) -> dict[str, str]:
        result = {"id": self.id, "name": self.name}
        if discovered:
            result["host"] = self.host
        return result


@dataclass(frozen=True)
class Pairing:
    bridge: Bridge
    key: str = field(repr=False)

    def saved(self) -> dict[str, str]:
        return {"bridge_id": self.bridge.id, "host": self.bridge.host, "app_key": self.key}


Point = tuple[float, float]
Gamut = tuple[Point, Point, Point]


@dataclass
class Lamp:
    id: str
    name: str
    gamut: Gamut | None
    state: dict[str, Any]


@dataclass(frozen=True)
class Target:
    id: str
    name: str
    kind: str
    members: tuple[str, ...]
    group: str | None = None
    all_colour: bool = True

    def public(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.name, "kind": self.kind, "lights": len(self.members)}


@dataclass
class Inventory:
    lamps: dict[str, Lamp]
    targets: list[Target]
    coloured: set[str]


class ConnectorError(Exception):
    """A public error code, with no raw network or credential details."""


class Connector(Protocol):
    provider: str

    async def discover(self, *, fallback: bool) -> list[Bridge]: ...
    async def pair(self, bridge: Bridge) -> Pairing | None: ...
    async def inventory(self, pairing: Pairing) -> Inventory: ...
    async def write(self, pairing: Pairing, kind: str, rid: str, body: dict[str, Any]) -> None: ...
