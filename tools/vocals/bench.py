"""Offline measurement on the two generated fixtures only. Never imports the tap."""

import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import wave

import numpy as np

from .dsp import METHODS, RATE, processor
from .models import CACHE, weights
from .songs import SONGS, song

OUT = Path(__file__).with_name("clips")
ALL = (*METHODS, "harmo")


def write_clip(name, x, rate=RATE):
    OUT.mkdir(exist_ok=True)
    with wave.open(str(OUT / f"{name}.wav"), "wb") as file:
        file.setparams((2, 2, rate, 0, "NONE", ""))
        file.writeframes(np.rint(np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())


def quality(y, music, voice):
    # Joint projection reduces bias from correlations between lead and band.
    ref = np.stack([music.ravel(), voice.ravel()]).astype(float)
    band, vocal = np.linalg.solve(ref @ ref.T, ref @ y.ravel())
    error = np.mean((y - music)**2)
    return {
        "voice_drop_db": round(float(-20*np.log10(max(abs(vocal), 1e-9))), 2),
        "band_retained_pct": round(float(100*band), 2),
        "backing_sdr_db": round(float(10*np.log10(np.mean(music**2)/max(error, 1e-18))), 2),
    }


class Harmo:
    def __init__(self):
        from harmochrono.separation import MusicSeparator
        weights("harmo")  # validate pinned graph, no automatic download
        self.model = MusicSeparator(CACHE / "harmo.onnx", threads=2, device="cpu")
        self.delay = self.model.algorithmic_delay_samples

    def process(self, x, level):
        v, b = self.model.step_10ms(x)
        return b + level*v


def gpu_time():
    # Cumulative engine time for this specific process, not desktop utilization.
    cmd = r"""$c=(Get-Counter '\GPU Engine(*)\Running Time' -ErrorAction SilentlyContinue).CounterSamples
if (!$c) {exit 1}
$sum=($c | Where-Object InstanceName -like 'pid_%d_*' | Measure-Object RawValue -Sum).Sum
[long]$sum""" % os.getpid()
    result = subprocess.run(["powershell.exe", "-NoProfile", "-Command", cmd], capture_output=True)
    if result.returncode == 0:
        return int(result.stdout.strip()) / 10000


def run(method, tests):
    import psutil

    process = psutil.Process()
    print(f"{method} PID {os.getpid()}", file=sys.stderr, flush=True)
    # Read input into memory before timing. Use a fresh process per method.
    rate = 48000 if method == "harmo" else RATE
    packet = rate // 100
    callbacks = []
    cpu = wall = seconds = 0
    scores = {}
    for name in SONGS:
        music, vocals = tests[name]
        x = music + vocals
        dsp = Harmo() if method == "harmo" else processor(method)
        delay = dsp.delay
        padded = np.pad(x, ((0, delay + (-(len(x)+delay) % packet)), (0, 0)))
        output = np.empty_like(padded)
        start = time.perf_counter()
        c0 = time.process_time()
        for i in range(0, len(padded), packet):
            t = time.perf_counter()
            output[i:i+packet] = dsp.process(padded[i:i+packet], 0)
            callbacks.append(1000 * (time.perf_counter()-t))
        cpu += time.process_time() - c0
        wall += time.perf_counter() - start
        seconds += len(padded)/rate
        y = output[delay:delay+len(x)]
        write_clip(f"{name}-{method}", y, rate)
        scores[name] = quality(y, music, vocals)
        del dsp
    return dict(method=method, scores=scores, core_pct=round(cpu*100/seconds, 2),
                realtime_factor=round(wall/seconds, 4),
                p95_ms=round(float(np.percentile(callbacks, 95)), 3),
                peak_mib=round(process.memory_info().peak_wset/2**20, 1),
                delay_ms=round(delay*1000/rate, 3), gpu_engine_ms=gpu_time())


def comparisons():
    import soundfile as sf
    from scipy.signal import resample_poly

    for name in SONGS:
        parts = []
        for method in ("before", *ALL):
            audio, rate = sf.read(OUT / f"{name}-{method}.wav", dtype="float32")
            if rate != RATE:
                audio = resample_poly(audio, 147, 160, axis=0)
            if method == "before":
                sf.write(OUT / f"{name}-before.flac", audio, RATE)
            parts.extend([audio, np.zeros((RATE//2, 2), "f")])
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(RATE),
                        "-ac", "2", "-i", "-", "-b:a", "192k", str(OUT / f"{name}-compare.mp3")],
                       input=np.concatenate(parts).astype("<f4").tobytes(), check=True)


if __name__ == "__main__":
    if len(sys.argv) == 2:
        print(json.dumps(run(sys.argv[1], np.load(io.BytesIO(sys.stdin.buffer.read())))))
    else:
        from scipy.signal import resample_poly

        fixtures = {name: np.stack(song(name)) for name in SONGS}
        for name, stems in fixtures.items():
            write_clip(f"{name}-before", stems.sum(axis=0))
        for method in ALL:
            data = io.BytesIO()
            np.savez(data, **{name: resample_poly(x, 160, 147, axis=1) if method == "harmo" else x
                              for name, x in fixtures.items()})
            subprocess.run([sys.executable, "-m", "tools.vocals.bench", method],
                           env={**os.environ, "OPENBLAS_NUM_THREADS": "1"}, input=data.getvalue(), check=True)
        comparisons()
