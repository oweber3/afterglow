"""Audio-thread loop, shared by the standalone slider and generated probe."""

from collections import deque
from contextlib import ExitStack
import time

import numpy as np

from .dsp import RATE, processor
from .windows import Bridge, PEAK_LIMIT, packet, protected


def wait_for_music(tap, running):
    deadline = time.monotonic() + 3
    while running() and time.monotonic() < deadline:
        x = tap.read()
        if len(x) and np.max(np.abs(x)) > .0001:
            return
        time.sleep(.002)
    raise RuntimeError("No player audio available. Left the original playing.")


def run(session, method, level, running, notify, stats=None):
    """Callbacks are nonblocking. The audio thread never touches the window."""
    model = processor(method)
    # WASAPI packets can vary in length. Keep each input peak until its
    # delayed audio has played, even if the next packets are very short.
    peaks = deque()
    frames = 0
    bridge = Bridge()
    if not running():
        return
    master = session.master()
    with bridge.capture(session.pid):
        wait_for_music(bridge, running)
        with protected(session) as (guard, guard_pid), ExitStack() as audio:
            # The guard may have taken time to start. Drop queued dry samples
            # and the mixer transition. Never scale a pre-transition packet.
            settled = time.monotonic() + .1
            last_signal = last_tick = time.monotonic()
            playing = False
            while running():
                now = time.monotonic()
                if now - last_tick > .4 or now - last_signal > (1.2 if playing else .6):
                    raise RuntimeError("Player signal lost or processing too slow.")
                if guard.poll() is not None:
                    raise RuntimeError("Sound recovery stopped.")
                block = bridge.read()
                if not len(block):
                    time.sleep(.002)
                    continue
                last_tick = now
                if guard.stdin.write(b".") != 1:
                    raise RuntimeError("Sound recovery unavailable.")
                if now < settled:
                    continue
                mix = packet(block)
                if np.max(np.abs(mix)) > .0001:
                    last_signal = now
                elif not playing:
                    continue
                if not playing:
                    # ExitStack closes the render stream before restoring the player.
                    audio.enter_context(bridge.output(session.device))
                    notify(guard_pid)
                    playing = True
                    gaps = bridge.dll.captureGaps()
                    start, total = now, 0
                y = model.process(mix, level())
                session.check()
                if master.GetMute() or not np.isfinite(y).all():
                    raise RuntimeError("Player muted or invalid audio.")
                if time.monotonic() - last_tick > .2:
                    raise RuntimeError("Audio processing stalled.")
                # The session gain was already applied by Windows. Keep extra
                # headroom and never let an estimate boost a quiet block.
                while peaks and peaks[0][0] <= frames - model.delay:
                    peaks.popleft()
                frames += len(mix)
                peaks.append((frames, np.max(np.abs(mix))))
                ceiling = min(PEAK_LIMIT, master.GetMasterVolume(), max(p for _, p in peaks)*1.5)
                padding = bridge.write(np.clip(y, -ceiling, ceiling))
                if stats is not None:
                    stats(bridge.dll.captureGaps()-gaps, bridge.dll.renderGaps(), padding)
                total += len(y)
                if now-start > 1:
                    if bridge.dll.captureGaps() - gaps > 2 or bridge.dll.renderGaps() > 3:
                        raise RuntimeError("Audio interrupted too often. Try again under lighter load.")
                    if total / RATE < (now-start) - .12:
                        raise RuntimeError("Cannot keep up with live playback.")
                    start, total = now, 0
