"""Compare registered DSP methods offline using the two bundled synthetic FLACs."""

import argparse
import json
from pathlib import Path
import subprocess
import sys
from time import perf_counter

import numpy as np

from .bench import OUT, quality
from .dsp import RATE, open_processor
from .songs import SONGS, song

PACKET = RATE // 100
# The coherence metric in bench.quality uses the same amplitude floor.
MIN_AMPLITUDE = 1e-9


def fixture(name):
    import soundfile as sf

    path = OUT / f"{name}-before.flac"
    mix, rate = sf.read(path, dtype="float32", always_2d=True)
    backing, _ = song(name, with_vocals=False)
    if rate != RATE or mix.shape != backing.shape:
        raise ValueError(f"Unexpected sample rate or shape in {path.name}")
    intro = 4 * round(RATE * 60 / SONGS[name][1])
    if not np.allclose(mix[:intro], backing[:intro], rtol=0, atol=1 / 32768 + 1e-7):
        raise ValueError(f"Backing disagrees with the instrumental intro in {path.name}")
    return mix, backing, mix - backing


def render(method, audio):
    with open_processor(method) as dsp:
        delay = dsp.delay
        frames = len(audio)
        flush = delay + (-(frames + delay) % PACKET)
        padded = np.pad(audio, ((0, flush), (0, 0)))
        output = np.empty_like(padded)
        times = np.empty(len(padded) // PACKET)
        start = perf_counter()
        for packet, offset in enumerate(range(0, len(padded), PACKET)):
            begin = perf_counter()
            end = offset + PACKET
            result = dsp.process(padded[offset:end], 0.)
            if result.shape != (PACKET, 2):
                raise ValueError(f"{method} returned a packet of shape {result.shape}")
            output[offset:end] = result
            times[packet] = perf_counter() - begin
        elapsed = perf_counter() - start
        stats = {
            "delay_samples": delay,
            "delay_ms": delay * 1000 / RATE,
            "p95_ms": float(1000 * np.percentile(times, 95)),
            "realtime_factor": elapsed / (len(padded) / RATE),
        }
        if method == "apple":
            stats["apple_mode"] = "high_quality_voice" if dsp.model.high_quality else "voice"
    aligned = output[delay:delay + frames]
    if not np.isfinite(aligned).all():
        raise ValueError(f"{method} returned non-finite audio")
    return aligned, stats


def amplitude_ratio(signal, reference):
    return float(np.sqrt(np.mean(np.square(signal, dtype=np.float64)) /
                         np.mean(np.square(reference, dtype=np.float64))))


def measure(method, mix, backing, voice):
    output, stats = render(method, mix)
    backing_only, _ = render(method, backing)
    scores = quality(output, backing, voice)
    # This counts any output change due to adding voice, including shifted or
    # decorrelated leakage and changes to the backing caused by the processor.
    scores["differential_residual"] = amplitude_ratio(output - backing_only, voice)
    scores["backing_only_mono_pct"] = 100 * amplitude_ratio(
        backing_only.mean(axis=1), backing.mean(axis=1))
    scores["backing_only_side_pct"] = 100 * amplitude_ratio(
        backing_only[:, 0] - backing_only[:, 1], backing[:, 0] - backing[:, 1])
    return output, {**stats, **scores}


def relative(candidate, reference):
    # Positive dB and a ratio above 1 mean less residual on the candidate.
    coherent_db = candidate["voice_drop_db"] - reference["voice_drop_db"]
    differential = (max(reference["differential_residual"], MIN_AMPLITUDE) /
                    max(candidate["differential_residual"], MIN_AMPLITUDE))
    return {
        "coherent_residual_ratio": 10 ** (coherent_db / 20),
        "coherent_improvement_db": coherent_db,
        "differential_residual_ratio": differential,
        "differential_improvement_db": float(20 * np.log10(differential)),
    }


def export(path, audio):
    import soundfile as sf

    # Preserve level and avoid replacing any previous exports.
    with path.open("x+b") as file:
        sf.write(file, audio, RATE, format="WAV", subtype="FLOAT")


def compare(method, reference="mask", wav_dir: Path | None = None):
    exports = {}
    if "apple" in (method, reference):
        if sys.platform != "darwin":
            raise RuntimeError("Apple voice isolation requires macOS.")
        from .mac_build import ISOLATION, build_isolation

        if not ISOLATION.is_file():
            build_isolation()

    songs = {}
    for name in SONGS:
        stems = fixture(name)
        candidate_audio, candidate = measure(method, *stems)
        if method == reference:
            reference_audio, baseline = candidate_audio, candidate
        else:
            reference_audio, baseline = measure(reference, *stems)
        songs[name] = {"candidate": candidate, "reference": baseline,
                       **relative(candidate, baseline)}
        if wav_dir is not None:
            exports[wav_dir / f"{name}-candidate.wav"] = candidate_audio
            exports[wav_dir / f"{name}-reference.wav"] = reference_audio
            mix, backing, _ = stems
            gap = np.zeros((RATE // 2, 2), "f")
            exports[wav_dir / f"{name}-listen.wav"] = np.concatenate(
                [mix, gap, reference_audio, gap, candidate_audio, gap, backing])
    if wav_dir is not None:
        for path in exports:
            if path.exists():
                raise FileExistsError(f"WAV already exists: {path}")
        wav_dir.mkdir(parents=True, exist_ok=True)
        for path, audio in exports.items():
            export(path, audio)
    return {"method": method, "reference": reference, "sample_rate": RATE,
            "packet_frames": PACKET, "vocal_level_pct": 0, "songs": songs}


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Prints JSON. Residual ratios divide the reference amplitude by the candidate "
               "amplitude. A ratio of 4 means +12.04 dB of improvement. The differential uses "
               "the RMS of the change between the full mix and backing-only passes.",
    )
    parser.add_argument("--method", required=True, help="Registered DSP method to measure")
    parser.add_argument("--reference", default="mask",
                        help="Reference method (default: mask; use apple on macOS)")
    parser.add_argument("--wav-dir", type=Path,
                        help="Export aligned WAVs and a listening copy (mix, reference, candidate, backing)")
    args = parser.parse_args()
    try:
        result = compare(args.method, args.reference, args.wav_dir)
    except (ValueError, RuntimeError, OSError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"Cannot compare {args.method} with {args.reference}: {exc}\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
