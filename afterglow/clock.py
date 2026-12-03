"""Playback position model.

Windows media controls report (position, last_updated_time). Apple Music
reports position in whole seconds (rounded down), about once a second, so a
single report only says "the true position is somewhere in this 1-second
window". Taken at face value that gives a sawtooth error of up to 1 s.

While playing we instead track offset = true_position - wall_clock. Each
report narrows the possible offset to [pos - t, pos - t + quantum]. We keep
the last WINDOW reports, take the overlap of their windows and use its
middle. Apple Music's report timer slowly slides against the second
boundary, so the overlap shrinks to tens of ms within about a minute.

If a new report doesn't fit the overlap (allowing `tolerance_ms` for
timestamp jitter), the position really changed (a seek, a stall, a resume
we saw late). The history is then stale and is dropped, so the
estimate follows the new position at once instead of averaging old and new.

A move of the estimate by more than `seek_report_ms` is reported as a
"seek"; smaller corrections are reported as "adjust". In the first seconds
after a resume the player's audio may restart a little away from where its
resume report says, and the clock re-centres once the reports show it
(typically ~3 s in). Such a move, when the report is within
POST_RESUME_ADJUST_MS of our estimate, is labelled "adjust", not "seek".
The same applies after a track starts playing (reset()): Apple Music reports
"0 s" about 1.2 s before the audio really starts. Only the label differs:
the clock moves exactly the same way.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass

# Reports kept for the estimate (~1 minute at Apple Music's ~1 s cadence).
WINDOW = 60
# While paused, a reported position outside our value by more than this is a seek.
PAUSED_SEEK_THRESHOLD_MS = 150
# Uncertainty assumed for a resume point (each side).
RESUME_SLACK_MS = 100
# Estimate moves bigger than this are pushed to clients right away.
PUSH_MOVE_MS = 60
# For this long after a resume, a big re-centre whose report lies within
# POST_RESUME_ADJUST_MS of our estimate is the clock settling ("adjust"), not
# a seek. Real seeks (a scrub, the +-10 s keys) are farther than that.
POST_RESUME_MS = 10_000
POST_RESUME_ADJUST_MS = 1_500


@dataclass
class ClockUpdate:
    changed: bool  # clients need a fresh playback message
    reason: str  # "", "play", "pause", "seek", "adjust"
    new_sample: bool  # the session reported a new (position, time) pair
    reported_live_ms: int  # what this report alone implies right now (window middle)
    predicted_ms: int  # our position right now, before this report
    drift_ms: int  # how far our prediction is outside this report's window (0 = inside)


class PositionClock:
    def __init__(self, tolerance_ms: int, seek_report_ms: int = 400, window: int = WINDOW) -> None:
        self.tolerance_ms = tolerance_ms
        self.seek_report_ms = seek_report_ms
        self.playing = False
        self.duration_ms: int | None = None
        self._windows: deque[tuple[float, float]] = deque(maxlen=window)
        self._offset = 0.0  # true position - wall clock, while playing
        self._paused_pos = 0.0
        self._last_sample: tuple[int, int] | None = None
        self._seen_fine = False  # player has reported a non-whole-second position
        self._pause_pending = False  # paused, but the player's pause report hasn't come yet
        self._resume_pending = False  # resumed, but the player's resume report hasn't come yet
        self._resumed_at: int | None = None  # wall time of the last resume or track start (labelling only)

    # -- model -------------------------------------------------------------
    def quantum(self, pos_ms: int) -> int:
        """Reporting granularity. A player that only ever reports whole
        seconds is assumed to round down: true position in [pos, pos + 1000)."""
        if pos_ms % 1000:
            self._seen_fine = True
        return 0 if self._seen_fine else 1000

    def forget_player(self) -> None:
        """A different app is now the source: relearn its reporting style."""
        self._seen_fine = False

    def _raw_position(self, now_ms: int) -> float:
        return self._offset + now_ms if self.playing else self._paused_pos

    def position(self, now_ms: int) -> int:
        pos = self._raw_position(now_ms)
        if self.duration_ms:
            pos = min(pos, self.duration_ms)
        return max(0, int(round(pos)))

    def _bounds(self) -> tuple[float, float]:
        return max(a for a, _ in self._windows), min(b for _, b in self._windows)

    def _recompute(self) -> None:
        lo, hi = self._bounds()
        # Within tolerance the windows may not quite overlap; the middle of
        # the conflict is the least-wrong compromise.
        self._offset = (lo + hi) / 2

    def _restart_playing(self, lo: float, hi: float) -> None:
        self._windows.clear()
        self._windows.append((lo, hi))
        self._recompute()

    def _add_window(self, a: float, b: float) -> None:
        """Add a report window. If it contradicts the history, the position
        changed at some point we can't pin down, so the history is stale:
        start over from this report."""
        if self._windows:
            lo, hi = self._bounds()
            if max(a - hi, lo - b) > self.tolerance_ms:
                self._windows.clear()
        self._windows.append((a, b))
        self._recompute()

    @staticmethod
    def _signed_outside(value: float, lo: float, hi: float) -> float:
        """0 if value is in [lo, hi]; else how far the window is from it
        (positive: the report is ahead of us)."""
        if value < lo:
            return lo - value
        if value > hi:
            return hi - value
        return 0.0

    # -- inputs ------------------------------------------------------------
    def reset(self, pos_ms: int, at_ms: int, playing: bool, now_ms: int) -> None:
        """New track: start over from this report."""
        q = self.quantum(pos_ms)
        self.playing = playing
        self._pause_pending = self._resume_pending = False
        # A track start settles like a resume: Apple Music reports "0 s"
        # about 1.2 s before the audio really starts (labelling only).
        self._resumed_at = now_ms if playing else None
        if playing:
            self._restart_playing(pos_ms - at_ms, pos_ms - at_ms + q)
        else:
            self._windows.clear()
            self._paused_pos = pos_ms + q / 2
        self._last_sample = (pos_ms, at_ms)

    def update(self, pos_ms: int, at_ms: int, playing: bool, now_ms: int) -> ClockUpdate:
        sample = (pos_ms, at_ms)
        new_sample = sample != self._last_sample
        self._last_sample = sample
        q = self.quantum(pos_ms)

        predicted = self._raw_position(now_ms)
        live_lo = pos_ms + (max(0, now_ms - at_ms) if playing else 0)
        drift = self._signed_outside(predicted, live_lo, live_lo + q) if new_sample else 0.0

        def result(changed: bool, reason: str) -> ClockUpdate:
            return ClockUpdate(changed, reason, new_sample, int(live_lo + q / 2),
                               int(round(predicted)), int(round(drift)))

        def moved(reason_if_big: str = "seek") -> ClockUpdate:
            delta = self._raw_position(now_ms) - predicted
            if abs(delta) > self.seek_report_ms:
                settling = (self._resumed_at is not None
                            and now_ms - self._resumed_at <= POST_RESUME_MS
                            and abs(drift) <= POST_RESUME_ADJUST_MS)
                if settling:
                    return result(True, "adjust")
                self._resumed_at = None  # a real seek ends the settling period
                return result(True, reason_if_big)
            if abs(delta) > PUSH_MOVE_MS:
                return result(True, "adjust")
            return result(False, "")

        # -- play / pause transitions ------------------------------------
        if playing != self.playing:
            self.playing = playing
            self._resumed_at = None if not playing else now_ms
            if not playing:  # paused
                was_offset = self._offset
                self._resume_pending = False
                if new_sample:
                    self._paused_pos = self._pause_point(was_offset, pos_ms, at_ms, q)
                else:
                    # We noticed the pause before the player reported it;
                    # refine when its report arrives.
                    self._paused_pos = predicted
                    self._pause_pending = True
                return result(True, "pause")
            # resumed
            self._pause_pending = False
            start = self._paused_pos
            if new_sample:
                if abs(self._signed_outside(start, pos_ms, pos_ms + q)) > PAUSED_SEEK_THRESHOLD_MS:
                    start = pos_ms + q / 2  # moved while paused
                t0 = at_ms
            else:
                t0 = now_ms  # provisional: up to one poll late
                self._resume_pending = True
            self._restart_playing(start - t0 - RESUME_SLACK_MS, start - t0 + RESUME_SLACK_MS)
            return result(True, "play")

        if not new_sample:
            return result(False, "")

        # -- same state, fresh report --------------------------------------
        if not playing:
            if self._pause_pending:
                # The player's own pause report: pin the pause point with it.
                self._pause_pending = False
                self._paused_pos = self._pause_point(self._offset, pos_ms, at_ms, q)
                return moved()
            if abs(self._signed_outside(self._paused_pos, pos_ms, pos_ms + q)) > PAUSED_SEEK_THRESHOLD_MS:
                self._paused_pos = pos_ms + q / 2
                return result(True, "seek")
            return result(False, "")

        if self._resume_pending:
            self._resume_pending = False
            if abs(self._signed_outside(self._paused_pos, pos_ms, pos_ms + q)) <= PAUSED_SEEK_THRESHOLD_MS:
                # The player's resume report: it says when playback really restarted.
                start = self._paused_pos
                self._restart_playing(start - at_ms - RESUME_SLACK_MS, start - at_ms + RESUME_SLACK_MS)
                return moved()

        self._add_window(pos_ms - at_ms, pos_ms - at_ms + q)
        return moved()

    def _pause_point(self, offset: float, pos_ms: int, at_ms: int, q: int) -> float:
        """Paused position from the player's pause report, refined by our
        running estimate when the two agree."""
        ours = offset + at_ms
        if abs(self._signed_outside(ours, pos_ms, pos_ms + q)) > PAUSED_SEEK_THRESHOLD_MS:
            return pos_ms + q / 2  # paused somewhere else entirely
        return min(max(ours, pos_ms), pos_ms + q)
