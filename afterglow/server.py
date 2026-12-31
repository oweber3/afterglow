"""HTTP + WebSocket server (FastAPI)."""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import logging
import os
import re
import sys
import threading
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import __version__, platform as _platform
from .audiofeed import FEED, AppAudioFeed
from .platform.base import AudioUnavailable  # noqa: F401  (raised here and by afterglow.audio)
from .engine import Engine
from .lights.controller import LightsController
from .lights.model import Connector
from .protocol import audio_capture_msg, lights_settings_fields

log = logging.getLogger(__name__)

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
ART_NAME = re.compile(r"^[0-9a-f]{12}\.jpg$")
CSP_HEADER = "Content-Security-Policy"
TOPICS = {"debug", "lights"}
BUILD_ID_ENV = "AFTERGLOW_BUILD_ID"


def _build_id() -> str:
    env = os.environ.get(BUILD_ID_ENV, "").strip()
    if env:
        return env
    if getattr(sys, "frozen", False):
        try:
            st = Path(sys.executable).stat()
            return f"frozen:{__version__}:{st.st_mtime_ns}:{st.st_size}"
        except OSError:
            return f"frozen:{__version__}"
    package = Path(__file__).resolve().parent
    root = str(package.parent)
    newest = 0
    for source in package.rglob("*.py"):
        try:
            newest = max(newest, source.stat().st_mtime_ns // 1_000_000)
        except OSError:
            continue
    return f"source:{__version__}:{root.lower() if os.name == 'nt' else root}:{newest}"


AudioStreamFactory = Callable[[], AsyncIterator[dict[str, Any]]]
# Loading the audio module (numpy, OpenBLAS) normally takes well under a second.
AUDIO_LOAD_TIMEOUT_S = 15.0
STDIN_PROBE_S = 0.5
# A client whose send takes longer than this has stopped reading.
SEND_TIMEOUT_S = 2.0
# A failed audio stream is retried after this wait, doubled per failure up to
# the maximum: a transient failure must not disable the beat effects until the
# backend restarts (AG16).
AUDIO_RETRY_MIN_S = 2.0
AUDIO_RETRY_MAX_S = 30.0


class NoCacheStaticFiles(StaticFiles):
    """web/ with `Cache-Control: no-cache`: the browser revalidates every
    time (cheap: ETag / Last-Modified give a 304), so an updated view is
    picked up at once instead of after Chromium's heuristic cache expires.

    `csp` (view_csp) goes with a look's page. The debug page at /test/ keeps
    none: it is a developer's tool with its own inline script."""

    def __init__(self, *, csp: str | None = None, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.csp = csp

    async def get_response(self, path: str, scope: Any) -> Any:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response

    def file_response(self, full_path, stat_result, scope, status_code=200):
        response = super().file_response(full_path, stat_result, scope, status_code)
        # Starlette has resolved aliases and directory indexes. Decide from
        # that file, including for HEAD and cache revalidation (304).
        served = Path(full_path)
        if self.csp and served.suffix.casefold() == ".html":
            relative = served.relative_to(Path(self.directory).resolve())
            if relative.parts[0].casefold() == "views":
                response.headers[CSP_HEADER] = self.csp
        return response


def stdin_read_pending(timeout_s: float = STDIN_PROBE_S) -> bool:
    """Windows: True if a thread of this process is blocked reading a stdin pipe
    (electron/backend_guard.py does that); loading numpy's OpenBLAS then hangs.
    The probe itself lives in afterglow/platform/windows/process.py; on other
    platforms this is always False."""
    return _platform.stdin_read_pending(timeout_s)


def import_audio_stream() -> AudioStreamFactory:
    """The audio module's `audio_stream`. Runs on the import thread only."""
    from .audio import audio_stream

    return audio_stream


class AudioImport:
    """The one `import afterglow.audio` this process runs.

    Loading the module can hang for good (stdin_read_pending says why). Every
    attempt used to start its own daemon thread, so a retry left one more
    thread blocked in the import: four fault injections, four blocked workers
    (AG16). Every caller now shares the one attempt. A retry while it is still
    running waits on it instead of starting another, and the factory a stuck
    import eventually returns serves every call from then on.

    A failed import is not remembered: the next call tries again (the thread is
    gone, so that starts a new, harmless one).
    """

    def __init__(self, importer: Callable[[], AudioStreamFactory] | None = None) -> None:
        """`importer`: what to run on the thread (the real import by default;
        tests pass one that blocks)."""
        self._importer = importer
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._factory: AudioStreamFactory | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._waiter: asyncio.Future[AudioStreamFactory] | None = None

    @property
    def loading(self) -> bool:
        """Is the import still running? (It may never finish: then this stays True.)"""
        thread = self._thread
        return thread is not None and thread.is_alive()

    async def load(self, timeout_s: float) -> AudioStreamFactory:
        factory = self._factory
        if factory is not None:
            return factory
        loop = asyncio.get_running_loop()
        with self._lock:
            factory = self._factory
            if factory is not None:  # the import finished while we waited for the lock
                return factory
            waiter = self._waiter
            if waiter is None or waiter.done() or self._loop is not loop:
                # One waiter per loop: every caller of this attempt shares it.
                waiter = self._waiter = loop.create_future()
                self._loop = loop
                waiter.add_done_callback(_quiet)
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._work, name="afterglow-audio-import",
                                                daemon=True)
                self._thread.start()
        try:
            return await asyncio.wait_for(asyncio.shield(waiter), timeout_s)
        except asyncio.TimeoutError:
            raise AudioUnavailable(
                f"loading the audio module took over {timeout_s:.0f} s") from None

    def _work(self) -> None:
        """The import thread: the attempt every caller waits on."""
        try:
            factory = (self._importer or import_audio_stream)()
        except BaseException as e:  # noqa: BLE001 (reported to the callers waiting for it)
            ok, value = False, e
        else:
            ok, value = True, factory
            self._factory = factory
        loop, waiter = self._loop, self._waiter
        if loop is None or waiter is None:
            return
        with contextlib.suppress(RuntimeError):  # the loop may be gone by now
            loop.call_soon_threadsafe(_settle, waiter, ok, value)


def _settle(waiter: asyncio.Future[AudioStreamFactory], ok: bool, value: Any) -> None:
    if waiter.done():
        return
    if ok:
        waiter.set_result(value)
    else:
        waiter.set_exception(value)


def _quiet(waiter: asyncio.Future[AudioStreamFactory]) -> None:
    """A waiter whose callers all gave up must not warn when it settles."""
    if not waiter.cancelled():
        waiter.exception()


_AUDIO_IMPORT = AudioImport()


async def load_audio_stream(timeout_s: float = AUDIO_LOAD_TIMEOUT_S) -> AudioStreamFactory:
    """Import afterglow.audio on a daemon thread and return its audio_stream.

    Refuses (AudioUnavailable) when stdin_read_pending(): see there. Raises
    AudioUnavailable if the import doesn't finish in time; the import itself
    keeps running on its one thread (AudioImport), so a retry waits on it
    rather than starting another.
    """
    if await asyncio.to_thread(stdin_read_pending):
        raise AudioUnavailable(
            "stdin is a pipe that another thread is blocked reading (electron/backend_guard.py); "
            "loading the audio library now would hang the server")
    return await _AUDIO_IMPORT.load(timeout_s)


def ws_protocol() -> Any:
    """uvicorn's WebSocket protocol, fixed for a shutdown race.

    When the server stops (Ctrl+C, or the desktop app quitting) uvicorn
    sends every open WebSocket a close frame. A client that started closing
    a moment earlier (a view window closing with the app) makes that raise
    InvalidState, which aborts uvicorn's shutdown half-way: the remaining
    connections are then cancelled and logged as "Exception in ASGI
    application" / CancelledError. Such a connection is already closing, so
    the error is ignored. Falls back to uvicorn's default ("auto") if its
    internals differ from what this expects.
    """
    try:
        from uvicorn.protocols.websockets.websockets_sansio_impl import WebSocketsSansIOProtocol
        from websockets.exceptions import InvalidState
    except ImportError:
        return "auto"

    class Protocol(WebSocketsSansIOProtocol):  # type: ignore[misc, valid-type]
        def shutdown(self) -> None:
            try:
                super().shutdown()
            except InvalidState:
                self.transport.close()  # the client was already closing it

    return Protocol


def _dumps(msg: dict[str, Any]) -> str:
    return json.dumps(msg, separators=(",", ":"))


class Hub:
    """Connected WebSocket clients and their optional topic subscriptions."""

    def __init__(self) -> None:
        self.clients: dict[WebSocket, set[str]] = {}
        self._busy: set[WebSocket] = set()  # clients with a stream frame still being sent
        self._pending: set[asyncio.Task[None]] = set()
        self._listeners: list[Callable[[], None]] = []
        self.lights: LightsController | None = None
        self._last_lights_settings: dict[str, Any] | None = None

    def on_clients_changed(self, listener: Callable[[], None]) -> None:
        self._listeners.append(listener)

    def _notify(self) -> None:
        for listener in self._listeners:
            try:
                listener()
            except Exception:
                log.exception("client listener failed")

    def add(self, ws: WebSocket) -> None:
        self.clients[ws] = set()
        self._notify()

    def remove(self, ws: WebSocket) -> None:
        if self.clients.pop(ws, None) is not None:
            self._busy.discard(ws)
            self._notify()

    def wire_message(self, msg: dict[str, Any]) -> dict[str, Any]:
        if self.lights is not None and msg["type"] == "settings":
            return msg | lights_settings_fields(self.lights.config.data)
        return msg

    def config_changed(self, settings_message: Callable[[], dict[str, Any]]) -> None:
        if self.lights is None:
            return
        self.lights.settings_changed()
        if lights_settings_fields(self.lights.config.data) != self._last_lights_settings:
            # The engine broadcasts regular settings changes itself. Check
            # again after it has had a chance to send that message. A file
            # edit that changes only lights settings still needs a broadcast.
            async def send_if_needed() -> None:
                assert self.lights is not None
                if lights_settings_fields(self.lights.config.data) != self._last_lights_settings:
                    await self.broadcast(settings_message())

            task = asyncio.create_task(send_if_needed())
            self._pending.add(task)
            task.add_done_callback(self._pending.discard)

    async def broadcast(self, msg: dict[str, Any], topic: str | None = None) -> None:
        if self.lights is not None and msg["type"] == "settings":
            self._last_lights_settings = lights_settings_fields(self.lights.config.data)
        msg = self.wire_message(msg)
        if not self.clients:
            return
        text = _dumps(msg)
        targets = [ws for ws, subs in self.clients.items() if topic is None or topic in subs]
        results = await asyncio.gather(
            *(asyncio.wait_for(ws.send_text(text), SEND_TIMEOUT_S) for ws in targets),
            return_exceptions=True)
        for ws, res in zip(targets, results):
            if isinstance(res, asyncio.TimeoutError):
                # Not reading: drop it rather than stall everyone. Its page
                # reconnects and gets a fresh snapshot.
                log.warning("closing a WebSocket client that stopped reading")
                self.remove(ws)
                task = asyncio.create_task(self._close(ws))
                self._pending.add(task)
                task.add_done_callback(self._pending.discard)
            elif isinstance(res, Exception):
                self.remove(ws)

    @staticmethod
    async def _close(ws: WebSocket) -> None:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(ws.close(code=1011), SEND_TIMEOUT_S)

    def send_stream(self, msg: dict[str, Any]) -> None:
        """Send a frame of a high-rate stream (audio) to every client without
        waiting. A client still busy with the previous frame skips this one,
        so a slow client loses frames instead of queueing them or holding up
        the others."""
        if not self.clients:
            return
        text = _dumps(msg)
        for ws in list(self.clients):
            if ws in self._busy:
                continue
            self._busy.add(ws)
            task = asyncio.create_task(self._send_frame(ws, text))
            self._pending.add(task)
            task.add_done_callback(self._pending.discard)

    async def _send_frame(self, ws: WebSocket, text: str) -> None:
        try:
            await ws.send_text(text)
        except Exception:
            self.remove(ws)
        finally:
            self._busy.discard(ws)


class AudioPump:
    """Runs the audio stream while at least one client is connected and
    audio is enabled, and broadcasts its frames.

    A failed stream is logged once and retried after a growing wait: a
    transient failure (a driver restarting, a busy device) used to disable the
    beat effects until the backend restarted (AG16). While it is failing,
    `status.audio` is "unavailable" and `status.audio_reason` says why.
    """

    def __init__(self, hub: Hub, enabled: Callable[[], bool],
                 stream_factory: AudioStreamFactory | None = None,
                 active: Callable[[], bool] | None = None,
                 listener: Callable[[dict[str, Any] | None], None] | None = None,
                 wanted: Callable[[], bool] | None = None,
                 tempo_hint: Callable[[], float | None] | None = None) -> None:
        """`stream_factory` None = load afterglow.audio when first needed.

        `active` (optional): whether anything needs audio right now. It is
        passed to a stream factory that accepts an `active` argument (the real
        one does), which then releases the capture while it returns False.

        `listener` (optional) gets every frame the screens get (None when the
        stream stops), and `wanted` says it needs the stream even with no
        client connected: the lights following the beat.

        `tempo_hint` (optional): the current song's listed tempo (BPM or
        None), passed to a stream factory that accepts a `tempo_hint` argument."""
        self.hub = hub
        self.enabled = enabled
        self.stream_factory = stream_factory
        self.active = active
        self.listener = listener
        self.wanted = wanted
        self.tempo_hint = tempo_hint
        self.failed = False  # the last attempt failed
        self.reason: str | None = None  # why, in the user's words (status.audio_reason)
        self._retry_delay = AUDIO_RETRY_MIN_S
        self._task: asyncio.Task[None] | None = None

    @property
    def running(self) -> bool:
        return self._task is not None and not self._task.done()

    def update(self) -> None:
        """Start or stop to match the clients and the config."""
        want = (bool(self.hub.clients) or bool(self.wanted and self.wanted())) and self.enabled()
        if want and not self.running:
            self._task = asyncio.create_task(self._run(), name="afterglow-audio")
        elif not want and self.running:
            assert self._task is not None
            self._task.cancel()
            self._task = None
            self._tell(None)

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._tell(None)

    def _tell(self, msg: dict[str, Any] | None) -> None:
        if self.listener is not None:
            try:
                self.listener(msg)
            except Exception:  # the lights must never stop the screens' audio
                log.exception("audio listener failed")

    async def _run(self) -> None:
        while True:
            try:
                await self._stream()
                return  # the stream ended on its own; the next update() restarts it
            except asyncio.CancelledError:
                log.info("audio: stopped")
                raise
            except AudioUnavailable as e:
                self._fail(f"audio unavailable: {e}",
                           f"Afterglow can't record system audio ({e}), so the glow can't follow the beat.")
            except Exception:
                self._fail("audio capture failed",
                           "Recording system audio failed, so the glow can't follow the beat.")
            await asyncio.sleep(self._retry_delay)
            self._retry_delay = min(AUDIO_RETRY_MAX_S, self._retry_delay * 2)

    def _fail(self, message: str, reason: str) -> None:
        """One failed attempt: logged the first time in a row (a retry every
        few seconds must not fill the log), with the reason for the user."""
        if not self.failed:
            log.error("%s; retrying (audio stays unavailable until it works)", message, exc_info=True)
        else:
            log.debug("%s (retrying)", message)
        self.failed = True
        self.reason = reason

    async def _stream(self) -> None:
        if self.stream_factory is None:
            self.stream_factory = await load_audio_stream()
        kwargs: dict[str, Any] = {}
        if self.active is not None and _accepts(self.stream_factory, "active"):
            kwargs["active"] = self.active
        if self.tempo_hint is not None and _accepts(self.stream_factory, "tempo_hint"):
            kwargs["tempo_hint"] = self.tempo_hint
        stream_gen = self.stream_factory(**kwargs)
        async with contextlib.aclosing(stream_gen) as stream:
            async for msg in stream:
                if self.failed:
                    self.failed = False
                    self.reason = None
                    self._retry_delay = AUDIO_RETRY_MIN_S
                    log.info("audio: running again")
                self.hub.send_stream(msg)
                self._tell(msg)


def _accepts(factory: Any, name: str) -> bool:
    try:
        return name in inspect.signature(factory).parameters
    except (TypeError, ValueError):
        return False


def create_app(engine: Engine, hub: Hub, host: str, port: int,
               audio_stream_factory: AudioStreamFactory | None = None,
               audio_feed: AppAudioFeed | None = None,
               audio_from_app: bool | None = None,
               lights_connector: Connector | None = None,
               tempo_hints: Any = None) -> FastAPI:
    """`audio_feed`: where `/audio-in` samples go (default: the process-wide
    afterglow.audiofeed.FEED, which the macOS audio source reads).
    `audio_from_app`: whether this platform's audio comes from that feed
    (default: ask the platform); then `status.audio` is "unavailable" while no
    desktop app feeds it."""
    feed = FEED if audio_feed is None else audio_feed
    fed_by_app = _platform.audio_from_app() if audio_from_app is None else audio_from_app
    # Audio is captured only while a song is loaded: with nothing playing
    # (track null) the capture is released and no `audio` messages are sent.
    lights = LightsController(engine.config, engine.art_dir.parent,
                              lambda msg: hub.broadcast(msg, "lights"), lights_connector)
    # One beat for the screens and the lights: every frame goes to both, and
    # the lights keep the audio running while they follow the beat.
    # The song's listed tempo (Deezer) helps the beat clock find the beat
    # (afterglow/tempolookup.py); asked only while the audio runs.
    if tempo_hints is None:
        from .tempolookup import TempoHints
        tempo_hints = TempoHints(lambda: engine.track)
    pump = AudioPump(hub, lambda: engine.config.audio_enabled, audio_stream_factory,
                     active=lambda: engine.track is not None,
                     listener=lights.set_audio, wanted=lights.wants_audio, tempo_hint=tempo_hints)
    hub.on_clients_changed(pump.update)
    engine.add_config_listener(pump.update)

    def audio_state() -> str:
        if not engine.config.audio_enabled:
            return "off"
        if pump.failed or (fed_by_app and not feed.available):
            return "unavailable"
        return "on"

    def audio_reason() -> str | None:
        """Why `status.audio` is "unavailable", in the user's words (AG20): the
        log and the docs had the only explanation of a Mac that gives no system
        audio."""
        if audio_state() != "unavailable":
            return None
        if fed_by_app:
            if feed.state == "denied":
                return ("macOS hasn't allowed Afterglow to record system audio, so the glow can't follow the "
                        'beat. Allow Afterglow under System Settings > Privacy & Security > Screen & System '
                        'Audio Recording ("System Audio Recording Only"), then reopen Afterglow.')
            if feed.state == "failed":
                return ("Recording system audio failed, so the glow can't follow the beat. "
                        "Reopen Afterglow to try again.")
            if not feed.connected:
                return ("System audio comes from the Afterglow app, which isn't connected, so the glow can't "
                        "follow the beat. Start Afterglow from the app rather than the command line.")
        return pump.reason or "Afterglow can't record system audio, so the glow can't follow the beat."

    engine.audio_state = audio_state
    engine.audio_reason = audio_reason
    hub.lights = lights
    engine.lights_playback = lights.set_playback
    engine.add_config_listener(lambda: hub.config_changed(engine._settings_msg))
    if sys.platform == "darwin" and os.environ.get("AFTERGLOW_KARAOKE_HELPER"):
        from .karaoke import desktop_karaoke

        processed = False

        async def show_karaoke(msg):
            nonlocal processed
            on = msg["state"] == "on"
            if on != processed:
                processed = on
                # The existing loopback hears the output. Flush old samples
                # and predictions at handoff, and never shift the beat twice.
                feed.discontinuity()
                lights.set_audio(None)
            await hub.broadcast(msg, None)

        engine.karaoke = desktop_karaoke(show_karaoke, engine.config.data["karaoke_singer_level"],
                                         engine.config.set_karaoke_singer_level)

    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        if engine.karaoke is not None:
            engine.karaoke.start()
        lights.start()
        pump.update()  # the lights may follow the beat before any screen connects
        try:
            yield
        finally:
            if engine.karaoke is not None:
                await engine.karaoke.close()
            await lights.stop()
            await pump.stop()
            if hasattr(tempo_hints, "aclose"):
                await tempo_hints.aclose()

    app = FastAPI(title="Afterglow", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.state.audio = pump
    app.state.audio_feed = feed

    # An edit on disk does not change the code this process loaded.
    build_id = _build_id()

    @app.get("/health")
    async def health() -> dict[str, Any]:
        # Lets the desktop app tell an Afterglow backend (and its build) from
        # another program or older version that happens to use the port.
        return {"app": "afterglow", "version": __version__, "build": build_id}

    @app.get("/")
    async def root() -> RedirectResponse:
        # The development test page; the installed app ships without it
        # (packaging/webdata.py), and then a look is what is there to show.
        if (WEB_DIR / "test" / "index.html").is_file():
            return RedirectResponse("/test/")
        return RedirectResponse("/views/kinetic/")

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

    @app.get("/motion/{name}")
    async def motion(name: str) -> FileResponse:
        # Unofficial motion artwork. Only a plain file name listed in the cache
        # index is served (engine.motion_file checks), and only while the
        # setting is on. FileResponse answers Range requests (video seeking).
        path = engine.motion_file(name)
        if path is None:
            raise HTTPException(404)
        # The name is per album and variant and its file is never rewritten
        # while listed, so it can be cached for a long time.
        return FileResponse(path, media_type="video/mp4",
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
        try:
            snap = [hub.wire_message(msg) for msg in engine.snapshot()]
            for msg in snap:
                await ws.send_text(_dumps(msg))
            hub.add(ws)
            # Anything that changed while the snapshot was being sent was
            # broadcast before this client joined: send the current state.
            for i, msg in enumerate(engine.snapshot()):
                msg = hub.wire_message(msg)
                # [2] is playback: always sent fresh (its timestamp differs anyway).
                if i == 2 or msg != snap[i]:
                    await ws.send_text(_dumps(msg))
            while True:
                raw = await ws.receive_text()
                await handle_client_message(engine, hub, ws, raw)
        except WebSocketDisconnect:
            pass
        finally:
            hub.remove(ws)

    @app.websocket("/audio-in")
    async def audio_in(ws: WebSocket) -> None:
        # The desktop app's system audio (macOS): see afterglow/audiofeed.py
        # and README "Audio from the desktop app".
        origin = ws.headers.get("origin")
        if not origin_allowed(origin, host, port):
            log.warning("refused audio feed from origin %s", origin)
            await ws.close(code=1008)
            return
        await ws.accept()
        wanted: asyncio.Queue[bool] = asyncio.Queue()
        handle = feed.attach(wanted.put_nowait)

        async def tell() -> None:
            while True:
                on = await wanted.get()
                await ws.send_text(_dumps(audio_capture_msg(on)))

        teller = asyncio.create_task(tell(), name="afterglow-audio-in")
        try:
            while True:
                msg = await ws.receive()
                if msg["type"] == "websocket.disconnect":
                    break
                if msg.get("bytes"):
                    feed.push(msg["bytes"])
                elif msg.get("text"):
                    handle_audio_in_text(feed, msg["text"])
        except WebSocketDisconnect:
            pass
        finally:
            feed.detach(handle)
            teller.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await teller

    app.mount("/", NoCacheStaticFiles(directory=WEB_DIR, html=True,
                                      csp=view_csp(host, port)), name="web")
    return app


# Dev only: extra browser origins allowed to connect, comma-separated exact
# origins (e.g. "http://127.0.0.1:5173" for a page served by another local dev
# server). Empty by default. README "Security".
DEV_ORIGINS_ENV = "AFTERGLOW_DEV_ORIGINS"


def _host_in_url(host: str) -> str:
    return f"[{host}]" if ":" in host and not host.startswith("[") else host


def _websocket_sources(host: str, port: int) -> list[str]:
    """The WebSocket origins a view may connect to: this server's, and the
    loopback ones (any port) that client.js follows from a ?ws= value.

    No IPv6 literal here: Chromium refuses `[::1]` in a source ("contains an
    invalid source", the browser logs it), and 'self' already covers a page
    served on an IPv6 address.
    """
    sources = []
    for scheme in ("ws", "wss"):
        if ":" not in host:
            sources.append(f"{scheme}://{host}:{port}")
        for loopback in ("127.0.0.1", "localhost"):
            sources.append(f"{scheme}://{loopback}:*")
    return sources


def view_csp(host: str, port: int) -> str:
    """The Content-Security-Policy served with a look's page (AG82).

    Built from what the views in web/ actually load, because a policy that
    blocks a look is worse than none: no page asks for another origin. The
    scripts, styles, fonts and the word/place tables are this server's own
    files; a cover is /art/<file>.jpg and motion artwork /motion/<file>.mp4;
    the pictures a look draws come from a data: URL (web/shared/tokens.css,
    web/views/aura/card.js) or, art from a canvas, a blob: one. The only
    connection that is not a plain fetch is the backend's WebSocket
    (web/shared/client.js).

    `frame-ancestors`: the desktop app's windows are file:// pages and show a
    look inside one (electron/settings/renderer/settings.mjs, the home window's
    live preview), so those stay allowed and no website can frame a look.
    """
    connect = " ".join(["'self'", *_websocket_sources(host, port)])
    return "; ".join((
        "default-src 'none'",
        "script-src 'self'",  # module scripts from this server; no look has an inline script
        "style-src 'self' 'unsafe-inline'",  # views add <style> and style attributes at run time
        "img-src 'self' data: blob:",
        "font-src 'self'",  # web/shared/fonts/
        "media-src 'self' blob:",  # motion artwork's mp4
        f"connect-src {connect}",
        "frame-ancestors 'self' file:",
        "base-uri 'none'",
        "form-action 'none'",
    ))


def origin_allowed(origin: str | None, host: str, port: int,
                   extra: str | None = None) -> bool:
    """Allow non-browser clients (no Origin) and this backend's own pages.

    A browser page may connect only if it was served by this server:
    http://127.0.0.1:<port>, http://localhost:<port>, http://[::1]:<port> or
    the configured host:port. Pages on other local ports (another local web
    app) and on the internet are refused. `extra` (default: the
    AFTERGLOW_DEV_ORIGINS environment variable) adds exact origins, for
    development only.
    """
    if origin is None:
        return True
    own = {f"http://{h}:{port}" for h in ("127.0.0.1", "localhost", "[::1]", _host_in_url(host))}
    if origin in own:
        return True
    if extra is None:
        extra = os.environ.get(DEV_ORIGINS_ENV, "")
    allowed = {o.strip().rstrip("/") for o in extra.split(",") if o.strip()}
    return origin in allowed


def handle_audio_in_text(feed: AppAudioFeed, raw: str) -> None:
    """A text message from the desktop app on /audio-in (`audio_capture_state`)."""
    try:
        msg = json.loads(raw)
        kind = msg.get("type")
    except (ValueError, AttributeError):
        return
    if kind == "audio_capture_state" and isinstance(msg.get("state"), str):
        feed.set_state(msg["state"])


async def handle_client_message(engine: Engine, hub: Hub, ws: WebSocket, raw: str) -> None:
    try:
        msg = json.loads(raw)
        kind = msg.get("type")
    except (ValueError, AttributeError):
        return
    if kind == "control":
        # Runs in the background: this client's next message isn't held up
        # by a slow player, and the polling loop never waits on it.
        engine.request_control(msg.get("action"), msg.get("position_ms"), level=msg.get("level"))
    elif kind == "set_settings":
        await engine.set_settings(msg.get("settings"))
    elif kind == "set_karaoke" and engine.karaoke is not None:
        await engine.karaoke.request(msg.get("enabled"), msg.get("singer_level"))
    elif kind == "set_offset":
        try:
            value = int(msg["lyrics_offset_ms"])
        except (KeyError, TypeError, ValueError):
            return
        await engine.set_lyrics_offset(value)
    elif kind == "subscribe":
        topics = msg.get("topics")
        if isinstance(topics, list) and ws in hub.clients:
            previous = hub.clients[ws]
            current = {t for t in topics if isinstance(t, str) and t in TOPICS}
            hub.clients[ws] = current
            if "lights" in current - previous and hub.lights is not None:
                await ws.send_text(_dumps(hub.lights.message))
    elif kind == "lights_action" and hub.lights is not None:
        hub.lights.request(msg)
