"""Engine: lyrics lookup wiring and settings. Fake media reader and fake
lyrics fetcher: no network, no media session. Lyrics are made up."""

from __future__ import annotations

import asyncio
import json
import sys
import time
from types import SimpleNamespace

import pytest

from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.platform.base import MediaSnapshot
from afterglow.viewoptions import VIEW_OPTION_DEFAULTS

LINES = [
    {"start_ms": 1000, "end_ms": 4000, "text": "Made-up first line"},
    {"start_ms": 4000, "end_ms": 9000, "text": "Made-up second line"},
]
SYNCED = SimpleNamespace(status="synced", lines=LINES, plain=None)
PLAIN = SimpleNamespace(status="plain", lines=[], plain="Made-up first line\nMade-up second line")
NOT_FOUND = SimpleNamespace(status="not_found", lines=[], plain=None)


def now_ms() -> int:
    return int(time.time() * 1000)


def snap(title="Paper Lanterns", duration_ms=215_000, playing=True):
    return MediaSnapshot("app", title, "Made Up Band", "Imaginary", duration_ms,
                         1000, now_ms(), playing, None)


class FakeReader:
    def __init__(self):
        self.snap = None

    async def read(self):
        return self.snap

    async def read_thumbnail(self, thumbnail):
        return None


class FakeFetcher:
    """Each call waits until the test finishes it (or returns at once in auto mode)."""

    def __init__(self, auto=None):
        self.auto = auto  # result to return immediately, or None to hold
        self.calls = []

    async def __call__(self, title, artist, album, duration_ms, *, cache_dir, refresh=False,
                       lyrics_kpoe=False, lyrics_netease=False):
        call = SimpleNamespace(title=title, artist=artist, album=album, duration_ms=duration_ms,
                               cache_dir=cache_dir, refresh=refresh, lyrics_kpoe=lyrics_kpoe,
                               lyrics_netease=lyrics_netease, done=asyncio.Event(),
                               result=None, cancelled=False)
        self.calls.append(call)
        if self.auto is not None:
            return self.auto
        try:
            await call.done.wait()
        except asyncio.CancelledError:
            call.cancelled = True
            raise
        return call.result

    def finish(self, i, result):
        self.calls[i].result = result
        self.calls[i].done.set()


def make(tmp_path, fetcher, motion=None):
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                    lyrics_fetcher=fetcher, motion_fetcher=motion)
    engine.reader = FakeReader()
    return engine, sent


def lyrics_msgs(sent):
    return [m for m in sent if m["type"] == "lyrics"]


async def settle():
    for _ in range(5):
        await asyncio.sleep(0)


def run(coro):
    asyncio.run(asyncio.wait_for(coro, 5))


# -- lyrics --------------------------------------------------------------------
def test_new_track_sends_loading_then_result_without_blocking(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap()
        await engine.poll_media()  # returns although the lookup is still running
        assert [m["type"] for m in sent] == ["track", "lyrics", "playback"]
        tid = sent[0]["track"]["id"]
        assert sent[1] == {"v": 1, "type": "lyrics", "track_id": tid, "status": "loading",
                           "lines": [], "plain": None, "translation_lang": None, "roman_lang": None}
        await settle()
        assert len(fetcher.calls) == 1
        call = fetcher.calls[0]
        assert (call.title, call.artist, call.album, call.duration_ms, call.refresh) == (
            "Paper Lanterns", "Made Up Band", "Imaginary", 215_000, False)
        assert call.cache_dir == tmp_path / "cache" / "lyrics"
        for _ in range(3):  # polling carries on while the lookup runs
            await engine.poll_media()
        assert len(lyrics_msgs(sent)) == 1

        fetcher.finish(0, SYNCED)
        await settle()
        last = lyrics_msgs(sent)[-1]
        assert last["status"] == "synced" and last["track_id"] == tid
        assert last["lines"] == LINES and last["plain"] is None
        assert last["translation_lang"] is None and last["roman_lang"] is None
        assert engine.snapshot()[1] == last  # new clients get the current state

    run(go())


def test_engine_forwards_translations_and_romanisations(tmp_path):
    extra_lines = [
        {
            "start_ms": 1000, "end_ms": 4000, "text": "Kaze", "sung_end_ms": 3500,
            "words": [{"text": "Kaze", "start_ms": 1000, "end_ms": 3500, "roman": "kaze"}],
            "translation": "Wind", "roman": "kaze",
        },
        {"start_ms": 4000, "end_ms": 9000, "text": ""},
    ]
    res = SimpleNamespace(
        status="synced", lines=extra_lines, plain=None, word_synced=True,
        source="amll", translation_lang="en", roman_lang="ja-Latn",
    )

    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=res))
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        last = lyrics_msgs(sent)[-1]
        assert last["translation_lang"] == "en" and last["roman_lang"] == "ja-Latn"
        assert last["lines"] == extra_lines

    run(go())


def test_plain_and_instrumental_results(tmp_path):
    async def go():
        for result, check in (
            (PLAIN, lambda m: m["plain"] == PLAIN.plain and m["lines"] == []),
            (SimpleNamespace(status="instrumental", lines=[], plain=None),
             lambda m: m["lines"] == [] and m["plain"] is None),
        ):
            engine, sent = make(tmp_path, FakeFetcher(auto=result))
            engine.reader.snap = snap()
            await engine.poll_media()
            await settle()
            last = lyrics_msgs(sent)[-1]
            assert last["status"] == result.status and check(last)

    run(go())


def test_stale_lookup_is_dropped(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap("Paper Lanterns")
        await engine.poll_media()
        await settle()
        # (A different length: one equal to the previous track's is held for a moment.)
        engine.reader.snap = snap("Neon Weather", duration_ms=187_000)
        await engine.poll_media()
        await settle()
        assert fetcher.calls[0].cancelled  # the old lookup was stopped
        new_id = engine.track.id
        fetcher.finish(1, PLAIN)
        await settle()
        assert [(m["track_id"] == new_id, m["status"]) for m in lyrics_msgs(sent)] == [
            (False, "loading"), (True, "loading"), (True, "plain")]

        # Even a lookup that ignores cancellation is dropped when it returns late.
        before = len(sent)
        fetcher.auto = SYNCED
        await engine._lyrics_job(engine._lyrics_gen - 1, new_id, "Neon Weather", "Made Up Band",
                                 "Imaginary", 215_000, False, False)
        assert len(sent) == before

    run(go())


def test_nothing_playing_sends_not_found_without_lookup(tmp_path, monkeypatch):
    import afterglow.engine as engine_mod

    monkeypatch.setattr(engine_mod, "NOTHING_PLAYING_GRACE_MS", 0)

    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        engine.reader.snap = None
        await engine.poll_media()
        await settle()
        assert fetcher.calls[0].cancelled and len(fetcher.calls) == 1
        last = lyrics_msgs(sent)[-1]
        assert last == {"v": 1, "type": "lyrics", "track_id": None, "status": "not_found",
                        "lines": [], "plain": None, "translation_lang": None, "roman_lang": None}
        assert sent[-3]["track"] is None

    run(go())


def test_duration_correction_refetches_plain_lyrics(tmp_path):
    async def go():
        # First result plain: a corrected duration triggers one fresh lookup.
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)  # placeholder
        await engine.poll_media()
        await settle()
        fetcher.finish(0, PLAIN)
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 2
        assert fetcher.calls[1].duration_ms == 215_000 and fetcher.calls[1].refresh
        assert lyrics_msgs(sent)[-1]["status"] == "plain"  # no flicker back to loading
        fetcher.finish(1, SYNCED)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "synced"

    run(go())


def test_small_duration_correction_keeps_synced_lyrics(tmp_path):
    async def go():
        fetcher = FakeFetcher(auto=SYNCED)
        engine, _ = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap(duration_ms=215_400)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 1

    run(go())


def test_failed_synced_rematch_is_not_repeated_on_duration_jitter(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, _ = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=199_000)
        await engine.poll_media()
        await settle()
        fetcher.finish(0, SYNCED)
        await settle()

        engine.reader.snap = snap(duration_ms=205_000)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 2
        fetcher.finish(1, NOT_FOUND)
        await settle()

        engine.reader.snap = snap(duration_ms=205_100)
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 2
        assert engine.snapshot()[1]["status"] == "synced"

    run(go())


def test_refetch_that_finds_nothing_better_keeps_what_clients_have(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)
        await engine.poll_media()
        await settle()
        fetcher.finish(0, PLAIN)
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()
        await settle()
        n = len(lyrics_msgs(sent))
        fetcher.finish(1, NOT_FOUND)  # e.g. network failure on the retry
        await settle()
        assert len(lyrics_msgs(sent)) == n
        assert engine.snapshot()[1]["status"] == "plain"

    run(go())


def test_duration_corrected_during_lookup(tmp_path):
    async def go():
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = snap(duration_ms=1000)
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap(duration_ms=215_000)
        await engine.poll_media()  # lookup still running: no second one yet
        await settle()
        assert len(fetcher.calls) == 1
        fetcher.finish(0, NOT_FOUND)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        assert len(fetcher.calls) == 2 and fetcher.calls[1].duration_ms == 215_000
        fetcher.finish(1, SYNCED)
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "synced"

    run(go())


def test_fetcher_exception_is_not_found(tmp_path):
    async def boom(*args, **kwargs):
        raise RuntimeError("fake failure")

    async def go():
        engine, sent = make(tmp_path, boom)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        await engine.poll_media()  # still alive

    run(go())


# -- settings ------------------------------------------------------------------
def test_lyrics_kpoe_setting_reaches_the_next_song(tmp_path):
    async def go():
        fetcher = FakeFetcher(auto=SYNCED)
        engine, sent = make(tmp_path, fetcher)

        async def play(title, duration):
            engine.reader.snap = snap(title=title, duration_ms=duration)
            await engine.poll_media()
            await settle()

        await play("Tin Gardens", 200_000)
        assert fetcher.calls[-1].lyrics_kpoe is True
        assert engine.snapshot()[3]["lyrics_kpoe"] is True

        await engine.set_settings({"lyrics_kpoe": False})
        assert [m for m in sent if m["type"] == "settings"][-1]["lyrics_kpoe"] is False
        assert len(fetcher.calls) == 1
        await play("Brass Orchard", 210_000)
        assert fetcher.calls[-1].lyrics_kpoe is False

        data = json.loads(engine.config.path.read_text())
        data["lyrics_kpoe"] = True
        engine.config.path.write_text(json.dumps(data))
        engine._config_mtime = -1
        await engine.sync_monitors([])
        assert [m for m in sent if m["type"] == "settings"][-1]["lyrics_kpoe"] is True
        assert len(fetcher.calls) == 2
        await play("Marble Weather", 220_000)
        assert [call.lyrics_kpoe for call in fetcher.calls] == [True, False, True]

    run(go())


def test_reduced_motion_is_sent_and_hot_reloaded(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        assert engine.snapshot()[3] == {"v": 1, "type": "settings", "lyrics_offset_ms": 0, "song_offsets_ms": {},
                                        "reduced_motion": False, **GLOW_DEFAULTS,
                                        **ADDED_DEFAULTS}
        calls = []
        engine.add_config_listener(lambda: calls.append(engine.config.audio_enabled))
        await engine.sync_monitors([])
        path = engine.config.path
        data = json.loads(path.read_text())
        data["reduced_motion"] = True
        data["audio_enabled"] = False
        path.write_text(json.dumps(data))
        engine._config_mtime = -1  # as if the file's mtime moved on
        await engine.sync_monitors([])
        settings = [m for m in sent if m["type"] == "settings"]
        assert settings[-1]["reduced_motion"] is True
        assert engine.snapshot()[3]["reduced_motion"] is True
        assert calls and calls[-1] is False  # listeners see the new config
        await engine.set_lyrics_offset(120)  # offset changes keep the flag
        assert sent[-1] == {"v": 1, "type": "settings", "lyrics_offset_ms": 120, "song_offsets_ms": {}, "reduced_motion": True,
                            **GLOW_DEFAULTS, **ADDED_DEFAULTS}

    run(go())


GLOW_DEFAULTS = {"glow_enabled": True, "glow_style": "orbit", "glow_border_px": 6,
                 "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7}
ADDED_DEFAULTS = {"motion_artwork": True, "motion_backgrounds": True, "bubbles_header": "song", "bubbles_background": "black",
                  "bubbles_place_card": True, "lyrics_text_scale": 1.0, "accent_color": "album",
                  "bubbles_clock_font": "rounded", "bubbles_song_font": "system", "kinetic_background": "black", "constellation_background": "black",
                                 "ribbon_background": "black", "neon_background": "black",
                                 "cascade_background": "black", "album_background": "color",
                                 "lyrics_font": "view", "lyrics_align": "view", "lens_background": "black",
                                 "bubbles_map_moments": True, "glass_background": "black",
                                 "lyrics_extra": "off",
                                 "controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal",
                                 "lyrics_full_line": False, "lyrics_text_scale_views": {}, "render_quality": "auto", "lyrics_kpoe": True,
                                 "lyrics_netease": True, **VIEW_OPTION_DEFAULTS}


def test_glow_settings_hot_reload(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        await engine.sync_monitors([])
        data = json.loads(engine.config.path.read_text())
        data.update(glow_style="pulse", glow_border_px=4, glow_brightness=0.25)
        engine.config.path.write_text(json.dumps(data))
        engine._config_mtime = -1
        await engine.sync_monitors([])
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["glow_style"], s["glow_border_px"], s["glow_brightness"]) == ("pulse", 4, 0.25)

    run(go())


def test_render_quality_round_trips_through_set_settings(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        assert engine.snapshot()[3]["render_quality"] == "auto"
        sent.clear()
        await engine.set_settings({"render_quality": "balanced"})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert s["render_quality"] == "balanced"
        assert json.loads(engine.config.path.read_text())["render_quality"] == "balanced"
        assert engine.snapshot()[3]["render_quality"] == "balanced"
        sent.clear()
        await engine.set_settings({"render_quality": "medium"})  # rejected, nothing changes
        assert [m for m in sent if m["type"] == "settings"][-1]["render_quality"] == "balanced"

    run(go())

def test_set_settings_applies_valid_keys_and_broadcasts(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        mon = {"id": "MON1-a", "name": "Desk", "primary": True, "x": 0, "y": 0, "width": 2560,
               "height": 1440, "rotation": 0, "orientation": "landscape", "scale": 1.0}
        await engine.sync_monitors([mon])
        sent.clear()
        await engine.set_settings({"glow_enabled": False, "glow_beat_sensitivity": 2,
                                   "lyrics_offset_ms": -300, "nonsense": True,
                                   "song_offsets_ms": {"paper band\nfolded sky": 500},
                                   "monitors": {"MON1-a": {"view": "ribbon"}}})
        assert [m["type"] for m in sent] == ["settings", "monitors"]
        s = sent[0]
        assert s["glow_enabled"] is False and s["lyrics_offset_ms"] == -300
        assert s["song_offsets_ms"] == {"paper band\nfolded sky": 500}
        assert s["glow_beat_sensitivity"] == 0.7  # 2 is out of range: rejected, the rest applied
        assert sent[1]["monitors"][0]["view"] == "ribbon"
        saved = json.loads(engine.config.path.read_text())
        assert saved["glow_enabled"] is False and saved["monitors"]["MON1-a"]["view"] == "ribbon"
        assert "nonsense" not in saved
        sent.clear()
        await engine.set_settings("not an object")
        assert sent == []

    run(go())


# -- status --------------------------------------------------------------------
def test_status_on_connect_and_throttled(tmp_path):
    from afterglow import __version__

    async def go():
        engine, sent = make(tmp_path, FakeFetcher())
        engine.check_apple_music_installed = lambda: None
        first = engine.snapshot()
        assert [m["type"] for m in first][-1] == "status"
        assert first[-1] == {"v": 1, "type": "status", "source_app": None, "track_title": None,
                             "track_artist": None, "lyrics_status": "not_found", "audio": "on",
                             "version": __version__, "connected": True, "playing": False,
                             "apple_music_open": None, "apple_music_installed": None,
                             "apple_music_permission": None, "audio_reason": None}
        t = 10_000_000
        await engine.maybe_send_status(t)
        assert [m["type"] for m in sent] == ["status"]
        await engine.maybe_send_status(t + 2000)  # unchanged: nothing
        assert len(sent) == 1

        engine.reader.snap = snap()
        await engine.poll_media()  # new track: title and lyrics status change
        sent.clear()
        await engine.maybe_send_status(t + 2100)
        st = [m for m in sent if m["type"] == "status"]
        assert st[-1]["track_title"] == "Paper Lanterns" and st[-1]["track_artist"] == "Made Up Band"
        assert st[-1]["lyrics_status"] == "loading" and st[-1]["source_app"] == "app"
        assert st[-1]["playing"] is True

        engine.config.data["audio_enabled"] = False  # changes within a second wait...
        await engine.maybe_send_status(t + 2500)
        await engine.maybe_send_status(t + 3000)
        assert len([m for m in sent if m["type"] == "status"]) == 1
        await engine.maybe_send_status(t + 3100)  # ...then go out once
        st = [m for m in sent if m["type"] == "status"]
        assert len(st) == 2 and st[-1]["audio"] == "off"
        engine.audio_state = lambda: "unavailable"
        await engine.maybe_send_status(t + 5000)
        assert [m for m in sent if m["type"] == "status"][-1]["audio"] == "unavailable"
        engine._cancel_lyrics()

    run(go())


# -- playback clock wiring -------------------------------------------------------
# A fake Apple Music (tests/test_clock.py's Player: whole seconds, timer
# reports one report stale) polled every 250 ms on a fake wall clock.
from test_clock import APP, T0, Player  # noqa: E402

import afterglow.engine as engine_mod  # noqa: E402

REASONS = ("", "play", "pause", "seek", "adjust")


class Drive:
    def __init__(self, tmp_path, monkeypatch, player, app=APP, duration=300_000,
                 fetcher=None):
        self.p = player
        self.app = app
        self.duration = duration
        self.title = "Paper Lanterns"
        self.t = player.reports[0][0] + 20
        monkeypatch.setattr(engine_mod, "now_ms", lambda: self.t)
        self.fetcher = fetcher or FakeFetcher(auto=NOT_FOUND)
        self.engine, self.sent = make(tmp_path, self.fetcher)

    def snap(self):
        at, pos, playing = self.p.latest(self.t)
        return MediaSnapshot(self.app, self.title, "Made Up Band", "Imaginary", self.duration,
                             pos, at, playing, None)

    async def poll(self):
        self.engine.reader.snap = self.snap()
        await self.engine.poll_media()
        await settle()

    async def run(self, until):
        while self.t + 250 <= until:
            self.t += 250
            self.p.advance(self.t)
            await self.poll()

    def playbacks(self):
        return [m for m in self.sent if m["type"] == "playback"]


def view(msg, t, use_rate=True):
    """What client.js shows at wall time t from this playback message."""
    if not msg["playing"]:
        return msg["position_ms"]
    rate = msg["rate"] if use_rate else 1.0
    return msg["position_ms"] + (t - msg["sampled_at_ms"]) * rate


def steps(msgs, use_rate=True):
    """(reason, step) at each playing -> playing message: where a view jumps."""
    return [(b["reason"], b["position_ms"] - view(a, b["sampled_at_ms"], use_rate))
            for a, b in zip(msgs, msgs[1:]) if a["playing"] and b["playing"]
            and a["track_id"] == b["track_id"]]


def test_playback_carries_rate_and_reason_for_play_pause_seek_and_heartbeat(tmp_path, monkeypatch):
    async def go():
        p = Player(start_pos=40)
        d = Drive(tmp_path, monkeypatch, p)
        await d.poll()
        await d.run(T0 + 20_000)
        p.pause(T0 + 20_400)
        await d.run(T0 + 30_000)
        p.resume(T0 + 30_100)
        await d.run(T0 + 40_000)
        p.seek(T0 + 40_333, p.true_pos(T0 + 40_333) + 30_000)
        await d.run(T0 + 50_000)
        pbs = d.playbacks()
        assert all(isinstance(m["rate"], float) and m["reason"] in REASONS for m in pbs)
        assert pbs[0]["reason"] == "" and pbs[0]["rate"] == 1.0  # the track change
        by = {r: [m for m in pbs if m["reason"] == r] for r in REASONS}
        assert len(by["pause"]) == 1 and by["pause"][0]["playing"] is False
        assert by["pause"][0]["rate"] == 0.0
        assert abs(by["pause"][0]["sampled_at_ms"] - (T0 + 20_400)) <= 300
        assert len(by["play"]) == 1 and by["play"][0]["playing"] is True
        assert by["play"][0]["rate"] == 1.0
        assert abs(by["play"][0]["sampled_at_ms"] - (T0 + 30_100)) <= 300
        assert len(by["seek"]) == 1 and abs(by["seek"][0]["sampled_at_ms"] - (T0 + 40_333)) <= 500
        assert abs(by["seek"][0]["position_ms"] - p.true_pos(by["seek"][0]["sampled_at_ms"])) < 600
        # Heartbeats: no reason, every 2 s while nothing changes, paused or playing.
        beats = [m for m in pbs[1:] if m["reason"] == ""]
        assert len(beats) >= 15
        assert any(not m["playing"] and m["rate"] == 0.0 for m in beats)
        gaps = [b["sampled_at_ms"] - a["sampled_at_ms"] for a, b in zip(pbs, pbs[1:])]
        assert max(gaps) <= 2000
        # A view using `rate` never steps back except at the seek (forward here).
        assert all(s > -2 for r, s in steps(pbs) if r != "seek")

    run(go())


def test_slew_is_sent_as_adjust_with_its_rate(tmp_path, monkeypatch):
    async def go():
        p = Player(start_pos=63_500)  # joined mid-track: the clock slews onto the reports
        d = Drive(tmp_path, monkeypatch, p)
        await d.poll()
        await d.run(T0 + 60_000)
        pbs = d.playbacks()
        adjusts = [m for m in pbs if m["reason"] == "adjust"]
        assert any(m["rate"] != 1.0 for m in adjusts)  # a slew started...
        assert any(m["rate"] == 1.0 for m in adjusts)  # ...and ended
        assert all(0.9 <= m["rate"] <= 1.1 for m in pbs)
        assert "seek" not in [m["reason"] for m in pbs]
        with_rate = [s for _, s in steps(pbs)]
        assert min(with_rate) > -2 and max(with_rate) < 2  # a continuous line
        # Views that ignore `rate` see only small steps.
        assert max(abs(s) for _, s in steps(pbs, use_rate=False)) <= 30

    run(go())


def test_forget_player_gets_the_source_app(tmp_path, monkeypatch):
    async def go():
        p = Player(start_pos=63_000)
        d = Drive(tmp_path, monkeypatch, p)
        calls = []
        orig = d.engine.clock.forget_player
        d.engine.clock.forget_player = lambda *a: (calls.append(a), orig(*a))[1]
        await d.poll()
        assert calls == [(APP,)]
        assert d.engine.clock.stale_reports  # Apple Music read correctly from the first poll
        await d.run(T0 + 30_000)
        assert len(calls) == 1  # same app: not relearned
        # Joined mid-track, before any track start: not a second late.
        last = d.playbacks()[-1]
        errs = [view(last, t) - p.true_pos(t) for t in range(last["sampled_at_ms"], T0 + 30_000, 50)]
        assert max(abs(e) for e in errs) < 100
        d.app = "Some.Other.Player"
        await d.run(T0 + 31_000)
        assert calls[-1] == ("Some.Other.Player",) and not d.engine.clock.stale_reports

    run(go())


def test_unnamed_player_would_be_a_second_late(tmp_path, monkeypatch):
    """The same stream from an app the clock doesn't know: read at face value
    until it shows the stale pattern (which a mid-track join doesn't)."""
    async def go():
        p = Player(start_pos=63_000)
        d = Drive(tmp_path, monkeypatch, p, app="Unknown.Player")
        await d.poll()
        await d.run(T0 + 30_000)
        last = d.playbacks()[-1]
        errs = [view(last, t) - p.true_pos(t) for t in range(last["sampled_at_ms"], T0 + 30_000, 50)]
        assert sum(errs) / len(errs) < -500

    run(go())


# -- duration of the previous track under the new title ------------------------------
def media(title, duration, pos=0, at=0, playing=True):
    return MediaSnapshot(APP, title, "Made Up Band", "Imaginary", duration, pos, at, playing, None)


class Clock:
    def __init__(self, monkeypatch, t=T0):
        self.t = t
        monkeypatch.setattr(engine_mod, "now_ms", lambda: self.t)


def tracks(sent):
    return [m["track"] for m in sent if m["type"] == "track" and m["track"]]


def test_unknown_duration_waits_for_the_matching_recording(tmp_path, monkeypatch):
    async def go():
        clock = Clock(monkeypatch)
        wrong_cut = SimpleNamespace(
            status="synced", lines=[{**LINES[0], "text": "Made-up longer cut"}], plain=None)

        class RecordingFetcher(FakeFetcher):
            async def __call__(self, title, artist, album, duration_ms, **kwargs):
                self.auto = SYNCED if duration_ms == 199_000 else wrong_cut
                return await super().__call__(title, artist, album, duration_ms, **kwargs)

        fetcher = RecordingFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = media("Paper Lanterns", None, 0, clock.t)
        await engine.poll_media()
        await settle()
        assert [m["type"] for m in sent] == ["track", "lyrics", "playback"]
        assert lyrics_msgs(sent)[-1]["status"] == "loading"
        assert not fetcher.calls

        clock.t += 750
        engine.reader.snap = media("Paper Lanterns", 199_000, 0, clock.t - 750)
        await engine.poll_media()
        await settle()
        assert [(call.duration_ms, call.refresh) for call in fetcher.calls] == [(199_000, False)]
        assert tracks(sent)[-1]["duration_ms"] == 199_000
        assert lyrics_msgs(sent)[-1]["lines"][0]["text"] == LINES[0]["text"]

    run(go())


@pytest.mark.parametrize("in_flight", [False, True])
def test_late_duration_replaces_a_synced_pick_matched_without_length(tmp_path, monkeypatch, in_flight):
    async def go():
        clock = Clock(monkeypatch)
        fetcher = FakeFetcher()
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = media("Paper Lanterns", None, 0, clock.t)
        await engine.poll_media()
        clock.t += 2000
        await engine.poll_media()
        await settle()
        assert [call.duration_ms for call in fetcher.calls] == [None]

        wrong = SimpleNamespace(status="synced", lines=[{**LINES[0], "text": "Wrong recording"}], plain=None)
        if not in_flight:
            fetcher.finish(0, wrong)
            await settle()
        clock.t += 1000
        engine.reader.snap = media("Paper Lanterns", 199_000, 0, clock.t)
        await engine.poll_media()
        if in_flight:
            fetcher.finish(0, wrong)
        await settle()

        assert [(call.duration_ms, call.refresh) for call in fetcher.calls] == [(None, False), (199_000, True)]
        fetcher.finish(1, SYNCED)
        await settle()
        assert lyrics_msgs(sent)[-1]["lines"][0]["text"] == LINES[0]["text"]

    run(go())


def test_unknown_duration_falls_back_once_after_the_wait(tmp_path, monkeypatch):
    async def go():
        clock = Clock(monkeypatch)
        fetcher = FakeFetcher(auto=NOT_FOUND)
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = media("Paper Lanterns", None, 0, clock.t)
        await engine.poll_media()
        await settle()
        clock.t += 1250
        await engine.poll_media()
        await settle()
        assert not fetcher.calls
        assert engine.clock.position(clock.t) >= 1000

        clock.t += 250
        await engine.poll_media()
        await settle()
        assert [(call.duration_ms, call.refresh) for call in fetcher.calls] == [(None, False)]
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        clock.t += 2000
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 1

    run(go())


def test_switching_tracks_restarts_the_unknown_duration_wait(tmp_path, monkeypatch):
    async def go():
        clock = Clock(monkeypatch)
        fetcher = FakeFetcher(auto=NOT_FOUND)
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = media("Paper Lanterns", None, 0, clock.t)
        await engine.poll_media()
        await settle()

        clock.t += 1000
        engine.reader.snap = media("Neon Weather", None, 0, clock.t)
        await engine.poll_media()
        await settle()
        clock.t += 750
        await engine.poll_media()
        await settle()
        assert not fetcher.calls
        assert lyrics_msgs(sent)[-1]["track_id"] == tracks(sent)[-1]["id"]
        clock.t += 750
        await engine.poll_media()
        await settle()
        assert [(call.title, call.duration_ms) for call in fetcher.calls] == [("Neon Weather", None)]

    run(go())


async def start_second_track(tmp_path, monkeypatch, duration):
    """Track A (215 s) plays; then B's title arrives with `duration`."""
    clock = Clock(monkeypatch)
    fetcher = FakeFetcher(auto=NOT_FOUND)
    engine, sent = make(tmp_path, fetcher)
    engine.reader.snap = media("Paper Lanterns", 215_000, 0, clock.t)
    await engine.poll_media()
    await settle()
    clock.t += 30_000
    engine.reader.snap = media("Neon Weather", duration, 0, clock.t)
    await engine.poll_media()
    await settle()
    return clock, engine, sent, fetcher


def test_previous_tracks_duration_is_held_and_a_new_one_taken_at_once(tmp_path, monkeypatch):
    async def go():
        clock, engine, sent, fetcher = await start_second_track(tmp_path, monkeypatch, 215_000)
        assert tracks(sent)[-1]["title"] == "Neon Weather"
        assert tracks(sent)[-1]["duration_ms"] is None  # not the old track's length
        assert lyrics_msgs(sent)[-1]["status"] == "loading"
        assert len(fetcher.calls) == 1  # no lookup with the wrong length
        clock.t += 500
        await engine.poll_media()
        await settle()
        assert len(fetcher.calls) == 1
        clock.t += 250
        engine.reader.snap = media("Neon Weather", 187_000, 0, clock.t - 750)
        await engine.poll_media()  # the real length: taken at once
        await settle()
        assert tracks(sent)[-1]["duration_ms"] == 187_000
        assert engine.clock.duration_ms == 187_000
        assert len(fetcher.calls) == 2
        assert (fetcher.calls[1].title, fetcher.calls[1].duration_ms, fetcher.calls[1].refresh) == (
            "Neon Weather", 187_000, False)
        assert lyrics_msgs(sent)[-1]["status"] == "not_found"
        for _ in range(20):  # nothing more once it is settled
            clock.t += 250
            await engine.poll_media()
            await settle()
        assert len(fetcher.calls) == 2

    run(go())


def test_same_duration_that_persists_is_accepted_after_the_window(tmp_path, monkeypatch):
    async def go():
        clock, engine, sent, fetcher = await start_second_track(tmp_path, monkeypatch, 215_000)
        t0 = clock.t
        while clock.t + 250 < t0 + engine_mod.DURATION_HOLD_MS:
            clock.t += 250
            await engine.poll_media()
            await settle()
            assert len(fetcher.calls) == 1 and tracks(sent)[-1]["duration_ms"] is None
        clock.t = t0 + engine_mod.DURATION_HOLD_MS
        await engine.poll_media()
        await settle()
        assert tracks(sent)[-1]["duration_ms"] == 215_000
        assert len(fetcher.calls) == 2 and fetcher.calls[1].duration_ms == 215_000
        assert not fetcher.calls[1].refresh

    run(go())


def test_missing_or_flapping_duration_during_the_hold(tmp_path, monkeypatch):
    async def go():
        clock, engine, sent, fetcher = await start_second_track(tmp_path, monkeypatch, 215_000)
        for duration in (None, 215_000, None, 187_000, 215_000, None, 187_000):
            clock.t += 250
            engine.reader.snap = media("Neon Weather", duration, 0, clock.t - 250)
            await engine.poll_media()
            await settle()
        assert [(c.title, c.duration_ms, c.refresh) for c in fetcher.calls[1:]] == [
            ("Neon Weather", 187_000, False)]  # one lookup, with the real length
        assert tracks(sent)[-1]["duration_ms"] == 187_000

    run(go())


def test_different_duration_at_a_track_change_is_taken_at_once(tmp_path, monkeypatch):
    async def go():
        clock, engine, sent, fetcher = await start_second_track(tmp_path, monkeypatch, 187_000)
        assert tracks(sent)[-1]["duration_ms"] == 187_000
        assert len(fetcher.calls) == 2 and fetcher.calls[1].duration_ms == 187_000

    run(go())


def test_first_track_and_track_after_nothing_playing_are_not_held(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "NOTHING_PLAYING_GRACE_MS", 0)

    async def go():
        clock = Clock(monkeypatch)
        fetcher = FakeFetcher(auto=NOT_FOUND)
        engine, sent = make(tmp_path, fetcher)
        engine.reader.snap = media("Paper Lanterns", 215_000, 0, clock.t)
        await engine.poll_media()
        await settle()
        assert tracks(sent)[-1]["duration_ms"] == 215_000 and len(fetcher.calls) == 1
        clock.t += 1000
        engine.reader.snap = None
        await engine.poll_media()
        clock.t += 1000
        engine.reader.snap = media("Neon Weather", 215_000, 0, clock.t)
        await engine.poll_media()
        await settle()
        assert tracks(sent)[-1]["duration_ms"] == 215_000 and len(fetcher.calls) == 2

    run(go())


# -- motion artwork (unofficial, optional) ----------------------------------------
class FakeMotion:
    """Motion lookup stand-in: holds each call until the test finishes it."""

    def __init__(self):
        self.calls = []

    async def __call__(self, title, artist, album, duration_ms):
        call = SimpleNamespace(args=(title, artist, album, duration_ms), done=asyncio.Event(),
                               result=None, cancelled=False)
        self.calls.append(call)
        try:
            await call.done.wait()
        except asyncio.CancelledError:
            call.cancelled = True
            raise
        return call.result

    def finish(self, i, square=None, tall=None):
        self.calls[i].result = SimpleNamespace(album_id="1", album_name="Imaginary",
                                               square=square, tall=tall)
        self.calls[i].done.set()


def track_msgs(sent):
    return [m for m in sent if m["type"] == "track"]


def set_motion_setting(engine, on, reload=True):
    """Hand-edit config.json; with reload, as if the engine started that way."""
    data = json.loads(engine.config.path.read_text())
    data["motion_artwork"] = on
    engine.config.path.write_text(json.dumps(data))
    if reload:
        engine.config.reload()
        engine._motion_on = on


def test_motion_saved_off_makes_no_lookup_and_no_field(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, False)   # on by default now; a saved false stays false
        assert engine.config.motion_artwork is False
        assert engine.snapshot()[3]["motion_artwork"] is False
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert motion.calls == []
        assert all("motion" not in m["track"] for m in track_msgs(sent))
        assert engine.motion_file("1-square.mp4") is None  # nothing served while off
        assert engine._motion_finder is None  # afterglow.motion_art never used

    run(go())


def test_motion_result_resends_track_with_field(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, True)
        engine.reader.snap = snap()
        await engine.poll_media()  # returns while the lookup runs
        await settle()
        assert len(motion.calls) == 1
        assert motion.calls[0].args == ("Paper Lanterns", "Made Up Band", "Imaginary", 215_000)
        first = track_msgs(sent)
        assert len(first) == 1 and "motion" not in first[0]["track"]
        for _ in range(3):  # polling carries on
            await engine.poll_media()
        motion.finish(0, square="1-square.mp4", tall=None)
        await settle()
        last = track_msgs(sent)[-1]
        assert last["track"]["id"] == first[0]["track"]["id"]
        assert last["track"]["motion"] == {"square": "/motion/1-square.mp4", "tall": None}
        assert engine.snapshot()[0] == last  # new clients get it too

    run(go())


def test_motion_none_found_sends_nothing_more(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, True)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        before = len(track_msgs(sent))
        motion.calls[0].done.set()  # result None
        await settle()
        assert len(track_msgs(sent)) == before

    run(go())


def test_stale_motion_result_is_dropped(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, True)
        engine.reader.snap = snap("Paper Lanterns")
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap("Neon Weather", duration_ms=187_000)
        await engine.poll_media()
        await settle()
        assert motion.calls[0].cancelled
        # A late result for the old track (one that ignored cancellation) is dropped.
        before = len(sent)
        old_gen = engine._motion_gen - 1

        async def late(*a):
            return SimpleNamespace(square="1-square.mp4", tall="1-tall.mp4")

        engine._fetch_motion = late
        await engine._motion_job(old_gen, "someoldid", "Paper Lanterns", "Made Up Band", "Imaginary", 1)
        assert len(sent) == before
        assert engine.track.motion is None
        motion.finish(1, tall="2-tall.mp4")
        await settle()
        assert track_msgs(sent)[-1]["track"]["motion"] == {"square": None, "tall": "/motion/2-tall.mp4"}

    run(go())


def test_motion_lookup_error_is_harmless(tmp_path):
    async def go():
        async def broken(*a):
            raise RuntimeError("boom")

        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), broken)
        set_motion_setting(engine, True)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert all("motion" not in m["track"] for m in track_msgs(sent))
        await engine.poll_media()  # still polling

    run(go())


def test_motion_setting_hot_toggle(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, False)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        assert motion.calls == []
        # Turned on with set_settings: the current track is looked up at once.
        await engine.set_settings({"motion_artwork": True})
        await settle()
        assert [m for m in sent if m["type"] == "settings"][-1]["motion_artwork"] is True
        assert len(motion.calls) == 1
        motion.finish(0, square="1-square.mp4", tall="1-tall.mp4")
        await settle()
        assert track_msgs(sent)[-1]["track"]["motion"]["tall"] == "/motion/1-tall.mp4"
        # Turned off by a hand edit: the track goes out again without `motion`.
        set_motion_setting(engine, False, reload=False)
        engine._config_mtime = -1
        await engine.sync_monitors([])
        await settle()
        assert "motion" not in track_msgs(sent)[-1]["track"]
        assert [m for m in sent if m["type"] == "settings"][-1]["motion_artwork"] is False
        # Rejected values leave it alone.
        await engine.set_settings({"motion_artwork": "yes"})
        assert engine.config.motion_artwork is False

    run(go())


def test_motion_setting_off_mid_lookup_drops_result(tmp_path):
    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, True)
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        await engine.set_settings({"motion_artwork": False})
        await settle()
        assert motion.calls[0].cancelled
        assert all("motion" not in m["track"] for m in track_msgs(sent))

    run(go())


def test_motion_waits_for_a_held_duration(tmp_path, monkeypatch):
    import afterglow.engine as engine_mod

    async def go():
        motion = FakeMotion()
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND), motion)
        set_motion_setting(engine, True)
        engine.reader.snap = snap("Paper Lanterns", duration_ms=200_000)
        await engine.poll_media()
        await settle()
        engine.reader.snap = snap("Neon Weather", duration_ms=200_000)  # old length: held
        await engine.poll_media()
        await settle()
        assert len(motion.calls) == 1  # only the first track so far
        engine.reader.snap = snap("Neon Weather", duration_ms=187_000)
        await engine.poll_media()
        await settle()
        assert len(motion.calls) == 2 and motion.calls[1].args[3] == 187_000

    run(go())


def test_bubbles_options_sent_set_and_hot_reloaded(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        s = engine.snapshot()[3]
        assert (s["bubbles_header"], s["bubbles_background"]) == ("song", "black")
        await engine.set_settings({"bubbles_header": "both", "bubbles_background": "art"})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["bubbles_header"], s["bubbles_background"]) == ("both", "art")
        await engine.set_settings({"bubbles_header": "title", "bubbles_background": "white"})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["bubbles_header"], s["bubbles_background"]) == ("both", "art")  # rejected
        data = json.loads(engine.config.path.read_text())
        data.update(bubbles_header="clock", bubbles_background="black")
        engine.config.path.write_text(json.dumps(data))
        engine._config_mtime = -1
        await engine.sync_monitors([])
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["bubbles_header"], s["bubbles_background"]) == ("clock", "black")

    run(go())


def test_settings_message_is_pinned(tmp_path):
    """The whole `settings` message: every key, in wire order, with its default."""
    async def go():
        engine, _ = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        msg = engine.snapshot()[3]
        assert list(msg) == [
            "v", "type", "lyrics_offset_ms", "song_offsets_ms", "reduced_motion", "glow_enabled", "glow_style",
            "glow_border_px", "glow_brightness", "glow_beat_sensitivity", "motion_artwork",
            "motion_backgrounds", "bubbles_header", "bubbles_background", "bubbles_place_card", "lyrics_text_scale",
            "accent_color", "bubbles_clock_font", "bubbles_song_font", "kinetic_background",
            "constellation_background", "ribbon_background", "neon_background", "cascade_background",
            "album_background", "lyrics_font", "lyrics_align", "lens_background", "bubbles_map_moments", "glass_background",
            "lyrics_extra",
            "controlbar_hide", "controlbar_position", "controlbar_size", "lyrics_text_scale_views", "render_quality",
            "lyrics_kpoe", "lyrics_netease", "lyrics_full_line", *VIEW_OPTION_DEFAULTS]
        assert msg == {
            "v": 1, "type": "settings", "lyrics_offset_ms": 0, "song_offsets_ms": {}, "reduced_motion": False,
            "glow_enabled": True, "glow_style": "orbit", "glow_border_px": 6,
            "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7, "motion_artwork": True,
            "motion_backgrounds": True, "bubbles_header": "song", "bubbles_background": "black",
            "bubbles_place_card": True, "lyrics_text_scale": 1.0, "accent_color": "album",
            "bubbles_clock_font": "rounded", "bubbles_song_font": "system", "kinetic_background": "black", "constellation_background": "black",
                                 "ribbon_background": "black", "neon_background": "black",
                                 "cascade_background": "black", "album_background": "color",
                                 "lyrics_font": "view", "lyrics_align": "view", "lens_background": "black",
                                 "bubbles_map_moments": True, "glass_background": "black",
                                 "lyrics_extra": "off",
                                 "controlbar_hide": "normal", "controlbar_position": "bottom", "controlbar_size": "normal",
                                 "lyrics_full_line": False, "lyrics_text_scale_views": {}, "render_quality": "auto", "lyrics_kpoe": True,
                                 "lyrics_netease": True, **VIEW_OPTION_DEFAULTS}

    run(go())


def test_look_options_set_rejected_and_hot_reloaded(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        await engine.set_settings({"lyrics_text_scale": 1.25, "accent_color": "#ff8800",
                                   "bubbles_place_card": False})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["lyrics_text_scale"], s["accent_color"], s["bubbles_place_card"]) == (1.25, "#ff8800", False)
        saved = json.loads(engine.config.path.read_text())
        assert (saved["lyrics_text_scale"], saved["accent_color"], saved["bubbles_place_card"]) == (1.25, "#ff8800", False)
        # Bad values are rejected one by one; the good one in the same message still applies.
        await engine.set_settings({"lyrics_text_scale": 3, "accent_color": "red", "bubbles_place_card": "no"})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["lyrics_text_scale"], s["accent_color"], s["bubbles_place_card"]) == (1.25, "#ff8800", False)
        await engine.set_settings({"accent_color": "album", "lyrics_text_scale": 99})
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["accent_color"], s["lyrics_text_scale"]) == ("album", 1.25)
        data = json.loads(engine.config.path.read_text())
        data.update(lyrics_text_scale=0.9, accent_color="#00ff00", bubbles_place_card=True)
        engine.config.path.write_text(json.dumps(data))
        engine._config_mtime = -1
        await engine.sync_monitors([])
        s = [m for m in sent if m["type"] == "settings"][-1]
        assert (s["lyrics_text_scale"], s["accent_color"], s["bubbles_place_card"]) == (0.9, "#00ff00", True)

    run(go())


def test_status_reports_apple_music_open_installed_and_paused(tmp_path, monkeypatch):
    import afterglow.engine as engine_mod

    async def go():
        engine, sent = make(tmp_path, FakeFetcher())
        calls = []

        def installed():
            calls.append(1)
            return True

        engine.check_apple_music_installed = installed
        engine.reader.apple_music_open = False  # another player, or none
        st = engine._status_msg()
        assert st["apple_music_open"] is False and st["apple_music_installed"] is True
        assert st["playing"] is False  # nothing playing
        engine.reader.apple_music_open = True
        engine.reader.snap = snap(playing=False)
        await engine.poll_media()
        st = engine._status_msg()
        assert st["apple_music_open"] is True and st["playing"] is False
        assert st["track_title"] == "Paper Lanterns"
        # The install check is a folder listing: done once a minute, not on every poll.
        for _ in range(5):
            engine._status_msg()
        assert len(calls) == 1
        monkeypatch.setattr(engine_mod, "now_ms", lambda: now_ms() + engine_mod.INSTALL_CHECK_INTERVAL_MS + 1)
        engine._status_msg()
        assert len(calls) == 2
        # A failing check never breaks the status message.
        engine.check_apple_music_installed = lambda: 1 / 0
        engine._am_installed = None
        assert engine._status_msg()["apple_music_installed"] is None
        engine._cancel_lyrics()

    run(go())


def test_status_says_when_macos_refused_music_control(tmp_path):
    """The Automation denial was only in the log: Home needs it to explain
    itself and to say how to allow it (AG03)."""
    async def go():
        engine, sent = make(tmp_path, FakeFetcher())
        engine.reader.permission_denied = True
        assert engine._status_msg()["apple_music_permission"] == "denied"
        engine.reader.permission_denied = False  # allowed again: the field turns back
        assert engine._status_msg()["apple_music_permission"] is None
        engine._cancel_lyrics()

    run(go())


@pytest.mark.skipif(sys.platform != "win32", reason="Apple Music for Windows' package folder")
def test_apple_music_installed_looks_for_the_package_folder(tmp_path):
    from afterglow.smtc import apple_music_installed

    assert apple_music_installed(str(tmp_path)) is None  # no Packages folder: can't tell
    (tmp_path / "Packages" / "SomeOther.App_madeuphash").mkdir(parents=True)
    assert apple_music_installed(str(tmp_path)) is False
    (tmp_path / "Packages" / "AppleInc.AppleMusicWin_madeuphash").mkdir()
    assert apple_music_installed(str(tmp_path)) is True
    assert apple_music_installed("") is None


# -- album art: never blocks, never stops startup -------------------------------
def _png(color=(200, 40, 40)):
    import io

    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (8, 8), color).save(buf, "PNG")
    return buf.getvalue()


async def until(cond, timeout=2.0):
    """Wait for `cond()` (the art is stored on a worker thread)."""
    end = time.monotonic() + timeout
    while not cond():
        assert time.monotonic() < end, "timed out"
        await asyncio.sleep(0.01)


class SlowArtReader(FakeReader):
    """read_thumbnail waits until the test releases it (or forever)."""

    def __init__(self, data=None):
        super().__init__()
        self.data = data
        self.release = asyncio.Event()
        self.calls = 0

    async def read_thumbnail(self, thumbnail):
        self.calls += 1
        await self.release.wait()
        return self.data


def test_a_slow_cover_does_not_hold_up_the_track_change_or_lyrics(tmp_path):
    async def go():
        fetcher = FakeFetcher(auto=SYNCED)
        engine, sent = make(tmp_path, fetcher)
        engine.reader = SlowArtReader(_png())
        engine.reader.snap = snap()
        await asyncio.wait_for(engine.poll_media(), 0.5)  # used to wait for the cover
        assert [m["type"] for m in sent] == ["track", "lyrics", "playback"]
        assert sent[0]["track"]["art_url"] is None
        tid = sent[0]["track"]["id"]
        await settle()
        assert len(fetcher.calls) == 1  # lyrics started without the cover
        for _ in range(3):  # the poll loop carries on too
            await asyncio.wait_for(engine.poll_media(), 0.5)
        assert engine.reader.calls == 1  # one cover read at a time
        engine.reader.release.set()  # the cover arrives: announced with a track message
        await until(lambda: engine._art_task.done())
        arts = [m for m in sent if m["type"] == "track" and m["track"]["art_url"]]
        assert len(arts) == 1 and arts[0]["track"]["id"] == tid
        assert arts[0]["track"]["art_url"].startswith("/art/")
        assert (engine.art_dir / arts[0]["track"]["art_url"][5:]).is_file()
    run(go())


def test_a_fast_cover_goes_out_with_the_track_itself(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        engine.reader = SlowArtReader(_png())
        engine.reader.release.set()  # the usual case: the cover reads at once
        engine.reader.snap = snap()
        await engine.poll_media()
        await settle()
        tracks = [m["track"] for m in sent if m["type"] == "track"]
        assert len(tracks) == 1  # one message, no flash of the fallback colors
        assert tracks[0]["art_url"].startswith("/art/")
        assert tracks[0]["color"] == engine.track.color
        assert [m["type"] for m in sent][:3] == ["track", "lyrics", "playback"]
    run(go())


def test_a_slow_cover_is_announced_late_within_the_grace_period(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        engine.reader = SlowArtReader(_png())
        engine.reader.snap = snap()
        t0 = time.monotonic()
        await engine.poll_media()
        assert time.monotonic() - t0 < 0.45  # announced after ~ART_INLINE_WAIT_S
        assert sent[0]["type"] == "track" and sent[0]["track"]["art_url"] is None
        engine.reader.release.set()
        await until(lambda: engine._art_task.done())
        tracks = [m["track"] for m in sent if m["type"] == "track"]
        assert len(tracks) == 2 and tracks[1]["art_url"].startswith("/art/")
    run(go())


def test_a_cover_for_the_previous_song_is_discarded(tmp_path):
    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        reader = SlowArtReader(_png())
        engine.reader = reader
        reader.snap = snap("First Song")
        await engine.poll_media()
        task = engine._art_task
        reader.snap = snap("Second Song", duration_ms=180_000)
        await engine.poll_media()  # the song changed while the first cover was loading
        await settle()
        assert task.cancelled() or task.done()
        reader.release.set()
        await until(lambda: engine._art_task is None or engine._art_task.done())
        tracks = [m["track"] for m in sent if m["type"] == "track"]
        assert all(t["art_url"] is None for t in tracks if t["title"] == "First Song")
        assert engine.track.title == "Second Song"
        with_art = [t for t in tracks if t["art_url"]]
        assert all(t["title"] == "Second Song" for t in with_art)
    run(go())


def test_a_stalled_cover_read_times_out(tmp_path, monkeypatch):
    import afterglow.engine as engine_mod
    monkeypatch.setattr(engine_mod, "ART_READ_TIMEOUT_S", 0.05)

    async def go():
        engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
        engine.reader = SlowArtReader(_png())  # never released
        engine.reader.snap = snap()
        await engine.poll_media()
        task = engine._art_task
        await asyncio.wait_for(task, 1)  # gave up instead of hanging
        assert engine.track.art_url is None
        engine._next_art_check_ms = 0
        await engine.poll_media()  # the next periodic check tries again
        assert engine._art_task is not task
    run(go())


def test_an_unusable_art_cache_does_not_stop_the_engine(tmp_path):
    async def go():
        cache = tmp_path / "cache"
        cache.mkdir()
        (cache / "art").write_text("not a folder")  # mkdir fails here
        sent = []

        async def broadcast(msg, topic=None):
            sent.append(msg)

        engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=cache,
                        lyrics_fetcher=FakeFetcher(auto=NOT_FOUND))  # used to raise
        engine.reader = SlowArtReader(_png((10, 200, 30)))
        engine.reader.release.set()
        engine.reader.snap = snap()
        await engine.poll_media()
        await until(lambda: engine._art_task.done())
        assert engine.track is not None and engine.track.art_url is None  # no cache, no file to serve
        from afterglow.color import FALLBACK_COLOR
        assert engine.track.color != FALLBACK_COLOR  # colors still come from the cover
        assert sent[0]["track"]["color"] == engine.track.color
    run(go())


# -- album art: the previous song's cover after a quick skip ---------------------
# Measured on Apple Music: after a skip the media controls give the new title
# with the old cover for ~50 ms, and that read's thumbnail keeps the old picture.
RED, BLUE, GREEN, GREY = (200, 40, 40), (40, 40, 200), (40, 200, 40), (120, 120, 120)


class LaggingCoverReader(FakeReader):
    """Each read() snapshots the player's current cover; `lag_reads` more reads
    (or until `lag_until`, time.monotonic()) still show `old_cover`."""

    def __init__(self):
        super().__init__()
        self.title, self.album, self.cover = "First Song", "Album One", RED
        self.old_cover = None
        self.lag_reads = 0
        self.lag_until = 0.0
        self.reads = 0

    def skip(self, title, album, cover, *, lag_reads=0, lag_s=0.0):
        self.old_cover = self.cover
        self.title, self.album, self.cover = title, album, cover
        self.lag_reads = lag_reads
        self.lag_until = time.monotonic() + lag_s

    async def read(self):
        self.reads += 1
        cover = self.cover
        if self.lag_reads > 0:
            self.lag_reads -= 1
            cover = self.old_cover
        elif time.monotonic() < self.lag_until:
            cover = self.old_cover
        return MediaSnapshot("app", self.title, "Made Up Band", self.album, 200_000,
                             1000, now_ms(), True, cover)

    async def read_thumbnail(self, thumbnail):
        return _png(thumbnail) if thumbnail else None


def _art_of(color):
    import hashlib
    return f"/art/{hashlib.sha1(_png(color)).hexdigest()[:12]}.jpg"


def _tracks(sent, title):
    return [m["track"] for m in sent if m["type"] == "track" and m["track"]["title"] == title]


async def _start_with_red(tmp_path):
    engine, sent = make(tmp_path, FakeFetcher(auto=NOT_FOUND))
    engine.reader = LaggingCoverReader()
    await engine.poll_media()
    await until(lambda: engine.track.art_url == _art_of(RED))
    return engine, sent


def test_a_quick_skip_does_not_give_the_new_song_the_old_cover(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "ART_INLINE_WAIT_S", 1.5)  # margin on a busy test machine

    async def go():
        engine, sent = await _start_with_red(tmp_path)
        engine.reader.skip("Second Song", "Album Two", BLUE, lag_reads=1)
        await engine.poll_media()
        await settle()
        second = _tracks(sent, "Second Song")
        assert len(second) == 1  # re-read within the track change: one message
        assert second[0]["art_url"] == _art_of(BLUE)
    run(go())


def test_a_long_lagging_cover_is_held_back_until_the_new_one_shows(tmp_path):
    async def go():
        engine, sent = await _start_with_red(tmp_path)
        engine.reader.skip("Second Song", "Album Two", BLUE, lag_s=0.5)
        await engine.poll_media()
        assert _tracks(sent, "Second Song")[0]["art_url"] is None  # neutral, not red
        reads = engine.reader.reads
        end = time.monotonic() + 2
        while engine.track.art_url != _art_of(BLUE):
            assert time.monotonic() < end, "new cover never published"
            await engine.poll_media()  # every poll re-reads while holding
            await asyncio.sleep(0.05)
        assert engine.reader.reads - reads < 40
        await settle()
        arts = [t["art_url"] for t in _tracks(sent, "Second Song")]
        assert _art_of(RED) not in arts and arts[-1] == _art_of(BLUE)
    run(go())


def test_the_next_song_of_the_same_album_keeps_the_shared_cover_at_once(tmp_path):
    async def go():
        engine, sent = await _start_with_red(tmp_path)
        reads = engine.reader.reads
        engine.reader.skip("Second Song", "Album One", RED)
        await engine.poll_media()
        await settle()
        second = _tracks(sent, "Second Song")
        assert len(second) == 1 and second[0]["art_url"] == _art_of(RED)
        assert engine.reader.reads - reads == 1  # no re-reads
    run(go())


def test_another_album_with_the_very_same_cover_gets_it_after_the_hold(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "ART_STALE_HOLD_MS", 600)

    async def go():
        engine, sent = await _start_with_red(tmp_path)
        engine.reader.skip("Second Song", "Album Two", RED)  # really the same picture
        t0 = time.monotonic()
        await engine.poll_media()
        assert _tracks(sent, "Second Song")[0]["art_url"] is None
        end = time.monotonic() + 3
        while engine.track.art_url != _art_of(RED):
            assert time.monotonic() < end, "identical cover never accepted"
            await engine.poll_media()
            await asyncio.sleep(0.05)
        assert time.monotonic() - t0 >= 0.55  # not before the hold ran out
        await settle()
        assert _tracks(sent, "Second Song")[-1]["art_url"] == _art_of(RED)
    run(go())


def test_an_unknown_album_counts_as_another_album(tmp_path):
    async def go():
        engine, sent = await _start_with_red(tmp_path)
        engine.reader.skip("Second Song", "", BLUE, lag_reads=1)
        await engine.poll_media()
        await settle()
        assert [t["art_url"] for t in _tracks(sent, "Second Song")] == [_art_of(BLUE)]
    run(go())


@pytest.mark.parametrize("second_online", [False, True])
def test_another_skip_during_the_hold_never_publishes_a_stale_cover(tmp_path, monkeypatch, second_online):
    """second_online: the second song gets an online cover (the player has
    none for it) before the skip; the first song's player cover must still be
    held back for the third (Windows: its thumbnail lingers in the controls)."""
    async def go():
        engine, sent = await _start_with_red(tmp_path)
        if second_online:
            # every song here reports the same length: let it settle at once
            monkeypatch.setattr(engine_mod, "DURATION_HOLD_MS", 50)
            engine._fetch_cover = FakeCovers({"Second Song": _png(GREY)})
            engine.reader.art_fallback_wait_ms = 0
            engine.reader.skip("Second Song", "Album Two", None, lag_s=0.1)  # red, then no cover
            await engine.poll_media()
            end = time.monotonic() + 2
            while engine.track.art_url != _art_of(GREY):
                assert time.monotonic() < end, "online cover never published"
                engine._next_art_check_ms = 0
                await engine.poll_media()
                await asyncio.sleep(0.03)
            assert time.monotonic() < engine._stale_art_until  # still within the second song's hold
        else:
            engine.reader.skip("Second Song", "Album Two", BLUE, lag_s=10)  # red all along
            await engine.poll_media()
            await engine.poll_media()
            assert engine.track.title == "Second Song" and engine.track.art_url is None
        # skipped again before the second song's cover showed: red still lingers
        engine.reader.old_cover = RED
        engine.reader.skip("Third Song", "Album Three", GREEN, lag_s=0.4)
        engine.reader.old_cover = RED
        await engine.poll_media()
        end = time.monotonic() + 2
        while engine.track.art_url != _art_of(GREEN):
            assert time.monotonic() < end, "third cover never published"
            await engine.poll_media()
            await asyncio.sleep(0.05)
        await settle()
        assert _art_of(RED) not in [t["art_url"] for t in _tracks(sent, "Second Song")]
        if not second_online:
            assert all(t["art_url"] is None for t in _tracks(sent, "Second Song"))
        assert _art_of(RED) not in [t["art_url"] for t in _tracks(sent, "Third Song")]
    run(go())


def test_covers_held_by_a_song_whose_hold_ran_out_are_not_carried_on(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "ART_STALE_HOLD_MS", 200)

    async def go():
        engine, sent = await _start_with_red(tmp_path)
        engine.reader.skip("Second Song", "Album Two", None)  # a song with no cover at all
        await engine.poll_media()
        await asyncio.sleep(0.3)  # its hold ran out
        engine.reader.skip("Third Song", "Album Three", RED)  # really uses the same picture
        await engine.poll_media()
        await settle()
        assert [t["art_url"] for t in _tracks(sent, "Third Song")] == [_art_of(RED)]
    run(go())


# -- album art: the online cover when the player has none ------------------------
# Apple Music on a Mac reports no artwork for many streamed songs whose cover
# isn't in its local cache, often for the whole song; the engine then looks the
# cover up online (afterglow/coverlookup.py, faked here).
class NoArtReader(FakeReader):
    """A player with no cover (`art` None) until the test gives it one."""

    def __init__(self, title="Paper Lanterns", wait_ms=0):
        super().__init__()
        self.art = None
        self.snap = snap(title)
        if wait_ms is not None:
            self.art_fallback_wait_ms = wait_ms  # 0: like the Mac reader

    def skip(self, title):
        self.snap = snap(title, duration_ms=180_000 + len(title))

    async def read_thumbnail(self, thumbnail):
        return self.art


class FakeCovers:
    """CoverFetcher stand-in: answers `covers[title]` (None = no match). With
    `hold`, each call waits until the test releases it."""

    def __init__(self, covers=None, hold=False):
        self.covers = covers or {}
        self.hold = hold
        self.calls = []

    async def __call__(self, key, title, artist, album, duration_ms):
        call = SimpleNamespace(key=key, title=title, release=asyncio.Event())
        self.calls.append(call)
        if self.hold:
            await call.release.wait()
        return self.covers.get(title)


def make_covers(tmp_path, covers, reader=None):
    sent = []

    async def broadcast(msg, topic=None):
        sent.append(msg)

    engine = Engine(Config(tmp_path / "config.json"), broadcast, cache_dir=tmp_path / "cache",
                    lyrics_fetcher=FakeFetcher(auto=NOT_FOUND), cover_fetcher=covers)
    engine.reader = reader or NoArtReader()
    return engine, sent


def test_a_song_the_player_has_no_cover_for_gets_the_online_one(tmp_path, caplog):
    caplog.set_level("INFO", logger="afterglow.engine")

    async def go():
        covers = FakeCovers({"Paper Lanterns": _png(BLUE)})
        engine, sent = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        await settle()
        assert covers.calls[0].key == f"{engine.track.id}|{engine.track.duration_ms}"
        assert [t["art_url"] for t in _tracks(sent, "Paper Lanterns")][-1] == _art_of(BLUE)  # announced
        for _ in range(3):  # later checks: no new lookups, nothing logged again
            engine._next_art_check_ms = 0
            await engine.poll_media()
            await settle()
        assert len(covers.calls) == 1
    run(go())
    logged = [r.getMessage() for r in caplog.records]
    assert sum("no artwork from the player" in m for m in logged) == 1
    assert any("using the online cover" in m for m in logged)


def test_the_players_own_cover_replaces_the_online_one(tmp_path):
    async def go():
        engine, sent = make_covers(tmp_path, FakeCovers({"Paper Lanterns": _png(BLUE)}))
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        engine.reader.art = _png(RED)  # Music has the real cover now
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(RED))
        await settle()
        assert [t["art_url"] for t in _tracks(sent, "Paper Lanterns")][-1] == _art_of(RED)
    run(go())


def test_an_online_cover_never_replaces_the_players(tmp_path):
    async def go():
        covers = FakeCovers({"Paper Lanterns": _png(BLUE)}, hold=True)
        engine, sent = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)  # looking it up (slowly)
        engine.reader.art = _png(RED)
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(RED))
        covers.calls[0].release.set()  # the lookup would end after the real cover came
        await asyncio.sleep(0.1)
        assert engine.track.art_url == _art_of(RED)
        assert _art_of(BLUE) not in [t["art_url"] for t in _tracks(sent, "Paper Lanterns")]
    run(go())


def test_a_slow_lookup_never_gives_one_songs_cover_to_the_next(tmp_path):
    async def go():
        covers = FakeCovers({"First Song": _png(BLUE), "Second Song": _png(GREEN)}, hold=True)
        engine, sent = make_covers(tmp_path, covers, NoArtReader("First Song"))
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        engine.reader.skip("Second Song")  # a quick skip while the first lookup runs
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 2)
        covers.calls[0].release.set()  # the first song's answer would arrive late
        await asyncio.sleep(0.1)
        assert engine.track.title == "Second Song" and engine.track.art_url is None
        covers.calls[1].release.set()
        await until(lambda: engine.track.art_url == _art_of(GREEN))
        await settle()
        assert {t["art_url"] for t in _tracks(sent, "Second Song")} <= {None, _art_of(GREEN)}
        assert all(t["art_url"] is None for t in _tracks(sent, "First Song"))
    run(go())


def test_a_failed_lookup_is_tried_again_and_recovers(tmp_path):
    async def go():
        covers = FakeCovers({})  # offline / no match at first
        engine, _ = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        await settle()
        assert engine.track.art_url is None
        covers.covers["Paper Lanterns"] = _png(BLUE)  # back online
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await settle()
        assert len(covers.calls) == 1  # not at once: only after ART_ONLINE_RETRY_MS
        later(engine)  # ART_ONLINE_RETRY_MS later
        engine._next_art_check_ms = 0
        await engine.poll_media()  # the next art check asks again
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        assert len(covers.calls) == 2
    run(go())


def later(engine):
    """As if ART_ONLINE_RETRY_MS had passed for every remembered miss."""
    engine._cover_retry = {k: t - engine_mod.ART_ONLINE_RETRY_MS / 1000 - 1
                           for k, t in engine._cover_retry.items()}


def test_no_cover_online_is_logged_once_per_lookup(tmp_path, caplog):
    """A long song with no cover anywhere: one lookup and one log line, not
    one on every art check (the lookup's remembered miss used to be logged
    again each time)."""
    caplog.set_level("INFO", logger="afterglow.engine")

    async def go():
        covers = FakeCovers({})
        engine, _ = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        await settle()
        for _ in range(5):
            engine._next_art_check_ms = 0
            await engine.poll_media()
            await settle()
        assert len(covers.calls) == 1
        later(engine)  # asked (and logged) again
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 2)
        await settle()
    run(go())
    logged = [r.getMessage() for r in caplog.records]
    assert sum("no cover online either" in m for m in logged) == 2


def test_a_revisited_song_neither_relogs_nor_extends_its_retry(tmp_path, caplog):
    caplog.set_level("INFO", logger="afterglow.engine")

    async def go():
        covers = FakeCovers({})
        reader = NoArtReader("First Song")
        reader.skip("First Song")
        engine, _ = make_covers(tmp_path, covers, reader)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        await settle()
        first_key = covers.calls[0].key
        deadline = engine._cover_retry[first_key]
        engine.reader.skip("Second Song")
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 2)
        await settle()
        engine.reader.skip("First Song")  # back before the retry time: not asked, not logged
        await engine.poll_media()
        for _ in range(3):
            engine._next_art_check_ms = 0
            await engine.poll_media()
            await settle()
        assert len(covers.calls) == 2
        assert engine._cover_retry[first_key] == deadline  # not pushed back
        later(engine)
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 3)
        assert covers.calls[2].key == first_key
        await settle()
    run(go())
    logged = [r.getMessage() for r in caplog.records if "no cover online either" in r.getMessage()]
    assert len(logged) == 3  # First, Second, First again after the retry time


def test_a_clock_jump_does_not_move_the_retry_time(tmp_path):
    async def go():
        covers = FakeCovers({})
        engine, _ = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        await settle()
        before = dict(engine._cover_retry)
        engine._shift_deadlines(-3_600_000)
        engine._shift_deadlines(+7_200_000)
        assert engine._cover_retry == before  # time.monotonic(): no wall clock in it
    run(go())


def test_switching_motion_artwork_off_stops_a_running_lookup(tmp_path):
    """The lookup may be asking the catalog with motion artwork's token: its
    answer must not land once the setting is off."""
    async def go():
        covers = FakeCovers({"Paper Lanterns": _png(BLUE)}, hold=True)
        engine, sent = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: len(covers.calls) == 1)
        await engine.set_settings({"motion_artwork": False})
        await settle()
        assert engine._cover_task is None
        covers.calls[0].release.set()  # its answer would come now
        await asyncio.sleep(0.1)
        assert engine.track.art_url is None
        covers.hold = False
        engine._next_art_check_ms = 0
        await engine.poll_media()  # looked up afresh (without the catalog)
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        assert len(covers.calls) == 2
    run(go())


def test_the_catalog_answer_is_dropped_if_motion_artwork_went_off_meanwhile(tmp_path):
    async def go():
        engine, _ = make_covers(tmp_path, FakeCovers())

        class SlowCatalog:
            async def catalog_songs(self, *args):
                set_motion_setting(engine, False)
                return [{"name": "Paper Lanterns"}]

        engine._motion_finder = SlowCatalog()
        set_motion_setting(engine, True)
        assert await engine._catalog_songs("Paper Lanterns", "Made Up Band", "", 1000) is None
    run(go())


def test_the_online_retry_waits_out_the_lookups_memory():
    from afterglow import coverlookup
    assert engine_mod.ART_ONLINE_RETRY_MS >= 1000 * max(coverlookup.MISS_TTL_S, coverlookup.ERROR_TTL_S)


def test_the_catalog_is_asked_only_with_motion_artwork_on(tmp_path):
    calls = []

    class CatalogOnly:
        async def catalog_songs(self, *args):
            calls.append(args)
            return []

    async def go():
        engine, _ = make_covers(tmp_path, FakeCovers())
        engine._motion_finder = CatalogOnly()
        set_motion_setting(engine, False)
        assert await engine._catalog_songs("Paper Lanterns", "The Made-Up Band", "", 1000) is None
        assert calls == []
        set_motion_setting(engine, True)
        assert await engine._catalog_songs("Paper Lanterns", "The Made-Up Band", "", 1000) == []
        assert calls == [("Paper Lanterns", "The Made-Up Band", "", 1000)]
    run(go())


def test_the_lookup_waits_for_a_late_thumbnail_by_default(tmp_path, monkeypatch):
    monkeypatch.setattr(engine_mod, "ART_FALLBACK_WAIT_MS", 60_000)

    async def go():
        covers = FakeCovers({"Paper Lanterns": _png(BLUE)})
        engine, _ = make_covers(tmp_path, covers, NoArtReader(wait_ms=None))  # no attribute: Windows
        await engine.poll_media()
        await settle()
        assert covers.calls == []  # not yet: the thumbnail may still come
        engine._track_started_ms -= 60_000
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
    run(go())


def test_a_reused_cover_file_is_marked_recently_used(tmp_path):
    import os

    async def go():
        engine, _ = make_covers(tmp_path, FakeCovers())
        engine.reader.art = _png(RED)
        name = _art_of(RED)[len("/art/"):]
        engine._store_art(_png(RED), name[:-len(".jpg")])
        path = engine.art_dir / name
        os.utime(path, (1_000_000, 1_000_000))  # an old file: first in line for pruning
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(RED))
        assert path.stat().st_mtime > 1_000_000 + 86_400
    run(go())


def test_no_lookup_while_the_duration_is_still_the_previous_songs(tmp_path):
    async def go():
        covers = FakeCovers({"First Song": _png(BLUE), "Second Song": _png(GREEN)})
        engine, _ = make_covers(tmp_path, covers, NoArtReader("First Song"))
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        engine.reader.snap = snap("Second Song")  # still reports the first song's length: held
        await engine.poll_media()
        for _ in range(3):
            engine._next_art_check_ms = 0
            await engine.poll_media()
            await settle()
        assert [c.title for c in covers.calls] == ["First Song"]  # not asked with the wrong length
        engine.reader.snap = snap("Second Song", duration_ms=190_000)  # the real length
        await engine.poll_media()
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(GREEN))
        assert covers.calls[-1].title == "Second Song"
        assert covers.calls[-1].key == f"{engine.track.id}|190000"
    run(go())


def test_a_new_duration_looks_the_cover_up_again(tmp_path):
    async def go():
        covers = FakeCovers({"Paper Lanterns": _png(BLUE)})
        engine, sent = make_covers(tmp_path, covers)
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        covers.covers["Paper Lanterns"] = _png(GREEN)  # the right recording, now that the length is known
        engine.reader.snap = snap(duration_ms=231_000)
        await engine.poll_media()  # duration update
        assert engine.track.art_url == _art_of(BLUE)  # kept on show meanwhile
        engine._next_art_check_ms = 0
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(GREEN))
        assert covers.calls[-1].key.endswith("|231000")
    run(go())


def test_concurrent_stores_of_covers_are_safe(tmp_path, monkeypatch):
    """The player's and the online cover jobs can store at once (and a
    cancelled job's worker thread runs on): no shared temporary file, no
    error, nothing half-written, pruning one at a time."""
    import threading

    monkeypatch.setattr(engine_mod, "ART_CACHE_KEEP", 3)
    engine, _ = make_covers(tmp_path, FakeCovers())
    images = [_png((i * 20, 40, 40)) for i in range(6)]
    errors = []

    def store(data):
        import hashlib
        try:
            engine._store_art(data, hashlib.sha1(data).hexdigest()[:12])
        except Exception as e:  # pragma: no cover - the failure being tested for
            errors.append(e)

    threads = [threading.Thread(target=store, args=(images[i % 6],)) for i in range(24)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert errors == []
    assert not list(engine.art_dir.glob("*.tmp"))
    files = list(engine.art_dir.glob("*.jpg"))
    assert 1 <= len(files) <= 6
    from PIL import Image
    for f in files:
        with Image.open(f) as img:
            img.load()  # every file whole


def test_switching_motion_off_while_the_online_cover_is_being_sent_sends_it_again(tmp_path):
    """The cover was found and set; only its send was left when the lookup was
    cancelled: the track goes out again, so no view stays without it."""
    async def go():
        gate = asyncio.Event()
        engine, sent = make_covers(tmp_path, FakeCovers({"Paper Lanterns": _png(BLUE)}))
        plain = engine._broadcast

        async def slow_broadcast(msg, topic=None):
            if msg.get("type") == "track" and msg["track"].get("art_url") == _art_of(BLUE) and not gate.is_set():
                gate.set()
                await asyncio.sleep(10)  # the cover job's send, cancelled below
            await plain(msg, topic)

        engine._broadcast = slow_broadcast
        await engine.poll_media()
        await asyncio.wait_for(gate.wait(), 5)
        await engine.set_settings({"motion_artwork": False})
        await settle()
        assert [t["art_url"] for t in _tracks(sent, "Paper Lanterns")][-1] == _art_of(BLUE)
    run(go())


def test_cover_art_sets_palette_sides_on_track(tmp_path):
    async def go():
        engine, sent = make_covers(tmp_path, FakeCovers())
        engine.reader.art = _png(BLUE)
        await engine.poll_media()
        await until(lambda: engine.track.art_url == _art_of(BLUE))
        last = _tracks(sent, "Paper Lanterns")[-1]
        sides = last.get("palette_sides")
        assert sides is not None
        assert set(sides) == {"top", "right", "bottom", "left"}
        assert all(len(v) == 6 for v in sides.values())
    run(go())
