"""Run Afterglow: python -m afterglow [--host H] [--port P] [--config PATH] [--open] [--verbose]"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import ipaddress
import logging
import logging.handlers
import os
import queue
import sys
from pathlib import Path
import webbrowser

import uvicorn

from . import platform as plat
from .config import Config, resolve_config_path
from .engine import Engine
from .server import Hub, create_app, ws_protocol

log = logging.getLogger("afterglow")

LOG_FORMAT = "%(asctime)s %(levelname)-5s %(name)s: %(message)s"
# The installed app sets AFTERGLOW_LOG_FILE (electron/lib/backend.js backendLogPath):
# its output otherwise goes nowhere when the app is opened from Finder or Start.
LOG_FILE_ENV = "AFTERGLOW_LOG_FILE"
LOG_FILE_MAX_BYTES = 1_000_000
LOG_FILE_BACKUPS = 2  # backend.log.1, backend.log.2


class LogFile:
    """The log file, written on a background thread: the root logger gets a
    QueueHandler (no file I/O on the event loop) and a QueueListener thread
    writes and rotates the file. close() flushes and stops it."""

    def __init__(self, file_handler: logging.Handler) -> None:
        self.file_handler = file_handler
        q: queue.SimpleQueue[logging.LogRecord] = queue.SimpleQueue()
        self.queue_handler = logging.handlers.QueueHandler(q)
        self.listener = logging.handlers.QueueListener(q, file_handler, respect_handler_level=True)
        self.listener.start()
        logging.getLogger().addHandler(self.queue_handler)

    def close(self) -> None:
        logging.getLogger().removeHandler(self.queue_handler)
        self.listener.stop()  # writes what is queued, then ends the thread
        self.file_handler.close()


def add_log_file(path: str | os.PathLike[str] | None) -> LogFile | None:
    """Also write the log to `path`, rotated at LOG_FILE_MAX_BYTES. Nothing
    for an empty path; a file that can't be opened is reported and skipped."""
    if not path:
        return None
    try:
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(
            path, maxBytes=LOG_FILE_MAX_BYTES, backupCount=LOG_FILE_BACKUPS, encoding="utf-8")
    except OSError as e:
        log.warning("cannot write the log file %s (%s)", path, e)
        return None
    handler.setFormatter(logging.Formatter(LOG_FORMAT, datefmt="%Y-%m-%d %H:%M:%S"))
    return LogFile(handler)


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


async def main(args: argparse.Namespace) -> int:
    config = Config(resolve_config_path(args.config))
    log.info("settings: %s", config.path)
    host = args.host or config.data["host"]
    port = args.port or int(config.data["port"])
    if not _is_loopback(host):
        log.warning("listening on %s: other devices on your network can reach Afterglow", host)

    hub = Hub()
    engine = Engine(config, hub.broadcast)
    app = create_app(engine, hub, host, port)
    server = uvicorn.Server(uvicorn.Config(
        app, host=host, port=port, log_level="warning", ws_ping_interval=20, ws=ws_protocol(),
    ))

    url = f"http://{'127.0.0.1' if host in ('0.0.0.0', '::') else host}:{port}/"
    engine_task = asyncio.create_task(engine.run())
    log.info("Afterglow running at %s  (Ctrl+C to stop)", url)
    if args.open:
        webbrowser.open(url)
    try:
        await server.serve()
    finally:
        engine_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await engine_task
    if not server.started:
        log.error("could not start the server on %s:%s (is the port already in use?)", host, port)
        return 1
    return 0


def run() -> None:
    if sys.platform == "darwin" and len(sys.argv) > 1 and sys.argv[1] == "--macos-script-host":
        # A frozen build's AppleScript helper (afterglow/platform/macos/script_host.py).
        from .platform.macos.script_host import main as script_host

        script_host()
        return
    parser = argparse.ArgumentParser(prog="afterglow")
    parser.add_argument("--host", help="override config.json host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, help="override config.json port (default 8765)")
    parser.add_argument("--config", help="config.json to use (default: the repo root; the installed app: "
                        "%%APPDATA%%/Afterglow/config.json, on a Mac ~/Library/Application Support/"
                        "Afterglow/config.json; also AFTERGLOW_CONFIG)")
    parser.add_argument("--open", action="store_true", help="open the test page in your browser")
    parser.add_argument("--verbose", "-v", action="store_true", help="log every timing sample")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        with contextlib.suppress(AttributeError, ValueError):
            stream.reconfigure(encoding="utf-8", errors="replace")
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format=LOG_FORMAT,
        datefmt="%H:%M:%S",
    )
    log_file = add_log_file(os.environ.get(LOG_FILE_ENV))
    if log_file:
        log.info("backend starting (log file %s)", os.environ[LOG_FILE_ENV])
    for noisy in ("asyncio", "PIL"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    plat.enable_dpi_awareness()
    try:
        with contextlib.suppress(KeyboardInterrupt):
            sys.exit(asyncio.run(main(args)))
    finally:
        if log_file:
            log_file.close()


if __name__ == "__main__":
    run()
