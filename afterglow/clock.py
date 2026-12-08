"""Playback position model.

Windows media controls report (position, last_updated_time). What Apple
Music for Windows actually reports (measured with tools/record_smtc.py and the
audio loopback, Dec 2026; see the "Timing" section handed back for the README):

- whole seconds, rounded down, on a timer of about 1025 ms;
- each timer report carries the position the player had at the PREVIOUS
  report's time, stamped with the current time ("one report stale"). Read at
  face value that puts the clock about one second behind what is heard;
  anchored at the previous report's time, every stretch of reports agrees to
  within a few ms;
- reports caused by an event (a new track, a resume) carry the position at
  their own time: a track's audio starts at its first "0 s" report;
- at a track change the title can switch a moment before the position does,
  so the new track's first snapshot may still carry the old track's position
  (and, seen live, a few more reports on the old timeline can follow).

Players that report exact (non-whole-second) positions are taken at face
value (+-EXACT_SLACK_MS). A whole-second player is read as fresh until it
shows the stale pattern (a track start followed by "0 s" again a full report
later, or reports that only fit the stale reading), or until the engine names
it as Apple Music (`forget_player(app)`).

Estimate. While playing we track offset = true_position - wall_clock. Each
report narrows the offset to a window [pos - t, pos - t + quantum]. We keep
the recent windows that agree and aim at the middle of their overlap (right
after a track start: at the start the reports allow). A report that disagrees
by more than `tolerance_ms` is not acted on alone: the estimate only moves
when two reports in a row agree on a new offset (a small shift: slewed), or
at once when the report is JUMP_MS or more away (a seek: stepped). For the
first TRACK_SETTLE_MS of a track, reports that fit the previous track's
timeline are ignored.

What views see. The shown position is a continuous line: position_ms at
sampled_at_ms, advancing at `rate` (1.0 normally). Corrections are slewed:
the rate goes up to 1 +- MAX_SLEW until caught up, so the line never jumps.
Only a seek (or a refinement of one within SEEK_SETTLE_MS), a shift of
PAIR_STEP_MS or more, a pause, a resume or a new track steps it. The line
only changes when update() returns changed=True, so a view that extrapolates
position_ms + rate * elapsed from the last pushed message is exactly on it.
Views that ignore `rate` (extrapolate at 1x) see a small step (at most
LEGACY_PUSH_MS plus one poll of slew) each time the line is re-pushed.
No backward slew is made for a correction within the noise band
(`tolerance_ms`), nor in the first START_NO_BACK_MS of a track.

Labels (ClockUpdate.reason, also `last_reason`): a move of the shown position
by more than `seek_report_ms` is a "seek"; anything else that changes the
line is "adjust" (including the start or end of a slew). In the first seconds
after a resume a big re-centre whose report lies within POST_RESUME_ADJUST_MS
of our estimate is labelled "adjust": the clock settling, not a seek. So is
a small step back right after a seek (SEEK_REREPORT_MS): the player
re-reporting where the seek really landed, and the step back when a track's
audio turns out to have started late (LATE_START_MS).

Scrubs (whole-second stale players). A report under BURST_GAP_MS after the
previous one and far off the estimate (or the third such report in a row) is a drag of the progress bar: the line is
held as it is until the burst ends, then stepped once to the burst's last
report, read as fresh (minus SCRUB_RESTART_MS while the audio restarts).

Joins. A mid-track join (whole-second stale player) is read as a timer
report, one report stale. If the next report, a timer period later, carries
the same whole second, the join report was an event's (fresh) and the clock
starts over from it ("seek": it was ~1 s early). A first-seen "0 s" is read as
the track's start report; if the next report, a period later, already says
"1 s", it was the first timer report and the start was ~1.2 s before it.

Time. All times are the PC's wall clock in ms. WallClockWatch (used by the
engine every poll) notices the wall clock jumping against the monotonic clock
(time sync, a manual change) and the clock is moved onto the new time
(shift_time), so a jump never moves the shown position. No update for
SLEEP_GAP_MS or more while playing means the machine slept: the line is held
where it was, and the next report places it again (within that report's
reading, nearest the held line). mock/drift.py replays all of this.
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
# For this long after a resume, a big re-centre whose report lies within
# POST_RESUME_ADJUST_MS of our estimate is the clock settling ("adjust"), not
# a seek. Real seeks (a scrub, the +-10 s keys) are farther than that.
POST_RESUME_MS = 10_000
POST_RESUME_ADJUST_MS = 1_500

# A single report this far outside the estimate's window is a real move (a
# seek) and is followed at once. Measured noise: under 10 ms with the stale
# reading, under 100 ms with the fresh one.
JUMP_MS = 200
# Right after a seek, a refinement at least this big is stepped (part of
# the seek); smaller ones are slewed.
STEP_MS = 400
# Reports from exact (non-whole-second) players count as +-this, for jitter.
EXACT_SLACK_MS = 50
# A reader that can say how uncertain a report's time is (the Mac reader:
# AppleScript has no timestamp, so a report's time is somewhere inside the
# script's run) passes slack_ms; the report then counts as +-max(slack_ms,
# EXACT_SLACK_MS). A playing report less sure than UNTRUSTED_SLACK_MS (a
# reply that took about 1/3 s or more) is not used to move the clock at all:
# Music was busy, and its position could be from any moment of the wait.
UNTRUSTED_SLACK_MS = 150
# ...but never more than this many in a row: if Music stays that slow, the
# next report is used (widened by its slack), so a seek made meanwhile is
# still followed within about a second or two. And never one whose whole
# window (widened by its slack) is JUMP_MS or more from the shown position:
# however unsure its time, the position moved (a seek), so it is followed at
# once. A track that starts on an unsure report runs from the middle of its
# window provisionally, and is re-anchored (even backward) on the first
# prompt report.
UNTRUSTED_MAX_RUN = 3
# A shift shown by two agreeing reports (not a lone far-off one) is slewed
# unless it is at least this big.
PAIR_STEP_MS = 1000
# Slewing: the rate is 1 + error / SLEW_TIME_MS, kept within +-MAX_SLEW and
# at least MIN_SLEW away from 1, until the error is within SETTLED_MS.
MAX_SLEW = 0.10
MIN_SLEW = 0.01
SLEW_TIME_MS = 2000
SETTLED_MS = 8
RATE_STEP = 0.01  # rates are rounded to this, so small error changes don't re-push
# While slewing, re-push the line once 1x views would be this far off it.
LEGACY_PUSH_MS = 10
# No backward correction this long after a track starts.
START_NO_BACK_MS = 5000
# In a track's first START_GUARD_MS (whole-second players) a change needs two
# agreeing reports at least START_SEEK_MS off (unmistakably a seek), or one
# START_LONE_SEEK_MS off. Anything smaller is ignored until the guard
# ends, then handled as usual (slewed). Live, Apple Music sent reports ~0.6-0.9 s
# off in the first seconds of a track that were not seeks.
START_GUARD_MS = 5000
START_SEEK_MS = 2000
# ...except a single report this far off (a real seek, e.g. from our own
# controls; the old track's timeline is filtered out separately).
START_LONE_SEEK_MS = 10_000
# At a track start the position is this far along at the first "0 s"
# report's timestamp (measured 10-78 ms from the reports that follow; the
# audio loopback agrees to within ~40 ms).
START_LEAD_MS = 40
# For this long after a stepped move (a seek), the next reports' refinement
# of it is stepped too if big: it is part of the same seek.
SEEK_SETTLE_MS = 3000
# Apple Music (seen on the Mac, streamed songs) reports a seek's position at
# once, then 0.4-0.7 s later re-reports it 0.38-0.63 s earlier while the
# stream buffers. A backward move of at most SEEK_REREPORT_MS within
# SEEK_REREPORT_WINDOW_MS of a seek is that re-report: the clock follows it,
# but labels it "adjust", not "seek", so views hold their lyric position
# until the music catches up instead of jumping back (client.js's guard).
SEEK_REREPORT_MS = 750
SEEK_REREPORT_WINDOW_MS = 1500
# The old track's report under a new title is at most about one report old.
STALE_TITLE_MAX_AGE_MS = 1500
# For this long after a track change, reports that fit the previous track's
# timeline are ignored (players briefly report the old position after a skip).
TRACK_SETTLE_MS = 3000
OLD_TIMELINE_MS = 1500  # how close to the old timeline counts as "fits"
# The timer's usual spacing (measured 1019-1035 ms). A report outside it may
# be a late or early timer report (stale) or an event's own report (fresh),
# so both readings are allowed for it.
CADENCE_MS = (900, 1150)
# Late track start (Apple Music for Windows, measured on 4 starts): normally
# "0 s" is reported twice (the start report, then the first timer report
# ~1.2 s later); when the audio starts ~1 s late it is reported a third time,
# ~2.2 s after the start. A "0 s" report at least LATE_START_MS after the
# start report means song time 0 was near the previous (first timer) report:
# measured 188 ms before it to 25 ms after it.
LATE_START_MS = 1700
# The first timer report after a start report comes about this long after it
# (measured ~1.2-1.25 s; it still says "0 s", being one report stale).
FIRST_TIMER_MS = 1200
LATE_START_LEAD_MS = 80
# Scrubbing Apple Music's progress bar (Windows, 11 measured scrubs): while
# dragging, reports come every 15-20 ms, mixing the dragged position and the
# old one. The burst's last report carries the release position at its own
# time, and the audio restarts from it about SCRUB_RESTART_MS later. Reports
# closer than BURST_GAP_MS are a burst.
BURST_GAP_MS = 300
# Report bursts are normal in a track's first seconds (gapless starts, skips):
# there only a far-off report in a burst counts as a scrub.
SCRUB_RUN_AFTER_START_MS = 5000
SCRUB_RESTART_MS = 200
# Player ids known to report stale positions.
STALE_PLAYERS = ("applemusic",)
# A gap this long between two updates while playing means the machine slept
# (or hung): the audio may not have moved meanwhile, so the line is held where
# it was and the next reports place it again (see _after_gap). Shorter gaps
# (a busy machine) are bridged: the audio kept playing.
SLEEP_GAP_MS = 30_000
# The PC's wall clock (time.time(), Date.now(), the players' timestamps) moved
# this much against the monotonic clock between two polls: a jump (time sync,
# a manual change), handled by WallClockWatch and PositionClock.shift_time.
WALL_JUMP_MS = 100


@dataclass
class ClockUpdate:
    changed: bool  # clients need a fresh playback message
    reason: str  # "", "play", "pause", "seek", "adjust"
    new_sample: bool  # the session reported a new (position, time) pair
    reported_live_ms: int  # what this report alone implies right now (window middle)
    predicted_ms: int  # our position right now, before this report
    drift_ms: int  # how far our prediction is outside this report's window (0 = inside)
    rate: float = 1.0  # speed of the shown position from now on (1.0 = real time)


def _gap(a: tuple[float, float], b: tuple[float, float]) -> float:
    """How far apart two windows are (0 if they overlap). If b's ends have
    crossed (reports already conflicting a little), the distance is to its
    far end, so the conflict can't grow unnoticed."""
    return max(a[0] - b[1], b[0] - a[1], 0.0)


def _overlap(ws) -> tuple[float, float]:
    return max(a for a, _ in ws), min(b for _, b in ws)


class PositionClock:
    def __init__(self, tolerance_ms: int, seek_report_ms: int = 400, window: int = WINDOW) -> None:
        self.tolerance_ms = tolerance_ms
        self.seek_report_ms = seek_report_ms
        self.playing = False
        self.duration_ms: int | None = None
        self.last_reason = ""  # reason of the last update that changed the line
        self._windows: deque[tuple[float, float]] = deque(maxlen=window)
        # The shown line while playing: position _line_pos at _line_at, moving at _rate.
        self._line_pos = 0.0
        self._line_at = 0
        self._rate = 1.0
        self._target = 0.0  # best estimate of the offset (true position - wall clock)
        self._prior: float | None = None  # preferred offset while the windows allow it
        self._pending: list[tuple[float, float]] = []  # recent disagreeing windows
        self._paused_pos = 0.0
        self._last_sample: tuple[int, int] | None = None
        self._prev_at: int | None = None  # timestamp of the previous report while playing
        self._prev_gap: int | None = None  # interval before that report (None: after an event)
        self._event: tuple[int, int] | None = None  # (pos, at) of the last start / resume report
        self._event_window: tuple[float, float] | None = None
        self._seen_fine = False  # player has reported a non-whole-second position
        self._stale = False  # reports are read as one report stale
        self._stale_known = False  # the player was named, or showed which it is
        self._alt: deque[tuple[float, float]] = deque(maxlen=window)  # windows under the other reading
        self._pause_pending = False  # paused, but the player's pause report hasn't come yet
        self._resume_pending = False  # resumed, but the player's resume report hasn't come yet
        self._resumed_at: int | None = None  # wall time of the last resume (labelling only)
        self._started_at: int | None = None  # wall time of the last track start
        self._need_start = False  # new track whose first snapshot was still the old track's
        self._seeked_at: int | None = None  # wall time of the last stepped (confirmed) move
        self._noticed_at = 0  # wall time we noticed a resume before its report
        # (playing, offset or paused position) of the track before the last reset
        self._old_timeline: tuple[bool, float] | None = None
        self._late_watch: int | None = None  # time of a "0 s" start report, until the position moves
        self._scrub: tuple[int, int] | None = None  # last (pos, at) of a scrub's burst, while in one
        self._burst_run = 0  # playing reports in a row under BURST_GAP_MS apart
        self._slack = EXACT_SLACK_MS  # timing slack of the report being handled (exact players)
        self.untrusted_reports = 0  # playing reports skipped as too unsure (UNTRUSTED_SLACK_MS)
        self._untrusted_run = 0  # ...in a row
        # Slack of the unsure track-start report the line runs from, until a
        # prompt report re-anchors it (0: not provisional).
        self._provisional = 0
        # A mid-track join read as one report stale: (pos, at) of that report,
        # until the next report shows whether it was (see _join_was_fresh).
        self._join: tuple[int, int] | None = None
        self._updated_at: int | None = None  # `now` of the last update() (for SLEEP_GAP_MS)
        self._after_sleep = False  # held over a long gap; the next report places the line
        self._gap_from = 0  # `now` of the last update before that gap
        self._gap_seek = False  # the next playback message after a long gap is a "seek"

    # -- model -------------------------------------------------------------
    def quantum(self, pos_ms: int) -> int:
        """Reporting granularity. A player that only ever reports whole
        seconds is assumed to round down: true position in [pos, pos + 1000)."""
        if pos_ms % 1000:
            self._seen_fine = True
        return 0 if self._seen_fine else 1000

    def forget_player(self, app: str | None = None) -> None:
        """A different app is now the source: relearn its reporting style.
        If its id is given and it is a player known to report stale
        positions (Apple Music), read it that way from the start."""
        self._seen_fine = False
        self._stale = app is not None and any(m in app.lower() for m in STALE_PLAYERS)
        self._stale_known = self._stale

    @property
    def stale_reports(self) -> bool:
        """Whether reports are read as one report stale (whole-second players only)."""
        return self._stale and not self._seen_fine

    def _raw_position(self, now_ms: int) -> float:
        if not self.playing:
            return self._paused_pos
        return self._line_pos + self._rate * (now_ms - self._line_at)

    def position(self, now_ms: int) -> int:
        pos = self._raw_position(now_ms)
        if self.duration_ms:
            pos = min(pos, self.duration_ms)
        return max(0, int(round(pos)))

    def rate(self, now_ms: int | None = None) -> float:
        """Speed of the shown position (1.0 = real time; 0 while held or paused)."""
        return self._rate if self.playing else 0.0

    def _set_line(self, pos: float, now_ms: int, rate: float) -> None:
        self._line_pos, self._line_at, self._rate = pos, now_ms, rate

    def _jump_to(self, offset: float, now_ms: int) -> None:
        """Step the shown position onto the estimate."""
        self._target = offset
        self._set_line(offset + now_ms, now_ms, 1.0)

    def _best(self) -> float:
        lo, hi = _overlap(self._windows)
        if lo > hi:  # within tolerance the windows may not quite overlap
            return (lo + hi) / 2
        if self._prior is not None:  # the allowed offset nearest the preferred one
            return min(max(self._prior, lo), hi)
        return (lo + hi) / 2

    def _steer(self, now_ms: int) -> bool:
        """Pick the slew rate toward the estimate. Re-anchors the line (and
        returns True: push it) when the rate changes, or when views that
        ignore the rate would drift LEGACY_PUSH_MS off it."""
        if not self.playing or self._rate == 0.0:
            return False
        here = self._raw_position(now_ms)
        err = self._target + now_ms - here
        rate = 1.0
        if abs(err) > SETTLED_MS:
            backward_ok = (-err > self.tolerance_ms
                           and (self._started_at is None or now_ms - self._started_at >= START_NO_BACK_MS))
            if err > 0 or backward_ok:
                k = min(MAX_SLEW, max(MIN_SLEW, abs(err) / SLEW_TIME_MS))
                k = round(k / RATE_STEP) * RATE_STEP
                rate = 1.0 + k if err > 0 else 1.0 - k
        if abs(rate - self._rate) > 1e-9:
            self._set_line(here, now_ms, rate)
            return True
        if rate != 1.0 and abs((rate - 1.0) * (now_ms - self._line_at)) > LEGACY_PUSH_MS:
            self._set_line(here, now_ms, rate)
            return True
        return False

    def _restart_playing(self, lo: float, hi: float, now_ms: int, prior: float | None = None) -> None:
        self._windows.clear()
        self._alt.clear()
        self._pending.clear()
        self._windows.append((lo, hi))
        self._event_window = (lo, hi)
        self._prior = prior
        self._jump_to(self._best(), now_ms)

    def _report_windows(self, pos_ms: int, at_ms: int, q: int):
        """(fresh reading, stale reading) of a report while playing. The stale
        reading anchors the position at the previous report's time; next to an
        event (or after a gap) the report may be either, so it gets both."""
        fresh = (pos_ms - at_ms, pos_ms - at_ms + q)
        prev = self._prev_at
        if q == 0:
            # An exact player: allow for its timestamp jitter.
            fresh = (fresh[0] - self._slack, fresh[1] + self._slack)
            return fresh, fresh
        if prev is None or at_ms <= prev:
            return fresh, fresh
        # The previous report must itself have been a timer report: right after
        # an event or a burst of reports (measured at gapless starts and skips:
        # 10-15 reports 20-300 ms apart) the engine's polls can miss some, so
        # "the previous report" may not be the one this report describes.
        after_timer = self._prev_gap is not None and self._prev_gap >= CADENCE_MS[0]
        if after_timer and CADENCE_MS[0] <= at_ms - prev <= CADENCE_MS[1]:
            return fresh, (pos_ms - prev, pos_ms - prev + q)
        # Off the timer's cadence: a late or early timer report (stale) or an
        # event's own report (fresh). Allow both.
        return fresh, (pos_ms - at_ms, pos_ms - prev + q)

    def _learn_staleness(self, pos_ms: int, at_ms: int, q: int, fresh, stale, now_ms: int) -> bool:
        """Watch for proof of how the player reports, when not told.
        Returns True if the reading changed (the estimate was rebuilt)."""
        if self._stale_known or q == 0:
            return False
        # A track's "0 s" start report, then a timer report a full second
        # later still at 0: a fresh player would have moved on by then. (After
        # a resume the same pattern could also be audio restarting late, so
        # only track starts count.)
        if (self._event is not None and self._event[0] == 0 and pos_ms == 0
                and at_ms - self._event[1] >= 1010):
            return self._adopt(True, now_ms)
        cur, alt = (stale, fresh) if self._stale else (fresh, stale)
        self._alt.append(alt)
        if len(self._alt) >= 3:
            a_lo, a_hi = _overlap(self._alt)
            c_lo, c_hi = _overlap(list(self._windows) + [cur])
            if c_lo - c_hi > self.tolerance_ms and a_lo - a_hi <= 0:
                return self._adopt(not self._stale, now_ms)
        return False

    def _adopt(self, stale: bool, now_ms: int) -> bool:
        """Switch reading and rebuild the estimate from the other reading's
        windows (the start / resume report reads the same either way)."""
        if self._stale == stale:
            self._stale_known = True
            return False
        alt = list(self._alt)
        windows = ([self._event_window] if self._event_window is not None else []) + alt
        if not windows:
            # Nothing to rebuild the estimate from (a seek back to "0 s" looks
            # like a late track start). Adopting would leave the clock with no
            # windows at all, and every report after it would throw until the
            # track changed: keep this reading, and let the next reports show
            # which one it is.
            return False
        self._stale_known = True
        self._stale = stale
        self._alt.clear()
        self._pending.clear()
        self._windows.clear()
        self._windows.extend(windows)
        before = self._target
        self._target = self._best()
        if abs(self._target - before) >= STEP_MS:
            self._jump_to(self._target, now_ms)
        return True

    # -- inputs ------------------------------------------------------------
    def reset(self, pos_ms: int, at_ms: int, playing: bool, now_ms: int, slack_ms: int | None = None,
              first_seen: bool = False) -> None:
        """New track: start over from this report. `slack_ms`: see UNTRUSTED_SLACK_MS.
        `first_seen`: no track was being followed just before (Afterglow just
        started, or "nothing playing"), so the track's start report may have
        been missed (see _zero_was_first_timer)."""
        self._slack = max(EXACT_SLACK_MS, slack_ms or 0)
        # The old track's latest report, still playing and fresh: the title
        # switched a moment before the position did. (A repeat of an old,
        # paused or long-gone sample is the same track seen again.)
        stale_title = (self._last_sample == (pos_ms, at_ms) and pos_ms > 0 and playing
                       and self.playing and 0 <= now_ms - at_ms <= STALE_TITLE_MAX_AGE_MS)
        # Remember the old track's timeline: for a moment after a skip the
        # player can still report it under the new title.
        if self._last_sample is not None and (self.playing or self._paused_pos):
            self._old_timeline = (self.playing, self._raw_position(now_ms) - (now_ms if self.playing else 0))
        else:
            self._old_timeline = None
        # Also stale: a fresh report we never saw under the old title that
        # continues the old track's timeline (seen with fast polling: the
        # title and the old track's last report change together).
        if (not stale_title and pos_ms > 0 and playing and self.playing and self._old_timeline
                and 0 <= now_ms - at_ms <= STALE_TITLE_MAX_AGE_MS and self._old_timeline[0]):
            expected = self._old_timeline[1] + at_ms
            stale_title = expected - 1100 - OLD_TIMELINE_MS <= pos_ms <= expected + OLD_TIMELINE_MS
        q = self.quantum(pos_ms)
        self.playing = playing
        self._pause_pending = self._resume_pending = False
        self._resumed_at = None
        self._started_at = now_ms
        self._last_sample = (pos_ms, at_ms)
        self._prev_at = None
        self._prev_gap = None
        self._need_start = False
        self._windows.clear()
        self._alt.clear()
        self._pending.clear()
        self._event = None
        self._event_window = None
        self._prior = None
        self._seeked_at = None
        self._late_watch = None
        self._scrub = None
        self._burst_run = 0
        self.last_reason = ""
        self._provisional = 0
        self._join = None
        self._after_sleep = False
        self._gap_seek = False
        self._updated_at = now_ms
        if stale_title:
            # The title changed a moment before the position did: this is
            # still the old track's report, and the new track is starting
            # about now. Run from 0 until its own first report.
            self._need_start = True
            self._paused_pos = 0.0
            self._target = -now_ms
            self._set_line(0.0, now_ms, 1.0)
            return
        if playing:
            lo = pos_ms - at_ms
            hi = lo + q
            # At "0 s" the track started right at this report.
            prior = lo + START_LEAD_MS if (q and pos_ms == 0) else None
            if not q:
                lo, hi = lo - self._slack, hi + self._slack
            elif pos_ms and self.stale_reports:
                # Joined mid-track: a timer report, so about one report
                # (900-1150 ms, nearly always ~1025) stale.
                lo, hi = lo + 900, hi + 1150
            self._restart_playing(lo, hi, now_ms, prior)
            self._prev_at = at_ms
            self._prev_gap = None
            self._event = (pos_ms, at_ms)
            if q and self.stale_reports and (pos_ms or first_seen):
                self._join = (pos_ms, at_ms)
            if q and pos_ms == 0:
                self._late_watch = at_ms
            # Too unsure to trust (see UNTRUSTED_SLACK_MS): the middle of
            # its window may be ~half a second off either way.
            if slack_ms is not None and slack_ms > UNTRUSTED_SLACK_MS:
                self._provisional = self._slack
        else:
            self._paused_pos = pos_ms + q / 2

    def update(self, pos_ms: int, at_ms: int, playing: bool, now_ms: int,
               slack_ms: int | None = None) -> ClockUpdate:
        """Fold in one report. `slack_ms`: how unsure the report's time is
        (see UNTRUSTED_SLACK_MS); None for readers with a real timestamp."""
        u = self._update(pos_ms, at_ms, playing, now_ms, slack_ms)
        if self._gap_seek and self.playing:
            # Views extrapolated right through the gap: whatever the line
            # does now, they must follow it at once (client.js holds on a
            # backward move that isn't a "seek").
            self._gap_seek = False
            if u.reason in ("", "adjust"):
                u.changed, u.reason = True, "seek"
                self.last_reason = "seek"
        return u

    def _update(self, pos_ms: int, at_ms: int, playing: bool, now_ms: int,
                slack_ms: int | None = None) -> ClockUpdate:
        """Fold in one report. `slack_ms`: how unsure the report's time is
        (see UNTRUSTED_SLACK_MS); None for readers with a real timestamp."""
        sample = (pos_ms, at_ms)
        new_sample = sample != self._last_sample
        self._slack = max(EXACT_SLACK_MS, slack_ms or 0)
        last, self._updated_at = self._updated_at, now_ms
        if (last is not None and now_ms - last >= SLEEP_GAP_MS and self.playing
                and not self._need_start):
            self._hold_over_gap(last, now_ms)
        if self._need_start:
            if not new_sample:
                return ClockUpdate(False, "", False, 0, 0, 0, self.rate())
            # The new track's own first report: start from it.
            before = self._raw_position(now_ms)
            old_timeline = self._old_timeline
            self._last_sample = None
            self.reset(pos_ms, at_ms, playing, now_ms, slack_ms)
            self._old_timeline = old_timeline
            after = self._raw_position(now_ms)
            if self.playing and 0 < before - after < STEP_MS:
                # Slightly ahead: no backward step at a track start; the
                # target is set and the line just isn't moved back.
                self._set_line(before, now_ms, 1.0)
                after = before
            reason = "seek" if abs(after - before) > self.seek_report_ms else "adjust"
            self.last_reason = reason
            return ClockUpdate(True, reason, True, int(after), int(round(before)), 0, self.rate())
        untrusted = slack_ms is not None and slack_ms > UNTRUSTED_SLACK_MS
        if new_sample and not untrusted:
            self._untrusted_run = 0
        if (new_sample and untrusted and self._untrusted_run < UNTRUSTED_MAX_RUN
                and playing and self.playing and self._scrub is None
                and not self._moved_beyond_doubt(pos_ms, at_ms, now_ms)):
            # Still playing, but too unsure when this position was read to
            # move the clock (a late reply would look like a jump ahead).
            # Keep the line; the next prompt reply corrects it if needed.
            self.untrusted_reports += 1
            self._untrusted_run += 1
            steered = self._steer(now_ms)
            if steered:
                self.last_reason = "adjust"
            here = int(round(self._raw_position(now_ms)))
            return ClockUpdate(steered, "adjust" if steered else "", False, here, here, 0, self.rate())
        if new_sample and untrusted:
            self._untrusted_run = 0  # used after all (a long slow stretch, or not playing)
        self._last_sample = sample
        if new_sample and self._from_old_timeline(pos_ms, at_ms, now_ms):
            # Just after a skip: the previous track's position under the new
            # title. Not shown to anyone.
            steered = self._steer(now_ms)
            if steered:
                self.last_reason = "adjust"
            return ClockUpdate(steered, "adjust" if steered else "", True, pos_ms,
                               int(round(self._raw_position(now_ms))), 0, self.rate())
        if not playing or not self.playing:
            self._provisional = 0  # a pause or resume restarts the line anyway
            self._join = None
            self._after_sleep = False
        elif new_sample and not untrusted and self._provisional and self._scrub is None:
            return self._reanchor(pos_ms, at_ms, now_ms)
        elif new_sample and self._after_sleep and self._scrub is None:
            if at_ms <= self._gap_from + CADENCE_MS[1]:
                # Made before the gap (just after the last poll): it says
                # nothing about where the audio is now. Keep holding.
                steered = self._steer(now_ms)
                here = int(round(self._raw_position(now_ms)))
                return ClockUpdate(steered, "adjust" if steered else "", True, here, here, 0, self.rate())
            return self._place_after_gap(pos_ms, at_ms, now_ms)
        elif new_sample and self._join is not None and self._scrub is None:
            join, self._join = self._join, None
            if join[0] and pos_ms == join[0] and CADENCE_MS[0] <= at_ms - join[1] <= CADENCE_MS[1]:
                return self._join_was_fresh(join, at_ms, now_ms)
            # (A start report's next report comes ~1.2 s later, a timer
            # report's on the timer's cadence: both the gap and the "1 s" tell.)
            if not join[0] and pos_ms == 1000 and CADENCE_MS[0] <= at_ms - join[1] <= CADENCE_MS[1]:
                return self._zero_was_first_timer(join[1], at_ms, now_ms)
        q = self.quantum(pos_ms)

        predicted = self._raw_position(now_ms)
        seeked_before = self._seeked_at  # the last seek before this report
        fresh = stale = (pos_ms - at_ms, pos_ms - at_ms + q)
        if playing and self.playing and new_sample:
            fresh, stale = self._report_windows(pos_ms, at_ms, q)
        win = stale if self.stale_reports else fresh
        if playing:
            live_lo, live_hi = win[0] + now_ms, win[1] + now_ms
        else:
            live_lo, live_hi = float(pos_ms), float(pos_ms + q)
        drift = self._signed_outside(predicted, live_lo, live_hi) if new_sample else 0.0

        def result(changed: bool, reason: str) -> ClockUpdate:
            if changed:
                self.last_reason = reason
            return ClockUpdate(changed, reason, new_sample, int((live_lo + live_hi) / 2),
                               int(round(predicted)), int(round(drift)), self.rate())

        def moved(reason_if_big: str = "seek") -> ClockUpdate:
            """Label a change of the shown position, then steer the slew."""
            delta = self._raw_position(now_ms) - predicted
            steered = self._steer(now_ms)
            if abs(delta) > self.seek_report_ms:
                settling = (self._resumed_at is not None
                            and now_ms - self._resumed_at <= POST_RESUME_MS
                            and abs(drift) <= POST_RESUME_ADJUST_MS)
                rereport = (-SEEK_REREPORT_MS <= delta < 0 and seeked_before is not None
                            and now_ms - seeked_before <= SEEK_REREPORT_WINDOW_MS)
                if settling or rereport:
                    return result(True, "adjust")
                self._resumed_at = None  # a real seek ends the settling period
                return result(True, reason_if_big)
            if abs(delta) >= 1 or steered:  # any move of the line is pushed
                return result(True, "adjust")
            return result(False, "")

        # -- play / pause transitions ------------------------------------
        if playing != self.playing:
            self._late_watch = None
            self._scrub = None
            self._burst_run = 0
            self._resumed_at = None if not playing else now_ms
            self._prev_at = None
            self._prev_gap = None
            if not playing:  # paused
                self.playing = False
                self._resume_pending = False
                self._prior = None
                if new_sample:
                    self._paused_pos = self._pause_point(pos_ms, at_ms, q)
                else:
                    # We noticed the pause before the player reported it;
                    # refine when its report arrives.
                    self._paused_pos = predicted
                    self._pause_pending = True
                return result(True, "pause")
            # resumed
            self.playing = True
            self._pause_pending = False
            start = self._paused_pos
            if new_sample:
                if abs(self._signed_outside(start, pos_ms, pos_ms + q)) > PAUSED_SEEK_THRESHOLD_MS:
                    start = pos_ms + q / 2  # moved while paused
                t0 = at_ms
                self._prev_at = at_ms
                self._prev_gap = None
                self._event = (pos_ms, at_ms)
            else:
                t0 = now_ms  # provisional: up to one poll late
                self._resume_pending = True
                self._noticed_at = now_ms
                self._event = None
                # It really resumed up to a poll before we noticed.
                self._restart_playing(start - t0 - RESUME_SLACK_MS, start - t0 + RESUME_SLACK_MS + 300,
                                      now_ms, prior=start - t0)
                return result(True, "play")
            self._restart_playing(start - t0 - RESUME_SLACK_MS, start - t0 + RESUME_SLACK_MS, now_ms)
            return result(True, "play")

        if playing and self._scrub is not None:
            if new_sample and at_ms - self._scrub[1] < BURST_GAP_MS:
                # Still dragging: hold the line, ignore where the reports point.
                self._scrub = sample
                self._prev_at, self._prev_gap = at_ms, None
                steered = self._steer(now_ms)
                return result(steered, "adjust" if steered else "")
            if new_sample or now_ms - self._scrub[1] >= BURST_GAP_MS:
                end_at = self._scrub[1]
                self._end_scrub(now_ms)
                if new_sample:
                    # The report after the release agrees with it (measured):
                    # keep only its time, for reading the next report.
                    self._prev_at, self._prev_gap = at_ms, at_ms - end_at
                self._steer(now_ms)
                here = self._raw_position(now_ms)
                reason = "seek" if abs(here - predicted) > self.seek_report_ms else "adjust"
                if reason == "seek":
                    self._resumed_at = None
                self.last_reason = reason
                return ClockUpdate(True, reason, new_sample, int(round(here)), int(round(predicted)), 0,
                                   self.rate())

        if not new_sample:
            steered = self._steer(now_ms)
            return result(steered, "adjust" if steered else "")

        # -- same state, fresh report --------------------------------------
        if not playing:
            if self._pause_pending:
                # The player's own pause report: pin the pause point with it.
                self._pause_pending = False
                self._paused_pos = self._pause_point(pos_ms, at_ms, q)
                return moved()
            if self._paused_disagrees(pos_ms, q):
                self._paused_pos = pos_ms + q / 2
                return result(True, "seek")
            return result(False, "")

        if self._resume_pending:
            self._resume_pending = False
            if abs(self._signed_outside(self._paused_pos, pos_ms, pos_ms + q)) <= PAUSED_SEEK_THRESHOLD_MS:
                if self.stale_reports and at_ms > self._noticed_at + 300:
                    # No resume report came (the status flipped on the paused
                    # report): this is the first timer report after the
                    # resume, carrying the position at the resume, a timer
                    # period earlier. Fold it in like any timer report.
                    self._prev_at = at_ms - 1025
                    lo = pos_ms - self._prev_at
                    self._prev_at = at_ms
                    self._prev_gap = 1025
                    self._playing_report((lo, lo + q), (pos_ms - at_ms, pos_ms - at_ms + q), now_ms)
                    return moved()
                # The player's resume report: it says when playback really restarted.
                start = self._paused_pos
                self._restart_playing(start - at_ms - RESUME_SLACK_MS, start - at_ms + RESUME_SLACK_MS, now_ms)
                self._prev_at = at_ms
                self._prev_gap = None
                self._event = (pos_ms, at_ms)
                return moved()

        if self._late_watch is not None:
            if pos_ms != 0 or at_ms - self._late_watch > START_GUARD_MS:
                self._late_watch = None
            elif at_ms - self._late_watch >= LATE_START_MS and self.stale_reports and q:
                # Still "0 s" a second after it should have moved on: the
                # audio started late, near the previous (timer) report.
                t1 = self._prev_at
                if t1 is None or t1 - self._late_watch < 700:
                    t1 = at_ms - 1025
                self._late_watch = None
                self._restart_playing(-t1 - 500, -t1 + 1000, now_ms, prior=-t1 + LATE_START_LEAD_MS)
                self._prev_gap = at_ms - t1
                self._prev_at = at_ms
                return moved("adjust")  # nothing is sung yet: settling, not a seek

        # A scrub: a far-off report in a burst, or a third close report in a
        # row (a drag that never strays far). Not just two close reports: a
        # timer report right after a seek's own report is close to it in
        # time. Not the run rule in a track's first seconds: bursts of
        # reports there are normal (gapless starts).
        far = (q > 0 and self.stale_reports and bool(self._windows)
               and _gap(fresh, _overlap(self._windows)) >= JUMP_MS)
        burst = self._prev_at is not None and 0 < at_ms - self._prev_at < BURST_GAP_MS
        self._burst_run = self._burst_run + 1 if burst else 0
        run = (self._burst_run >= 2 and q > 0 and self.stale_reports
               and (self._started_at is None or now_ms - self._started_at >= SCRUB_RUN_AFTER_START_MS))
        if burst and (far or run):
            # A drag of the progress bar: hold until it ends (see _end_scrub).
            self._late_watch = None
            self._scrub = sample
            self._prev_at, self._prev_gap = at_ms, None
            steered = self._steer(now_ms)
            return result(steered, "adjust" if steered else "")

        self._learn_staleness(pos_ms, at_ms, q, fresh, stale, now_ms)
        win = stale if self.stale_reports else fresh
        self._prev_gap = at_ms - self._prev_at if self._prev_at is not None else None
        self._prev_at = at_ms
        self._playing_report(win, fresh, now_ms)
        return moved()

    def _playing_report(self, win, fresh, now_ms: int) -> None:
        """Fold one playing report into the estimate."""
        early = self._starting(now_ms)
        gap = _gap(win, _overlap(self._windows))
        if gap <= self.tolerance_ms:
            self._pending.clear()
            self._windows.append(win)
            self._target = self._best()
            # Right after a seek the first reports still place it only to
            # within a second; a big refinement then is part of the seek
            # (but never a step back in a track's first seconds).
            move = self._target + now_ms - self._raw_position(now_ms)
            if (self._seeked_at is not None and now_ms - self._seeked_at <= SEEK_SETTLE_MS
                    and abs(move) >= STEP_MS and not (early and move < 0)):
                self._jump_to(self._target, now_ms)
            return
        # Disagrees with the history. If it agrees with the history before the
        # last one or two reports, those were strays (they fitted only at an
        # edge): drop them.
        for k in (1, 2):
            if len(self._windows) > k:
                older = list(self._windows)[:-k]
                if _gap(win, _overlap(older)) <= self.tolerance_ms:
                    self._windows.clear()
                    self._windows.extend(older + [win])
                    self._pending.clear()
                    self._target = self._best()
                    return
        # Act only on proof that the position moved:
        # two reports in a row agreeing, or one far off. In a track's first
        # seconds only two agreeing reports count (see START_GUARD_MS).
        self._pending = (self._pending + [win])[-2:]
        pair_agrees = len(self._pending) == 2 and _gap(*self._pending) <= self.tolerance_ms
        lone_jump = gap >= (START_LONE_SEEK_MS if early else JUMP_MS) and not pair_agrees
        if not (pair_agrees or lone_jump):
            return
        if early and pair_agrees and gap < START_SEEK_MS:
            # Not unmistakable: wait. If the reports still disagree once the
            # track's first seconds are over, the normal rules (slewing) apply.
            return
        if lone_jump and _gap(fresh, _overlap(self._windows)) >= JUMP_MS:
            # Most likely a seek's own report (measured: Apple Music reports
            # at once on a seek), which carries the position at its own time.
            # (If it was a timer report after all, the truth is later, and the
            # next report moves the clock forward: never a replay of words.)
            cluster = [fresh]
        elif lone_jump:
            # Read fresh it would show no move, so it is a timer report
            # showing that the player's position jumped.
            cluster = [win]
        else:
            cluster = list(self._pending)
        shown = self._raw_position(now_ms) - now_ms
        # The history described the old position: start over from the new
        # reports, aiming at the middle of what they allow. A lone far-off
        # report is a seek: step. Two agreeing reports that are only a little
        # off (the reports only just stopped agreeing) are a small shift:
        # slew, unless the move is very large.
        self._windows.clear()
        self._windows.extend(cluster)
        self._pending.clear()
        self._prior = None
        self._alt.clear()
        self._event_window = None
        self._target = self._best()
        step_at = START_SEEK_MS if early else PAIR_STEP_MS
        if lone_jump or abs(self._target - shown) >= step_at:
            self._jump_to(self._target, now_ms)
            self._seeked_at = now_ms

    def _moved_beyond_doubt(self, pos_ms: int, at_ms: int, now_ms: int) -> bool:
        """An unsure report whose whole window, widened by its slack, is
        JUMP_MS or more from the shown position: whenever in the reply it was
        read, the position moved (a seek). Changes nothing (the report may
        still be skipped)."""
        q = 0 if (self._seen_fine or pos_ms % 1000) else 1000
        lo = pos_ms - at_ms + now_ms - self._slack
        hi = pos_ms - at_ms + now_ms + q + self._slack
        return abs(self._signed_outside(self._raw_position(now_ms), lo, hi)) >= JUMP_MS

    def _reanchor(self, pos_ms: int, at_ms: int, now_ms: int) -> ClockUpdate:
        """The first prompt report after a track started on an unsure one:
        start over from it (a step back too: the start was only a guess).
        Labelled "adjust" when within the guess's slack (views hold rather
        than replay words), "seek" when farther (the user moved meanwhile)."""
        slack = self._provisional
        self._provisional = 0
        q = self.quantum(pos_ms)
        before = self._raw_position(now_ms)
        lo = pos_ms - at_ms
        self._restart_playing(lo - self._slack, lo + q + self._slack, now_ms)
        self._prev_at, self._prev_gap = at_ms, None
        self._event = (pos_ms, at_ms)
        after = self._raw_position(now_ms)
        far = abs(after - before) > max(self.seek_report_ms, slack + JUMP_MS)
        reason = "seek" if far else "adjust"
        if far:
            self._seeked_at = now_ms
            self._resumed_at = None
        self.last_reason = reason
        drift = self._signed_outside(before, lo + now_ms, lo + q + now_ms)
        return ClockUpdate(True, reason, True, int(round(after)), int(round(before)),
                           int(round(drift)), self.rate())

    def _join_was_fresh(self, join: tuple[int, int], at_ms: int, now_ms: int) -> ClockUpdate:
        """A mid-track join is read as one report stale (a timer report). If
        the next timer report, a period later, still carries the same whole
        second, the join report was an event's (a resume, a seek: fresh, at
        its own time), as a timer report a period earlier would be a second
        behind. Start over from it read fresh: the line was ~1 s early."""
        pos, at = join
        before = self._raw_position(now_ms)
        lo = pos - at
        self._restart_playing(lo, lo + self.quantum(pos), now_ms)
        self._prev_at, self._prev_gap = at_ms, at_ms - at
        self._event = (pos, at)
        return self._replaced(before, now_ms, lo + now_ms, lo + now_ms + 1000)

    def _zero_was_first_timer(self, at1: int, at_ms: int, now_ms: int) -> ClockUpdate:
        """The first report seen of a track said "0 s" and was taken for its
        start report. But the next timer report, a period later, says "1 s":
        a start report's next report would still say "0 s" (it carries the
        start), and comes ~FIRST_TIMER_MS after it, not on the timer's
        cadence. So the "0 s" was the first timer report (the start report was
        missed: no timeline for a moment, or Afterglow just started) and the
        song began about FIRST_TIMER_MS before it. Its position at that report
        is within [1, 2) s by this report; aim at the start that allows."""
        before = self._raw_position(now_ms)
        lo = 1000 - at1
        self._late_watch = None
        self._restart_playing(lo, lo + 1000, now_ms, prior=FIRST_TIMER_MS + START_LEAD_MS - at1)
        self._prev_at, self._prev_gap = at_ms, at_ms - at1
        self._event = None
        return self._replaced(before, now_ms, lo + now_ms, lo + 1000 + now_ms)

    def _hold_over_gap(self, last_ms: int, now_ms: int) -> None:
        """No update for SLEEP_GAP_MS or more while playing: the machine slept
        (or hung). The audio may well have stopped meanwhile, so hold the line
        where it was and let the next report place it (_place_after_gap)."""
        pos = self._raw_position(last_ms)
        self._set_line(pos, now_ms, 1.0)
        self._target = pos - now_ms
        self._windows.clear()
        self._alt.clear()
        self._pending.clear()
        self._event_window = None
        self._prior = None
        self._prev_at = self._prev_gap = None
        self._scrub = None
        self._burst_run = 0
        self._late_watch = None
        self._join = None
        self._resumed_at = None
        self._seeked_at = None
        self._resume_pending = False
        self._after_sleep = True
        self._gap_from = last_ms
        self._gap_seek = True

    def _place_after_gap(self, pos_ms: int, at_ms: int, now_ms: int) -> ClockUpdate:
        """The first report after a long gap: fresh (an event's) or one report
        stale, so the truth is anywhere from its own reading to about a report
        later. Within that, stay nearest the held line (the audio carried on
        from where it was)."""
        self._after_sleep = False
        q = self.quantum(pos_ms)
        before = self._raw_position(now_ms)
        lo = pos_ms - at_ms - (self._slack if not q else 0)
        hi = pos_ms - at_ms + q + (CADENCE_MS[1] if q and self.stale_reports else self._slack)
        self._restart_playing(lo, hi, now_ms, prior=self._target)
        self._event_window = None
        self._prev_at, self._prev_gap = at_ms, None
        self._event = None
        return self._replaced(before, now_ms, pos_ms - at_ms + now_ms, pos_ms - at_ms + q + now_ms)

    def _replaced(self, before: float, now_ms: int, live_lo: float, live_hi: float) -> ClockUpdate:
        """Result of a restart of the estimate: "seek" when the line moved
        more than seek_report_ms (views follow at once), else "adjust"."""
        after = self._raw_position(now_ms)
        reason = "seek" if abs(after - before) > self.seek_report_ms else "adjust"
        if reason == "seek":
            self._seeked_at = now_ms
        self.last_reason = reason
        drift = self._signed_outside(before, live_lo, live_hi)
        return ClockUpdate(True, reason, True, int((live_lo + live_hi) / 2), int(round(before)),
                           int(round(drift)), self.rate())

    def shift_time(self, delta_ms: int) -> None:
        """The PC's wall clock just jumped by delta_ms (WallClockWatch): move
        every time and offset the clock holds onto the new clock, so the
        shown position doesn't jump with it."""
        d = delta_ms

        def win(w: tuple[float, float]) -> tuple[float, float]:
            return (w[0] - d, w[1] - d)

        self._line_at += d
        self._target -= d
        if self._prior is not None:
            self._prior -= d
        self._windows = deque((win(w) for w in self._windows), maxlen=self._windows.maxlen)
        self._alt = deque((win(w) for w in self._alt), maxlen=self._alt.maxlen)
        self._pending = [win(w) for w in self._pending]
        if self._event_window is not None:
            self._event_window = win(self._event_window)
        if self._last_sample is not None:
            self._last_sample = (self._last_sample[0], self._last_sample[1] + d)
        if self._event is not None:
            self._event = (self._event[0], self._event[1] + d)
        if self._scrub is not None:
            self._scrub = (self._scrub[0], self._scrub[1] + d)
        if self._join is not None:
            self._join = (self._join[0], self._join[1] + d)
        if self._old_timeline is not None and self._old_timeline[0]:
            self._old_timeline = (True, self._old_timeline[1] - d)
        self._gap_from += d
        for name in ("_prev_at", "_resumed_at", "_started_at", "_seeked_at", "_late_watch", "_updated_at"):
            v = getattr(self, name)
            if v is not None:
                setattr(self, name, v + d)
        self._noticed_at += d

    def _end_scrub(self, now_ms: int) -> None:
        """The drag ended: its last report is the release position at its own
        time; the audio restarts from it SCRUB_RESTART_MS later. Step there."""
        pos, at = self._scrub
        self._scrub = None
        self._burst_run = 0
        lo = pos - at - SCRUB_RESTART_MS
        self._restart_playing(lo, lo + self.quantum(pos), now_ms, prior=lo)
        self._prev_at, self._prev_gap = at, None
        self._event = None
        self._seeked_at = now_ms

    def _starting(self, now_ms: int) -> bool:
        """Within a track's first START_GUARD_MS, for a whole-second player
        (whose track starts are where the noise was seen; exact players'
        reports are taken as they come)."""
        return (not self._seen_fine and self._started_at is not None
                and 0 <= now_ms - self._started_at < START_GUARD_MS)

    def _settling(self, now_ms: int) -> bool:
        """Within the first seconds of a track."""
        return self._started_at is not None and 0 <= now_ms - self._started_at <= TRACK_SETTLE_MS

    def _from_old_timeline(self, pos_ms: int, at_ms: int, now_ms: int) -> bool:
        """A report, soon after a track change, that fits the previous
        track's timeline and not this one's."""
        if self._old_timeline is None or not self._settling(now_ms) or pos_ms == 0:
            return False
        old_playing, v = self._old_timeline
        expected = v + at_ms if old_playing else v
        # A stale player's report may describe a moment one report earlier.
        if not expected - 1100 - OLD_TIMELINE_MS <= pos_ms <= expected + OLD_TIMELINE_MS:
            return False
        here = self._raw_position(at_ms) if self.playing else self._paused_pos
        return abs(pos_ms - here) >= JUMP_MS + 1000  # and clearly not where this track is

    def _paused_disagrees(self, pos_ms: int, q: int) -> bool:
        """While paused, a report this far from our position is a seek. A
        stale player's pause report may lag the real pause by up to a report."""
        slack = 1100 if self.stale_reports else 0
        lo, hi = pos_ms - PAUSED_SEEK_THRESHOLD_MS, pos_ms + q + slack + PAUSED_SEEK_THRESHOLD_MS
        return not (lo <= self._paused_pos <= hi)

    def _pause_point(self, pos_ms: int, at_ms: int, q: int) -> float:
        """Paused position from the player's pause report, refined by our
        running estimate when the two agree."""
        ours = self._target + at_ms
        slack = 1100 if self.stale_reports else 0  # the report may be one report stale
        if not (pos_ms - PAUSED_SEEK_THRESHOLD_MS <= ours <= pos_ms + q + slack + PAUSED_SEEK_THRESHOLD_MS):
            return pos_ms + q / 2  # paused somewhere else entirely
        if slack:
            return max(ours, float(pos_ms))
        return min(max(ours, pos_ms), pos_ms + q)

    @staticmethod
    def _signed_outside(value: float, lo: float, hi: float) -> float:
        """0 if value is in [lo, hi]; else how far the window is from it
        (positive: the report is ahead of us)."""
        if value < lo:
            return lo - value
        if value > hi:
            return hi - value
        return 0.0


class WallClockWatch:
    """Notices jumps of the PC's wall clock (time sync, a manual change, a
    wake from sleep on a system whose monotonic clock stops while asleep).

    Players stamp their reports with the wall clock and views extrapolate
    with Date.now(), so the backend keeps its time in wall-clock ms too. A
    jump would shift everything the clock holds by its size at once; so each
    poll calls check(), and on a jump the engine moves the clock onto the new
    wall clock (PositionClock.shift_time) and pushes a fresh playback
    message. stamp() puts a report's timestamp on the current wall clock: a
    report made before the jump (the one last seen, or one made just before
    it and first seen after it) is shifted by the jump.

    `wall` and `mono` give ms; by default time.time() and time.monotonic().
    """

    def __init__(self, wall=None, mono=None, jump_ms: int = WALL_JUMP_MS) -> None:
        import time

        self._wall = wall or (lambda: time.time() * 1000)
        self._mono = mono or (lambda: time.monotonic() * 1000)
        self.jump_ms = jump_ms
        self._d: float | None = None  # wall - mono at the last check
        self._last_wall = 0.0
        self._last_raw: tuple[int, int] | None = None  # last (pos, at) passed to stamp()
        self._raw_shift = 0  # what to add to that sample's stamp
        # The last jump, until the next stamp(): (wall at the check before it,
        # real time between those checks, jump, monotonic time it was seen).
        self._fresh: tuple[float, float, int, float] | None = None
        self.jumps = 0

    def check(self) -> int:
        """ms the wall clock jumped since the last check (0: none)."""
        w, m = self._wall(), self._mono()
        d = w - m
        prev, prev_wall, self._d, self._last_wall = self._d, self._last_wall, d, w
        if self._fresh is not None and m - self._fresh[3] > min(abs(self._fresh[2]), 2000):
            # No report was read since the jump (the session gave none): too
            # late now to tell old reports from new ones by their stamps.
            self._fresh = None
        if prev is None or abs(d - prev) < self.jump_ms:
            return 0
        jump = int(round(d - prev))
        mono_gap = (w - jump) - prev_wall  # real time between the two checks
        self._fresh = (prev_wall, mono_gap, jump, m)
        self._raw_shift += jump
        self.jumps += 1
        return jump

    def stamp(self, pos_ms: int, at_ms: int) -> int:
        """A report's timestamp on the current wall clock."""
        raw = (pos_ms, at_ms)
        if raw == self._last_raw:
            return at_ms + self._raw_shift
        shift = 0
        if self._fresh is not None:
            before, gap, jump, _ = self._fresh
            # Made before the jump (first seen now)? Forward: stamps up to the
            # jump are at most `gap` after the last check; later ones are
            # `jump` beyond that. Backward: the new clock is still behind the
            # last check, so a stamp after it was made before the jump.
            # When the jump is smaller than the gap between the checks, the
            # two ranges overlap: the cutoff never takes a new report for an
            # old one (shifting it twice would be a false seek); an old one
            # taken for new is off by less than that gap.
            if jump > 0:
                old = at_ms <= before + gap if jump > gap else at_ms < before + jump
            else:
                old = at_ms > before + max(0.0, gap + jump)
            if old:
                shift = jump
        self._fresh = None
        self._last_raw, self._raw_shift = raw, shift
        return at_ms + shift
