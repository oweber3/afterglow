"""Mock Afterglow feed: plays back message format v1 over a WebSocket.

Same host/port/path as the real backend, so frontends can't tell the difference.
Standalone on purpose (doesn't import the backend).

    python mock/feed.py                 # ws://127.0.0.1:8765/ws
    python mock/feed.py --paused --track 1 --seek 20000 --offset 250

Controls: type a command + Enter in this terminal (see HELP), or use the args.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import struct
import sys
import threading
import time
import zlib
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import Response

HELP = """commands:  p pause/resume | s <sec> seek to sec | + / - seek +/-10s
           n next track | b previous track | o <ms> lyrics offset | h help | q quit"""

# --- made-up tracks with original lyrics (LRC) --------------------------------

TRACKS = [
    {
        "id": "mock-1", "title": "Paper Lanterns", "artist": "The Quiet Engines",
        "album": "Static Gardens", "duration_ms": 48000, "color": "#8a4fff",
        "palette": ["#8a4fff", "#4b2a99", "#d9b8ff"],
        "lrc": """
[00:02.00]Paper lanterns on the water tonight
[00:06.50]Drifting slowly out of reach
[00:11.00]Every little flame a borrowed light
[00:15.50]Whispering along the beach
[00:20.00]Hold on, hold on, the tide is turning
[00:25.00]Hold on, hold on, we're not done burning
[00:30.00]
[00:32.00]Morning will find us somewhere new
[00:37.00]Wearing the glow of what we knew
[00:43.00]Paper lanterns, fading through
""",
    },
    {
        "id": "mock-2", "title": "Neon Weather", "artist": "Marlow Vance",
        "album": "Low Orbit", "duration_ms": 40000, "color": "#ff9f1c",
        "palette": ["#ff9f1c", "#c4470a", "#ffe0a3"],
        "lrc": """
[00:01.50]Rain on the signs turns the street electric
[00:06.00]Puddles are painting the night in pink
[00:10.50]Nobody's rushing, nobody's restless
[00:15.00]We're just two shadows learning to blink
[00:20.00]Stay for the weather, stay for the glow
[00:25.50]Everything's softer when the lights hang low
[00:31.00]Neon weather, don't let go
""",
    },
]


def parse_lrc(text: str, duration_ms: int) -> list[dict]:
    rows = []
    for m in re.finditer(r"\[(\d+):(\d+(?:\.\d+)?)\](.*)", text):
        start = int((int(m.group(1)) * 60 + float(m.group(2))) * 1000)
        rows.append((start, m.group(3).strip()))
    rows.sort()
    lines = []
    for i, (start, txt) in enumerate(rows):
        end = rows[i + 1][0] if i + 1 < len(rows) else duration_ms
        if txt:  # empty LRC rows only mark where the previous line ends
            lines.append({"start_ms": start, "end_ms": end, "text": txt})
    return lines


def solid_png(hex_color: str, size: int = 64) -> bytes:
    r, g, b = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    row = b"\x00" + bytes((r, g, b)) * size
    raw = row * size

    def chunk(tag: bytes, data: bytes) -> bytes:
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw))
            + chunk(b"IEND", b""))


# --- shared playback state ---------------------------------------------------

def now_ms() -> int:
    return int(time.time() * 1000)


class Player:
    def __init__(self, index: int, paused: bool, seek_ms: int, offset_ms: int):
        self.index = index % len(TRACKS)
        self.playing = not paused
        self.base_pos = seek_ms
        self.base_at = now_ms()
        self.offset_ms = offset_ms
        self.version = 0  # bumps on any state change so the sender loop pushes

    @property
    def spec(self) -> dict:
        return TRACKS[self.index]

    def position(self) -> int:
        if not self.playing:
            return self.base_pos
        return self.base_pos + (now_ms() - self.base_at)

    def _rebase(self, pos: int | None = None) -> None:
        self.base_pos = self.position() if pos is None else pos
        self.base_at = now_ms()

    def seek(self, ms: int) -> None:
        self._rebase(max(0, min(ms, self.spec["duration_ms"] - 1)))
        self.version += 1

    def toggle(self) -> None:
        self._rebase()
        self.playing = not self.playing
        self.version += 1

    def goto(self, delta: int) -> None:
        self.index = (self.index + delta) % len(TRACKS)
        self.base_pos, self.base_at, self.playing = 0, now_ms(), True
        self.version += 1

    def tick_end(self) -> None:
        """Auto-advance when the track runs out."""
        if self.playing and self.position() >= self.spec["duration_ms"]:
            self.goto(1)

    # -- message builders (format v1) --
    def track_msg(self) -> dict:
        s = self.spec
        return {"v": 1, "type": "track", "track": {
            "id": s["id"], "title": s["title"], "artist": s["artist"], "album": s["album"],
            "duration_ms": s["duration_ms"], "art_url": f"{ART_BASE}/art/{s['id']}.png",
            "color": s["color"], "palette": s["palette"], "source_app": "Mock Feed"}}

    def lyrics_msg(self) -> dict:
        s = self.spec
        return {"v": 1, "type": "lyrics", "track_id": s["id"], "status": "synced",
                "lines": parse_lrc(s["lrc"], s["duration_ms"]), "plain": None}

    def playback_msg(self) -> dict:
        return {"v": 1, "type": "playback", "track_id": self.spec["id"], "playing": self.playing,
                "position_ms": self.position(), "sampled_at_ms": now_ms()}

    def settings_msg(self) -> dict:
        return {"v": 1, "type": "settings", "lyrics_offset_ms": self.offset_ms}


ART_BASE = ""  # set in main(): http://host:port
player: Player
clients: set[WebSocket] = set()
loop: asyncio.AbstractEventLoop

@asynccontextmanager
async def lifespan(_app):
    task = asyncio.create_task(broadcaster())
    yield
    task.cancel()


app = FastAPI(lifespan=lifespan)


@app.get("/art/{name}.png")
def art(name: str):
    for t in TRACKS:
        if t["id"] == name:
            return Response(solid_png(t["color"]), media_type="image/png")
    return Response(status_code=404)


async def send_all(*msgs: dict) -> None:
    for ws in list(clients):
        try:
            for m in msgs:
                await ws.send_text(json.dumps(m))
        except Exception:
            clients.discard(ws)


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    clients.add(ws)
    try:
        for m in (player.settings_msg(), player.track_msg(), player.lyrics_msg(), player.playback_msg()):
            await ws.send_text(json.dumps(m))
        while True:
            await ws.receive_text()  # ignore client messages; detects disconnects
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)


async def broadcaster() -> None:
    seen, last_track, last_offset, last_sent = player.version, player.index, player.offset_ms, 0.0
    while True:
        await asyncio.sleep(0.1)
        player.tick_end()
        msgs = []
        if player.index != last_track:
            last_track = player.index
            msgs += [player.track_msg(), player.lyrics_msg()]
        if player.offset_ms != last_offset:
            last_offset = player.offset_ms
            msgs.append(player.settings_msg())
        changed = player.version != seen
        # state changes push immediately; otherwise a steady 1 Hz sample
        if changed or msgs or time.time() - last_sent >= 1.0:
            seen = player.version
            last_sent = time.time()
            msgs.append(player.playback_msg())
            await send_all(*msgs)


def run_command(line: str) -> bool:
    """Returns False to quit."""
    parts = line.strip().split()
    if not parts:
        return True
    c, arg = parts[0].lower(), (parts[1] if len(parts) > 1 else None)
    if c == "q":
        return False
    if c == "p":
        player.toggle()
    elif c == "n":
        player.goto(1)
    elif c == "b":
        player.goto(-1)
    elif c == "+":
        player.seek(player.position() + 10000)
    elif c == "-":
        player.seek(player.position() - 10000)
    elif c == "s" and arg:
        player.seek(int(float(arg) * 1000))
    elif c == "o" and arg:
        player.offset_ms = int(arg)
    else:
        print(HELP)
        return True
    print(f"[{player.spec['title']}] {'playing' if player.playing else 'paused'} at {player.position() / 1000:.1f}s, offset {player.offset_ms}ms")
    return True


def stdin_thread(server: uvicorn.Server) -> None:
    for line in sys.stdin:
        try:
            if not run_command(line):
                server.should_exit = True  # only 'q' quits; stdin EOF just ends the controls
                return
        except ValueError:
            print(HELP)


def main() -> None:
    global ART_BASE, player
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--paused", action="store_true", help="start paused")
    ap.add_argument("--track", type=int, default=0, help="starting track index (0 or 1)")
    ap.add_argument("--seek", type=int, default=0, help="starting position, ms")
    ap.add_argument("--offset", type=int, default=0, help="lyrics_offset_ms")
    a = ap.parse_args()

    ART_BASE = f"http://{a.host}:{a.port}"
    player = Player(a.track, a.paused, a.seek, a.offset)

    config = uvicorn.Config(app, host=a.host, port=a.port, log_level="warning")
    server = uvicorn.Server(config)

    if sys.stdin and sys.stdin.isatty():
        threading.Thread(target=stdin_thread, args=(server,), daemon=True).start()
    print(f"Mock feed on ws://{a.host}:{a.port}/ws\n{HELP}")
    server.run()


if __name__ == "__main__":
    main()
