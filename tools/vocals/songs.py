"""Deterministic, original, isolated test stems. No file or player input."""

import subprocess

import numpy as np

RATE = 44100
TAU = 2 * np.pi
SONGS = {
    "glass": ("slt", 112, [50, 46, 53, 48], [
        ("Rain taps the glass", [65, 69, 67, 65]),
        ("Blue lights roll past", [62, 65, 69, 70]),
        ("Write me a road", [69, 72, 67, 65]),
        ("Right through the mist", [64, 67, 65, 62]),
    ]),
    "paper": ("rms", 138, [45, 48, 43, 41], [
        ("Fold up the sun", [57, 60, 64, 62]),
        ("Tuck in one spark", [60, 55, 59, 60]),
        ("Float it down stream", [59, 62, 67, 64]),
        ("Light up the dark", [57, 60, 55, 57]),
    ]),
}


def hz(note):
    return 440 * 2 ** ((note - 69) / 12)


def sing(word, note, length, voice):
    """Use Flite as a phoneme source. Resynthesize to a score with WORLD."""
    import pyworld as world
    from scipy.signal import resample_poly

    raw = subprocess.check_output([
        "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
        f"flite=text={word}:voice={voice}", "-ar", "16000", "-f", "f64le", "-",
    ])
    x = np.frombuffer(raw, dtype="<f8").copy()
    pitch, t = world.harvest(x, 16000, f0_floor=65)
    if np.count_nonzero(pitch) < 8:
        pitch, t = world.dio(x, 16000, f0_floor=65)
    spec = world.cheaptrick(x, pitch, t, 16000)
    noise = world.d4c(x, pitch, t, 16000)
    voiced = np.flatnonzero(pitch)
    if not len(voiced):
        raise ValueError(f"No vowel in {word}")
    # Keep the attack and release short, sustain the vowel to the next note.
    start, end = max(0, voiced[0] - 17), min(len(t) - 1, voiced[-1] + 21)
    frames = round(length / RATE * 200)
    mid = int(np.median(voiced))
    left, right = max(start, mid - 6), min(end, mid + 6)
    idx = np.interp(np.arange(frames), [0, min(left-start, frames*.3),
                    max(frames-end+right, frames*.7), frames-1], [start, left, right, end]).round().astype(int)
    sec = np.arange(frames) / 200
    f = hz(note) * (1 - .055*np.exp(-sec*28) + .009*np.sin(TAU*5.3*sec))
    f[pitch[idx] == 0] = 0
    y = world.synthesize(f, spec[idx], noise[idx], 16000)
    y = resample_poly(y, 441, 160)[:length]
    y *= np.minimum(1, np.hanning(len(y)) * 50)
    return np.tanh(y / (4 * rms(y)))


def rms(x):
    return np.sqrt(np.mean(x*x) + 1e-18)


def song(name, *, with_vocals=True):
    """Return backing and voice stems. With vocals disabled, the voice is silent."""
    voice, tempo, roots, verse = SONGS[name]
    beat = round(RATE * 60 / tempo)
    frames = beat * 20
    music = np.zeros((frames, 2))
    lead = np.zeros(frames)
    rng = np.random.default_rng(42)
    busy = name == "paper"
    t = np.arange(4*beat) / RATE
    for bar, root in enumerate([roots[0], *roots]):
        start = 4 * bar * beat
        segment = music[start:start+4*beat]
        third = 3 if root in (45, 50) else 4
        for j, interval in enumerate([0, 7, 12+third, 19]):
            f = hz(root + interval)
            for side, detune in enumerate([-.004, .004]):
                phase = TAU*f*(1+detune)*t + j
                tone = np.sin(phase + .45*np.sin(phase*2)) + .3*np.sin(phase*2)
                env = np.minimum(1, t*25) * np.minimum(1, (t[-1]-t)*20)
                segment[:, side] += tone * env * np.exp(-t) * (.2 if j%2 == side else .08)
        for step in range(4):
            span = slice(step*beat, (step+1)*beat)
            s = t[:beat]
            bass = np.sin(TAU*hz(root-12)*s) * np.minimum(1, s*100) * np.exp(-s*7)
            kick = np.sin(TAU*(49*s + 2.2*(1-np.exp(-62*s)))) * np.exp(-s*18)
            noise = rng.normal(size=beat)
            drum = .4*noise*np.exp(-s*23) if step%2 else 1.2*kick
            segment[span] += (.55*bass + drum)[:, None]
            hats = np.diff(noise, prepend=0)*np.exp(-s*100)
            segment[span, step%2] += .14*np.roll(hats, beat//2)
            if busy:
                riff = hz(root + [12, 19, 12+third, 19][step])
                segment[span] += .22*(np.tanh(3*np.sin(TAU*riff*s))*np.exp(-s*7))[:, None]
        if bar and with_vocals:
            words, notes = verse[bar-1]
            for word, note, offset, duration in zip(words.split(), notes, [0, 1, 1.75, 2.5], [.92, .69, .68, 1.36]):
                i = start + round(offset*beat)
                vocal = sing(word, note, round(duration*beat), voice)
                lead[i:i+len(vocal)] += vocal

    music *= .085/rms(music)
    fade = np.clip(np.arange(frames)[::-1]/(.12*RATE), 0, 1)[:, None]
    backing = (music*fade).astype("f")
    if not with_vocals:
        return backing, np.zeros_like(backing)

    from scipy.signal import butter, sosfilt

    lead = sosfilt(butter(2, 85, "highpass", fs=RATE, output="sos"), lead)
    vocals = np.column_stack([lead, lead])
    if busy:
        vocals[:, 1] *= .68
        for channel, ms in enumerate([27, 49]):
            for tap, gain in enumerate([.35, .19, .11], 1):
                delay = round(RATE*ms*tap/1000)
                vocals[delay:, channel] += gain * lead[:-delay]
    vocals *= .07/rms(vocals)
    return backing, (vocals*fade).astype("f")
