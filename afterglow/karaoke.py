"""Karaoke state. The native Mac app owns all audio and muting.

The on/off switch lasts for one app session; how loud the singer is (0..100) is
remembered in config.json."""

import asyncio
from contextlib import suppress
import logging
import os
from pathlib import Path
import platform
from tempfile import TemporaryDirectory

from .protocol import karaoke_msg

log = logging.getLogger(__name__)
PERMISSION = ("Allow Afterglow Karaoke in System Settings → Privacy & Security → "
              "Screen & System Audio Recording, then turn Karaoke on again.")
AUTOMATION = ("Allow Afterglow to control Music in System Settings → Privacy & Security → "
              "Automation, then turn Karaoke on again.")
STOPPED = "Karaoke stopped. Turn it on to try again."
ERRORS = {
    "A": "Apple voice isolation could not start. Turn Karaoke on to try again.",
    "B": "Karaoke is busy. Turn it off in any other copy of Afterglow and try again.",
    "T": PERMISSION,
    "F": "Karaoke needs 44.1 or 48 kHz stereo output. Check your audio output and try again.",
    "O": "Karaoke could not open your audio output. Check the output and try again.",
    "L": "Karaoke could not keep up with playback. Turn it on to try again.",
}
RETRY = {"P", "S", "C"}
# macOS can answer a denied recording permission with silence instead of an error. Music
# that plays but was silent this many times in a row (4 s each), and never heard since the
# switch was turned on, means that.
SILENT_TRIES = 3
SINGER_LEVEL_MAX = 100
# A dragged slider sends many levels a second: config.json is written this long
# after the first of them, with the latest.
SAVE_DELAY_S = .5


class SingerLevel:
    """How loud the singer is, kept across helper restarts. `on_change` is the
    running helper's writer, called with the byte for each new level."""

    def __init__(self, value=0):
        self.value = value
        self.on_change = None

    @property
    def byte(self):
        # One byte, so there is nothing to frame: 0x80 | level (128..228).
        return bytes((0x80 | self.value,))

    def set(self, value):
        if value == self.value:
            return False
        self.value = value
        if self.on_change is not None:
            self.on_change()
        return True


async def probe(bundle):
    executable = bundle / "Contents/MacOS/AfterglowKaraoke"
    proc = await asyncio.create_subprocess_exec(
        executable, "--probe", stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        return await asyncio.wait_for(proc.wait(), 4) == 0
    finally:
        if proc.returncode is None:
            with suppress(ProcessLookupError):
                proc.kill()
            await proc.wait()


async def run_helper(bundle, playing, level=None):
    """A private socket grants permission to keep the tap alive. EOF releases it."""
    level = SingerLevel() if level is None else level
    with TemporaryDirectory(prefix="ag-karaoke-", dir="/tmp") as directory:
        path = str(Path(directory) / "tap")
        accepted = asyncio.get_running_loop().create_future()

        def connect(reader, writer):
            if accepted.done():
                writer.close()
            else:
                accepted.set_result((reader, writer))

        async with await asyncio.start_unix_server(connect, path=path, limit=256):
            launch = await asyncio.create_subprocess_exec(
                "/usr/bin/open", "-n", "-W", "-g", "-a", bundle, "--args", path,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
            )
            launched = asyncio.create_task(launch.wait())
            heartbeat = None
            try:
                done, _ = await asyncio.wait({accepted, launched}, timeout=35,
                                             return_when=asyncio.FIRST_COMPLETED)
                if accepted not in done:
                    return "T" if not done else "error"
                reader, writer = accepted.result()
                ready = await asyncio.wait_for(reader.readline(), 35)
                if ready != b"R\n":
                    return ready.decode("ascii").strip() or "error"
                # The level goes out with the go-ahead, so it applies from the first sample.
                writer.write(b"G" + level.byte)

                def send_level():
                    if not writer.is_closing():
                        writer.write(level.byte)

                level.on_change = send_level
                await writer.drain()

                async def keep_alive():
                    while True:
                        await asyncio.sleep(.15)
                        writer.write(b"+")
                        await writer.drain()

                heartbeat = asyncio.create_task(keep_alive())
                line = await asyncio.wait_for(reader.readline(), 2)
                if line.startswith(b"D "):
                    delay = int(line[2:])
                    if not 0 < delay < 1500:
                        return "error"
                    await playing(delay)
                    line = await reader.readline()
                return line.decode("ascii").strip() or "error"
            finally:
                level.on_change = None
                if heartbeat is not None:
                    heartbeat.cancel()
                    with suppress(asyncio.CancelledError, OSError):
                        await heartbeat
                if accepted.done() and not accepted.cancelled():
                    _, writer = accepted.result()
                    writer.close()
                    with suppress(OSError, asyncio.TimeoutError):
                        await asyncio.wait_for(writer.wait_closed(), .3)
                accepted.cancel()
                # The socket is the helper's lifetime, not the Launch Services
                # launcher. A pending unmuted permission dialog may outlive open.
                try:
                    await asyncio.wait_for(asyncio.shield(launched), 1)
                except asyncio.TimeoutError:
                    with suppress(ProcessLookupError):
                        launch.terminate()
                    await launched


class Karaoke:
    def __init__(self, send, availability, render, *, retry=1., level=None, save=None,
                 save_delay=SAVE_DELAY_S):
        self._level = SingerLevel() if level is None else level
        self._save = save
        self._save_delay = save_delay
        self._saved = self._level.value
        self._saver = None
        self._flush = asyncio.Event()
        self._send = send
        self._probe = availability
        self._render = render
        self._retry = retry
        self._changed = asyncio.Event()
        self._track = None
        self._job = None
        self._worker = None
        self._closed = False
        self._music_denied = False
        self._heard = False
        self._silent = 0
        self.available = self.enabled = False
        self.delay = 0
        self.error = None
        self._last = None

    @property
    def message(self):
        if self.error:
            state = "error"
        elif not self.enabled:
            state = "off"
        elif self.delay:
            state = "on"
        elif self._job is not None:
            state = "starting"
        else:
            state = "waiting"
        return karaoke_msg(self.available, self.enabled, state, self.error,
                           self._track if self.delay else None, self.delay, self._level.value)

    async def _publish(self):
        msg = self.message
        if msg != self._last:
            self._last = msg
            await self._send(msg)

    def _interrupt(self):
        self.delay = 0
        if self._job is not None and not self._job.done() and not self._job.cancelling():
            self._job.cancel()
        self._changed.set()

    @property
    def singer_level(self):
        return self._level.value

    def _set_singer_level(self, level):
        """A whole number, clamped to 0..100; anything else is ignored. The
        audio keeps running: only the running helper is told."""
        if type(level) is not int:
            return False
        if not self._level.set(max(0, min(SINGER_LEVEL_MAX, level))):
            return False
        self._save_soon()
        return True

    def _save_soon(self):
        if self._save is not None and self._saver is None:
            self._saver = asyncio.create_task(self._save_level(), name="afterglow-karaoke-save")

    async def _save_level(self):
        try:
            with suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self._flush.wait(), self._save_delay)
            while self._saved != self._level.value:
                value = self._level.value
                try:
                    await asyncio.to_thread(self._save, value)
                except OSError as e:  # the live level still works
                    log.error("could not save the singer level: %s", e)
                    return
                self._saved = value
        finally:
            self._saver = None

    async def request(self, enabled=None, singer_level=None):
        """A client's set_karaoke: either part may be left out, and each is checked
        on its own. A level on its own never changes the switch."""
        if self._closed:
            return
        changed = self._set_singer_level(singer_level)
        if not self.available or type(enabled) is not bool:
            if changed:
                await self._publish()
            return
        if enabled and self._music_denied:
            await self._automation_error()
            return
        if enabled != self.enabled or self.error:
            self.enabled = enabled
            self.error = None
            self._heard = False
            self._silent = 0
            self._interrupt()
            await self._publish()
        elif changed:
            await self._publish()

    async def _automation_error(self):
        self.enabled = False
        self.error = AUTOMATION
        self._interrupt()
        await self._publish()

    async def media(self, track, *, restart=False, permission_denied=False):
        self._music_denied = permission_denied
        if permission_denied and self.enabled:
            self._track = None
            await self._automation_error()
            return
        if self._track != track or restart:
            self._track = track
            self._interrupt()
            await self._publish()

    async def _on_audio(self, delay):
        self.delay = delay
        self._heard = True
        await self._publish()

    def start(self):
        self._worker = asyncio.create_task(self._work(), name="afterglow-karaoke")

    async def close(self):
        self._closed = True
        self.enabled = False
        self._interrupt()
        if self._worker is not None:
            await self._worker
        # Don't lose a level still waiting to be saved (or one that failed to save).
        self._flush.set()
        if self._saved != self._level.value:
            self._save_soon()
        if self._saver is not None:
            await self._saver

    async def _work(self):
        try:
            self.available = await self._probe()
        except (OSError, asyncio.TimeoutError):
            log.debug("Karaoke availability check failed", exc_info=True)
        await self._publish()
        while not self._closed and self.available:
            self._changed.clear()
            if not self.enabled or self._track is None:
                await self._changed.wait()
                continue

            self._job = asyncio.create_task(self._render(self._on_audio))
            await self._publish()
            try:
                result = await self._job
            except asyncio.CancelledError:
                if asyncio.current_task().cancelling():
                    raise
                result = "C"
            except (OSError, ValueError, asyncio.TimeoutError):
                log.debug("Karaoke helper stopped", exc_info=True)
                result = "error"
            self._job = None
            self.delay = 0
            if result == "S" and not self._heard:
                self._silent += 1
                if self._silent >= SILENT_TRIES:
                    result = "T"
            if not self._changed.is_set() and result not in RETRY:
                self.enabled = False
                self.error = ERRORS.get(result, STOPPED)
            await self._publish()
            if result in RETRY and not self._changed.is_set():
                with suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(self._changed.wait(), self._retry)


def desktop_karaoke(send, singer_level=0, save_singer_level=None):
    """The app passes a bundle path. Terminal-only backends can opt in explicitly."""
    folder = os.environ.get("AFTERGLOW_KARAOKE_HELPER")
    version = platform.mac_ver()[0].split(".")
    if not folder or tuple(map(int, version[:2])) < (14, 2):
        return None
    bundle = Path(folder)
    if not (bundle / "Contents/MacOS/AfterglowKaraoke").is_file():
        return None
    level = SingerLevel(singer_level)
    return Karaoke(send, lambda: probe(bundle), lambda on_audio: run_helper(bundle, on_audio, level),
                   level=level, save=save_singer_level)
