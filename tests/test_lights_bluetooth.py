"""Bluetooth LED strips: command frames, a fake bleak for the transport, and the sync loop."""

import asyncio
from types import SimpleNamespace

import pytest

from afterglow.config import Config
from afterglow.lights import bluetooth, controller
from afterglow.lights.model import ConnectorError, Playback
from afterglow.lights.show import Colour, LampLook
from test_lights_govee import FakeTransport as FakeGovee, LAMP_ID as GOVEE_ID, LAMP_IP, TARGET as GOVEE_TARGET
from test_lights_hue import until

STRIP_ID = "BE:FF:20:00:12:34"
STRIP = bluetooth.BleLight(STRIP_ID, "ELK-BLEDOM")
TARGET = "ble:" + STRIP_ID
MAC_ID = "5D6B1C1E-3B2A-4C6F-9E1D-0A1B2C3D4E5F"


# -- frames ------------------------------------------------------------------------

def test_elk_frames_match_the_lotus_lantern_protocol():
    assert bluetooth.setup_frames("elk", "ELK-BLEDOM") == [
        bytes.fromhex("7e0004f00001ff00ef"), bytes.fromhex("7e00016400000000ef")]
    assert bluetooth.colour_frame("elk", "ELK-BLEDOM", (255, 16, 1)) == bytes.fromhex("7e000503ff100100ef")
    # LED- and JACKYLED controllers take green and blue the other way round.
    assert bluetooth.colour_frame("elk", "LED-1234", (1, 2, 3)) == bytes.fromhex("7e00050301030200ef")
    # MELK controllers want their login first; LEDBLE ones a shorter power-on.
    melk = bluetooth.setup_frames("elk", "MELK-OA10   ")
    assert melk[:2] == [bytes([0x7E, 0x07, 0x83]), bytes([0x7E, 0x04, 0x04])]
    assert bluetooth.setup_frames("elk", "LEDBLE-02")[0] == bytes.fromhex("7e00040100000000ef")


def test_triones_and_bj_frames():
    assert bluetooth.setup_frames("triones", "Triones:B302") == [bytes.fromhex("cc2333")]
    assert bluetooth.colour_frame("triones", "Triones:B302", (10, 20, 30)) == bytes.fromhex("560a141e00f0aa")
    assert bluetooth.setup_frames("bj", "BJ_LED") == [bytes.fromhex("6996020101")]
    assert bluetooth.colour_frame("bj", "BJ_LED", (10, 20, 300)) == bytes.fromhex("699605020a14ff")
    with pytest.raises(ValueError):
        bluetooth.colour_frame("other", "x", (0, 0, 0))


def test_the_command_set_is_read_from_the_strips_characteristics():
    u = bluetooth.uuid16
    assert bluetooth.pick_write_char([u("fff4"), u("fff3").upper()]) == (u("fff3"), "elk")
    assert bluetooth.pick_write_char([u("ffd4"), u("ffd9")]) == (u("ffd9"), "triones")
    assert bluetooth.pick_write_char([u("ee01")]) == (u("ee01"), "bj")
    assert bluetooth.pick_write_char([u("ffe1")]) == (u("ffe1"), "elk")
    assert bluetooth.pick_write_char([u("2a00"), u("ffe1"), u("fff3")]) == (u("fff3"), "elk")
    assert bluetooth.pick_write_char([u("2a00")]) is None


def test_device_ids_and_names_are_validated():
    assert bluetooth.make_light("be:ff:20:00:12:34", "ELK-BLEDOM\x00\n") == STRIP
    assert bluetooth.make_light(MAC_ID.lower(), "MELK-OA10").id == MAC_ID
    assert bluetooth.make_light("../../etc", "ELK") is None
    assert bluetooth.make_light(STRIP_ID, "   ") is None
    assert bluetooth.make_light(7, "ELK") is None
    assert len(bluetooth.make_light(STRIP_ID, "x" * 200).name) == bluetooth.MAX_NAME
    assert bluetooth.known_name("ELK-BLEDOM") and bluetooth.known_name("triones:abc")
    assert bluetooth.known_name("Monster LS") and not bluetooth.known_name("Someone's headphones")
    assert bluetooth.load_devices([{"id": STRIP_ID, "name": "ELK-BLEDOM"}, {"id": "bad"}, "x", None]) == [STRIP]
    assert bluetooth.load_devices("nope") == []


def test_a_look_becomes_rgb_scaled_by_its_level():
    red = LampLook(Colour("#ff8000", (0.5, 0.4), None, 1.0), 0.5, 0)
    assert bluetooth.lamp_rgb(red) == (128, 64, 0)
    warm = LampLook(Colour("#ffffff", (0.45, 0.41), 2700, 1.0), 1.0, 0)
    r, g, b = bluetooth.lamp_rgb(warm)
    assert r == 255 and r > g > b > 0  # a warm white leans orange on an RGB strip
    cool = bluetooth.lamp_rgb(LampLook(Colour("#ffffff", (0.3, 0.3), 6500, 1.0), 1.0, 0))
    assert min(cool) > 230


# -- the transport, with a fake bleak ----------------------------------------------

class FakeClient:
    instances = []
    chars = [bluetooth.uuid16("fff3"), bluetooth.uuid16("fff4")]
    fail_connect = None
    fail_write = False

    def __init__(self, address, timeout):
        self.address = address
        self.writes = []
        self.is_connected = False
        FakeClient.instances.append(self)

    async def connect(self):
        if FakeClient.fail_connect:
            raise FakeClient.fail_connect
        self.is_connected = True
        self.services = [SimpleNamespace(characteristics=[SimpleNamespace(uuid=u) for u in FakeClient.chars])]

    async def write_gatt_char(self, char, data, response):
        if FakeClient.fail_write:
            FakeClient.fail_write = False
            raise OSError("write failed")
        assert response is False
        self.writes.append((char, bytes(data)))

    async def disconnect(self):
        self.is_connected = False


@pytest.fixture
def fake_bleak(monkeypatch):
    FakeClient.instances = []
    FakeClient.chars = [bluetooth.uuid16("fff3"), bluetooth.uuid16("fff4")]
    FakeClient.fail_connect = None
    FakeClient.fail_write = False
    adverts = {}

    async def discover(seconds, return_adv):
        assert return_adv
        return adverts

    module = SimpleNamespace(BleakClient=FakeClient, BleakScanner=SimpleNamespace(discover=discover))
    monkeypatch.setattr(bluetooth, "_bleak", lambda: module)
    return adverts


def advert(address, name, adv_name=None, rssi=-60):
    return (SimpleNamespace(address=address, name=name), SimpleNamespace(local_name=adv_name, rssi=rssi))


def test_scan_keeps_only_known_strips(fake_bleak):
    fake_bleak.update({
        "a": advert(STRIP_ID.lower(), "ELK-BLEDOM"),
        "b": advert("11:22:33:44:55:66", None, "Triones:B30200", rssi=-90),
        "c": advert("11:22:33:44:55:77", "Headphones"),
        "d": advert("11:22:33:44:55:88", None),
    })
    found = asyncio.run(bluetooth.BleakTransport().scan())
    assert [(d.id, d.name, d.rssi) for d in found] == [
        (STRIP_ID, "ELK-BLEDOM", -60), ("11:22:33:44:55:66", "Triones:B30200", -90)]
    assert [bluetooth.signal(d.rssi) for d in found] == ["strong", "weak"]
    assert bluetooth.signal(-70) == "fair" and bluetooth.signal(None) is None


def test_connects_once_sets_up_and_sends_colours(fake_bleak):
    async def run():
        t = bluetooth.BleakTransport()
        await t.set_colour(STRIP, (1, 2, 3))
        await t.set_colour(STRIP, (4, 5, 6))
        assert len(FakeClient.instances) == 1
        client = FakeClient.instances[0]
        assert client.address == STRIP_ID
        frames = [data for _, data in client.writes]
        assert frames == bluetooth.setup_frames("elk", "ELK-BLEDOM") + [
            bluetooth.colour_frame("elk", "ELK-BLEDOM", bluetooth.strip_rgb((1, 2, 3), STRIP)),
            bluetooth.colour_frame("elk", "ELK-BLEDOM", bluetooth.strip_rgb((4, 5, 6), STRIP))]
        assert {char for char, _ in client.writes} == {bluetooth.uuid16("fff3")}
        # A failed write drops the link; the next colour connects again.
        FakeClient.fail_write = True
        with pytest.raises(ConnectorError, match="unreachable"):
            await t.set_colour(STRIP, (7, 8, 9))
        assert not client.is_connected
        await t.set_colour(STRIP, (7, 8, 9))
        assert len(FakeClient.instances) == 2
        await t.disconnect(STRIP_ID)
        assert not FakeClient.instances[1].is_connected

    asyncio.run(run())


def test_unknown_strips_and_bluetooth_off_are_reported(fake_bleak):
    async def run():
        t = bluetooth.BleakTransport()
        FakeClient.chars = [bluetooth.uuid16("2a00")]
        with pytest.raises(ConnectorError, match="unsupported"):
            await t.set_colour(STRIP, (1, 2, 3))
        assert not FakeClient.instances[0].is_connected
        FakeClient.fail_connect = OSError("The Bluetooth radio is turned off")
        with pytest.raises(ConnectorError, match="no_bluetooth"):
            await t.set_colour(STRIP, (1, 2, 3))
        FakeClient.fail_connect = type("BleakBluetoothNotAvailableError", (Exception,), {})("BLE is unauthorized")
        with pytest.raises(ConnectorError, match="no_bluetooth"):
            await t.set_colour(STRIP, (1, 2, 3))
        FakeClient.fail_connect = TimeoutError()
        with pytest.raises(ConnectorError, match="unreachable"):
            await t.set_colour(STRIP, (1, 2, 3))

    asyncio.run(run())


def test_no_bleak_means_no_bluetooth(monkeypatch):
    import builtins
    real = builtins.__import__

    def deny(name, *args, **kwargs):
        if name == "bleak":
            raise ImportError("no bleak")
        return real(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", deny)
    with pytest.raises(ConnectorError, match="no_bluetooth"):
        asyncio.run(bluetooth.BleakTransport().scan())


# -- the sync loop -----------------------------------------------------------------

class FakeStrips:
    def __init__(self):
        self.devices = [bluetooth.BleLight(STRIP_ID, "ELK-BLEDOM", rssi=-50)]
        self.sent = []
        self.disconnected = []
        self.lights = []  # the strip (with its options) each colour was sent with
        self.error = None
        self.scan_error = None

    async def scan(self):
        if self.scan_error:
            raise self.scan_error
        return list(self.devices)

    async def set_colour(self, light, rgb):
        if self.error:
            raise ConnectorError(self.error)
        self.sent.append((light.id, rgb))
        self.lights.append(light)

    async def turn_off(self, light):
        self.sent.append((light.id, "off"))

    async def disconnect(self, did):
        self.disconnected.append(did)


@pytest.fixture
def brig(tmp_path, monkeypatch):
    monkeypatch.setattr(bluetooth, "RETRY_MIN", 0.02)
    monkeypatch.setattr(bluetooth, "RETRY_MAX", 0.05)
    messages = []

    async def publish(message):
        messages.append(message)

    cfg = Config(tmp_path / "config.json")
    fake = FakeStrips()
    govee_fake = FakeGovee()

    def make(min_interval=0.0):
        lights = controller.LightsController(cfg, tmp_path, publish, govee_transport=govee_fake,
                                             bluetooth_transport=fake)
        lights.bluetooth.min_interval = min_interval
        lights.bluetooth.identify_s = 0.01
        lights.govee.min_interval = 0.0
        return lights

    return make, fake, cfg, messages, govee_fake


def follow(cfg, lights, *targets, **settings):
    cfg.apply_settings({"lights_enabled": True, "lights_targets": list(targets), **settings})
    lights.settings_changed()


def test_scan_lists_saves_and_remembers_strips(brig):
    make, fake, cfg, messages, _ = brig
    lights = make()

    async def run():
        lights.start()
        try:
            lights.request({"action": "bluetooth_scan"})
            await until(lambda: lights.message["bluetooth"]["devices"])
            assert any(m["bluetooth"]["state"] == "searching" for m in messages)
            assert lights.message["bluetooth"] == {"state": "idle", "error": None, "devices": [{
                "id": TARGET, "name": "ELK-BLEDOM", "online": None, "problem": None, "signal": "strong",
                "label": None, "order": "rgb", "on_stop": "keep", "warmth": 0.0, "tint": 0.0,
                "matching": False}]}
            assert lights.message["state"] == "off"  # Hue is untouched
            assert cfg.data["bluetooth"] == {"devices": [{"id": STRIP_ID, "name": "ELK-BLEDOM"}]}

            fake.devices = []
            lights.request({"action": "bluetooth_scan"})
            await until(lambda: lights.message["bluetooth"]["error"] == "not_found")
            assert "bluetooth" not in cfg.data

            fake.scan_error = ConnectorError("no_bluetooth")
            lights.request({"action": "bluetooth_scan"})
            await until(lambda: lights.message["bluetooth"]["error"] == "no_bluetooth")
            assert lights.message["bluetooth"]["state"] == "idle"
        finally:
            await lights.stop()

    asyncio.run(run())
    assert fake.sent == []  # scanning alone never changes a strip

    cfg.save_bluetooth_devices([STRIP.saved()])
    assert make().message["bluetooth"]["devices"][0]["id"] == TARGET


def test_a_followed_strip_syncs_coalesces_and_is_let_go(brig):
    make, fake, cfg, _, _ = brig
    cfg.save_bluetooth_devices([STRIP.saved()])
    lights = make(min_interval=0.3)

    async def run():
        lights.start()
        try:
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await asyncio.sleep(0.05)
            assert fake.sent == []  # not followed yet
            follow(cfg, lights, TARGET, lights_source="accent", lights_brightness=1.0)
            await until(lambda: fake.sent)
            assert fake.sent[0] == (STRIP_ID, (255, 0, 0))
            await until(lambda: lights.message["bluetooth"]["devices"][0]["online"] is True)

            for i in range(30):
                lights.set_playback(Playback(f"song{i}", True, f"#00{i:02x}ff", ()))
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.4)
            assert 2 <= len(fake.sent) <= 4
            assert fake.sent[-1] == (STRIP_ID, (0, 29, 255))

            count = len(fake.sent)
            lights.set_playback(None)
            await asyncio.sleep(0.1)
            assert len(fake.sent) == count  # nothing playing: keeps its last colour

            cfg.apply_settings({"lights_enabled": False})
            lights.settings_changed()
            await until(lambda: fake.disconnected == [STRIP_ID])  # its phone app can connect again
        finally:
            await lights.stop()

    asyncio.run(run())


def test_an_unreachable_strip_is_retried_and_recovers(brig):
    make, fake, cfg, _, _ = brig
    cfg.save_bluetooth_devices([STRIP.saved()])
    lights = make()
    fake.error = "unreachable"

    async def run():
        lights.start()
        try:
            lights.set_playback(Playback("song", True, "#00ff00", ()))
            follow(cfg, lights, TARGET, lights_source="accent", lights_brightness=1.0)
            await until(lambda: lights.message["bluetooth"]["devices"][0]["online"] is False)
            assert lights.message["bluetooth"]["devices"][0]["problem"] is None
            fake.error = "unsupported"
            await until(lambda: lights.message["bluetooth"]["devices"][0]["problem"] == "unsupported")
            fake.error = None
            await until(lambda: fake.sent)
            assert fake.sent[-1] == (STRIP_ID, (0, 255, 0))
            await until(lambda: lights.message["bluetooth"]["devices"][0]["online"] is True)
            assert lights.message["bluetooth"]["devices"][0]["problem"] is None
        finally:
            await lights.stop()
        assert fake.disconnected == [STRIP_ID]  # closing the app lets go of the strip

    asyncio.run(run())


def test_govee_and_bluetooth_share_one_row_of_colours(brig):
    make, fake, cfg, _, govee_fake = brig
    cfg.save_bluetooth_devices([STRIP.saved()])
    cfg.save_govee_devices([{"id": GOVEE_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make()

    async def run():
        lights.start()
        try:
            # A cover that's half red, half blue: one lamp each, not the same colour twice.
            follow(cfg, lights, GOVEE_TARGET, TARGET, lights_brightness=1.0)
            lights.set_playback(Playback("song", True, "#ff0000", ("#ff0000", "#0000ff"),
                                         cover=(("#ff0000", 0.5), ("#0000ff", 0.5))))
            await until(lambda: fake.sent and govee_fake.colours())
            govee_rgb = govee_fake.colours()[-1]
            strip_rgb = fake.sent[-1][1]
            assert {(govee_rgb["r"], govee_rgb["g"], govee_rgb["b"]), strip_rgb} == {(255, 0, 0), (0, 0, 255)}
        finally:
            await lights.stop()

    asyncio.run(run())


# -- a strip's own options -----------------------------------------------------------

def test_options_are_validated_saved_and_survive_a_scan():
    light = bluetooth.with_prefs(STRIP, {"label": " Desk\x00 strip ", "order": "grb", "on_stop": "off",
                                         "warmth": 0.456, "tint": -7})
    assert (light.label, light.order, light.on_stop, light.warmth, light.tint) == ("Desk strip", "grb", "off", 0.46, -1.0)
    assert light.shown_name == "Desk strip"
    assert bluetooth.with_prefs(light, {"label": "", "order": "xyz", "on_stop": None, "warmth": True,
                                        "tint": float("nan")}) == bluetooth.replace(light, label=None)
    saved = light.saved()
    assert saved == {"id": STRIP_ID, "name": "ELK-BLEDOM", "label": "Desk strip", "order": "grb",
                     "on_stop": "off", "warmth": 0.46, "tint": -1.0}
    assert bluetooth.load_devices([saved]) == [light]
    assert STRIP.saved() == {"id": STRIP_ID, "name": "ELK-BLEDOM"}  # defaults aren't written


def test_colours_are_made_linear_matched_and_wires_fixed():
    plain = STRIP
    assert bluetooth.strip_rgb((255, 255, 255), plain) == (255, 255, 255)
    assert bluetooth.strip_rgb((0, 0, 0), plain) == (0, 0, 0)
    r, g, b = bluetooth.strip_rgb((255, 128, 0), plain)
    assert (r, b) == (255, 0) and 50 <= g <= 60  # orange stays orange, not yellow
    assert bluetooth.strip_rgb((10, 0, 0), plain) == (1, 0, 0)  # a dim red stays red, not off
    warm = bluetooth.strip_rgb((255, 255, 255), bluetooth.replace(STRIP, warmth=1.0))
    cool = bluetooth.strip_rgb((255, 255, 255), bluetooth.replace(STRIP, warmth=-1.0))
    assert warm[0] == 255 and warm[2] < 110 and cool[2] == 255 and cool[0] < 110
    pink = bluetooth.strip_rgb((255, 255, 255), bluetooth.replace(STRIP, tint=1.0))
    green = bluetooth.strip_rgb((255, 255, 255), bluetooth.replace(STRIP, tint=-1.0))
    assert pink[1] < 130 < pink[0] and green[1] == 255 > green[0]
    assert bluetooth.strip_rgb((255, 0, 0), bluetooth.replace(STRIP, order="grb")) == (0, 255, 0)
    assert bluetooth.strip_rgb((0, 255, 0), bluetooth.replace(STRIP, order="rbg")) == (0, 0, 255)
    # Black first (some controllers ignore power-off), then power-off.
    assert bluetooth.off_frames("elk", "ELK-BLEDOM") == [bytes.fromhex("7e00050300000000ef"), bytes.fromhex("7e0004000000ff00ef")]
    assert bluetooth.off_frames("triones", "Triones") == [bytes.fromhex("5600000000f0aa"), bytes.fromhex("cc2433")]
    assert bluetooth.off_frames("bj", "BJ_LED") == [bytes.fromhex("6996050200 0000".replace(" ", "")), bytes.fromhex("6996020100")]


def test_identify_set_match_and_forget(brig):
    make, fake, cfg, messages, _ = brig
    cfg.save_bluetooth_devices([STRIP.saved()])
    lights = make()
    act = lambda **m: lights.request({"action": m.pop("action"), "target": TARGET, **m})

    def strip():
        return lights.message["bluetooth"]["devices"][0]

    async def run():
        lights.start()
        try:
            # Identify on a strip that isn't following: red, green, blue, then it rests on white.
            act(action="bluetooth_identify")
            await until(lambda: len(fake.sent) == 4)
            assert [rgb for _, rgb in fake.sent] == [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)]
            await until(lambda: fake.disconnected == [STRIP_ID])  # then it lets go

            # Options are saved and come back in the message; junk is ignored.
            act(action="bluetooth_set", label="Desk", order="rbg", on_stop="off", warmth=0.3, tint=0.1)
            await until(lambda: strip()["label"] == "Desk")
            assert (strip()["order"], strip()["on_stop"], strip()["warmth"], strip()["tint"]) == ("rbg", "off", 0.3, 0.1)
            assert cfg.data["bluetooth"]["devices"][0]["label"] == "Desk"
            lights.request({"action": "bluetooth_set", "target": "ble:00:00:00:00:00:00", "label": "x"})
            lights.request({"action": "bluetooth_set", "target": 7, "label": "x"})
            act(action="bluetooth_set", order="weird")
            await asyncio.sleep(0.05)
            assert strip()["order"] == "rbg"

            # Match colors: white while on, with the strip's options; a warmth change resends it.
            fake.sent.clear()
            act(action="bluetooth_match", on=True)
            await until(lambda: fake.sent)
            assert fake.sent[-1] == (STRIP_ID, (255, 255, 255)) and fake.lights[-1].warmth == 0.3
            assert strip()["matching"] is True
            act(action="bluetooth_set", warmth=0.5)
            await until(lambda: fake.lights[-1].warmth == 0.5)
            act(action="bluetooth_match", on=False)
            # Not following, and it switches off when Afterglow stops: off, then let go.
            await until(lambda: fake.sent[-1] == (STRIP_ID, "off"))
            assert strip()["matching"] is False

            # Following the music, then sync off: it switches off too.
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            follow(cfg, lights, TARGET, lights_source="accent", lights_brightness=1.0)
            await until(lambda: fake.sent[-1] == (STRIP_ID, (255, 0, 0)))
            cfg.apply_settings({"lights_enabled": False})
            lights.settings_changed()
            await until(lambda: fake.sent[-1] == (STRIP_ID, "off"))

            act(action="bluetooth_forget")
            await until(lambda: not lights.message["bluetooth"]["devices"])
            assert "bluetooth" not in cfg.data
        finally:
            await lights.stop()

    asyncio.run(run())


def test_a_scan_keeps_a_strips_options_and_a_strip_with_options(brig):
    make, fake, cfg, _, _ = brig
    cfg.save_bluetooth_devices([{**STRIP.saved(), "label": "Desk", "order": "grb"}])
    lights = make()

    async def run():
        lights.start()
        try:
            lights.request({"action": "bluetooth_scan"})
            await until(lambda: lights.message["bluetooth"]["devices"][0]["signal"] == "strong")
            assert lights.message["bluetooth"]["devices"][0]["label"] == "Desk"
            fake.devices = []  # out of range: still listed, because it has options
            lights.request({"action": "bluetooth_scan"})
            await until(lambda: lights.message["bluetooth"]["error"] == "not_found")
            assert lights.message["bluetooth"]["devices"][0]["order"] == "grb"
        finally:
            await lights.stop()

    asyncio.run(run())
