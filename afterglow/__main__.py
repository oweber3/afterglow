"""Run Afterglow: python -m afterglow [--host H] [--port P] [--config PATH] [--open] [--verbose]"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import ipaddress
import logging
import sys
import webbrowser

import uvicorn

from . import platform as plat
from .config import Config, resolve_config_path
from .engine import Engine
from .server import Hub, create_app, ws_protocol

log = logging.getLogger("afterglow")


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
        format="%(asctime)s %(levelname)-5s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    for noisy in ("asyncio", "PIL"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    plat.enable_dpi_awareness()
    with contextlib.suppress(KeyboardInterrupt):
        sys.exit(asyncio.run(main(args)))


if __name__ == "__main__":
    run()
