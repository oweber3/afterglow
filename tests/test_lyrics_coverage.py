"""Tests for tools/lyrics_coverage.py: track lists, genre mapping, tallying and
the report, with fake providers and fake HTTP. All songs and lyrics are made up."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime

import httpx
import pytest

from afterglow import lyrics
from afterglow.lyrics import LookupFailed, LyricsResult
from tools import lyrics_coverage as cov
from tools.lyrics_coverage import (
    ERROR, LINE, NOT_FOUND, PLAIN, RAP, UNKNOWN, WORD, ListenTracker, Measurement, ThrottledTransport, Track,
)

SECRET = "this made-up lyric text must never reach a report"


def result(kind, source="amll"):
    line = {"start_ms": 0, "end_ms": 1000, "text": SECRET}
    if kind == WORD:
        return LyricsResult("synced", [line], None, True, source, 0.9)
    if kind == LINE:
        return LyricsResult("synced", [line], None, False, source, 0.9)
    if kind == PLAIN:
        return LyricsResult("plain", [], SECRET, False, source, 0.9)
    return None


class FakeProvider:
    def __init__(self, name, answers):
        self.name, self.answers, self.calls = name, answers, []

    async def fetch(self, query, client):
        self.calls.append(query.title)
        answer = self.answers.get(query.title)
        if isinstance(answer, Exception):
            raise answer
        return answer


def m(title, genre, providers, chain, source=None, artist="Made Up Band", **kw):
    return Measurement(key=lyrics.cache_key(title, artist), artist=artist, title=title, genre=genre,
                       providers=providers, chain_outcome=chain, chain_source=source, **kw)


# ------------------------------------------------------------------ tracks

def test_merge_tracks_dedupes_normalised_and_fills_gaps():
    a = Track("Made Up Band", "Paper Lanterns (feat. Guest)", sources=["cache"])
    b = Track("made up band", "paper lanterns", "Imaginary", 215000, ["listen"])
    c = Track("Other", "Song", sources=["file"])
    merged = cov.merge_tracks([a], [b, c, Track("x", "  ")])
    assert [t.title for t in merged] == ["Paper Lanterns (feat. Guest)", "Song"]
    assert merged[0].album == "Imaginary" and merged[0].duration_ms == 215000
    assert merged[0].sources == ["cache", "listen"]
    assert a.sources == ["cache"]  # inputs are not modified


def test_tracks_from_cache(tmp_path):
    (tmp_path / "a.json").write_text(json.dumps({"v": 2, "key": "made up band\npaper lanterns",
                                                 "status": "synced"}), encoding="utf-8")
    (tmp_path / "b.json").write_text(json.dumps({"v": 1, "key": "solo artist\nsong b", "status": "not_found"}),
                                     encoding="utf-8")
    (tmp_path / "bad.json").write_text("{nope", encoding="utf-8")
    (tmp_path / "nokey.json").write_text("{}", encoding="utf-8")
    (tmp_path / "x.tmp").write_text("{}", encoding="utf-8")
    tracks = cov.tracks_from_cache(tmp_path)
    assert [(t.artist, t.title, t.sources) for t in tracks] == [
        ("made up band", "paper lanterns", ["cache"]), ("solo artist", "song b", ["cache"])]
    assert cov.tracks_from_cache(tmp_path / "missing") == []


def test_parse_track_lines():
    text = "# my list\n\nMade Up Band - Paper Lanterns\n  Some-One - A - B  \nJust A Title\n - \n"
    tracks = cov.parse_track_lines(text)
    assert [(t.artist, t.title) for t in tracks] == [
        ("Made Up Band", "Paper Lanterns"), ("Some-One", "A - B"), ("", "Just A Title")]
    assert all(t.sources == ["file"] for t in tracks)


def test_listen_tracker_needs_twenty_seconds_of_playing():
    lt = ListenTracker()
    # skipping through songs records nothing
    for i, title in enumerate(["A", "B", "C"]):
        assert lt.update(i * 5.0, title, "Band", "", 1000, True) is None
    assert lt.tracks == []
    # a track that plays on gets recorded once, with what the player reported
    got = None
    for t in range(15, 60, 2):
        got = lt.update(float(t), "D", "Band", "Album", 200000, True) or got
    assert got and got.title == "D" and got.album == "Album" and got.duration_ms == 200000
    assert got.sources == ["listen"] and len(lt.tracks) == 1
    # paused time does not count; playing again later does
    lt2 = ListenTracker()
    for t in range(0, 100, 2):
        assert lt2.update(float(t), "E", "Band", "", None, False) is None
    assert lt2.tracks == []
    for t in range(100, 130, 2):
        lt2.update(float(t), "E", "Band", "", None, True)
    assert [x.title for x in lt2.tracks] == ["E"]
    # coming back to a song later is not a second entry
    for t in range(130, 200, 2):
        lt2.update(float(t), "F" if t < 160 else "E", "Band", "", None, True)
    assert sorted(x.title for x in lt2.tracks) == ["E", "F"]
    # nothing playing
    assert lt2.update(300.0, None, "", "", None, False) is None


# ------------------------------------------------------------------- genre

@pytest.mark.parametrize("name,expected", [
    ("Hip-Hop/Rap", RAP), ("Rap", RAP), ("Hip-Hop", RAP), ("hip hop", RAP), ("Hip-Hop/Rap ", RAP),
    ("Christian Rap", RAP), ("Trap", "Trap"), ("Pop", "Pop"), ("Alternative", "Alternative"),
    ("", UNKNOWN), (None, UNKNOWN), ("   ", UNKNOWN),
])
def test_genre_group(name, expected):
    assert cov.genre_group(name) == expected


def itunes_item(title, artist, genre, album="Imaginary"):
    return {"trackName": title, "artistName": artist, "collectionName": album, "primaryGenreName": genre}


def test_pick_genre_takes_the_best_matching_result():
    track = Track("Made Up Band", "Paper Lanterns")
    results = [itunes_item("Other Tune", "Somebody Else", "Pop"),
               itunes_item("Paper Lanterns (Live)", "Made Up Band", "Rock"),
               itunes_item("Paper Lanterns", "Made Up Band", "Hip-Hop/Rap"), "junk", {"trackName": "x"}]
    assert cov.pick_genre(results, track) == "Hip-Hop/Rap"
    assert cov.pick_genre([itunes_item("Nothing Alike", "Nobody", "Pop")], track) is None
    assert cov.pick_genre(None, track) is None and cov.pick_genre([], track) is None


def test_pick_genre_falls_back_to_the_artists_usual_genre():
    track = Track("tyler the creator", "she")  # as the lyrics cache spells it
    results = [itunes_item("Igor's Theme", "Tyler, The Creator", "Hip-Hop/Rap"),
               itunes_item("Like Him", "Tyler, The Creator", "Hip-Hop/Rap"),
               itunes_item("Grinch Song", "Tyler, The Creator", "Holiday"),
               itunes_item("Duet", "Somebody Else", "Pop"), itunes_item("Duet 2", "Somebody Else", "Pop"),
               itunes_item("Duet 3", "Somebody Else", "Pop")]
    assert cov.pick_genre(results, track) == "Hip-Hop/Rap"
    assert cov.pick_genre(results[3:], track) is None
    # an exact track match beats the artist's other work
    results.append(itunes_item("She", "Tyler, The Creator", "Alternative"))
    assert cov.pick_genre(results, track) == "Alternative"
    assert cov.pick_genre(results[:3], Track("", "she")) is None


def run(coro):
    return asyncio.run(coro)


def itunes_client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_lookup_genre_asks_itunes_politely_and_maps_the_genre():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json={"resultCount": 1, "results": [
            itunes_item("Paper Lanterns", "Made Up Band", "Hip-Hop/Rap")]})

    async def go():
        async with itunes_client(handler) as client:
            return await cov.lookup_genre(Track("Made Up Band", "Paper Lanterns"), client)
    assert run(go()) == RAP
    req = seen[0]
    assert req.url.host == "itunes.apple.com" and req.headers["user-agent"] == "Afterglow"
    assert "Paper+Lanterns" in str(req.url) or "Paper%20Lanterns" in str(req.url)


def test_lookup_genre_no_match_is_unknown_and_trouble_raises():
    async def go(handler):
        async with itunes_client(handler) as client:
            return await cov.lookup_genre(Track("Made Up Band", "Paper Lanterns"), client)
    assert run(go(lambda r: httpx.Response(200, json={"results": []}))) == UNKNOWN
    for bad in (lambda r: httpx.Response(500), lambda r: httpx.Response(200, text="<html>"),
                lambda r: httpx.Response(200, json=[1])):
        with pytest.raises(LookupFailed):
            run(go(bad))

    def boom(request):
        raise httpx.ConnectError("down")
    with pytest.raises(LookupFailed):
        run(go(boom))


# ---------------------------------------------------------------- throttle

def test_throttled_transport_spaces_requests_per_host():
    clock = {"t": 100.0}
    slept = []

    async def fake_sleep(seconds):
        slept.append(round(seconds, 3))
        clock["t"] += seconds

    inner = httpx.MockTransport(lambda r: httpx.Response(200))
    transport = ThrottledTransport(inner, 0.5, clock=lambda: clock["t"], sleep=fake_sleep)

    async def go():
        async with httpx.AsyncClient(transport=transport) as client:
            for url in ("https://a.example/1", "https://a.example/2", "https://a.example/3",
                        "https://b.example/1"):
                await client.get(url)
            clock["t"] += 10
            await client.get("https://a.example/4")
    run(go())
    assert slept == [0.5, 0.5]          # a.2 and a.3 wait; b.1 (other host) and a.4 (much later) do not
    assert transport.requests == 5
    # a client closing does not close the shared transport: the next client can still use it
    async def again():
        async with httpx.AsyncClient(transport=transport) as client:
            return (await client.get("https://a.example/5")).status_code
    assert run(again()) == 200


# ----------------------------------------------------------------- outcome

def test_outcome_of():
    assert cov.outcome_of(result(WORD)) == WORD and cov.outcome_of(result(LINE)) == LINE
    assert cov.outcome_of(result(PLAIN)) == PLAIN
    assert cov.outcome_of(LyricsResult("instrumental")) == PLAIN
    assert cov.outcome_of(None) == NOT_FOUND and cov.outcome_of(LyricsResult("not_found")) == NOT_FOUND
    assert cov.outcome_of(None, failed=True) == ERROR


def test_measure_track_runs_each_provider_alone_and_the_real_chain():
    amll = FakeProvider("amll", {"Song A": result(WORD, "amll"), "Song B": LookupFailed("down"),
                                 "Song C": result(LINE, "amll")})
    lrclib = FakeProvider("lrclib", {"Song A": result(WORD, "lrclib"), "Song B": result(LINE, "lrclib"),
                                     "Song C": result(WORD, "lrclib"), "Song D": result(PLAIN, "lrclib")})

    async def go(title):
        async with itunes_client(lambda r: httpx.Response(404)) as client:
            return await cov.measure_track(Track("Band", title, duration_ms=1000), [amll, lrclib], client, RAP)
    a, b, c, d, e = (run(go(t)) for t in ("Song A", "Song B", "Song C", "Song D", "Song E"))
    # both could word-sync A; the chain takes AMLL's
    assert a.providers == {"amll": WORD, "lrclib": WORD} and a.chain_outcome == WORD and a.chain_source == "amll"
    # AMLL down: LRCLIB's line-only result is used, and the failure is recorded
    assert b.providers == {"amll": ERROR, "lrclib": LINE} and b.chain_outcome == LINE and b.had_error
    # AMLL line-only, LRCLIB word-synced: the later provider wins
    assert c.chain_outcome == WORD and c.chain_source == "lrclib"
    assert d.providers["amll"] == NOT_FOUND and d.chain_outcome == PLAIN
    assert e.chain_outcome == NOT_FOUND and e.chain_source is None and e.genre == RAP and e.has_duration
    # each provider ran exactly once per track (the chain replays the recorded answers)
    assert amll.calls.count("Song A") == 1 and lrclib.calls.count("Song A") == 1


def test_measure_track_never_touches_the_app_lyric_cache(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    prov = FakeProvider("amll", {"Song A": result(WORD)})

    async def go():
        async with itunes_client(lambda r: httpx.Response(404)) as client:
            return await cov.measure_track(Track("Band", "Song A"), [prov], client, UNKNOWN)
    assert run(go()).chain_outcome == WORD
    assert not (tmp_path / "Afterglow").exists()


# ------------------------------------------------------------------ report

def sample():
    return [
        m("Rap One", RAP, {"amll": WORD, "lrclib": WORD}, WORD, "amll", has_duration=True),
        m("Rap Two", RAP, {"amll": NOT_FOUND, "lrclib": WORD}, WORD, "lrclib"),
        m("Rap Three", RAP, {"amll": NOT_FOUND, "lrclib": LINE}, LINE, "lrclib"),
        m("Rap Four", RAP, {"amll": NOT_FOUND, "lrclib": NOT_FOUND}, NOT_FOUND),
        m("Pop One", "Pop", {"amll": WORD, "lrclib": LINE}, WORD, "amll"),
        m("Pop Two", "Pop", {"amll": ERROR, "lrclib": NOT_FOUND}, NOT_FOUND, had_error=True),
        m("Rock One", "Rock", {"amll": NOT_FOUND, "lrclib": PLAIN}, PLAIN, "lrclib"),
        m("Mystery", UNKNOWN, {"amll": NOT_FOUND, "lrclib": NOT_FOUND}, NOT_FOUND),
    ]


def test_genre_order_rap_first_unknown_last():
    counts = {"Pop": 2, "Rock": 1, RAP: 1, UNKNOWN: 9, "Jazz": 1}
    assert cov.genre_order(set(counts), counts) == [RAP, "Pop", "Jazz", "Rock", UNKNOWN]
    assert cov.genre_order({"Pop"}, {"Pop": 1}) == ["Pop"]


def test_report_counts_and_percentages():
    tracks = [Track(x.artist, x.title, sources=["cache"]) for x in sample()]
    report = cov.build_report(tracks, sample(), generated=datetime(2026, 12, 3, 9, 0),
                              provider_names=["amll", "lrclib"])
    assert report.startswith("# Afterglow lyrics coverage")
    assert "8 tracks measured" in report and "Durations known for 1 of 8" in report
    rows = {line.split("|")[1].strip(): [c.strip() for c in line.split("|")[2:-1]]
            for line in report.splitlines() if line.startswith("| ") and not line.startswith("| genre")}
    section = report.split("## Full chain, by genre")[1].split("## Which source")[0]
    chain = {line.split("|")[1].strip(): [c.strip() for c in line.split("|")[2:-1]]
             for line in section.splitlines() if line.startswith("| ") and not line.startswith("| genre")}
    # tracks, word-synced, line-only, plain, not found
    assert chain["All tracks"] == ["8", "3 (38%)", "1 (12%)", "1 (12%)", "3 (38%)"]
    assert chain[RAP] == ["4", "2 (50%)", "1 (25%)", "0 (0%)", "1 (25%)"]
    assert chain["Pop"] == ["2", "1 (50%)", "0 (0%)", "0 (0%)", "1 (50%)"]
    # Rap is the first genre row, Unknown the last
    genre_rows = [line.split("|")[1].strip() for line in section.splitlines()
                  if line.startswith("| ") and not line.startswith("| genre")]
    assert genre_rows == ["All tracks", RAP, "Pop", "Rock", UNKNOWN]
    assert "1 of the not-found tracks had a provider fail" in report

    sources = report.split("## Which source supplied each track (full chain)")[1].split("## Each provider")[0]
    src = {line.split("|")[1].strip(): [c.strip() for c in line.split("|")[2:-1]]
           for line in sources.splitlines() if line.startswith("| ") and not line.startswith("| genre")}
    assert src["All tracks"] == ["8", "2 (25%)", "3 (38%)", "3 (38%)"]   # amll, lrclib, nothing found
    assert src[RAP] == ["4", "1 (25%)", "2 (50%)", "1 (25%)"]

    alone = report.split("### amll")[1].split("### lrclib")[0]
    amll_all = [l for l in alone.splitlines() if l.startswith("| All tracks")][0]
    assert [c.strip() for c in amll_all.split("|")[2:-1]] == ["8", "2 (25%)", "0 (0%)", "0 (0%)", "5 (62%)", "1 (12%)"]
    lrclib_rap = [l for l in report.split("### lrclib")[1].splitlines() if l.startswith("| Rap")][0]
    assert [c.strip() for c in lrclib_rap.split("|")[2:-1]][:2] == ["4", "2 (50%)"]


def test_report_lists_gaps_and_has_no_lyric_text():
    tracks = [Track(x.artist, x.title) for x in sample()]
    report = cov.build_report(tracks, sample(), provider_names=["amll", "lrclib"])
    line_only = report.split("## Line-only tracks (full chain) (1)")[1].split("##")[0]
    assert "- Made Up Band - Rap Three [Rap]" in line_only
    not_found = report.split("## Not found tracks (full chain) (3)")[1]
    assert not_found.index("Rap Four") < not_found.index("Pop Two") < not_found.index("Mystery")  # Rap first
    assert "## Plain-text or instrumental tracks (full chain) (1)" in report
    assert SECRET not in report
    # measurements hold no text beyond names and outcomes
    assert SECRET not in json.dumps([vars(x) for x in sample()])


def test_report_with_nothing_measured():
    report = cov.build_report([], [])
    assert "No tracks measured." in report


def test_report_notes_unmeasured_tracks():
    tracks = [Track("A", "x"), Track("A", "y")]
    report = cov.build_report(tracks, sample()[:1], skipped=1)
    assert "1 more in the list not measured yet" in report


# ------------------------------------------------------------ state and run

def test_state_roundtrip_and_resume(tmp_path):
    tracks = [Track("Made Up Band", "Paper Lanterns", "Imaginary", 215000, ["listen"]), Track("B", "Song B")]
    cov.save_tracks(tmp_path, tracks)
    results = {x.key: x for x in sample()[:2]}
    cov.save_results(tmp_path, results)
    loaded_tracks, loaded = cov.load_state(tmp_path)
    assert loaded_tracks == tracks and loaded == results
    assert cov.load_state(tmp_path / "missing") == ([], {})
    (tmp_path / "results.json").write_text("{broken", encoding="utf-8")
    assert cov.load_state(tmp_path)[1] == {}


def test_measure_all_skips_saved_results_and_saves_each(tmp_path):
    amll = FakeProvider("amll", {"Song A": result(WORD)})
    tracks = [Track("Band", "Song A"), Track("Nobody", "Unrelated Tune")]
    said: list[str] = []

    def handler(request):
        if request.url.host == "itunes.apple.com":
            return httpx.Response(200, json={"results": [itunes_item("Song A", "Band", "Hip-Hop/Rap")]})
        return httpx.Response(404)

    async def go(results, **kw):
        async with itunes_client(handler) as client:
            await cov.measure_all(tracks, results, tmp_path, providers=[amll], client=client,
                                  use_genre=True, say=said.append, **kw)
    results: dict = {}
    run(go(results))
    assert results[tracks[0].key].genre == RAP and results[tracks[1].key].genre == UNKNOWN
    assert results[tracks[0].key].chain_outcome == WORD
    assert amll.calls == ["Song A", "Unrelated Tune"] and len(said) == 2
    assert set(cov.load_state(tmp_path)[1]) == set(results)        # saved
    run(go(results))                                                # resumed: nothing to do
    assert amll.calls == ["Song A", "Unrelated Tune"]
    run(go(results, remeasure=True))
    assert amll.calls == ["Song A", "Unrelated Tune", "Song A", "Unrelated Tune"]


def test_measure_all_without_genre_never_calls_itunes(tmp_path):
    hits = []
    tracks = [Track("Band", "Song A")]

    async def go():
        async with itunes_client(lambda r: hits.append(r) or httpx.Response(404)) as client:
            res: dict = {}
            await cov.measure_all(tracks, res, tmp_path, providers=[FakeProvider("amll", {})],
                                  client=client, use_genre=False, say=lambda s: None)
            return res
    res = run(go())
    assert hits == [] and res[tracks[0].key].genre == UNKNOWN


def test_main_report_only_from_saved_state(tmp_path, capsys):
    tracks = [Track(x.artist, x.title, sources=["cache"]) for x in sample()]
    cov.save_tracks(tmp_path, tracks)
    cov.save_results(tmp_path, {x.key: x for x in sample()})
    assert cov.main(["--report-only", "--state-dir", str(tmp_path)]) == 0
    out = capsys.readouterr().out
    assert "# Afterglow lyrics coverage" in out and "8 tracks measured" in out
    assert (tmp_path / "report.md").read_text(encoding="utf-8").startswith("# Afterglow lyrics coverage")
    assert SECRET not in out


def test_main_with_no_tracks_explains_itself(tmp_path, capsys):
    assert cov.main(["--state-dir", str(tmp_path)]) == 2
    assert "--from-cache" in capsys.readouterr().err
