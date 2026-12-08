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
CONTROLS = ("play_pause", "next", "previous", "seek", "shuffle", "repeat", "volume")
GLOW = {"glow_enabled": True, "glow_style": "orbit", "glow_border_px": 6,
        "glow_brightness": 1.0, "glow_beat_sensitivity": 0.7}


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


# The mock keeps streaming audio to a client that is closing, so the sync client's close
# handshake can wait its whole 10 s default for the reply: with this file's connections that was
# minutes of nothing. How a test's client says goodbye is not what any of these tests is about.
CLOSE_TIMEOUT_S = 0.25


def open_ws(mock):
    """A view's connection to the mock feed."""
    return connect(f"ws://127.0.0.1:{mock}/ws", close_timeout=CLOSE_TIMEOUT_S)


# One HTTP client for /mock/control and /mock/state: httpx's module-level post() builds a fresh
# client (and connection) per call, ~0.25 s each, which added up to ~10 s a run.
HTTP = httpx.Client(timeout=10)


def test_connect_order_and_shapes(mock):
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        assert [m["type"] for m in first] == ["track", "lyrics", "playback", "settings", "monitors", "status"]
        assert all(m["v"] == 1 for m in first)
        track, lyrics, playback, settings, monitors, status = first
        assert playback["controls"] == {a: True for a in CONTROLS}
        assert playback["shuffle"] is False and playback["repeat"] == "none"
        assert {k: settings[k] for k in GLOW} == GLOW
        assert status == {"v": 1, "type": "status", "source_app": "Mock Feed",
                          "track_title": track["track"]["title"], "track_artist": track["track"]["artist"],
                          "lyrics_status": "synced", "audio": "on", "version": "mock", "connected": True,
                          "playing": True, "apple_music_open": None, "apple_music_installed": None,
                          "apple_music_permission": None, "audio_reason": None}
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


def test_duet_track_message():
    from mock.feed import State, TRACKS

    index = next(i for i, track in enumerate(TRACKS) if track["title"] == "The Folded Dawn")
    state = State(track=index, playing=False)
    message = state.lyrics_msg()
    assert message["duet"] is True and message["word_synced"] is True
    assert [line.get("singer") for line in message["lines"]] == [1, 1, 2, 0, None, 2, 1, 2, 1, 0]
    line = message["lines"][2]
    assert line["text"] == "I'll pin it to the sky"
    assert line["bg"] == {"text": "Higher still", "start_ms": 16200, "end_ms": 19300, "words": [
        {"text": "Higher", "start_ms": 16200, "end_ms": 17200},
        {"text": "still", "start_ms": 17500, "end_ms": 19300},
    ]}
    assert "duet" not in State(track=index, lyrics_status="plain").lyrics_msg()


def test_audio_30hz_with_beats(mock):
    with open_ws(mock) as ws:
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
    with open_ws(mock) as ws:
        for _ in range(5):
            recv(ws)
        t0 = time.time()
        while recv(ws, 1)["type"] != "audio":
            pass
        assert time.time() - t0 < 1


def test_set_offset_roundtrip_and_ignored_messages(mock):
    with open_ws(mock) as a, open_ws(mock) as b:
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
    with open_ws(mock) as c:  # still alive after bad input
        assert recv(c)["type"] == "track"


def test_art_is_a_jpeg(mock):
    with open_ws(mock) as ws:
        art_url = recv(ws)["track"]["art_url"]
    r = HTTP.get(f"http://127.0.0.1:{mock}{art_url}")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/jpeg"
    assert r.content[:3] == b"\xff\xd8\xff"
    assert HTTP.get(f"http://127.0.0.1:{mock}/art/000000000000.jpg").status_code == 404
    assert HTTP.get(f"http://127.0.0.1:{mock}/art/../feed.py").status_code == 404


def test_serves_web_dir(mock):
    base = f"http://127.0.0.1:{mock}"
    r = HTTP.get(f"{base}/shared/client.js")
    assert r.status_code == 200 and "AfterglowClient" in r.text
    assert HTTP.get(f"{base}/shared/timing.js").status_code == 200
    assert HTTP.get(f"{base}/", follow_redirects=False).status_code in (302, 307)


def test_control_endpoint(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        for _ in range(5):
            recv(ws)
        r = HTTP.post(f"{base}/mock/control", json={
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
        with open_ws(mock) as late:
            msgs = [recv(late) for _ in range(3)]
            assert msgs[2]["position_ms"] == 40000 and msgs[2]["playing"] is False
        # every lyrics status
        for status in ("loading", "synced", "instrumental", "not_found"):
            HTTP.post(f"{base}/mock/control", json={"lyrics_status": status})
            while True:
                m = recv(ws)
                if m["type"] == "lyrics":
                    assert m["status"] == status
                    assert bool(m["lines"]) == (status == "synced")
                    break
        # nothing playing
        HTTP.post(f"{base}/mock/control", json={"track": None})
        assert recv_until(ws, lambda m: m["type"] == "track")["track"] is None
        assert recv_until(ws, lambda m: m["type"] == "lyrics")["track_id"] is None
        pb = recv_until(ws, lambda m: m["type"] == "playback" and m["track_id"] is None)
        assert pb["playing"] is False
        # back to a track, playing
        HTTP.post(f"{base}/mock/control", json={"track": 0, "position_ms": 1000, "playing": True})
        assert HTTP.get(f"{base}/mock/state").json()["playing"] is True


def test_control_reduced_motion(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        for _ in range(5):
            recv(ws)
        r = HTTP.post(f"{base}/mock/control", json={"reduced_motion": True})
        assert r.status_code == 200 and r.json()["reduced_motion"] is True
        m = recv_until(ws, lambda m: m["type"] == "settings")
        assert m["reduced_motion"] is True and m["lyrics_offset_ms"] == 0
        with open_ws(mock) as late:
            assert [recv(late) for _ in range(4)][3]["reduced_motion"] is True
        HTTP.post(f"{base}/mock/control", json={"reduced_motion": False})
        assert recv_until(ws, lambda m: m["type"] == "settings")["reduced_motion"] is False


def test_playback_controls_over_websocket(mock):
    base = f"http://127.0.0.1:{mock}"
    HTTP.post(f"{base}/mock/control", json={"track": 1, "position_ms": 5000, "playing": True})
    with open_ws(mock) as ws:
        for _ in range(6):
            recv(ws)

        def send(**body):
            ws.send(json.dumps({"v": 1, "type": "control", **body}))

        def playback(pred):
            return recv_until(ws, lambda m: m["type"] == "playback" and pred(m))

        send(action="volume", level=0.42)
        assert playback(lambda m: m["volume"] == 0.42)["controls"]["volume"] is True
        send(action="play_pause")
        assert playback(lambda m: m["playing"] is False)
        send(action="play_pause")
        assert playback(lambda m: m["playing"] is True)
        send(action="seek", position_ms=30_000)
        assert abs(playback(lambda m: m["position_ms"] >= 30_000)["position_ms"] - 30_000) < 500
        send(action="play_pause")  # paused, so reaching the end doesn't start the next track
        assert playback(lambda m: m["playing"] is False)
        send(action="seek", position_ms=10_000_000)  # clamped to the track
        assert playback(lambda m: m["position_ms"] >= 69_000)["position_ms"] == 70_000
        tids = [t["id"] for t in HTTP.get(f"{base}/mock/state").json()["tracks"]]
        send(action="next")
        assert recv_until(ws, lambda m: m["type"] == "track")["track"]["id"] == tids[2]
        send(action="previous")
        assert recv_until(ws, lambda m: m["type"] == "track")["track"]["id"] == tids[1]
        send(action="shuffle")
        assert playback(lambda m: m["shuffle"] is True)
        for want in ("list", "track", "none"):
            send(action="repeat")
            assert playback(lambda m, w=want: m["repeat"] == w)
        send(action="explode")  # unknown: ignored
        send(action="seek")  # no position: ignored

        # Unsupported buttons: reported false and ignored.
        r = HTTP.post(f"{base}/mock/control", json={"controls": {"next": False, "seek": False}})
        assert r.status_code == 200 and r.json()["controls"]["next"] is False
        pb = playback(lambda m: m["controls"]["next"] is False)
        assert pb["controls"]["seek"] is False and pb["controls"]["play_pause"] is True
        send(action="next")
        send(action="seek", position_ms=50_000)
        send(action="shuffle")  # supported: proves the two above were skipped, in order
        pb = playback(lambda m: m["shuffle"] is False)
        assert pb["track_id"] == tids[1] and pb["position_ms"] < 20_000
        HTTP.post(f"{base}/mock/control", json={"controls": {a: True for a in CONTROLS}})

        # Nothing playing: no controls, null state.
        HTTP.post(f"{base}/mock/control", json={"track": None})
        pb = playback(lambda m: m["track_id"] is None)
        assert pb["controls"] == {a: False for a in CONTROLS}
        assert pb["shuffle"] is None and pb["repeat"] is None
        HTTP.post(f"{base}/mock/control", json={"track": 0, "position_ms": 1000, "playing": True})


def test_playback_rate_and_reason(mock):
    base = f"http://127.0.0.1:{mock}"
    HTTP.post(f"{base}/mock/control", json={"track": 1, "position_ms": 5000, "playing": True})
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        assert (first[2]["rate"], first[2]["reason"]) == (1.0, "")  # on connect: no reason

        def send(**body):
            ws.send(json.dumps({"v": 1, "type": "control", **body}))

        def playback(pred):
            return recv_until(ws, lambda m: m["type"] == "playback" and pred(m))

        send(action="play_pause")
        pb = playback(lambda m: m["playing"] is False)
        assert (pb["reason"], pb["rate"]) == ("pause", 0.0)
        send(action="play_pause")
        pb = playback(lambda m: m["playing"] is True)
        assert (pb["reason"], pb["rate"]) == ("play", 1.0)
        send(action="seek", position_ms=30_000)
        pb = playback(lambda m: m["position_ms"] >= 30_000)
        assert (pb["reason"], pb["rate"]) == ("seek", 1.0)
        pb = playback(lambda m: True)  # the next one is a heartbeat
        assert (pb["reason"], pb["rate"]) == ("", 1.0)
        HTTP.post(f"{base}/mock/control", json={"position_ms": 10_000})
        assert playback(lambda m: m["position_ms"] < 12_000)["reason"] == "seek"
        HTTP.post(f"{base}/mock/control", json={"track": 0})
        pb = playback(lambda m: m["track_id"] != first[2]["track_id"])
        assert pb["reason"] == ""  # a track change
    HTTP.post(f"{base}/mock/control", json={"track": 0, "position_ms": 1000, "playing": True})


def test_reason_logic_without_server():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0, playing=True, position_ms=1000)
    assert st.reason == ""
    st.set_playing(True)  # no change: no reason
    assert st.reason == ""
    st.set_position(20_000)
    st.set_playing(False)  # in the same flush as a seek: the seek wins
    assert st.reason == "seek"
    st.reason = ""
    st.set_playing(True)
    assert st.reason == "play"
    feed.handle_key(st, "space")
    assert st.reason == "pause"
    feed.handle_key(st, "right")
    assert st.reason == "seek"
    feed.handle_key(st, "n")
    assert st.reason == ""
    assert st.playback_msg()["reason"] == "" and st.playback_msg("seek")["reason"] == "seek"


def test_set_settings_and_status(mock):
    base = f"http://127.0.0.1:{mock}"
    HTTP.post(f"{base}/mock/control", json={"track": 0, "playing": True})
    with open_ws(mock) as ws, open_ws(mock) as other:
        for _ in range(6):
            recv(ws); recv(other)
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "glow_style": "pulse", "glow_border_px": 11, "glow_brightness": 0.4, "whatever": 1,
            "all_monitors_enabled": True,
            "monitors": {"AUS2489-401af5": {"view": "neon", "enabled": False},
                         "nope": {"view": "kinetic"}}}}))
        for client in (ws, other):  # every screen gets the result
            s = recv_until(client, lambda m: m["type"] == "settings")
            assert s["glow_style"] == "pulse" and s["glow_brightness"] == 0.4
            assert s["glow_border_px"] == 6  # out of range: rejected, the rest applied
            mons = recv_until(client, lambda m: m["type"] == "monitors")["monitors"]
            portrait = [m for m in mons if m["id"] == "AUS2489-401af5"][0]
            assert portrait["view"] == "neon" and portrait["enabled"] is False and portrait["active"] is False
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {"all_monitors_enabled": False}}))
        m = recv_until(ws, lambda m: m["type"] == "monitors")
        assert m["all_enabled"] is False and not any(x["active"] for x in m["monitors"])
        # status follows the track, and two changes in a row reach us as one message whose state
        # is the last one. No clock reading here: how long it takes is the machine's business,
        # and the "at most one a second, folded" rule is checked exactly on a fake clock below.
        HTTP.post(f"{base}/mock/control", json={"track": 2})
        st = recv_until(ws, lambda m: m["type"] == "status" and m["track_title"] == "Slow Cartography",
                        timeout=5)
        assert st["lyrics_status"] == "synced"
        HTTP.post(f"{base}/mock/control", json={"lyrics_status": "plain"})
        HTTP.post(f"{base}/mock/control", json={"lyrics_status": "instrumental"})
        st2 = recv_until(ws, lambda m: m["type"] == "status" and m["lyrics_status"] == "instrumental",
                         timeout=5)
        assert st2["track_title"] == "Slow Cartography"
        # back to defaults for the other tests
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "glow_style": "orbit", "glow_brightness": 1, "all_monitors_enabled": True,
            "monitors": {"AUS2489-401af5": {"view": "bubbles", "enabled": True}}}}))
        recv_until(ws, lambda m: m["type"] == "monitors")
        HTTP.post(f"{base}/mock/control", json={"track": 0, "lyrics_status": "auto"})


def test_status_is_sent_at_most_once_a_second_and_folds_the_changes_in_between():
    """The whole `status` rule, on a clock we hand it: one message per second at most, and the
    message that goes out carries the state as it is then (a change that came and went inside
    that second is never seen). Deterministic, so a busy machine cannot decide the result."""
    sys.path.insert(0, str(ROOT / "mock"))
    import asyncio

    import feed

    async def go():
        hub = feed.Hub(feed.State(track=0))
        sent = []

        async def send_all(msgs, topic=None):
            sent.append(msgs[0])

        hub.send_all = send_all  # what goes on the wire
        hub.state.set_lyrics_status("plain")
        await hub.maybe_send_status(1000)
        assert [m["lyrics_status"] for m in sent] == ["plain"]  # nothing sent before: at once
        await hub.maybe_send_status(1900)  # unchanged, and not a second later yet
        assert len(sent) == 1
        hub.state.set_lyrics_status("instrumental")
        await hub.maybe_send_status(1950)  # changed, but the second is not up
        assert len(sent) == 1
        await hub.maybe_send_status(2000)  # now, carrying the state as it is at 2000
        assert [m["lyrics_status"] for m in sent] == ["plain", "instrumental"]
        await hub.maybe_send_status(4000)  # nothing changed since: nothing more, however long
        assert len(sent) == 2
        hub.state.set_track(2)
        await hub.maybe_send_status(2900)
        assert len(sent) == 2, "a track change waits for the second too"
        await hub.maybe_send_status(3000)
        assert (sent[-1]["track_title"], sent[-1]["lyrics_status"]) == ("Slow Cartography", "synced")

    asyncio.run(go())


def test_mock_control_logic_without_server():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0, playing=True, position_ms=1000)
    assert feed.validate_setting("glow_style", "drift") == (True, "drift")
    assert st.control("play_pause") and not st.playing
    assert st.control("seek", -50) and st.position() == 0
    assert not st.control("seek", "x") and not st.control("dance")
    st.controls["repeat"] = False
    assert not st.control("repeat") and st.repeat == "none"
    assert st.set_settings({"glow_beat_sensitivity": 0.2, "lyrics_offset_ms": 50_000,
                            "reduced_motion": "yes", "monitors": "all"}) == ["reduced_motion", "monitors"]
    assert st.glow["glow_beat_sensitivity"] == 0.2 and st.offset_ms == 10_000


def test_volume_control_is_echoed_and_the_bar_options_are_carried():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0, playing=True)
    pb = st.playback_msg()
    assert pb["controls"]["volume"] is True and pb["volume"] == 0.6
    assert st.control("volume", level=0.42) and st.volume == 0.42
    assert st.playback_msg()["volume"] == 0.42
    assert st.control("volume", level=7) and st.volume == 1.0
    assert st.control("volume", level=-1) and st.volume == 0.0
    assert not st.control("volume") and not st.control("volume", level="loud") and not st.control("volume", level=True)
    assert st.volume == 0.0
    st.controls["volume"] = False
    assert not st.control("volume", level=0.5)
    msg = st.settings_msg()
    assert (msg["controlbar_hide"], msg["controlbar_position"], msg["controlbar_size"]) == ("normal", "bottom", "normal")
    assert st.set_settings({"controlbar_hide": "never", "controlbar_position": "side"}) == ["controlbar_position"]
    assert st.settings_msg()["controlbar_hide"] == "never"
    assert st.settings_msg()["render_quality"] == "auto"
    assert st.set_settings({"render_quality": "full", "controlbar_size": "x"}) == ["controlbar_size"]
    assert st.settings_msg()["render_quality"] == "full"
    assert st.set_settings({"render_quality": "low"}) == ["render_quality"]
    assert feed.State(track=None).playback_msg()["controls"]["volume"] is False


def test_control_rejects_bad_input(mock):
    base = f"http://127.0.0.1:{mock}"
    for bad in ({"track": 9}, {"track": "x"}, {"playing": "yes"}, {"lyrics_status": "weird"},
                {"position_ms": "soon"}, {"reduced_motion": "yes"}, [1, 2],
                {"controls": {"next": "no"}}, {"controls": {"fly": True}}, {"controls": [1]},
                {"source_app": ""}, {"source_app": 5}, {"apple_music_open": "yes"},
                {"apple_music_installed": 1}, {"disconnect_ms": -1}, {"disconnect_ms": 10**9},
                {"disconnect_ms": True}):
        assert HTTP.post(f"{base}/mock/control", json=bad).status_code == 400, bad
    assert HTTP.post(f"{base}/mock/control", content="{nope").status_code == 400


def test_start_flags_and_stdin_not_a_terminal():
    proc, port = start("--track", "1", "--position", "20000", "--paused",
                       "--lyrics-status", "instrumental", "--offset", "300", "--reduced-motion")
    try:
        with open_ws(port) as ws:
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
        with open_ws(port) as ws:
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


def test_web_dir_is_served_no_cache(mock):
    r = HTTP.get(f"http://127.0.0.1:{mock}/views/album/album.js")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-cache"


def test_bubbles_options_settings_and_control(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        s = first[3]
        assert (s["bubbles_header"], s["bubbles_background"]) == ("song", "black")
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "bubbles_header": "both", "bubbles_background": "sparkly"}}))
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["bubbles_header"], s["bubbles_background"]) == ("both", "black")  # bad value rejected
        r = HTTP.post(f"{base}/mock/control", json={"bubbles_header": "clock", "bubbles_background": "art"})
        assert r.status_code == 200
        assert (r.json()["bubbles_header"], r.json()["bubbles_background"]) == ("clock", "art")
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["bubbles_header"], s["bubbles_background"]) == ("clock", "art")
        for bad in ({"bubbles_header": "title"}, {"bubbles_background": True}):
            assert HTTP.post(f"{base}/mock/control", json=bad).status_code == 400, bad
        HTTP.post(f"{base}/mock/control", json={"bubbles_header": "song", "bubbles_background": "black"})


def test_lyric_style_settings_and_control(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        s = first[3]
        assert (s["lyrics_font"], s["lyrics_align"]) == ("view", "view")
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "lyrics_font": "serif", "lyrics_align": "right"}}))
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["lyrics_font"], s["lyrics_align"]) == ("serif", "view")  # bad value rejected
        r = HTTP.post(f"{base}/mock/control", json={"lyrics_font": "condensed", "lyrics_align": "left"})
        assert r.status_code == 200
        assert (r.json()["lyrics_font"], r.json()["lyrics_align"]) == ("condensed", "left")
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["lyrics_font"], s["lyrics_align"]) == ("condensed", "left")
        for bad in ({"lyrics_font": "comic"}, {"lyrics_align": True}):
            assert HTTP.post(f"{base}/mock/control", json=bad).status_code == 400, bad
        HTTP.post(f"{base}/mock/control", json={"lyrics_font": "view", "lyrics_align": "view"})


def test_bubbles_options_logic_without_server():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0)
    assert st.set_settings({"bubbles_header": "none", "bubbles_background": "white"}) == ["bubbles_background"]
    assert st.settings_msg()["bubbles_header"] == "none"
    assert st.settings_msg()["bubbles_background"] == "black"
    assert (st.settings_msg()["bubbles_clock_font"], st.settings_msg()["bubbles_song_font"]) == ("rounded", "system")
    assert st.set_settings({"bubbles_clock_font": "thin", "bubbles_song_font": "papyrus"}) == ["bubbles_song_font"]
    assert (st.settings_msg()["bubbles_clock_font"], st.settings_msg()["bubbles_song_font"]) == ("thin", "system")


def test_motion_field_and_video(mock):
    sys.path.insert(0, str(ROOT / "mock"))
    import shutil

    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        assert "motion" not in recv(ws)["track"]  # off by default
        r = HTTP.post(f"{base}/mock/control", json={"motion": True})
        if shutil.which("ffmpeg") is None:
            assert r.status_code == 400 and "ffmpeg" in r.json()["error"]
            pytest.skip("ffmpeg not on PATH")
        assert r.status_code == 200 and r.json()["motion"] is True
        t = recv_until(ws, lambda m: m["type"] == "track")["track"]
        assert t["motion"] == {"square": "/motion/mock-square.mp4", "tall": "/motion/mock-tall.mp4"}
        v = HTTP.get(base + t["motion"]["square"], headers={"Range": "bytes=0-99"})
        assert v.status_code == 206 and len(v.content) == 100 and v.content[4:8] == b"ftyp"
        assert HTTP.get(f"{base}/motion/../feed.py").status_code == 404
        assert HTTP.get(f"{base}/motion/other.mp4").status_code == 404
        assert HTTP.post(f"{base}/mock/control", json={"motion": "yes"}).status_code == 400
        HTTP.post(f"{base}/mock/control", json={"motion": False})
        assert "motion" not in recv_until(ws, lambda m: m["type"] == "track")["track"]


def test_look_options_settings_and_control(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        s = first[3]
        assert (s["bubbles_place_card"], s["lyrics_text_scale"], s["accent_color"]) == (True, 1.0, "album")
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "lyrics_text_scale": 1.2, "accent_color": "#336699", "bubbles_place_card": False}}))
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["bubbles_place_card"], s["lyrics_text_scale"], s["accent_color"]) == (False, 1.2, "#336699")
        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "lyrics_text_scale": 2, "accent_color": "blue", "bubbles_place_card": "no"}}))
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["bubbles_place_card"], s["lyrics_text_scale"], s["accent_color"]) == (False, 1.2, "#336699")
        st = HTTP.get(f"{base}/mock/state").json()
        assert (st["bubbles_place_card"], st["lyrics_text_scale"], st["accent_color"]) == (False, 1.2, "#336699")
        r = HTTP.post(f"{base}/mock/control", json={"lyrics_text_scale": 0.8, "accent_color": "album",
                                                      "bubbles_place_card": True})
        assert r.status_code == 200
        assert (r.json()["lyrics_text_scale"], r.json()["accent_color"], r.json()["bubbles_place_card"]) == (0.8, "album", True)
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert (s["bubbles_place_card"], s["lyrics_text_scale"], s["accent_color"]) == (True, 0.8, "album")
        for bad in ({"lyrics_text_scale": 1.6}, {"lyrics_text_scale": "1"}, {"accent_color": "#FFF"},
                    {"bubbles_place_card": 1}):
            assert HTTP.post(f"{base}/mock/control", json=bad).status_code == 400, bad
        HTTP.post(f"{base}/mock/control", json={"lyrics_text_scale": 1.0})


def test_look_options_logic_without_server():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0)
    assert st.set_settings({"lyrics_text_scale": 1.5, "accent_color": "#FF0000",
                            "bubbles_place_card": False}) == ["accent_color"]
    m = st.settings_msg()
    assert (m["lyrics_text_scale"], m["accent_color"], m["bubbles_place_card"]) == (1.5, "album", False)


def test_lyric_size_per_view_in_the_mock():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0)
    assert st.settings_msg()["lyrics_text_scale_views"] == {}
    assert st.set_settings({"lyrics_text_scale_views": {"bubbles": 1.15, "neon": 0.9}}) == []
    assert st.set_settings({"lyrics_text_scale_views": {"neon": None}}) == []
    assert st.set_settings({"lyrics_text_scale_views": {"bubbles": 2}}) == ["lyrics_text_scale_views"]
    assert st.settings_msg()["lyrics_text_scale_views"] == {"bubbles": 1.15}
    assert feed.State(track=0).settings_msg()["lyrics_text_scale_views"] == {}, "each state its own dict"
    assert feed.parse_control({"lyrics_text_scale_views": {"glass": 1.2}}) == ({"lyrics_text_scale_views": {"glass": 1.2}}, None)
    assert feed.parse_control({"lyrics_text_scale_views": {"floating": 1.2}})[1]


def test_bubbles_map_moments_in_the_mock():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0)
    assert st.settings_msg()["bubbles_map_moments"] is True
    assert st.set_settings({"bubbles_map_moments": "off"}) == ["bubbles_map_moments"]
    assert st.set_settings({"bubbles_map_moments": False}) == []
    assert st.settings_msg()["bubbles_map_moments"] is False
    body, err = feed.parse_control({"bubbles_map_moments": 1})
    assert body is None and err


def test_connection_states_for_the_home_window(mock):
    """status.playing / apple_music_open / apple_music_installed and the player's
    app id can be set, so the desktop app's home window can show each state."""
    base = f"http://127.0.0.1:{mock}"
    HTTP.post(f"{base}/mock/control", json={"track": 0, "playing": True})
    with open_ws(mock) as ws:
        for _ in range(6):
            recv(ws)
        r = HTTP.post(f"{base}/mock/control", json={
            "source_app": "Spotify.exe", "apple_music_open": False, "apple_music_installed": True,
            "playing": False})
        assert r.status_code == 200
        body = r.json()
        assert body["source_app"] == "Spotify.exe" and body["apple_music_open"] is False
        assert body["apple_music_installed"] is True
        t = recv_until(ws, lambda m: m["type"] == "track")
        assert t["track"]["source_app"] == "Spotify.exe"
        st = recv_until(ws, lambda m: m["type"] == "status" and m["source_app"] == "Spotify.exe", timeout=3)
        assert st["playing"] is False and st["apple_music_open"] is False and st["apple_music_installed"] is True
        HTTP.post(f"{base}/mock/control", json={"track": None})
        st = recv_until(ws, lambda m: m["type"] == "status" and m["track_title"] is None, timeout=3)
        assert st["source_app"] is None and st["playing"] is False
        # back to defaults for the other tests
        HTTP.post(f"{base}/mock/control", json={
            "track": 0, "playing": True, "source_app": "Mock Feed", "apple_music_open": None,
            "apple_music_installed": None})


def test_audio_and_permission_states_for_the_home_window(mock):
    """status.apple_music_permission and status.audio_reason are null unless
    asked for, so the mock can show the home window's refused-Music card and its
    line about audio it can't capture (AG20)."""
    base = f"http://127.0.0.1:{mock}"
    reason = "macOS hasn't allowed Afterglow to record system audio."
    with open_ws(mock) as ws:
        for _ in range(6):
            recv(ws)
        r = HTTP.post(f"{base}/mock/control",
                       json={"apple_music_permission": "denied", "audio_reason": reason})
        assert r.status_code == 200
        assert r.json()["apple_music_permission"] == "denied" and r.json()["audio_reason"] == reason
        st = recv_until(ws, lambda m: m["type"] == "status" and m["apple_music_permission"] == "denied",
                        timeout=3)
        assert st["audio_reason"] == reason
        assert st["audio"] == "unavailable"  # the notice needs both
        # Bad values are refused, like every other switch.
        assert HTTP.post(f"{base}/mock/control",
                          json={"apple_music_permission": "maybe"}).status_code == 400
        # back to the defaults for the other tests
        HTTP.post(f"{base}/mock/control", json={"apple_music_permission": None, "audio_reason": None})
        st = recv_until(ws, lambda m: m["type"] == "status" and m["apple_music_permission"] is None,
                        timeout=3)
        assert st["audio_reason"] is None


def test_disconnect_drops_clients_and_refuses_new_ones_for_a_while(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        recv(ws)
        assert HTTP.post(f"{base}/mock/control", json={"disconnect_ms": 800}).status_code == 200
        with pytest.raises(Exception):  # closed by the mock
            for _ in range(200):
                recv(ws, timeout=2)
    with pytest.raises(Exception):  # refused while "offline"
        with open_ws(mock) as ws:
            recv(ws, timeout=2)
    time.sleep(1.0)
    with open_ws(mock) as ws:  # back
        assert recv(ws)["type"] == "track"


def test_health_identifies_the_mock_as_afterglow(mock):
    r = HTTP.get(f"http://127.0.0.1:{mock}/health")
    assert r.status_code == 200 and r.json() == {"app": "afterglow", "mock": True}


def test_view_backgrounds_logic_without_server():
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    st = feed.State(track=0)
    m = st.settings_msg()
    assert {k: m[k] for k in feed.VIEW_BACKGROUND_DEFAULTS} == {
        "kinetic_background": "black", "constellation_background": "black", "ribbon_background": "black",
        "neon_background": "black", "cascade_background": "black", "album_background": "color",
        "lens_background": "black", "glass_background": "black"}
    assert st.set_settings({"neon_background": "art", "bubbles_background": "color",
                            "album_background": "white"}) == ["album_background"]
    m = st.settings_msg()
    assert (m["neon_background"], m["bubbles_background"], m["album_background"]) == ("art", "color", "color")


def test_view_backgrounds_over_control(mock):
    base = f"http://127.0.0.1:{mock}"
    r = HTTP.post(f"{base}/mock/control", json={"constellation_background": "color"})
    assert r.status_code == 200 and r.json()["constellation_background"] == "color"
    assert HTTP.post(f"{base}/mock/control", json={"constellation_background": "rainbow"}).status_code == 400
    HTTP.post(f"{base}/mock/control", json={"constellation_background": "black"})


def test_view_look_options_logic_without_server():
    """Each view's own look options: the same list, defaults and rules as the backend."""
    sys.path.insert(0, str(ROOT / "mock"))
    import feed

    from afterglow.viewoptions import VIEW_OPTION_DEFAULTS

    st = feed.State(track=0)
    m = st.settings_msg()
    assert {k: m[k] for k in VIEW_OPTION_DEFAULTS} == VIEW_OPTION_DEFAULTS
    assert sorted(st.set_settings({"album_layout": "card", "lens_highlight": "#a0b0c0", "neon_wash": False,
                                   "ribbon_trail": "huge", "aura_pulse": "no"})) == ["aura_pulse", "ribbon_trail"]
    m = st.settings_msg()
    assert (m["album_layout"], m["lens_highlight"], m["neon_wash"]) == ("card", "#a0b0c0", False)
    assert (m["ribbon_trail"], m["aura_pulse"]) == ("normal", True)
    assert "aura" in feed.VIEWS and "glass" in feed.VIEWS


def test_view_look_options_over_control(mock):
    base = f"http://127.0.0.1:{mock}"
    r = HTTP.post(f"{base}/mock/control", json={"kinetic_card": "always"})
    assert r.status_code == 200 and r.json()["kinetic_card"] == "always"
    assert HTTP.post(f"{base}/mock/control", json={"kinetic_card": "sometimes"}).status_code == 400
    HTTP.post(f"{base}/mock/control", json={"kinetic_card": "off"})


def test_translated_mock_track_and_lyrics_extra_setting(mock):
    base = f"http://127.0.0.1:{mock}"
    with open_ws(mock) as ws:
        first = [recv(ws) for _ in range(6)]
        assert first[1]["translation_lang"] is None and first[1]["roman_lang"] is None
        assert first[3]["lyrics_extra"] == "off"

        ws.send(json.dumps({"v": 1, "type": "set_settings", "settings": {
            "lyrics_extra": "translation"}}))
        s = recv_until(ws, lambda m: m["type"] == "settings")
        assert s["lyrics_extra"] == "translation"

        r = HTTP.post(f"{base}/mock/control", json={"track": 3, "lyrics_extra": "roman"})
        assert r.status_code == 200 and r.json()["lyrics_extra"] == "roman"
        lyr = recv_until(ws, lambda m: m["type"] == "lyrics" and m["track_id"] == "a1c0de000004")
        assert lyr["translation_lang"] == "en" and lyr["roman_lang"] == "ja-Latn"
        assert lyr["word_synced"] is True
        sung = [ln for ln in lyr["lines"] if ln["text"]]
        gaps = [ln for ln in lyr["lines"] if not ln["text"]]
        assert sung and all(ln.get("translation") and ln.get("roman") for ln in sung)
        assert all("roman" in w for ln in sung for w in ln["words"])
        assert gaps and all("translation" not in ln and "roman" not in ln for ln in gaps)

        assert HTTP.post(f"{base}/mock/control", json={"lyrics_extra": "both"}).status_code == 400
        HTTP.post(f"{base}/mock/control", json={"track": 0, "lyrics_extra": "off"})
