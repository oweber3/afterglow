"""Offline checks for the lyrics audit. All HTTP responses are invented."""
import asyncio
import csv
import json
from contextlib import ExitStack

import httpx
import pytest

from afterglow import lyrics
from tools.lyrics_accuracy import benchmark


def test_disjoint_recordings_with_complete_metadata():
    tune, holdout = benchmark.tracks("tune"), benchmark.tracks("holdout")
    assert (len(tune), len(holdout)) == (200, 100)
    assert len(set(tune + holdout)) == 300
    assert all(q.title and q.artist and q.album and q.duration_ms > 0 for q in tune + holdout)

    def identities(group):
        return {(benchmark.folded(q.artist), benchmark.title_key(q.title)) for q in group}

    assert identities(tune).isdisjoint(identities(holdout))


def test_published_rows_have_only_metadata_and_measurements():
    data = benchmark.DATA
    for group in ("tune", "holdout"):
        with (data / f"{group}.csv").open(encoding="utf-8", newline="") as fp:
            rows = csv.DictReader(fp)
            assert rows.fieldnames == ["title", "artist", "album", "duration_ms"]
            assert all(None not in row for row in rows)

    with (data / "results.csv").open(encoding="utf-8", newline="") as fp:
        results = list(csv.DictReader(fp))
    expected = [(group, str(i)) for group in ("tune", "holdout")
                for i in range(1, len(benchmark.tracks(group)) + 1)]
    assert [(r["group"], r["index"]) for r in results] == expected
    measures = ("source", "timing", "decision", "reason", "word_lines", "lines")
    columns = ["group", "index"] + [prefix + name for prefix in ("before_", "after_")
                                    for name in measures]
    for row in results:
        assert list(row) == columns
        for prefix in ("before_", "after_"):
            source = row[prefix + "source"]
            timing = row[prefix + "timing"]
            decision = row[prefix + "decision"]
            assert source in {"", "amll", "kpoe", "lrclib", "netease"}
            assert timing in {"word", "line", "plain", "not_found", "instrumental"}
            assert decision in {"likely", "review", "wrong", "missing"}
            assert (decision == "missing") == (timing in {"not_found", "instrumental"})
            assert row[prefix + "reason"] in {
                "", "no_metadata", "not_found", "instrumental", "length", "explicit_text",
                "masked_text", "title", "artist", "unmarked_edit", "little_english",
            }
            assert 0 <= int(row[prefix + "word_lines"]) <= int(row[prefix + "lines"])


@pytest.mark.parametrize("status,headers,payload", [
    (429, {}, {}),
    (503, {"Retry-After": "30"}, {}),
    (200, {"x-ratelimit-remaining": "0"}, {}),
    (200, {}, {"error": {"status": 429}}),
    (200, {}, {"code": -460}),
])
def test_rate_limit_blocks_every_host_and_survives_restart(tmp_path, monkeypatch, status, headers, payload):
    calls = []

    async def skip(seconds):
        assert seconds >= 0.5

    def respond(request):
        calls.append(request.url.host)
        return httpx.Response(status, json=payload, headers=headers)

    async def run():
        monkeypatch.setattr(benchmark.asyncio, "sleep", skip)
        for _ in range(2):
            gate = benchmark.Snapshot(tmp_path, httpx.MockTransport(respond))
            async with httpx.AsyncClient(transport=gate) as client:
                for host in ("one", "two"):
                    with pytest.raises(httpx.HTTPError):
                        await client.get(f"https://{host}.invalid/")
            await gate.close()

    asyncio.run(run())
    assert calls == ["one.invalid"]


def test_serial_snapshot_replays_responses_and_refuses_gaps(tmp_path, monkeypatch):
    events = []
    sleep = asyncio.sleep

    async def pause(seconds):
        events.append("pause")
        await sleep(0)

    async def respond(request):
        events.append("started")
        await sleep(0)
        events.append("finished")
        return httpx.Response(200, json={"id": request.url.host})

    async def run():
        monkeypatch.setattr(benchmark.asyncio, "sleep", pause)
        gate = benchmark.Snapshot(tmp_path, httpx.MockTransport(respond))
        a, b = "https://a.invalid/", "https://b.invalid/"
        async with httpx.AsyncClient(transport=gate) as client:
            await asyncio.gather(client.get(a), client.get(b), client.get(a))
        await gate.close()
        replay = benchmark.Snapshot(tmp_path)
        async with httpx.AsyncClient(transport=replay) as client:
            assert (await client.get(b)).json() == {"id": "b.invalid"}
            with pytest.raises(httpx.ConnectError):
                await client.get(a + "different")
        assert replay.missing == 1

    asyncio.run(run())
    assert events == ["pause", "started", "finished"] * 2


def test_audit_follows_winner_even_on_tie_and_never_exports_the_words():
    q = lyrics.TrackQuery("Dust Ladder", "Brass Maple", "Pebbles", 181000)
    other = lyrics.TrackQuery(q.title, q.artist, q.album, 182000)
    text = "The clockwork cicadas are humming under glass"
    with ExitStack() as stack:
        benchmark.trace_scores(stack)
        score = lyrics.score_candidate(q, other)
        assert lyrics.score_candidate(q, lyrics.TrackQuery(q.title, q.artist, q.album, 180000)) == score
        result = lyrics.LyricsResult("plain", plain=text, score=score, source="lrclib")
        row = benchmark.describe(q, result)
    assert row["candidate"]["duration_ms"] == 182000
    assert row["decision"] == "likely"
    assert text not in json.dumps(row)
