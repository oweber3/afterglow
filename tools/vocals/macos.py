"""macOS lab. A private process tap supplies 10 ms stereo packets over a local socket."""

from contextlib import contextmanager
from pathlib import Path
import socket
import subprocess
import tempfile
import time

import numpy as np

from .dsp import RATE, open_processor
from .mac_build import APP

FRAMES = RATE // 100
PACKET = FRAMES * 2 * 4
BUNDLES = {"Apple Music": "com.apple.Music", "Spotify": "com.spotify.client"}
ERRORS = {
    b"P": "Play the selected desktop app on your Mac's default stereo output.",
    b"T": "Cannot open a process tap. Check System Audio Recording permission for Vocal Level Tap.",
    b"F": "The private tap needs 44.1 or 48 kHz stereo audio.",
    b"S": "No player signal. Check playback and System Audio Recording permission.",
    b"C": "Player or speaker changed. Check the default output and restart Vocal Level.",
    b"L": "Audio processing fell behind. Stopped to release the player.",
}


@contextmanager
def output():
    import sounddevice as sd

    # PortAudio does the output conversion. Never reconfigure the physical device.
    stream = sd.OutputStream(samplerate=RATE, channels=2, dtype="float32",
                             blocksize=FRAMES, latency=.04,
                             extra_settings=sd.CoreAudioSettings(change_device_parameters=False))
    try:
        stream.start()
        yield stream
    finally:
        try:
            stream.abort()  # discard queued audio before releasing the tap
        finally:
            stream.close()


@contextmanager
def helper(player, running):
    if not APP.is_dir():
        raise FileNotFoundError(APP)
    # Launch Services makes the signed app responsible for audio permission.
    # The temporary directory is mode 0700. The socket has no file contents.
    with tempfile.TemporaryDirectory(prefix="ag-tap-", dir="/tmp") as tmp, \
            socket.socket(socket.AF_UNIX) as server:
        path = str(Path(tmp) / "tap")
        server.bind(path)
        server.listen(1)
        server.settimeout(.1)
        launch = subprocess.Popen(["/usr/bin/open", "-W", "-n", "-g", str(APP),
                                   "--args", path, BUNDLES[player]])
        try:
            deadline = time.monotonic() + 10
            while running():
                try:
                    conn, _ = server.accept()
                except socket.timeout:
                    if launch.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("Vocal Level Tap did not start. Rebuild it on this Mac.")
                    continue
                with conn:
                    conn.settimeout(.1)
                    yield conn
                return
            yield None
        finally:
            # EOF tells the helper to stop the IOProc and destroy the tap. The
            # launcher is separate from the app and may still be waiting on TCC.
            try:
                launch.wait(timeout=2)
            except subprocess.TimeoutExpired:
                launch.terminate()
                launch.wait(timeout=2)


def receive(conn, size, running, timeout):
    deadline = time.monotonic() + timeout
    data = bytearray()
    while len(data) < size:
        if not running():
            return None
        if time.monotonic() >= deadline:
            raise RuntimeError("The audio helper stopped responding.")
        try:
            part = conn.recv(size - len(data))
        except socket.timeout:
            continue
        if not part:
            raise RuntimeError("The audio helper closed.")
        data.extend(part)
    return bytes(data)


def expect(conn, codes, running, timeout):
    tag = receive(conn, 1, running, timeout)
    if tag is not None and tag not in codes:
        raise RuntimeError(ERRORS.get(tag, "Unexpected message from the audio helper."))
    return tag


def process(conn, model, level, running, notify):
    resampler = None
    # The unmuted signal check must succeed AND output must start before GO.
    if not expect(conn, b"R", running, 45):
        return
    with output() as stream:
        if not running():
            return
        conn.sendall(b"G")
        started = False
        pending = []
        silence = underruns = queued = 0
        format_tag = None
        while running():
            tag = expect(conn, b"DH", running, 3 if not started else .6)
            if not tag:
                return
            if format_tag and tag != format_tag:
                raise RuntimeError(ERRORS[b"C"])
            format_tag = tag
            raw = receive(conn, PACKET if tag == b"D" else 480 * 8, running, .5)
            if raw is None:
                return
            x = np.frombuffer(raw, dtype="<f4").reshape(-1, 2)
            if not np.isfinite(x).all():
                raise RuntimeError("Invalid audio input.")
            silence = silence + 1 if np.max(np.abs(x)) < .0001 else 0
            if silence >= (120 if started else 40):
                raise RuntimeError(ERRORS[b"S"])
            if tag == b"H":
                if resampler is None:
                    import soxr
                    resampler = soxr.ResampleStream(48000, RATE, 2, quality="HQ")
                x = resampler.resample_chunk(x)
                if not len(x):
                    conn.sendall(b"+")
                    continue
            y = model.process(x, level())
            if y.shape != x.shape or not np.isfinite(y).all():
                raise RuntimeError("Invalid separator output.")
            pending.append(np.clip(y, -.5, .5))
            queued += len(y)
            if started or queued >= 4 * FRAMES:
                if not running():
                    return
                missed = stream.write(pending[0] if started else np.concatenate(pending))
                pending.clear()
                queued = 0
                if not started:
                    notify(None)
                    started = True
                elif missed:
                    underruns += 1
                    if underruns > 3:
                        raise RuntimeError(ERRORS[b"L"])
            # One credit at a time. A hung output or dead UI cannot keep a tap muted.
            conn.sendall(b"+")


def run(player, method, level, running, notify):
    import soxr  # Load before the helper can mute. The private device may use 48 kHz.

    with open_processor(method) as model:
        model.process(np.zeros((FRAMES, 2), "f"), level())  # warm up before any mute
        if not running():
            return
        with helper(player, running) as conn:
            if conn is not None:
                process(conn, model, level, running, notify)
