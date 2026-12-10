"""What each lamp shows, moment by moment: the cover's colours and the beat.

Provider-neutral and pure. A lights loop (Hue, Govee) asks ``looks()`` what its
lamps should look like at the moment its next command will land, sends what
changed, and sleeps until ``next_change()``. All lamps of all providers form one
row of "slots" (Hue lamps first, then Govee lamps, each sorted by id), so the
cover's colours are spread across the whole room, not per brand.

Colours (``colours`` / ``lamp_colour``):
- With ``lights_source`` "album" the lamps take the cover's true colours with
  their share of it (Playback.cover): a mostly blue cover with a red title
  gives mostly blue lamps and one red one. Neighbouring slots get different
  colours where there are enough lamps (``assign``).
- LEDs show pale colours as a washed-out white, so album colours get a little
  more saturation ("vivid"). Greys and near-whites become white light at a
  colour temperature that follows the grey's warmth, not a cold blue-white.
- A dark colour dims its lamp (never below ``LEVEL_FLOOR``) instead of being
  lifted to full brightness: a moody cover gives a moody room.

The beat (``lights_beat``, from the beat clock in afterglow/rhythm.py):
- "pulse": lamps rest lower and flash up on each beat, then ease back. Hue
  lamps fade back by themselves; a lamp that can't fade (Govee, Bluetooth)
  is stepped down every ``step`` seconds along an ease-out curve, so it
  glows back instead of blinking. Loud parts flash deeper (a wider gap
  between rest and peak), and in loud parts the first beat of every bar
  flashes the cover's next colour (``ACCENT_EVERY``, ``ACCENT_ENERGY``).
  Hue's bridge takes about ten commands a second, two per lamp per beat, so a
  big room's lamps take turns (``per_beat``); Govee lamps all flash.
  Before the clock has locked on (a song's first seconds, a loose beat, no
  steady drums), the lamps flash on the kicks the audio hears (the `beat`
  of each audio message, at most one every ``FAST_BEAT_S``) and otherwise
  breathe with the song's loudness (``BREATHE``), instead of standing still.
- "shift": the colours move one lamp along every bar (four beats), with a
  short fade; with no beat to follow, every ``SHIFT_IDLE_S`` seconds.
- Both get brighter in loud parts of the song (``energy``).
- Off while paused and with Reduce Motion on; with no audio at all, the
  lamps show the plain colours.
Above ``FAST_BEAT_S`` (about 166 BPM) the lamps pulse on every other beat, so
they never flash 3 times a second or more (the rate photosensitivity guidance
warns about), and a pulse is never full on/off.
"""

from __future__ import annotations

import colorsys
import math
import time
from dataclasses import dataclass
from typing import Any, Callable

from .colour import srgb_to_xy
from .model import Playback, Point

FADE_MS = {"slow": 4000, "medium": 2000, "fast": 800}
LEVEL_FLOOR = 0.35  # the dimmest a colour makes its lamp (of the brightness setting)
PAUSE_DIM = 0.3
WHITE_SATURATION = 0.18  # less saturated than this is a white
WHITE_KELVIN = 4000  # a neutral grey's white
VIVID = 1.6  # saturation boost exponent for album colours (1 = none)
BEATS_PER_BAR = 4
SHIFT_IDLE_S = 8.0  # "shift" with no beat: move the colours this often
STALE_S = 1.0  # no audio message for this long: the beat is lost
ENERGY_STEPS = 10  # energy is rounded to tenths so it doesn't cause a write every frame

# Pulse shape
PULSE_REST = (0.40, 0.10)  # rest level = a + b * energy (of the brightness)
PULSE_PEAK = (0.70, 0.30)  # flash level: loud parts flash deeper
PULSE_DECAY = 0.8  # the flash is gone by this share of a beat (hold included)
FAST_BEAT_S = 0.36  # beats closer than this: pulse on every other one
ACCENT_EVERY = 4  # every this many pulses (a bar) ...
ACCENT_ENERGY = 0.6  # ... in a part at least this loud, the flash takes the next colour
ONSET_PERIOD_S = 0.5  # no clock yet: a kick's flash eases back as if beats were this far apart
BREATHE = (0.5, 0.5)  # no clock and no kick: level = a + b * energy
ONSET_RECENT_S = 2.0  # no clock: this long after the last kick, the lamps breathe instead
SHIFT_LEVEL = (0.7, 0.3)
SHIFT_FADE_MAX_MS = 600


@dataclass(frozen=True)
class Colour:
    """A colour as a lamp shows it."""
    hex: str  # at full value: the colour, not its brightness
    xy: Point  # CIE xy for Hue
    kelvin: int | None  # a white: its colour temperature
    level: float  # LEVEL_FLOOR..1: how light the source colour is


@dataclass(frozen=True)
class LampLook:
    colour: Colour
    level: float  # 0..1 of the lamp's full brightness
    fade_ms: int


def kelvin_xy(kelvin: float) -> Point:
    """CIE xy of a black body at `kelvin` (Kim et al. cubic spline, 1667-25000 K)."""
    t = max(1667.0, min(25000.0, kelvin))
    if t <= 4000:
        x = -0.2661239e9 / t**3 - 0.2343589e6 / t**2 + 0.8776956e3 / t + 0.179910
    else:
        x = -3.0258469e9 / t**3 + 2.1070379e6 / t**2 + 0.2226347e3 / t + 0.240390
    if t <= 2222:
        y = -1.1063814 * x**3 - 1.34811020 * x**2 + 2.18555832 * x - 0.20219683
    elif t <= 4000:
        y = -0.9549476 * x**3 - 1.37418593 * x**2 + 2.09137015 * x - 0.16748867
    else:
        y = 3.0817580 * x**3 - 5.87338670 * x**2 + 3.75112997 * x - 0.37001483
    return (x, y)


def _rgb(hex_colour: str) -> tuple[int, int, int]:
    return int(hex_colour[1:3], 16), int(hex_colour[3:5], 16), int(hex_colour[5:7], 16)


def _hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*(max(0, min(255, round(c))) for c in rgb))


def lamp_colour(hex_colour: str, *, vivid: bool = False, dim: bool = False) -> Colour:
    """`vivid`: boost saturation (album colours). `dim`: a dark colour dims the lamp."""
    r, g, b = _rgb(hex_colour)
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    level = LEVEL_FLOOR + (1 - LEVEL_FLOOR) * v if dim else 1.0
    if s < WHITE_SATURATION or v == 0:
        # Warm greys (more red than blue) give warmer white, cool ones cooler.
        kelvin = round(max(2200, min(6500, WHITE_KELVIN + (b - r) / 255 * 8000)) / 50) * 50
        return Colour(_hex((255, 255, 255)), kelvin_xy(kelvin), int(kelvin), level)
    if vivid:
        s = 1 - (1 - s) ** VIVID
    full = _hex(tuple(c * 255 for c in colorsys.hsv_to_rgb(h, s, 1.0)))  # type: ignore[arg-type]
    return Colour(full, srgb_to_xy(full)[0], None, level)


def colours(playback: Playback, settings: dict[str, Any]) -> list[tuple[Colour, float]]:
    """The colours the lamps take, with their weights, strongest first."""
    source = settings["lights_source"]
    if source == "fixed":
        return [(lamp_colour(settings["lights_color"]), 1.0)]
    if source == "accent":
        accent = settings["accent_color"]
        own = accent == "album"
        return [(lamp_colour(playback.accent if own else accent, vivid=own), 1.0)]
    if playback.cover:
        return [(lamp_colour(c, vivid=True, dim=True), w) for c, w in playback.cover]
    # No cover colours (an older track, or the cover couldn't be read): the
    # screen's accent and palette, equally.
    return [(lamp_colour(c, vivid=True, dim=True), 1.0) for c in (playback.accent, *playback.palette[:3])]


def assign(weights: list[float], count: int) -> list[int]:
    """Which colour each of `count` slots takes: index into `weights`.

    Each colour gets its share of the slots (largest remainder, every colour
    at least one while there are slots for all), and the slots are
    interleaved (smooth weighted round robin), so the same colour isn't all on
    one side of the room. Deterministic: the same song always gives the same
    lamps the same colours."""
    if count <= 0 or not weights:
        return []
    total = sum(weights) or 1.0
    k = len(weights)
    if count >= k:
        quotas = [w / total * count for w in weights]
        counts = [max(1, math.floor(q)) for q in quotas]
        while sum(counts) > count:  # the at-least-one rule overshot: take from a colour with spare lamps
            i = max((j for j in range(k) if counts[j] > 1), key=lambda j: (counts[j] - quotas[j], -j))
            counts[i] -= 1
        order = sorted(range(k), key=lambda j: (-(quotas[j] - math.floor(quotas[j])), j))
        i = 0
        while sum(counts) < count:
            counts[order[i % k]] += 1
            i += 1
    else:
        counts = [1 if j < count else 0 for j in range(k)]  # the strongest colours first
    current = [0.0] * k
    out = []
    for _ in range(count):
        for j in range(k):
            current[j] += counts[j]
        j = max(range(k), key=lambda j: (current[j], -j))
        current[j] -= count
        out.append(j)
    return out


class Beat:
    """The beat clock as the lights see it: times are this process's monotonic clock.

    Fed every ``audio`` message (afterglow/audio.py) as it is sent to the
    screens, so the screens and the lights follow the same beats."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self.clock = clock
        self.period: float | None = None
        self.next_beat = 0.0
        self.anchor = 0.0  # a beat with index 0
        self.energy = 0.0
        self.heard = -math.inf  # when the last message arrived
        self.onset = -math.inf  # no clock: the last kick heard (that a lamp flashes on)
        self.onsets = 0  # how many of those so far (Hue lamps take turns by it)

    def update(self, msg: dict[str, Any] | None) -> bool:
        """Take one audio message (None: audio stopped). True when the lamps
        should look again now: the beat was found, lost, or moved, or (with no
        clock) a kick was heard or the loudness changed."""
        now = self.clock()
        was = self.locked(now)
        had = self.hearing(now)
        old_period, old_next = self.period, self.next_beat
        old_energy = self.energy_step()
        if msg is None:
            self.period = None
            self.heard = -math.inf
            return was or had
        self.heard = now
        energy = msg.get("energy")
        self.energy = float(energy) if isinstance(energy, (int, float)) else 0.0
        tempo, until = msg.get("tempo"), msg.get("next_beat_ms")
        if not isinstance(tempo, (int, float)) or not isinstance(until, (int, float)) or tempo <= 0:
            self.period = None
            kick = msg.get("beat") is True and now - self.onset >= FAST_BEAT_S
            if kick:
                self.onset = now
                self.onsets += 1
            return was or not had or kick or self.energy_step() != old_energy
        period = 60.0 / tempo
        next_beat = now + max(0.0, until) / 1000
        if old_period is None or abs(period - old_period) > 0.05 * old_period:
            # A new tempo: keep counting beats from where the old count was.
            index = round((next_beat - self.anchor) / old_period) if old_period else 0
            self.anchor = next_beat - index * period
            moved = True
        else:
            drift = (next_beat - old_next) % period
            moved = min(drift, period - drift) > 0.04
            # Small corrections move the grid, not the count.
            index = round((next_beat - self.anchor) / period)
            self.anchor = next_beat - index * period
        self.period, self.next_beat = period, next_beat
        return moved or not was

    def locked(self, now: float) -> bool:
        return self.period is not None and now - self.heard <= STALE_S

    def hearing(self, now: float) -> bool:
        """Audio is coming in (with or without a clock)."""
        return now - self.heard <= STALE_S

    def flash_period(self, now: float) -> float | None:
        """How far apart flashes may come: the beat, or with no clock the
        closest two kicks may be; None with no audio."""
        if self.locked(now):
            return self.period
        return FAST_BEAT_S if self.hearing(now) else None

    def stale_at(self) -> float:
        return self.heard + STALE_S

    def last_beat(self, t: float, every: int = 1) -> tuple[int, float]:
        """(index, time) of the latest beat at or before `t`; with `every` 2,
        only every other beat counts (index counts those)."""
        assert self.period is not None
        step = self.period * every
        index = math.floor((t - self.anchor) / step + 1e-9)
        return index, self.anchor + index * step

    def pulse_every(self) -> int:
        """1, or 2 for a beat too fast to flash a lamp on every time."""
        return 2 if self.period is not None and self.period < FAST_BEAT_S else 1

    def energy_step(self) -> float:
        return round(max(0.0, min(1.0, self.energy)) * ENERGY_STEPS) / ENERGY_STEPS


def mode(playback: Playback | None, settings: dict[str, Any]) -> str:
    """The beat mode in force: "off" while paused or with Reduce Motion."""
    beat = settings.get("lights_beat", "off")
    if beat not in ("pulse", "shift") or settings.get("reduced_motion") or not playback or not playback.playing:
        return "off"
    return beat


def _flash(beat: Beat | None, t: float) -> tuple[int, float, float] | None:
    """The flash at or before `t`: (its index, its time, the time to the next
    one), or None. Locked: the beat clock's beats (every other one when fast).
    No clock: the last kick heard, for ``ONSET_RECENT_S``."""
    if beat is None:
        return None
    if beat.locked(t):
        assert beat.period is not None
        every = beat.pulse_every()
        index, at = beat.last_beat(t, every)
        return index, at, beat.period * every
    if beat.hearing(t) and beat.onset <= t < beat.onset + ONSET_RECENT_S:
        return beat.onsets, beat.onset, ONSET_PERIOD_S
    return None


def _ease(since: float, gap: float, hold: float, step: float) -> tuple[float, float | None]:
    """How much of a flash is left `since` seconds after it, 1 (up) to 0
    (rest), and when (seconds after the flash) that next changes, or None.

    `step` 0: the lamp fades back by itself, so the flash is up, then rest.
    Otherwise the level eases out (quadratic) in steps `step` apart, done no
    later than one step before the next flash, so the next rise is never
    held back by the lamp's command budget."""
    if since < hold:
        return 1.0, hold
    if step <= 0:
        return 0.0, None
    decay = max(0.15, gap * PULSE_DECAY - hold)
    k = math.floor((since - hold) / step + 1e-9)  # steps taken, the first at `hold`
    x = min(1.0, (k + 1) * step / decay)
    following = hold + (k + 1) * step
    if x >= 1.0 or following > gap - step:
        return 0.0, None
    return (1.0 - x) ** 2, following


def _decay_ms(gap: float, hold: float) -> int:
    return max(150, round((gap * PULSE_DECAY - hold) * 1000))


def looks(count: int, playback: Playback, settings: dict[str, Any], beat: Beat | None, t: float,
          *, hold: float = 0.12, limited: int = 0, per_beat: int = 0, step: float = 0.0) -> list[LampLook]:
    """What each of `count` slots shows at time `t`.

    `hold`: how long a pulse stays up before easing back. `step`: 0 for a
    lamp that fades by itself (Hue: one command to ease back); else the
    lamp can't fade (Govee, Bluetooth), and the ease back is a step down
    every `step` seconds. Slots below `limited` share `per_beat` pulses per
    beat in turn (Hue's command budget); the others all pulse."""
    if count <= 0:
        return []
    palette = colours(playback, settings)
    slots = assign([w for _, w in palette], max(count, len(palette)))
    brightness = settings["lights_brightness"]
    active = mode(playback, settings)
    now_locked = beat is not None and beat.locked(t)

    def plain(j: int, rotate: int = 0) -> LampLook:
        colour = palette[slots[(j + rotate) % len(slots)]][0]
        dim = PAUSE_DIM if not playback.playing and settings["lights_dim_on_pause"] else 1.0
        return LampLook(colour, brightness * dim * colour.level, FADE_MS[settings["lights_speed"]])

    if active == "shift":
        if now_locked:
            assert beat is not None and beat.period is not None
            index, _ = beat.last_beat(t)
            rotate = index // BEATS_PER_BAR
            level = SHIFT_LEVEL[0] + SHIFT_LEVEL[1] * beat.energy_step()
            fade = min(SHIFT_FADE_MAX_MS, round(beat.period * 400))
            out = []
            for j in range(count):
                colour = palette[slots[(j + rotate) % len(slots)]][0]
                out.append(LampLook(colour, brightness * colour.level * level, fade))
            return out
        return [plain(j, math.floor(t / SHIFT_IDLE_S)) for j in range(count)]

    if active == "pulse" and beat is not None and beat.hearing(t):
        energy = beat.energy_step()
        flash = _flash(beat, t)
        if flash is None:
            # Music but no beat to follow (yet): breathe with the song's loudness.
            level = BREATHE[0] + BREATHE[1] * energy
            fade = FADE_MS[settings["lights_speed"]] if step <= 0 else 0
            return [LampLook(c.colour, c.level * level, fade) for c in (plain(j) for j in range(count))]
        index, at, gap = flash
        ease, _ = _ease(t - at, gap, hold, step)
        rest = PULSE_REST[0] + PULSE_REST[1] * energy
        peak = PULSE_PEAK[0] + PULSE_PEAK[1] * energy
        accent = index % ACCENT_EVERY == 0 and energy >= ACCENT_ENERGY
        out = []
        for j in range(count):
            colour = palette[slots[j % len(slots)]][0]
            takes_turns = j < limited and per_beat < limited
            flashes = not takes_turns or (j - index * per_beat) % limited < per_beat
            if not flashes or ease <= 0:
                fade = round(step * 1000) if step > 0 else _decay_ms(gap, hold)
                out.append(LampLook(colour, brightness * colour.level * rest, fade))
                continue
            if accent and ease >= 1.0:
                # The bar's first beat in a loud part: the cover's next colour.
                colour = next((palette[slots[(j + m) % len(slots)]][0] for m in range(1, len(slots))
                               if palette[slots[(j + m) % len(slots)]][0] != colour), colour)
            level = rest + (peak - rest) * ease
            fade = 0 if ease >= 1.0 else round(step * 1000)
            out.append(LampLook(colour, brightness * colour.level * level, fade))
        return out

    return [plain(j) for j in range(count)]


def next_change(playback: Playback | None, settings: dict[str, Any], beat: Beat | None, t: float,
                *, hold: float = 0.12, step: float = 0.0) -> float | None:
    """The next time after `t` when ``looks`` gives something new (None: only
    when the song, the settings or the beat change)."""
    active = mode(playback, settings)
    if active == "off":
        return None
    if active == "shift":
        if beat is None or not beat.locked(t):
            return (math.floor(t / SHIFT_IDLE_S) + 1) * SHIFT_IDLE_S
        assert beat.period is not None
        index, _ = beat.last_beat(t)
        bar = (index // BEATS_PER_BAR + 1) * BEATS_PER_BAR
        return min(beat.anchor + bar * beat.period, beat.stale_at() + 1e-3)
    if beat is None or not beat.hearing(t):
        return None
    flash = _flash(beat, t)
    if flash is None:
        return beat.stale_at() + 1e-3  # breathing: the next kick or loudness change wakes the loop
    _, at, gap = flash
    _, after = _ease(t - at, gap, hold, step)
    if after is not None:
        when = at + after
    elif beat.locked(t):
        when = at + gap
    else:
        when = beat.onset + ONSET_RECENT_S  # no kick for a while: back to breathing
    return min(when, beat.stale_at() + 1e-3)
