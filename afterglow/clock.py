"""Playback position model.

Windows media controls report (position, last_updated_time). Apple Music
updates that pair irregularly, so the live position is interpolated:

    live = reported_position + (now - last_updated_time)   while playing

We keep our own anchor (position at a wall-clock instant) and only move it
when something real happens: a track change, play/pause, or a reported
position that disagrees with our prediction by more than the seek threshold.
Small disagreements are reporting noise and are ignored so the time never
jitters on screen.
"""

from __future__ import annotations

from dataclasses import dataclass

# While paused, any position change bigger than this is a seek.
PAUSED_SEEK_THRESHOLD_MS = 150


@dataclass
class ClockUpdate:
    changed: bool  # anchor moved: clients need a new playback message
    reason: str  # "", "play", "pause", "seek"
    new_sample: bool  # the media session reported a new (position, time) pair
    reported_live_ms: int  # what the session's numbers imply right now
    predicted_ms: int  # what our model predicted right now (before any change)
    drift_ms: int  # reported_live - predicted


class PositionClock:
    def __init__(self, seek_threshold_ms: int) -> None:
        self.seek_threshold_ms = seek_threshold_ms
        self.anchor_pos_ms = 0
        self.anchor_wall_ms = 0
        self.playing = False
        self.duration_ms: int | None = None
        self._last_sample: tuple[int, int] | None = None

    # -- model -------------------------------------------------------------
    def position(self, now_ms: int) -> int:
        pos = self.anchor_pos_ms
        if self.playing:
            pos += now_ms - self.anchor_wall_ms
        if self.duration_ms:
            pos = min(pos, self.duration_ms)
        return max(0, pos)

    def _set(self, pos_ms: int, now_ms: int) -> None:
        if self.duration_ms:
            pos_ms = min(pos_ms, self.duration_ms)
        self.anchor_pos_ms = max(0, int(pos_ms))
        self.anchor_wall_ms = now_ms

    @staticmethod
    def reported_live(
        reported_pos_ms: int, reported_at_ms: int, playing: bool, now_ms: int
    ) -> int:
        if not playing:
            return reported_pos_ms
        age = max(0, now_ms - reported_at_ms)
        return reported_pos_ms + age

    # -- inputs ------------------------------------------------------------
    def reset(
        self, reported_pos_ms: int, reported_at_ms: int, playing: bool, now_ms: int
    ) -> None:
        """New track: trust the session's numbers outright."""
        self.playing = playing
        self._set(self.reported_live(reported_pos_ms, reported_at_ms, playing, now_ms), now_ms)
        self._last_sample = (reported_pos_ms, reported_at_ms)

    def update(
        self, reported_pos_ms: int, reported_at_ms: int, playing: bool, now_ms: int
    ) -> ClockUpdate:
        sample = (reported_pos_ms, reported_at_ms)
        new_sample = sample != self._last_sample
        self._last_sample = sample

        predicted = self.position(now_ms)
        live = self.reported_live(reported_pos_ms, reported_at_ms, playing, now_ms)
        drift = live - predicted

        def result(changed: bool, reason: str) -> ClockUpdate:
            return ClockUpdate(changed, reason, new_sample, live, predicted, drift)

        if playing != self.playing:
            self.playing = playing
            if new_sample:
                # The session reported the transition with a fresh position.
                self._set(live, now_ms)
            else:
                # No fresh numbers: freeze/resume exactly where we were.
                self._set(predicted, now_ms)
            return result(True, "play" if playing else "pause")

        if not new_sample:
            return result(False, "")

        threshold = self.seek_threshold_ms if playing else PAUSED_SEEK_THRESHOLD_MS
        if abs(drift) > threshold:
            self._set(live, now_ms)
            return result(True, "seek")
        return result(False, "")
