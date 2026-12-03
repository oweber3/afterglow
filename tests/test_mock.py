"""Smoke test: run mock/feed.py as a subprocess and talk to it like a view would."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from websockets.sync.client import connect

ROOT = Path(__file__).resolve().parent.parent
FEED = ROOT / "mock" / "feed.py"


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start(*args: str):
    port = free_port()
    proc = subprocess.Popen(
        [sys.executable, str(FEED), "--port", str(port), *args],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
    )
    deadline = time.time() + 20
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("mock exited: " + proc.stderr.read().decode())
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return proc, port
        except OSError:
            time.sleep(0.1)
    proc.kill()
    raise RuntimeError("mock did not start")


@pytest.fixture(scope="module")
def mock():
    proc, port = start()
    try:
        yield port
    finally:
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
        if proc.stderr:
            proc.stderr.close()


def recv(ws, timeout=5):
    return json.loads(ws.recv(timeout=timeout))


def recv_until(ws, pred, timeout=5):
    """Skip messages until one matches `pred`; return it."""
    end = time.time() + timeout
    while True:
        m = recv(ws, max(0.05, end - time.time()))
        if pred(m):
            return m


def test_connect_order_and_shapes(mock):
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        first = [recv(ws) for _ in range(5)]
        assert [m["type"] for m in first] == ["track", "lyrics", "playback", "settings", "monitors"]
        assert all(m["v"] == 1 for m in first)
        track, lyrics, playback, settings, monitors = first
        t = track["track"]
        assert len(t["id"]) == 12 and t["art_url"] == f"/art/{t['id']}.jpg"
        assert len(t["palette"]) == 3 and t["palette"][0] == t["color"]
        assert lyrics["track_id"] == t["id"] and lyrics["status"] == "synced"
        assert lyrics["lines"] and lyrics["plain"] is None
        assert any(ln["text"] == "" for ln in lyrics["lines"]), "gap line"
        assert lyrics["lines"][0]["start_ms"] > 3000, "instrumental intro"
        assert playback["track_id"] == t["id"] and playback["playing"] is True
        assert settings["lyrics_offset_ms"] == 0 and settings["reduced_motion"] is False
        ms = monitors["monitors"]
        assert monitors["all_enabled"] is True and len(ms) == 3
        assert [(m["width"], m["height"], m["rotation"], m["view"]) for m in ms] == [
            (2560, 1440, 0, "kinetic"), (2560, 1440, 0, "album_art"), (1080, 1920, 270, "bubbles")]
        assert ms[0]["primary"] and (ms[0]["x"], ms[0]["y"]) == (0, 0)
        for m in ms:
            for key in ("id", "name", "primary", "x", "y", "width", "height", "rotation",
                        "orientation", "scale", "view", "enabled", "active"):
                assert key in m


def test_audio_30hz_with_beats(mock):
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        for _ in range(5):
            recv(ws)
        audio, beats = [], 0
        t0 = time.time()
        while time.time() - t0 < 1.6:
            m = recv(ws, 2)
            if m["type"] == "audio":
                audio.append(m)
                beats += m["beat"]
                assert 0 <= m["level"] <= 1
        assert 35 <= len(audio) <= 60  # ~30 Hz over 1.6 s
        assert 2 <= beats <= 4  # about one every 500 ms


def test_audio_arrives_within_a_second(mock):
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        for _ in range(5):
            recv(ws)
        t0 = time.time()
        while recv(ws, 1)["type"] != "audio":
            pass
        assert time.time() - t0 < 1


def test_set_offset_roundtrip_and_ignored_messages(mock):
    with connect(f"ws://127.0.0.1:{mock}/ws") as a, connect(f"ws://127.0.0.1:{mock}/ws") as b:
        for _ in range(5):
            recv(a); recv(b)
        a.send(json.dumps({"v": 1, "type": "subscribe", "topics": ["debug"]}))
        a.send(json.dumps({"v": 1, "type": "who_knows", "x": 1}))
        a.send("not json")
        a.send(json.dumps({"v": 1, "type": "set_offset", "lyrics_offset_ms": -250}))
        for ws in (a, b):  # the shared offset reaches every screen
            while True:
                m = recv(ws)
                if m["type"] == "settings":
                    assert m["lyrics_offset_ms"] == -250
                    break
        a.send(json.dumps({"v": 1, "type": "set_offset", "lyrics_offset_ms": 99999}))
        while True:
            m = recv(a)
            if m["type"] == "settings":
                assert m["lyrics_offset_ms"] == 10000
                break
        a.send(json.dumps({"v": 1, "type": "set_offset", "lyrics_offset_ms": 0}))
    with connect(f"ws://127.0.0.1:{mock}/ws") as c:  # still alive after bad input
        assert recv(c)["type"] == "track"


def test_art_is_a_jpeg(mock):
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        art_url = recv(ws)["track"]["art_url"]
    r = httpx.get(f"http://127.0.0.1:{mock}{art_url}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/jpeg"
    assert r.content[:3] == b"\xff\xd8\xff"
    assert httpx.get(f"http://127.0.0.1:{mock}/art/000000000000.jpg").status_code == 404
    assert httpx.get(f"http://127.0.0.1:{mock}/art/../feed.py").status_code == 404


def test_serves_web_dir(mock):
    base = f"http://127.0.0.1:{mock}"
    r = httpx.get(f"{base}/shared/client.js")
    assert r.status_code == 200 and "AfterglowClient" in r.text
    assert httpx.get(f"{base}/shared/timing.js").status_code == 200
    assert httpx.get(f"{base}/", follow_redirects=False).status_code in (302, 307)


def test_control_endpoint(mock):
    base = f"http://127.0.0.1:{mock}"
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        for _ in range(5):
            recv(ws)
        r = httpx.post(f"{base}/mock/control", json={
            "track": 2, "position_ms": 40000, "playing": False, "lyrics_status": "plain"})
        assert r.status_code == 200
        body = r.json()
        assert body["track"] == 2 and body["playing"] is False and body["lyrics_status"] == "plain"
        tid = body["tracks"][2]["id"]
        # Messages sent before the control call (a heartbeat, the previous
        # track's playback) may still be queued: wait for the ones that match.
        track = recv_until(ws, lambda m: m["type"] == "track" and (m["track"] or {}).get("id") == tid)
        lyrics = recv_until(ws, lambda m: m["type"] == "lyrics" and m["track_id"] == tid)
        playback = recv_until(ws, lambda m: m["type"] == "playback" and m["track_id"] == tid
                              and m["playing"] is False)
        assert track["track"]["title"] == "Slow Cartography"
        assert lyrics["status"] == "plain" and lyrics["lines"] == []
        assert "Chicago" in lyrics["plain"]
        assert playback["position_ms"] == 40000
        # a late joiner gets the same state
        with connect(f"ws://127.0.0.1:{mock}/ws") as late:
            msgs = [recv(late) for _ in range(3)]
            assert msgs[2]["position_ms"] == 40000 and msgs[2]["playing"] is False
        # every lyrics status
        for status in ("loading", "synced", "instrumental", "not_found"):
            httpx.post(f"{base}/mock/control", json={"lyrics_status": status})
            while True:
                m = recv(ws)
                if m["type"] == "lyrics":
                    assert m["status"] == status
                    assert bool(m["lines"]) == (status == "synced")
                    break
        # nothing playing
        httpx.post(f"{base}/mock/control", json={"track": None})
        assert recv_until(ws, lambda m: m["type"] == "track")["track"] is None
        assert recv_until(ws, lambda m: m["type"] == "lyrics")["track_id"] is None
        pb = recv_until(ws, lambda m: m["type"] == "playback" and m["track_id"] is None)
        assert pb["playing"] is False
        # back to a track, playing
        httpx.post(f"{base}/mock/control", json={"track": 0, "position_ms": 1000, "playing": True})
        assert httpx.get(f"{base}/mock/state").json()["playing"] is True


def test_control_reduced_motion(mock):
    base = f"http://127.0.0.1:{mock}"
    with connect(f"ws://127.0.0.1:{mock}/ws") as ws:
        for _ in range(5):
            recv(ws)
        r = httpx.post(f"{base}/mock/control", json={"reduced_motion": True})
        assert r.status_code == 200 and r.json()["reduced_motion"] is True
        m = recv_until(ws, lambda m: m["type"] == "settings")
        assert m["reduced_motion"] is True and m["lyrics_offset_ms"] == 0
        with connect(f"ws://127.0.0.1:{mock}/ws") as late:
            assert [recv(late) for _ in range(4)][3]["reduced_motion"] is True
        httpx.post(f"{base}/mock/control", json={"reduced_motion": False})
        assert recv_until(ws, lambda m: m["type"] == "settings")["reduced_motion"] is False


def test_control_rejects_bad_input(mock):
    base = f"http://127.0.0.1:{mock}"
    for bad in ({"track": 9}, {"track": "x"}, {"playing": "yes"}, {"lyrics_status": "weird"},
                {"position_ms": "soon"}, {"reduced_motion": "yes"}, [1, 2]):
        assert httpx.post(f"{base}/mock/control", json=bad).status_code == 400, bad
    assert httpx.post(f"{base}/mock/control", content="{nope").status_code == 400


def test_start_flags_and_stdin_not_a_terminal():
    proc, port = start("--track", "1", "--position", "20000", "--paused",
                       "--lyrics-status", "instrumental", "--offset", "300", "--reduced-motion")
    try:
        with connect(f"ws://127.0.0.1:{port}/ws") as ws:
            msgs = [recv(ws) for _ in range(5)]
        assert msgs[0]["track"]["title"] == "Neon Weather"
        assert msgs[1]["status"] == "instrumental"
        assert msgs[2]["playing"] is False and msgs[2]["position_ms"] == 20000
        assert msgs[3]["lyrics_offset_ms"] == 300 and msgs[3]["reduced_motion"] is True
        assert proc.poll() is None  # stdin was /dev/null; still running
    finally:
        proc.terminate()
        proc.wait(5)
        proc.stderr.close()


def test_start_with_no_track():
    proc, port = start("--track", "none")
    try:
        with connect(f"ws://127.0.0.1:{port}/ws") as ws:
            msgs = [recv(ws) for _ in range(5)]
        assert msgs[0]["track"] is None and msgs[1]["status"] == "not_found"
    finally:
        proc.terminate()
        proc.wait(5)
        proc.stderr.close()


def test_playback_ticks_and_keys_logic():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0, playing=False, position_ms=1000)
    assert feed.handle_key(st, "right") and st.position() == 11000
    assert feed.handle_key(st, "left") and st.position() == 1000
    assert feed.handle_key(st, "left") and st.position() == 0  # clamped
    assert feed.handle_key(st, "space") and st.playing
    assert feed.handle_key(st, "n") and st.track_index == 1 and st.playing
    assert feed.handle_key(st, "b") and st.track_index == 0
    assert feed.handle_key(st, "x") is True
    assert feed.handle_key(st, "q") is False
    for spec in feed.TRACKS:  # every track has the required ingredients
        lines = feed.build_lines(spec)
        assert lines[0]["start_ms"] >= 6000
        assert any(ln["text"] == "" for ln in lines)
        assert sum(1 for ln in lines if ln["end_ms"] - ln["start_ms"] <= 1500) >= 4
        assert lines[-1]["end_ms"] == spec["duration_ms"]
