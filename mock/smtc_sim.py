"""A simulated Apple Music media session, for lyric drift tests.

Replays what Apple Music for Windows was measured sending to Windows' media
controls (README "Timing", afterglow/clock.py): whole seconds rounded down, a
timer report every ~1025 ms carrying the position at the PREVIOUS report's
time, event reports (track start, resume, pause, seek) carrying the position
at their own time, the title switching a moment before the position at a
track change, a late audio start reported as a third "0 s", scrub bursts.

On top of that it can do what makes lyrics drift: the session giving no
timeline for a while, the position going stale (no reports while the music
plays), the PC's clock jumping, the machine being too busy to poll, and a
sleep / resume gap.

Everything runs on virtual time, so a run is exact and repeatable. `tau` is
real (physical) time in ms since the scenario started; the PC's wall clock
(what time.time() and Date.now() say, and what the session's timestamps are
in) is `World.wall(tau)`, which differs from tau only by clock jumps.

`run_scenario()` drives the real backend Engine (afterglow/engine.py: its poll
code and PositionClock) with this session through a fake reader, records the
playback messages it broadcasts, and replays them through a copy of the
position logic of web/shared/client.js (positionMs + the lyric position
guard) to get what a view would show at every moment. `score()` compares that
with the true position: how far off it is, and how long the wrong word shows.
mock/drift.py prints the table; tests/test_drift.py holds the bar.
"""

from __future__ import annotations

import asyncio
import bisect
import random
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Callable

APP = "AppleInc.AppleMusicWin_nzyj5cx40ttqa!App"
WALL0 = 1_800_000_000_000  # the PC's wall clock at tau = 0
POLL_MS = 250  # the engine's poll interval (engine.POLL_INTERVAL_S)
SEEN_AFTER_MS = 15  # a report is readable this long after its timestamp
SAMPLE_MS = 20  # scoring resolution
SETTLED_MS = 100  # |error| at or under this counts as in time

# Made-up tracks: (title, duration ms).
TRACKS = [
    ("Paper Harbour", 200_000),
    ("Glass Orchard", 180_000),
    ("Copper Tide", 240_000),
    ("Lantern Static", 210_000),
]
ARTIST, ALBUM = "Imaginary Band", "Invented Album"


class World:
    """Real time and the PC's wall clock (which can jump)."""

    def __init__(self) -> None:
        self.tau = 0
        self.jumps: list[tuple[int, int]] = []  # (tau, delta ms)
        self.sleeps: list[tuple[int, int]] = []  # [from, to) tau: machine asleep
        self.busy: list[tuple[int, int]] = []  # [from, to) tau: the engine can't poll
        self.mono_sleeps = True  # the monotonic clock runs while asleep (else it stops)

    def wall(self, tau: float | None = None) -> int:
        tau = self.tau if tau is None else tau
        return WALL0 + int(tau) + sum(d for t, d in self.jumps if t <= tau)

    def mono(self, tau: float | None = None) -> float:
        """The PC's monotonic clock (time.monotonic())."""
        tau = self.tau if tau is None else tau
        if self.mono_sleeps:
            return float(tau)
        return tau - sum(max(0, min(tau, b) - a) for a, b in self.sleeps)

    def asleep(self, tau: float) -> bool:
        return any(a <= tau < b for a, b in self.sleeps)

    def stalled(self, tau: float) -> bool:
        return any(a <= tau < b for a, b in self.busy)

    def resume_at(self, tau: float) -> float:
        """First time at or after tau the engine can poll."""
        for a, b in self.sleeps + self.busy:
            if a <= tau < b:
                return self.resume_at(b)
        return tau


@dataclass
class Report:
    tau: int  # real time it was made
    at: int  # its timestamp (the PC's wall clock then)
    track: int
    pos: int
    playing: bool


@dataclass
class Segment:
    tau: float
    track: int
    pos: float
    playing: bool  # what the session says
    moving: bool  # whether the audio advances (False: paused, asleep, a late start)


class AppleMusic:
    """The fake player: its true position over real time, and its reports."""

    def __init__(self, world: World, period: int = 1025, jitter: int = 3, seed: int = 1) -> None:
        self.w = world
        self.rng = random.Random(seed)
        self.period = period
        self.jitter = jitter
        self.segments: list[Segment] = []
        self.reports: list[Report] = []
        self.anchor: float | None = None  # time the next timer report describes
        self.next_tick = float("inf")
        self.frozen: list[tuple[int, int]] = []  # no reports in [from, to) though playing
        self.no_timeline: list[tuple[int, int]] = []  # read() gives nothing in [from, to)
        self.title_lag = 40  # the title switches this long before the new position
        self.auto_advance = True

    # -- truth -------------------------------------------------------------
    def seg(self, tau: float) -> Segment | None:
        cur = None
        for s in self.segments:
            if s.tau <= tau:
                cur = s
            else:
                break
        return cur

    def true(self, tau: float) -> tuple[int | None, float]:
        s = self.seg(tau)
        if s is None:
            return None, 0.0
        pos = s.pos + (tau - s.tau if s.moving else 0)
        return s.track, min(pos, TRACKS[s.track][1])

    def _add(self, tau: float, track: int, pos: float, playing: bool, moving: bool | None = None) -> None:
        self.segments.append(Segment(tau, track, pos, playing, playing if moving is None else moving))

    def _report(self, tau: float, fresh: bool, track: int | None = None, pos: float | None = None) -> None:
        s = self.seg(tau)
        anchor = tau if fresh or self.anchor is None else self.anchor
        if pos is None:
            _, p = self.true(anchor)
            pos = p
        tr = s.track if track is None else track
        self.reports.append(Report(int(tau), self.w.wall(tau), tr, max(0, int(pos // 1000 * 1000)), s.playing))
        self.anchor = tau

    # -- time passing -------------------------------------------------------
    def _track_end(self) -> float:
        s = self.segments[-1] if self.segments else None
        if s is None or not s.moving:
            return float("inf")
        return s.tau + (TRACKS[s.track][1] - s.pos)

    def advance(self, until: float) -> None:
        """Timer reports and track ends up to `until`."""
        while True:
            end = self._track_end() if self.auto_advance else float("inf")
            t = min(self.next_tick, end)
            if t > until:
                return
            if end <= self.next_tick:
                nxt = self.segments[-1].track + 1
                if nxt >= len(TRACKS):
                    self._add(end, self.segments[-1].track, TRACKS[self.segments[-1].track][1], False)
                    self._report(end, fresh=True)
                    self.next_tick = float("inf")
                else:
                    self._start(end, nxt)
                continue
            tick = self.next_tick
            self.next_tick = tick + self.period + self.rng.randint(-self.jitter, self.jitter)
            s = self.seg(tick)
            if s is None or not s.playing:
                continue
            if self.w.asleep(tick):
                continue  # nothing runs; the timer's anchor stays where it was
            if any(a <= tick < b for a, b in self.frozen):
                self.anchor = tick  # the player's timer runs; the session isn't told
                continue
            self._report(tick, fresh=False)

    def _start(self, tau: float, track: int, late_ms: int = 0) -> None:
        """A new track starts at tau: the title first (with the old position),
        then its "0 s" report. With late_ms the audio starts that much later."""
        if self.reports:
            last = self.reports[-1]
            self.reports.append(Report(int(tau), last.at, track, last.pos, True))
        self._add(tau, track, 0, True, moving=not late_ms)
        if late_ms:
            self._add(tau + self.title_lag + late_ms, track, 0, True)
        self._report(tau + self.title_lag, fresh=True, track=track, pos=0)
        # The first timer report comes ~1.2 s after a start (measured).
        self.next_tick = tau + self.title_lag + 1200

    # -- what the user (or the machine) does ------------------------------
    def play_track(self, tau: float, track: int, pos: float = 0, late_ms: int = 0) -> None:
        self.advance(tau)
        if pos:
            self._add(tau, track, pos, True)
            self._report(tau, fresh=True)
            self.next_tick = tau + self.period
        else:
            self._start(tau, track, late_ms)

    def skip(self, tau: float) -> None:
        self.advance(tau)
        self._start(tau, self.segments[-1].track + 1)

    def seek(self, tau: float, to: float) -> None:
        """A single seek (the +-10 s keys, a click on the bar): reported at once."""
        self.advance(tau)
        s = self.segments[-1]
        self._add(tau, s.track, to, s.playing)
        self._report(tau + 20, fresh=True)

    def scrub(self, tau: float, to: float, drag_ms: int = 600) -> None:
        """A drag of the progress bar (measured on Windows): reports every
        ~17 ms mixing the dragged and the old position, the last at the
        release position; the audio restarts 0.2 s after the release."""
        self.advance(tau)
        s = self.segments[-1]
        origin = self.true(tau)[1]
        t, k = tau, 0
        release = tau + drag_ms
        while t < release:
            pos = origin + (to - origin) * (t - tau) / drag_ms if k % 2 == 0 else self.true(t)[1]
            self.reports.append(Report(int(t), self.w.wall(t), s.track, max(0, int(pos // 1000 * 1000)), True))
            t += 17 + k % 3
            k += 1
        self.reports.append(Report(int(release), self.w.wall(release), s.track, int(to), True))
        self._add(release, s.track, to, True, moving=False)
        self._add(release + 200, s.track, to, True)
        self.anchor = release + 1500  # a hidden timer tick, then the usual ones
        self.reports.append(Report(int(release + 500), self.w.wall(release + 500), s.track,
                                   int(self.true(release + 500)[1] // 1000 * 1000), True))
        self.next_tick = release + 2500

    def pause(self, tau: float) -> None:
        self.advance(tau)
        s = self.segments[-1]
        self._add(tau, s.track, self.true(tau)[1], False)
        self._report(tau, fresh=True)
        self.next_tick = float("inf")

    def resume(self, tau: float, report: bool = True) -> None:
        """With report=False the session only flips its status to playing; the
        first report is the timer's, a period later."""
        self.advance(tau)
        s = self.segments[-1]
        self._add(tau, s.track, s.pos, True)
        if report:
            self._report(tau, fresh=True)
        else:
            last = self.reports[-1]
            self.reports.append(Report(int(tau), last.at, last.track, last.pos, True))
            self.anchor = tau
        self.next_tick = tau + self.period

    def sleep(self, tau: float, until: float) -> None:
        """The machine sleeps: the audio stops where it is; on waking it goes on."""
        self.advance(tau)
        s = self.segments[-1]
        self.w.sleeps.append((int(tau), int(until)))
        self._add(tau, s.track, self.true(tau)[1], s.playing, moving=False)
        self._add(until, s.track, self.true(tau)[1], s.playing)

    # -- the media session, as the reader sees it ----------------------------
    def latest(self, tau: float) -> Report | None:
        seen = None
        for r in self.reports:
            if r.tau + SEEN_AFTER_MS <= tau:
                seen = r
        return seen

    def snapshot(self, tau: float):
        from afterglow.platform.base import MediaSnapshot

        if any(a <= tau < b for a, b in self.no_timeline):
            return None
        r = self.latest(tau)
        if r is None:
            return None
        title, dur = TRACKS[r.track]
        return MediaSnapshot(APP, title, ARTIST, ALBUM, dur, r.pos, r.at, r.playing, None)


class FakeReader:
    apple_music_open = True

    def __init__(self, player: AppleMusic) -> None:
        self.p = player

    async def read(self):
        return self.p.snapshot(self.p.w.tau)

    async def read_thumbnail(self, thumbnail):
        return None


# -- the view side: web/shared/client.js's position logic -----------------------
class ViewClock:
    """nowMs(), positionMs() and livePositionMs() of web/shared/client.js
    (guard on, lyrics offset 0; the built-in lead is a constant shift, left
    out). The page's performance.now() is real time (tau)."""

    def __init__(self) -> None:
        self.anchor: tuple[float, float] | None = None  # (wall, mono) at the last playback message
        self.track: dict[str, Any] | None = None
        self.playback: dict[str, Any] | None = None
        self.has_reason = False
        self.g: dict[str, Any] | None = None

    def now(self, wall: float, mono: float) -> float:
        a = self.anchor
        return a[0] + (mono - a[1]) if a else wall

    def handle(self, msg: dict[str, Any], wall: float = 0.0, mono: float = 0.0) -> None:
        if msg["type"] == "track":
            self.track = msg.get("track")
        elif msg["type"] == "playback":
            if "reason" in msg:
                self.has_reason = True
            g = self.g
            if g is not None:
                if msg.get("reason") == "seek":
                    self.g = None
                elif (msg.get("reason") in ("play", "pause")
                      or (self.playback and bool(self.playback["playing"]) != bool(msg["playing"]))):
                    g["hold"] = None
            self.anchor = (wall, mono)
            self.playback = msg

    def position(self, now: float) -> float:
        p = self.playback
        if not p:
            return 0.0
        rate = p.get("rate", 1)
        pos = p["position_ms"] + (now - p["sampled_at_ms"]) * rate if p["playing"] else p["position_ms"]
        dur = self.track and self.track.get("duration_ms")
        if dur:
            pos = min(pos, dur)
        return max(pos, 0.0)

    def live(self, now: float) -> float:
        raw = self.position(now)
        if not self.playback:
            return raw
        tid = self.playback.get("track_id") or (self.track and self.track.get("id"))
        g = self.g

        def reset() -> float:
            self.g = {"tid": tid, "high": raw, "hold": None, "now": now}
            return raw

        if g is None or g["tid"] != tid:
            return reset()
        if now < g["now"]:
            return raw
        g["now"] = now
        if raw >= g["high"]:
            g["high"], g["hold"] = raw, None
            return raw
        behind = g["high"] - raw
        if not self.playback["playing"]:
            return reset()
        if not self.has_reason and behind > 1500:
            return reset()
        if self.position(now) <= 1500 and behind > 1500:
            return reset()
        if g["hold"] is None:
            g["hold"] = now
        if now - g["hold"] > 2500:
            return reset()
        return g["high"]


def word_starts(track: int) -> list[float]:
    """A made-up word grid for a track: back-to-back words of 250-650 ms."""
    rng = random.Random(1000 + track)
    out, t = [], 0.0
    while t < TRACKS[track][1]:
        out.append(t)
        t += rng.uniform(250, 650)
    return out


_WORDS = {i: word_starts(i) for i in range(len(TRACKS))}


def word_at(track: int, pos: float) -> int:
    return bisect.bisect_right(_WORDS[track], pos) - 1


# -- running a scenario ----------------------------------------------------------
@dataclass
class Scenario:
    name: str
    about: str
    setup: Callable[[World, AppleMusic], None]  # schedule what happens
    end: int  # ms of real time to run
    score_from: int = 0
    marks: list[int] = field(default_factory=list)  # when the tricky moments happen
    events: list[tuple[int, Callable[[], None]]] = field(default_factory=list)


@dataclass
class Run:
    scenario: Scenario
    world: World
    player: AppleMusic
    msgs: list[tuple[int, dict[str, Any]]]  # (tau sent, message)


async def run_engine(sc: Scenario, cache_dir: Path) -> Run:
    import afterglow.engine as engine_mod
    from afterglow.config import Config
    from afterglow.engine import Engine

    world = World()
    player = AppleMusic(world)
    events: list[tuple[int, Callable[[], None]]] = []

    def at(tau: int, fn: Callable[[], None]) -> None:
        events.append((tau, fn))

    sc.setup(world, player, at)  # type: ignore[call-arg]
    events.sort(key=lambda e: e[0])
    msgs: list[tuple[int, dict[str, Any]]] = []

    async def broadcast(msg: dict[str, Any], topic: str | None = None) -> None:
        if msg.get("type") in ("track", "playback"):
            msgs.append((world.tau, msg))

    async def no_lyrics(*_a: Any, **_k: Any) -> Any:
        return SimpleNamespace(status="not_found", lines=[], plain=None)

    saved = engine_mod.now_ms
    engine_mod.now_ms = lambda: world.wall()
    try:
        eng = Engine(Config(cache_dir / "config.json"), broadcast, cache_dir=cache_dir / "cache",
                     lyrics_fetcher=no_lyrics)
        eng.reader = FakeReader(player)
        if hasattr(eng, "wall_watch"):  # (absent before the clock-jump fix: lets old code be scored)
            from afterglow.clock import WallClockWatch

            eng.wall_watch = WallClockWatch(wall=lambda: world.wall(), mono=lambda: world.mono())
        tau = 0
        i = 0
        while tau <= sc.end:
            while True:  # events up to now (one may put the machine to sleep)
                while i < len(events) and events[i][0] <= tau:
                    world.tau = events[i][0]
                    events[i][1]()
                    i += 1
                later = int(world.resume_at(tau))
                if later == tau:
                    break
                tau = later
            world.tau = tau
            player.advance(tau)
            await eng.poll_media()
            for _ in range(3):
                await asyncio.sleep(0)
            tau += POLL_MS
    finally:
        engine_mod.now_ms = saved
        for task in list(getattr(eng, "_bg_tasks", [])):
            task.cancel()
    return Run(sc, world, player, msgs)


def run_scenario(sc: Scenario) -> Run:
    with tempfile.TemporaryDirectory() as d:
        return asyncio.run(_with_fast_art(run_engine(sc, Path(d))))


async def _with_fast_art(coro):
    import afterglow.engine as engine_mod

    saved = engine_mod.ART_INLINE_WAIT_S
    engine_mod.ART_INLINE_WAIT_S = 0.0
    try:
        return await coro
    finally:
        engine_mod.ART_INLINE_WAIT_S = saved


@dataclass
class Score:
    wrong_word_s: float  # seconds the shown word was not the sung word (or song)
    wrong_song_s: float  # of which: seconds the view showed another song (or none)
    p95_ms: float  # 95th percentile |shown - true| (ms), while on the right song
    max_ms: float  # worst |shown - true| (ms), while on the right song
    settle_s: float  # worst time from a mark until it stays within SETTLED_MS
    samples: list[tuple[int, float | None]]  # (tau, error ms; None = wrong track)
    shown: list[tuple[int, int, float]]  # (tau, wall clock, position the view showed) per sample




def score(run: Run) -> Score:
    sc, w, p = run.scenario, run.world, run.player
    view = ViewClock()
    msgs = run.msgs
    j = 0
    samples: list[tuple[int, float | None]] = []
    shown_at: list[tuple[int, int, float]] = []
    wrong = 0
    for tau in range(0, sc.end + 1, SAMPLE_MS):
        while j < len(msgs) and msgs[j][0] <= tau:
            view.handle(msgs[j][1], w.wall(msgs[j][0]), msgs[j][0])
            j += 1
        if tau < sc.score_from or w.asleep(tau) or view.playback is None:
            continue
        tr, truth = p.true(tau)
        now = view.now(w.wall(tau), tau)
        shown = view.live(now)
        shown_at.append((tau, w.wall(tau), shown))
        title = view.track and view.track.get("title")
        if tr is None or title != TRACKS[tr][0]:
            samples.append((tau, None))
            wrong += 1
            continue
        err = shown - truth
        samples.append((tau, err))
        if word_at(tr, shown) != word_at(tr, truth):
            wrong += 1
    errs = sorted(abs(e) for _, e in samples if e is not None)
    wrong_song = sum(1 for _, e in samples if e is None)
    p95 = errs[min(len(errs) - 1, int(0.95 * len(errs)))] if errs else 0.0
    marks = sorted(sc.marks) or [sc.score_from]
    settle = 0.0
    for k, m in enumerate(marks):
        nxt = marks[k + 1] if k + 1 < len(marks) else sc.end + 1
        late = [t for t, e in samples if m <= t < nxt and (e is None or abs(e) > SETTLED_MS)]
        if late:
            settle = max(settle, (late[-1] + SAMPLE_MS - m) / 1000)
    return Score(wrong * SAMPLE_MS / 1000, wrong_song * SAMPLE_MS / 1000, p95, errs[-1] if errs else 0.0,
                 settle, samples, shown_at)
