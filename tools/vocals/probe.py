"""Windows lab test. Quiet generated tones only. Results contain numbers, never PCM."""

import argparse
from contextlib import contextmanager
import os
import subprocess
import sys
import time

import numpy as np
import psutil

from .dsp import RATE
from .live import run
from .windows import Bridge, TRIM, recover, sessions

MODULE = "tools.vocals.probe"
CARRIER = 800
SIDE = 1600
DECOY = 2300


def signal():
    # Center carrier + independent side carrier and periodic timing marker.
    t = np.arange(RATE // 2) / RATE
    mid = .002 * np.sin(2*np.pi*CARRIER*t)
    side = .0015 * np.sin(2*np.pi*SIDE*t)
    marker = np.random.default_rng(3).normal(0, .0015, 2205) * np.hanning(2205)
    side[:len(marker)] += marker
    return np.stack([mid + side, mid - side], axis=1), marker


def source(device, decoy):
    bridge = Bridge()
    x, _ = signal()
    if decoy:
        x = np.repeat((.001*np.sin(2*np.pi*DECOY*np.arange(len(x))/RATE))[:, None], 2, axis=1)
    with bridge.output(device):
        print(os.getpid(), flush=True)
        end = time.monotonic() + 60
        while time.monotonic() < end:
            for i in range(0, len(x), 441):
                bridge.write(x[i:i+441])


@contextmanager
def launch(*args):
    p = subprocess.Popen([sys.executable, "-m", MODULE, *args], stdout=subprocess.PIPE, text=True)
    try:
        line = p.stdout.readline()
        if not line:
            raise RuntimeError("Probe process did not start.")
        ids = [int(s) for s in line.split()]
        child = psutil.Process(ids[0])
        try:
            yield ids
        finally:
            if child.is_running():
                child.kill()
    finally:
        p.stdout.close()
        p.wait(6)


def amplitude(x, freq):
    if not len(x):
        return 0.
    return float(2 * abs(np.mean(x[:, 0] * np.exp(-2j*np.pi*freq*np.arange(len(x))/RATE))))


def measure(bridge, rec, seconds):
    capture, endpoint = [], []
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        block = bridge.read()
        while len(block):
            capture.append(block.copy())
            block = bridge.read()
        while rec._capture_available_frames():
            endpoint.append(rec.record(numframes=None))
        time.sleep(.002)
    # Ignore accumulated packets and transitions at the beginning.
    n = round((seconds - .25)*RATE)
    x, y = [np.concatenate(parts)[-n:] if parts else np.empty((0, 2)) for parts in (capture, endpoint)]
    for label, block in (("tap", x), ("endpoint", y)):
        print(label, len(block), *(f"{amplitude(block, f):.5g}" for f in (CARRIER, SIDE, DECOY)))
    return x, y


def marker_offset(x):
    from scipy.signal import correlate
    _, marker = signal()
    peak = np.argmax(correlate(x[:, 0]-x[:, 1], marker, mode="valid"))
    return (peak - len(x)) / RATE


def probe(speaker, method, failure, level):
    import soundcard as sc
    import scipy.signal  # do not stall a live measurement on a first import
    from pycaw.api.audioclient import ISimpleAudioVolume

    device = sc.get_speaker(speaker) if speaker else sc.default_speaker()
    endpoint = next(m for m in sc.all_microphones(include_loopback=True)
                    if m.id == device.id and m.isloopback)
    print(device.name, "center / side / distractor amplitudes")
    with launch("--tone", device.id) as (pid,), launch("--decoy", device.id):
        time.sleep(.2)
        session, = sessions(pid=pid)
        if not session.ready():
            raise RuntimeError("Generated player session is not ready")
        volume = session.control.QueryInterface(ISimpleAudioVolume)
        bridge = Bridge()
        with bridge.capture(pid), endpoint.recorder(RATE, channels=2, blocksize=RATE//4) as rec:
            print("original")
            dry, original = measure(bridge, rec, 1.3)
            assert amplitude(dry, CARRIER) > .0005 and amplitude(dry, DECOY) < .00005
            try:
                volume.SetMute(True, None)  # this probe's generated process ONLY
                print("session mute")
                muted, _ = measure(bridge, rec, .7)
                print("mute silences process tap:", amplitude(muted, CARRIER) < 1e-7)
            finally:
                volume.SetMute(False, None)
            print("restored")
            measure(bridge, rec, .7)
            with launch("--worker", str(pid), "--method", method, "--level", str(level)) as (worker, guard):
                print("processing", method)
                x, y = measure(bridge, rec, 2.5)
                assert session.gains() == (TRIM, TRIM)
                assert amplitude(x, DECOY) < TRIM*.00005
                assert amplitude(y, DECOY) > amplitude(original, DECOY)*.35
                assert amplitude(y, SIDE) > amplitude(original, SIDE)*.2
                if method == "center" and level == 0:
                    assert amplitude(y, CARRIER) < amplitude(original, CARRIER)*.1
                # Compare independent capture and render, then subtract dry offset.
                offset = marker_offset(y)-marker_offset(x) - (marker_offset(original)-marker_offset(dry))
                print("marker delay ms (approx)", round(((offset+.25) % .5-.25)*1000, 2))
                if failure == "both":
                    # Only ever kill the probe's own two children. Simulate the
                    # next launch with the generated source still playing.
                    recover()
                    assert session.gains() == (TRIM, TRIM)
                    psutil.Process(worker).suspend()
                    psutil.Process(guard).kill()
                victim = psutil.Process(guard if failure == "guard" else worker)
                start = time.perf_counter()
                victim.kill()
                if failure == "both":
                    victim.wait(2)
                    assert recover() == 1
                while session.gains() != (1., 1.) and time.perf_counter()-start < 3:
                    time.sleep(.005)
                print(f"kill {failure} to restore ms", round(1000*(time.perf_counter()-start), 2))
                assert session.gains() == (1., 1.)
                print("after crash")
                restored, output = measure(bridge, rec, .9)
                assert amplitude(restored, CARRIER) > .0005 and amplitude(output, CARRIER) > .0001


if __name__ == "__main__":
    sys.coinit_flags = 0

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--speaker")
    parser.add_argument("--method", default="center", choices=["center", "mask", "adaptive", "specialist"])
    parser.add_argument("--failure", default="worker", choices=["worker", "guard", "both"])
    parser.add_argument("--level", type=float, default=0., choices=[0., .5, 1.])
    parser.add_argument("--tone", help=argparse.SUPPRESS)
    parser.add_argument("--decoy", help=argparse.SUPPRESS)
    parser.add_argument("--worker", type=int, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.tone or args.decoy:
        import comtypes
        source(args.tone or args.decoy, bool(args.decoy))
    elif args.worker:
        if "--tone" not in psutil.Process(args.worker).cmdline():
            raise RuntimeError("Only the generated tone process may be probed")
        session, = sessions(pid=args.worker)
        padding = []

        def report(gaps, underruns, depth):
            padding.append(depth)
            if len(padding) % 100 == 0:
                print(f"capture gaps {gaps}, underruns {underruns}, median queued frames {np.median(padding)}",
                      file=sys.stderr, flush=True)
                padding.clear()

        try:
            run(session, args.method, lambda: args.level, lambda: True,
                lambda guard: print(os.getpid(), guard, flush=True), stats=report)
        except (BrokenPipeError, RuntimeError) as err:
            print(err, file=sys.stderr)
    else:
        probe(args.speaker, args.method, args.failure, args.level)
