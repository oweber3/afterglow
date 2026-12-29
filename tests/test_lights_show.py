"""The lights show (afterglow/lights/show.py): cover colours on lamps and the beat."""

import asyncio
import colorsys
import io

import pytest
from PIL import Image

from afterglow.color import extract_cover_details, extract_lamp_colors
from afterglow.config import Config
from afterglow.lights import show
from afterglow.lights.model import Playback
from afterglow.lights.show import Beat, assign, kelvin_xy, lamp_colour, looks, next_change
from afterglow.protocol import LIGHTS_DEFAULTS
from afterglow.server import AudioPump, Hub
from test_lights_govee import LAMP_ID, LAMP_IP, TARGET, follow, grig  # noqa: F401  (fixture)
from test_lights_hue import HOST, bridge, rig, until  # noqa: F401  (fixtures)

SETTINGS = LIGHTS_DEFAULTS | {"accent_color": "album", "reduced_motion": False}
COVER = (("#14288c", 0.6), ("#dc1e28", 0.25), ("#e6e6e1", 0.15))
SONG = Playback("song", True, "#3050ff", ("#3050ff", "#ff3040", "#ffffff"), COVER)


class Clock:
    def __init__(self, t=100.0):
        self.t = t

    def __call__(self):
        return self.t


def locked_beat(clock, tempo=120.0, until_ms=200, energy=1.0):
    beat = Beat(clock)
    assert beat.update({"tempo": tempo, "next_beat_ms": until_ms, "energy": energy})
    return beat


def fresh(beat, clock, t, tempo=120.0, first=100.2):
    """Hear the beat clock again at `t` (beats at `first` + k * period), as the stream would."""
    clock.t = t
    period = 60 / tempo
    beat.update({"tempo": tempo, "next_beat_ms": ((first - t) % period) * 1000, "energy": 1.0})


def png(regions, size=100):
    img = Image.new("RGB", (size, size))
    y = 0
    for frac, colour in regions:
        h = round(frac * size)
        img.paste(colour, (0, y, size, y + h))
        y += h
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


# -- cover colours ---------------------------------------------------------------

def test_lamp_colours_are_the_covers_true_colours_with_their_share():
    lamp = extract_lamp_colors(png([(0.7, (20, 40, 140)), (0.25, (230, 230, 225)), (0.05, (220, 30, 40))]))
    assert [c for c, _ in lamp] == ["#14288c", "#dc1e28", "#e6e6e1"]
    assert sum(w for _, w in lamp) == pytest.approx(1, abs=0.01)
    # A small vivid patch counts for more than its area, a pale one for less.
    weights = dict(lamp)
    assert weights["#dc1e28"] > 0.05 and weights["#e6e6e1"] < 0.25
    # Black is no colour for a lamp: a black and white cover is white.
    assert extract_lamp_colors(png([(0.6, (10, 10, 10)), (0.4, (200, 200, 200))])) == [("#c8c8c8", 1.0)]
    # An all-black cover keeps its brightest part (a dim white), never nothing.
    assert extract_lamp_colors(png([(1, (5, 5, 5))])) == [("#050505", 1.0)]
    assert extract_lamp_colors(b"not an image") is None
    assert extract_cover_details(b"not an image")[3] is None
    # Two close shades of one colour are one colour.
    assert len(extract_lamp_colors(png([(0.5, (250, 120, 30)), (0.5, (240, 130, 40))]))) == 1


def test_greys_become_white_light_and_album_colours_get_more_vivid():
    neutral = lamp_colour("#c8c8c8")
    assert neutral.kelvin == 4000 and neutral.xy == kelvin_xy(4000)
    assert lamp_colour("#d0c8b8").kelvin < 4000 < lamp_colour("#b8c4d0").kelvin
    assert 2200 <= lamp_colour("#ffeedd").kelvin < 3200 and 4800 < lamp_colour("#dde8ff").kelvin <= 6500
    pastel = "#c080a0"
    plain, vivid = lamp_colour(pastel), lamp_colour(pastel, vivid=True)
    sat = lambda c: colorsys.rgb_to_hsv(*(int(c.hex[i:i + 2], 16) / 255 for i in (1, 3, 5)))[1]  # noqa: E731
    assert sat(vivid) > sat(plain) > 0.3 and vivid.kelvin is None
    # A dark colour dims its lamp but never below the floor; a bright one doesn't.
    assert lamp_colour("#000040", dim=True).level == pytest.approx(show.LEVEL_FLOOR + 0.65 * 64 / 255)
    assert lamp_colour("#0000ff", dim=True).level == 1.0
    assert lamp_colour("#000040").level == 1.0
    # 2700 K is a warm white.
    x, y = kelvin_xy(2700)
    assert x == pytest.approx(0.4599, abs=0.002) and y == pytest.approx(0.4106, abs=0.002)


def test_colours_are_shared_out_by_weight_and_interleaved():
    assert assign([0.6, 0.25, 0.15], 5) == [0, 1, 0, 2, 0]
    assert assign([0.6, 0.25, 0.15], 2) == [0, 1]
    assert assign([1, 1, 1, 1], 4) == [0, 1, 2, 3]
    assert assign([0.9, 0.05, 0.05], 3) == [0, 1, 2]  # every colour gets a lamp when there are enough
    assert assign([1.0], 3) == [0, 0, 0]
    assert assign([0.5, 0.5], 0) == []


def test_album_lamps_follow_the_cover_and_fixed_colours_are_exact():
    shown = looks(5, SONG, SETTINGS, None, 0.0)
    hexes = [look.colour for look in shown]
    blue, red, white = (lamp_colour(c, vivid=True, dim=True) for c, _ in COVER)
    assert hexes == [blue, red, blue, white, blue]
    assert all(look.fade_ms == 2000 for look in shown)
    assert shown[0].level == pytest.approx(0.7 * blue.level)
    fixed = looks(2, SONG, SETTINGS | {"lights_source": "fixed", "lights_color": "#123456"}, None, 0.0)
    assert {look.colour.hex for look in fixed} == {lamp_colour("#123456").hex} and fixed[0].level == 0.7
    paused = looks(1, Playback("song", False, "#ffffff", ()), SETTINGS, None, 0.0)
    assert paused[0].level == pytest.approx(0.7 * 0.3)
    legacy = looks(4, Playback("song", True, "#ff0000", ("#00ff00", "#0000ff", "#ffff00")), SETTINGS, None, 0.0)
    assert [look.colour.hex for look in legacy] == ["#ff0000", "#00ff00", "#0000ff", "#ffff00"]


# -- the beat --------------------------------------------------------------------

def test_beat_follows_the_audio_and_is_lost_when_it_stops():
    clock = Clock()
    beat = Beat(clock)
    assert beat.update({"level": 0.5, "beat": False})  # music but no clock: the lamps breathe
    assert not beat.update({"level": 0.5, "beat": False})  # nothing new
    assert not beat.locked(clock.t) and beat.hearing(clock.t)
    assert beat.update({"tempo": 120, "next_beat_ms": 200, "energy": 0.5})  # found: look now
    assert beat.locked(clock.t) and beat.period == 0.5
    assert beat.last_beat(100.2) == (0, pytest.approx(100.2))
    assert beat.last_beat(100.19)[0] == -1
    clock.t += 0.1
    assert not beat.update({"tempo": 120, "next_beat_ms": 105, "energy": 0.5})  # 5 ms: not worth a look
    assert beat.update({"tempo": 120, "next_beat_ms": 200, "energy": 0.5})  # moved 95 ms
    clock.t += 0.4
    assert not beat.update({"tempo": 121, "next_beat_ms": 300, "energy": 0.5})
    assert beat.last_beat(100.8)[0] == 1  # small changes keep the count
    clock.t += show.STALE_S + 0.01
    assert not beat.locked(clock.t)
    assert beat.update(None) is False


def test_pulse_flashes_on_the_beat_then_eases_back():
    clock = Clock()
    beat = locked_beat(clock)  # beats at 100.2, 100.7, ...
    pulse = SETTINGS | {"lights_beat": "pulse"}
    up = looks(3, SONG, pulse, beat, 100.25, hold=0.12)
    down = looks(3, SONG, pulse, beat, 100.4, hold=0.12)
    for u, d in zip(up, down):
        assert u.fade_ms == 0 and d.fade_ms == pytest.approx(0.5 * 0.8 * 1000 - 120)
        assert u.level == pytest.approx(0.7 * u.colour.level)  # full energy: the peak is the brightness
        assert d.level == pytest.approx(0.7 * d.colour.level * 0.5)
    assert next_change(SONG, pulse, beat, 100.25, hold=0.12) == pytest.approx(100.32)
    assert next_change(SONG, pulse, beat, 100.4, hold=0.12) == pytest.approx(100.7)
    # A loud part: the bar's first beat flashes the cover's next colour, the others their own.
    assert [u.colour for u in up] != [d.colour for d in down]
    fresh(beat, clock, 100.71)
    assert [u.colour for u in looks(3, SONG, pulse, beat, 100.75)] == [d.colour for d in down]
    # A quiet part: a gentle flash, its own colour, from a lower rest.
    quiet = locked_beat(Clock(), energy=0.0)
    lamp = lamp_colour(COVER[0][0], vivid=True, dim=True)
    assert looks(1, SONG, pulse, quiet, 100.4)[0].level == pytest.approx(0.7 * lamp.level * 0.4)
    flash = looks(1, SONG, pulse, quiet, 100.25)[0]
    assert flash.colour == lamp and flash.level == pytest.approx(0.7 * lamp.level * 0.7)


def test_a_lamp_that_cant_fade_steps_back_down_before_the_next_beat():
    clock = Clock()
    beat = locked_beat(clock)  # beats at 100.2, 100.7, ...
    pulse = SETTINGS | {"lights_beat": "pulse"}
    hold, step = 0.15, 0.1

    def level(t):
        return looks(1, SONG, pulse, beat, t, hold=hold, step=step)[0].level

    times = [100.21, 100.36, 100.46, 100.56]  # up, then a step every 0.1 s
    levels = [level(t) for t in times]
    assert levels[0] > levels[1] > levels[2] > levels[3]  # eases back, not one jump
    assert levels[3] == pytest.approx(level(100.69))  # at rest before the next beat
    changes, t = [], 100.21
    while (t := next_change(SONG, pulse, beat, t, hold=hold, step=step)) < 100.7:
        changes.append(round(t, 3))
    assert changes == [100.35, 100.45, 100.55]
    assert next_change(SONG, pulse, beat, 100.56, hold=hold, step=step) == pytest.approx(100.7)
    # Hue fades by itself: up, then one command to ease back.
    assert next_change(SONG, pulse, beat, 100.36, hold=hold) == pytest.approx(100.7)


def test_with_no_clock_the_lamps_flash_on_kicks_and_otherwise_breathe():
    clock = Clock()
    beat = Beat(clock)
    pulse = SETTINGS | {"lights_beat": "pulse"}
    assert beat.update({"beat": False, "energy": 0.4})
    lamp = lamp_colour(COVER[0][0], vivid=True, dim=True)
    breathing = looks(1, SONG, pulse, beat, clock.t)[0]
    assert breathing.level == pytest.approx(0.7 * lamp.level * (0.5 + 0.5 * 0.4))
    assert next_change(SONG, pulse, beat, clock.t) == pytest.approx(beat.stale_at() + 1e-3)
    clock.t += 0.1
    assert beat.update({"beat": True, "energy": 0.4})  # a kick: look now
    assert looks(1, SONG, pulse, beat, clock.t + 0.05)[0].fade_ms == 0  # up
    assert looks(1, SONG, pulse, beat, clock.t + 0.3)[0].level < 0.7 * lamp.level * 0.5
    clock.t += 0.2
    assert not beat.update({"beat": True, "energy": 0.4})  # too soon after the last: no flash
    clock.t += 0.2
    assert beat.update({"beat": True, "energy": 0.4})
    # Two seconds with no kick: back to breathing.
    kick = clock.t
    clock.t += 1.5
    beat.update({"beat": False, "energy": 0.4})
    assert next_change(SONG, pulse, beat, clock.t) == pytest.approx(kick + show.ONSET_RECENT_S)
    clock.t = kick + show.ONSET_RECENT_S + 0.01
    beat.update({"beat": False, "energy": 0.4})
    assert looks(1, SONG, pulse, beat, clock.t)[0] == breathing
    # No audio at all: the plain colours.
    clock.t += show.STALE_S + 0.1
    assert looks(1, SONG, pulse, beat, clock.t) == looks(1, SONG, SETTINGS, None, 0.0)


def test_a_bridge_with_a_small_budget_takes_turns_and_govee_lamps_all_flash():
    clock = Clock()
    beat = locked_beat(clock)
    pulse = SETTINGS | {"lights_beat": "pulse"}
    flashing = []
    for k in range(3):  # three beats, 4 Hue lamps sharing 2 flashes a beat, then 1 Govee lamp
        fresh(beat, clock, 100.2 + 0.5 * k + 0.01)
        shown = looks(5, SONG, pulse, beat, clock.t, limited=4, per_beat=2)
        flashing.append([j for j, look in enumerate(shown) if look.fade_ms == 0])
    assert flashing == [[0, 1, 4], [2, 3, 4], [0, 1, 4]]


def test_shift_moves_the_colours_along_every_bar():
    clock = Clock()
    beat = locked_beat(clock)
    shift = SETTINGS | {"lights_beat": "shift"}
    first = [look.colour for look in looks(3, SONG, shift, beat, 100.21)]
    assert next_change(SONG, shift, beat, 100.21) == pytest.approx(min(102.2, beat.stale_at() + 1e-3))
    fresh(beat, clock, 101.71)
    same = [look.colour for look in looks(3, SONG, shift, beat, clock.t)]
    assert next_change(SONG, shift, beat, clock.t) == pytest.approx(102.2)
    fresh(beat, clock, 102.21)
    moved = [look.colour for look in looks(3, SONG, shift, beat, clock.t)]
    assert first == same and moved == first[1:] + first[:1]
    # With no beat to follow, every SHIFT_IDLE_S seconds.
    idle = [look.colour for look in looks(3, SONG, shift, None, 0.0)]
    assert [look.colour for look in looks(3, SONG, shift, None, show.SHIFT_IDLE_S)] == idle[1:] + idle[:1]
    assert next_change(SONG, shift, None, 1.0) == show.SHIFT_IDLE_S
    # One lamp cycles through the cover's colours.
    assert len({looks(1, SONG, shift, None, k * show.SHIFT_IDLE_S)[0].colour for k in range(3)}) == 3


@pytest.mark.parametrize("change", [{"reduced_motion": True}, {"lights_beat": "off"}, "paused"])
def test_reduce_motion_pause_and_off_keep_the_lamps_still(change):
    clock = Clock()
    beat = locked_beat(clock)
    settings = SETTINGS | {"lights_beat": "pulse"}
    playback = SONG
    if change == "paused":
        playback = Playback("song", False, SONG.accent, SONG.palette, COVER)
    else:
        settings |= change
    assert show.mode(playback, settings) == "off"
    assert looks(3, playback, settings, beat, 100.25) == looks(3, playback, settings, None, 0.0)
    assert next_change(playback, settings, beat, 100.25) is None


def test_the_beat_is_lost_when_audio_stops_so_the_lamps_settle():
    clock = Clock()
    beat = locked_beat(clock)
    pulse = SETTINGS | {"lights_beat": "pulse"}
    # The next look is no later than the moment the beat goes stale.
    assert next_change(SONG, pulse, beat, 100.95) <= beat.stale_at() + 0.01
    clock.t = 102
    assert looks(2, SONG, pulse, beat, 102.0) == looks(2, SONG, SETTINGS, None, 0.0)


# -- the loops ---------------------------------------------------------------------

async def drum(lights, seconds, tempo=120):
    """Send audio messages like the stream does: 30 a second, beats every 60/tempo s."""
    loop = asyncio.get_running_loop()
    start = loop.time()
    period = 60 / tempo
    while (now := loop.time()) - start < seconds:
        until_next = period - ((now - start) % period)
        lights.set_audio({"tempo": tempo, "next_beat_ms": until_next * 1000, "energy": 1.0})
        await asyncio.sleep(1 / 30)


def test_hue_lamps_flash_on_the_beat_within_the_bridges_budget(rig, bridge):  # noqa: F811
    lights, _, cfg = rig
    cfg.apply_settings({"lights_enabled": True, "lights_beat": "pulse", "lights_source": "fixed",
                        "lights_color": "#ff0000", "lights_targets": ["light:a", "light:b"]})
    lights.settings_changed()
    bridge.button = True
    assert lights.wants_audio()

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: len(bridge.writes) >= 2)
            start = len(bridge.writes)
            await drum(lights, 2.2)
            writes = bridge.writes[start:]
            assert all(path.endswith(("/light/a", "/light/b")) for path, _ in writes)  # never a group
            ups = [body for _, body in writes if body["dynamics"]["duration"] == 0]
            downs = [body for _, body in writes if body["dynamics"]["duration"] > 0]
            # About four beats, both lamps up and back down on each.
            assert 6 <= len(ups) <= 10 and 6 <= len(downs) <= 10
            assert {b["dimming"]["brightness"] for b in ups} == {70.0}
            assert {b["dimming"]["brightness"] for b in downs} == {35.0}
            # Under the bridge's limit of ten commands a second.
            assert len(writes) <= 10 * 2.3
            # Turning the beat off settles the lamps on the plain colour.
            cfg.apply_settings({"lights_beat": "off"})
            lights.settings_changed()
            assert not lights.wants_audio()
            await until(lambda: bridge.writes[-1][1]["dynamics"]["duration"] == 2000)
        finally:
            await lights.stop()

    asyncio.run(run())


def test_govee_lamps_flash_on_the_beat_and_whites_are_colour_temperature(grig):  # noqa: F811
    make, fake, cfg, _ = grig
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make(min_interval=0.4)

    async def run():
        lights.start()
        try:
            follow(cfg, lights, TARGET, lights_beat="pulse")
            lights.set_playback(Playback("song", True, "#ffffff", (), (("#d0d0d0", 1.0),)))
            await until(lambda: len(fake.sent) >= 1)
            assert ("colorwc", {"color": {"r": 0, "g": 0, "b": 0}, "colorTemInKelvin": 4000}) in fake.sent[0][1]
            start = len(fake.sent)
            await drum(lights, 2.2)
            levels = [data["value"] for _, packets in fake.sent[start:] for cmd, data in packets
                      if cmd == "brightness"]
            # Up on about four beats, then stepping back down (a Govee lamp can't
            # fade), faster than the plain 0.4 s spacing allows.
            peak = round(70 * (0.35 + 0.65 * 0xd0 / 255))
            assert 3 <= levels.count(peak) <= 5
            assert 12 <= len(levels) <= 22
            rest = min(levels)
            assert rest < peak * 0.6 and any(rest < v < peak for v in levels)
        finally:
            await lights.stop()

    asyncio.run(run())


def test_the_audio_runs_for_the_lights_with_no_screen_open():
    frames = []
    wanted = {"on": True}

    async def stream():
        while True:
            yield {"v": 1, "type": "audio", "level": 0.5, "beat": False, "tempo": 120,
                   "next_beat_ms": 100, "energy": 0.5}
            await asyncio.sleep(0.01)

    async def run():
        hub = Hub()
        pump = AudioPump(hub, lambda: True, stream, listener=frames.append, wanted=lambda: wanted["on"])
        pump.update()
        assert pump.running  # no client, but the lights want it
        await until(lambda: len(frames) >= 3)
        wanted["on"] = False
        pump.update()
        assert not pump.running and frames[-1] is None  # the lights hear that it stopped
        await pump.stop()

    asyncio.run(run())
    assert all(f is None or f["tempo"] == 120 for f in frames)


def test_lights_want_the_audio_only_when_they_follow_the_beat(tmp_path):
    from afterglow.lights.controller import LightsController

    async def publish(_):
        pass

    cfg = Config(tmp_path / "config.json")
    lights = LightsController(cfg, tmp_path, publish)
    assert not lights.wants_audio()
    cfg.apply_settings({"lights_enabled": True, "lights_beat": "shift", "lights_targets": ["light:a"]})
    assert lights.wants_audio()
    cfg.apply_settings({"reduced_motion": True})
    assert not lights.wants_audio()
    assert cfg.data["lights_beat"] == "shift"
    cfg.apply_settings({"reduced_motion": False, "lights_beat": "strobe"})  # not a choice: ignored
    assert cfg.data["lights_beat"] == "shift"


def test_a_fast_beat_pulses_every_other_time_so_lamps_never_flash_three_times_a_second():
    clock = Clock()
    beat = locked_beat(clock, tempo=180, until_ms=0)  # beats every 1/3 s from 100.0
    pulse = SETTINGS | {"lights_beat": "pulse"}
    ups = []
    for k in range(6):
        fresh(beat, clock, 100.0 + k / 3 + 0.01, tempo=180, first=100.0)
        ups.append(looks(1, SONG, pulse, beat, clock.t)[0].fade_ms == 0)
    assert ups == [True, False, True, False, True, False]
    assert next_change(SONG, pulse, beat, 100.0 + 5 / 3 + 0.2) == pytest.approx(100.0 + 6 / 3)
    from afterglow.lights.sync import hue_per_beat
    assert hue_per_beat(1 / 3) == 2 and hue_per_beat(0.5) == 2 and hue_per_beat(1.0) == 4
