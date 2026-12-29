"""The platform boundary's shared types: what the rest of the backend sees.

Nothing here imports winrt, ctypes or any other operating-system API, so the
engine and the server can import this module on any computer.

- ``MediaSnapshot``: one reading of the media player (moved here from
  afterglow/smtc.py, which still re-exports it).
- ``MediaReader``: the interface the engine needs from a platform's player
  reader: ``read()``, ``control()``, ``read_thumbnail()`` and the
  ``apple_music_open`` attribute. ``read()`` raises ``MediaReadError`` when the
  player couldn't be read at all (a timeout): that is not "nothing playing".
- ``NullMediaReader`` / ``NoAudio``: what a platform without an implementation
  yet gets, so the backend starts and simply reports "nothing playing" and
  "no audio device" (as the default source, NoAudio makes
  afterglow.audio.audio_stream raise ``AudioUnavailable``: status "unavailable").
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol, runtime_checkable

from ..protocol import CONTROL_ACTIONS

if TYPE_CHECKING:  # numpy must not be imported here: see the note at the top of afterglow/audio.py
    import numpy as np


def no_controls() -> dict[str, bool]:
    return {a: False for a in CONTROL_ACTIONS}


@dataclass
class MediaSnapshot:
    source_app: str
    title: str
    artist: str
    album: str
    duration_ms: int | None
    position_ms: int
    updated_at_ms: int  # wall-clock ms when the session last reported position
    playing: bool
    thumbnail: Any  # platform-specific handle for read_thumbnail(), or None
    # What the session supports, and its shuffle/repeat state (None = not reported).
    controls: dict[str, bool] = field(default_factory=no_controls)
    shuffle: bool | None = None
    repeat: str | None = None  # "none" | "track" | "list"
    # How unsure updated_at_ms is, +- ms (None: a real timestamp from the
    # player). The Mac reader sets it: AppleScript gives no time of its own.
    position_slack_ms: int | None = None


@runtime_checkable
class MediaReader(Protocol):
    """What afterglow.engine.Engine uses from a platform's media reader."""

    # Did Apple Music have a session at the last read()? None = unknown / not applicable.
    apple_music_open: bool | None

    async def read(self) -> MediaSnapshot | None:
        """The current track, or None when nothing is playing or loaded."""
        ...

    async def control(self, action: str, position_ms: int | None = None) -> bool:
        """Do `action` (one of protocol.CONTROL_ACTIONS); True if the player accepted."""
        ...

    async def read_thumbnail(self, thumbnail: Any) -> bytes | None:
        """The album art bytes for `MediaSnapshot.thumbnail`, or None when the
        player confirmed the song has no cover. Raises MediaReadError when the
        read failed (a timeout, a restarted helper, a stream the player closed)
        or the answer belonged to another song: that is not "no artwork", so
        the engine keeps asking (AG56)."""
        ...


class NullMediaReader:
    """Reports nothing playing, forever. Used where no reader exists yet."""

    def __init__(self) -> None:
        self.apple_music_open: bool | None = None

    async def read(self) -> MediaSnapshot | None:
        return None

    async def control(self, action: str, position_ms: int | None = None) -> bool:
        return False

    async def read_thumbnail(self, thumbnail: Any) -> bytes | None:
        return None


class AudioUnavailable(RuntimeError):
    """Audio can't be captured in this process (afterglow.server stops trying)."""


class MediaReadError(RuntimeError):
    """This read failed: the player said nothing about what it is doing (an
    AppleScript timeout, a helper that had to be restarted). The engine keeps
    what it shows instead of reading it as "nothing playing" — for a while: a
    player that keeps failing is cleared (engine.READ_FAILURE_GRACE_MS).

    read_thumbnail() raises it too, for an artwork read that failed or belonged
    to another song: that is not a song without a cover."""


class NoAudio:
    """An audio source with no device: afterglow.audio.audio_stream() then
    yields level 0 / no beat (the `Source` protocol's "None = no device")."""

    def __init__(self, sample_rate: int = 48_000) -> None:
        self.sample_rate = sample_rate

    def start(self) -> None:
        pass

    def stop(self) -> None:
        pass

    def read(self) -> "np.ndarray | None":
        return None
