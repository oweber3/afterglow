"""The tempo lookup (afterglow/tempolookup.py): made-up songs, a fake Deezer."""

import asyncio
import json
from types import SimpleNamespace

import httpx

from afterglow.tempolookup import ERROR_TTL_S, MISS_TTL_S, TempoFinder, TempoHints

LOOKUP = TempoFinder._lookup  # conftest turns real lookups off; these tests use a fake Deezer


def deezer(tracks, *, fail=None):
    """A fake api.deezer.com: `tracks` are (id, title, artist, album, seconds, bpm)."""
    asked = []

    def handle(request: httpx.Request) -> httpx.Response:
        asked.append(request.url)
        assert request.url.scheme == "https" and request.url.host == "api.deezer.com"
        if fail:
            return httpx.Response(200, json={"error": {"code": 4, "message": fail}})
        if request.url.path == "/search":
            data = [{"id": i, "title": t, "duration": s, "artist": {"name": a}, "album": {"title": al}}
                    for i, t, a, al, s, _ in tracks]
            return httpx.Response(200, json={"data": data})
        tid = int(request.url.path.rsplit("/", 1)[1])
        for i, t, a, al, s, bpm in tracks:
            if i == tid:
                return httpx.Response(200, content=json.dumps({"id": i, "title": t, "bpm": bpm}))
        return httpx.Response(404)

    return httpx.MockTransport(handle), asked


class Clock:
    t = 0.0

    def __call__(self):
        return self.t


def finder(monkeypatch, transport, clock=None):
    monkeypatch.setattr(TempoFinder, "_lookup", LOOKUP)
    return TempoFinder(transport=transport, clock=clock or Clock())


def test_the_matching_recording_with_a_listed_tempo_is_used(monkeypatch):
    transport, asked = deezer([
        (1, "Paper Lanterns (Live)", "The Made-Up Band", "Live at Nowhere", 245, 98.0),  # another take
        (2, "Paper Lanterns", "Someone Else", "Covers", 214, 90.0),  # another artist
        (3, "Paper Lanterns", "The Made-Up Band", "Glow", 213, 0),  # the song, tempo not listed
        (4, "Paper Lanterns", "The Made-Up Band", "Glow (Deluxe)", 214, 121.4),
    ])

    async def run():
        f = finder(monkeypatch, transport)
        try:
            return await f.find("Paper Lanterns", "The Made-Up Band", "Glow", 213_500)
        finally:
            await f.aclose()

    assert asyncio.run(run()) == 121.4
    # Only the title and artist go out, then the matching tracks' ids.
    assert [u.path for u in asked] == ["/search", "/track/3", "/track/4"]
    assert "Paper Lanterns" in asked[0].params["q"] and "Made-Up Band" in asked[0].params["q"]


def test_no_match_is_remembered_for_a_while_and_errors_briefly(monkeypatch):
    clock = Clock()
    transport, asked = deezer([(1, "Paper Lanterns", "The Made-Up Band", "Glow", 300, 120.0)])

    async def run():
        f = finder(monkeypatch, transport, clock)
        try:
            assert await f.find("Paper Lanterns", "The Made-Up Band", "Glow", 213_000) is None  # other length
            n = len(asked)
            assert await f.find("Paper Lanterns", "The Made-Up Band", "Glow", 213_000) is None
            assert len(asked) == n  # not asked again yet
            clock.t += MISS_TTL_S + 1
            assert await f.find("Paper Lanterns", "The Made-Up Band", "Glow", 213_000) is None
            assert len(asked) > n
        finally:
            await f.aclose()

        quota, _ = deezer([], fail="Quota limit exceeded")
        f = finder(monkeypatch, quota, clock)
        try:
            assert await f.find("Paper Lanterns", "The Made-Up Band", "Glow", 300_000) is None
            assert f._missed[next(iter(f._missed))] == clock.t + ERROR_TTL_S
        finally:
            await f.aclose()

    asyncio.run(run())


def test_a_tempo_found_is_kept_and_nonsense_tempos_are_ignored(monkeypatch):
    transport, asked = deezer([(1, "Paper Lanterns", "The Made-Up Band", "Glow", 213, 999.0),
                               (2, "Paper Lanterns", "The Made-Up Band", "Glow", 213, 84.0)])

    async def run():
        f = finder(monkeypatch, transport)
        try:
            assert await f.find("Paper Lanterns", "The Made-Up Band", "", 213_000) == 84.0
            n = len(asked)
            assert await f.find("Paper Lanterns", "The Made-Up Band", "", 213_000) == 84.0
            assert len(asked) == n
        finally:
            await f.aclose()

    asyncio.run(run())


def test_hints_follow_the_current_song(monkeypatch):
    transport, _ = deezer([(1, "Paper Lanterns", "The Made-Up Band", "Glow", 213, 121.4),
                           (2, "Slow Tide", "The Made-Up Band", "Glow", 180, 0)])
    song = SimpleNamespace(title="Paper Lanterns", artist="The Made-Up Band", album="Glow",
                           duration_ms=213_000)
    current = {"track": song}

    async def run():
        hints = TempoHints(lambda: current["track"], finder(monkeypatch, transport))
        try:
            assert hints() is None  # asked in the background
            for _ in range(20):
                await asyncio.sleep(0)
                if hints() is not None:
                    break
            assert hints() == 121.4
            current["track"] = SimpleNamespace(title="Slow Tide", artist="The Made-Up Band", album="Glow",
                                               duration_ms=180_000)
            assert hints() is None  # a new song: the old tempo is gone at once
            for _ in range(20):
                await asyncio.sleep(0)
            assert hints() is None  # listed without a tempo
            current["track"] = None
            assert hints() is None
        finally:
            await hints.aclose()

    asyncio.run(run())
