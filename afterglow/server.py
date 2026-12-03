"""HTTP + WebSocket server (FastAPI)."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .engine import Engine

log = logging.getLogger(__name__)

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
ART_NAME = re.compile(r"^[0-9a-f]{12}\.jpg$")
TOPICS = {"debug"}


class Hub:
    """Connected WebSocket clients and their optional topic subscriptions."""

    def __init__(self) -> None:
        self.clients: dict[WebSocket, set[str]] = {}

    async def broadcast(self, msg: dict[str, Any], topic: str | None = None) -> None:
        if not self.clients:
            return
        text = json.dumps(msg, separators=(",", ":"))
        targets = [ws for ws, subs in self.clients.items() if topic is None or topic in subs]
        results = await asyncio.gather(*(ws.send_text(text) for ws in targets), return_exceptions=True)
        for ws, res in zip(targets, results):
            if isinstance(res, Exception):
                self.clients.pop(ws, None)


_LOCAL_ORIGIN = re.compile(r"^https?://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$")


def origin_allowed(origin: str | None, host: str, port: int) -> bool:
    """Allow non-browser clients (no Origin) and pages served from this PC.

    Pages on any local port are fine (e.g. a dev server for a view); pages
    from the internet are refused.
    """
    if origin is None:
        return True
    return bool(_LOCAL_ORIGIN.match(origin)) or origin == f"http://{host}:{port}"


def create_app(engine: Engine, hub: Hub, host: str, port: int) -> FastAPI:
    app = FastAPI(title="Afterglow", docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/")
    async def root() -> RedirectResponse:
        return RedirectResponse("/test/")

    @app.get("/art/{name}")
    async def art(name: str) -> FileResponse:
        if not ART_NAME.match(name):
            raise HTTPException(404)
        path = engine.art_dir / name
        if not path.is_file():
            raise HTTPException(404)
        # Content-addressed file name, so it can be cached forever.
        return FileResponse(path, media_type="image/jpeg",
                            headers={"Cache-Control": "public, max-age=31536000, immutable"})

    @app.websocket("/ws")
    async def ws_endpoint(ws: WebSocket) -> None:
        # Browsers send Origin on WebSocket handshakes; refuse other websites
        # so a page on the internet can't talk to this local server.
        origin = ws.headers.get("origin")
        if not origin_allowed(origin, host, port):
            log.warning("refused WebSocket from origin %s", origin)
            await ws.close(code=1008)
            return
        await ws.accept()
        for msg in engine.snapshot():
            await ws.send_text(json.dumps(msg, separators=(",", ":")))
        hub.clients[ws] = set()
        try:
            while True:
                raw = await ws.receive_text()
                await handle_client_message(engine, hub, ws, raw)
        except WebSocketDisconnect:
            pass
        finally:
            hub.clients.pop(ws, None)

    app.mount("/", StaticFiles(directory=WEB_DIR, html=True), name="web")
    return app


async def handle_client_message(engine: Engine, hub: Hub, ws: WebSocket, raw: str) -> None:
    try:
        msg = json.loads(raw)
        kind = msg.get("type")
    except (ValueError, AttributeError):
        return
    if kind == "set_offset":
        try:
            value = int(msg["lyrics_offset_ms"])
        except (KeyError, TypeError, ValueError):
            return
        await engine.set_lyrics_offset(value)
    elif kind == "subscribe":
        topics = msg.get("topics")
        if isinstance(topics, list):
            hub.clients[ws] = {t for t in topics if t in TOPICS}
