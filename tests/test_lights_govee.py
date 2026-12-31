"""Govee LAN lights: messages, a fake UDP lamp on loopback, and the sync loop."""

import asyncio
import json
import logging
import socket

import pytest

from afterglow.config import Config
from afterglow.lights import controller, govee, hue
from afterglow.lights.model import Bridge, Playback
from afterglow.protocol import LIGHTS_DEFAULTS
from test_lights_hue import BASE, BRIDGE_ID, HOST, ORIGINAL_A, ORIGINAL_B, FakeBridge, until

LAMP_ID = "1F:80:C5:32:32:36:72:4E"
LAMP_IP = "192.168.1.23"
TARGET = "govee:" + LAMP_ID
SCAN_REPLY = {"msg": {"cmd": "scan", "data": {
    "ip": LAMP_IP, "device": LAMP_ID, "sku": "H6076", "bleVersionHard": "3.01.01",
    "bleVersionSoft": "1.03.01", "wifiVersionHard": "1.00.10", "wifiVersionSoft": "1.02.03"}}}
ORIGINAL = {"on": True, "brightness": 40, "color": [255, 120, 0], "kelvin": 0}


def decode(packet):
    msg = json.loads(packet)["msg"]
    return msg["cmd"], msg["data"]


# -- messages ----------------------------------------------------------------------

def test_scan_reply_from_the_official_docs_is_parsed():
    device = govee.parse_scan(json.dumps(SCAN_REPLY).encode())
    assert device == govee.GoveeDevice(LAMP_ID, LAMP_IP, "H6076")
    assert device.name == "Govee Floor Lamp"
    assert device.target == TARGET
    lower = json.loads(json.dumps(SCAN_REPLY))
    lower["msg"]["data"].update(device=LAMP_ID.lower(), sku="h9999")
    assert govee.parse_scan(json.dumps(lower).encode()) == govee.GoveeDevice(LAMP_ID, LAMP_IP, "H9999")
    assert govee.GoveeDevice(LAMP_ID, LAMP_IP, "H9999").name == "Govee light"


@pytest.mark.parametrize("change", [
    {"ip": "8.8.8.8"}, {"ip": "not an ip"}, {"device": "../../etc"}, {"device": 7},
    {"sku": "<script>"}, {"ip": None},
])
def test_scan_replies_that_are_not_a_home_device_are_ignored(change):
    reply = json.loads(json.dumps(SCAN_REPLY))
    reply["msg"]["data"].update(change)
    assert govee.parse_scan(json.dumps(reply).encode()) is None


@pytest.mark.parametrize("packet", [
    b"", b"not json", b"[]", b'{"msg": 3}', b'{"msg": {"cmd": "devStatus", "data": {}}}',
    json.dumps({"msg": {"cmd": "scan", "data": {}}, "pad": "x" * 3000}).encode(),
])
def test_junk_packets_are_ignored(packet):
    assert govee.parse_scan(packet) is None


def test_commands_match_the_lan_api():
    assert decode(govee.scan_request()) == ("scan", {"account_topic": "reserve"})
    assert decode(govee.turn(True)) == ("turn", {"value": 1})
    assert decode(govee.turn(False)) == ("turn", {"value": 0})
    assert decode(govee.brightness(20)) == ("brightness", {"value": 20})
    assert decode(govee.brightness(0)) == ("brightness", {"value": 1})
    assert decode(govee.brightness(250)) == ("brightness", {"value": 100})
    assert decode(govee.colour((0, 12, 8))) == (
        "colorwc", {"color": {"r": 0, "g": 12, "b": 8}, "colorTemInKelvin": 0})
    assert decode(govee.colour_temperature(7200))[1]["colorTemInKelvin"] == 7200
    assert decode(govee.status_request()) == ("devStatus", {})


def test_status_reply_becomes_a_restorable_snapshot():
    data = {"onOff": 1, "brightness": 100, "color": {"r": 255, "g": 0, "b": 0}, "colorTemInKelvin": 7200}
    assert govee.parse_status(data) == {"on": True, "brightness": 100, "color": [255, 0, 0], "kelvin": 7200}
    assert govee.parse_status({"onOff": 0, "brightness": 5})["color"] == [0, 0, 0]
    assert govee.parse_status({"onOff": "yes", "brightness": 5}) is None
    assert [decode(p) for p in govee.restore_packets({"on": True, "brightness": 30, "color": [1, 2, 3], "kelvin": 0})] == [
        ("colorwc", {"color": {"r": 1, "g": 2, "b": 3}, "colorTemInKelvin": 0}),
        ("brightness", {"value": 30}), ("turn", {"value": 1})]
    assert decode(govee.restore_packets({"on": True, "brightness": 30, "color": [0, 0, 0], "kelvin": 3000})[0])[1][
        "colorTemInKelvin"] == 3000
    assert [decode(p) for p in govee.restore_packets({"on": False})] == [("turn", {"value": 0})]


def test_purple_matches_a_bluetooth_strip():
    from afterglow.lights import bluetooth, show
    look = show.LampLook(show.lamp_colour("#8040ff"), 1.0, 0)
    sent = govee.lamp_state(look)["color"]
    assert sent == list(bluetooth.strip_rgb(bluetooth.lamp_rgb(look), bluetooth.BleLight("AA:BB:CC:DD:EE:FF", "strip")))
    assert sent[0] < 128 and sent[1] < 64 and sent[2] == 255  # deep purple, not lilac


def test_one_colour_picked_like_hue_and_only_changes_are_sent():
    settings = dict(LIGHTS_DEFAULTS, accent_color="album")
    dark = Playback("song", True, "#402000", ("#ffffff",))
    want = govee.desired_state(dark, settings)
    # The main (accent) colour at full saturation, made linear (128 -> 56) like a
    # Bluetooth strip's; a dark colour is dimmer but stays lit.
    assert want["color"] == [255, 56, 0]
    assert 70 * 0.25 <= want["brightness"] < 70
    # A white is sent as a colour temperature, a neutral one at 4000 K.
    paused = govee.desired_state(Playback("song", False, "#ffffff", ()), settings)
    assert paused == {"on": True, "brightness": 21, "color": [255, 255, 255], "kelvin": 4000}
    fixed = govee.desired_state(dark, settings | {"lights_source": "fixed", "lights_color": "#0000ff"})
    assert fixed == {"on": True, "brightness": 70, "color": [0, 0, 255]}

    first = [decode(p)[0] for p in govee.update_packets(want, None)]
    assert first == ["turn", "colorwc", "brightness"]
    assert govee.update_packets(want, want) == []
    assert [decode(p) for p in govee.update_packets(paused, want)] == [
        ("colorwc", {"color": {"r": 0, "g": 0, "b": 0}, "colorTemInKelvin": 4000}), ("brightness", {"value": 21})]
    assert [decode(p) for p in govee.update_packets(want | {"brightness": 21}, want)] == [
        ("brightness", {"value": 21})]


def test_remembered_devices_are_validated():
    raw = [{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}, {"id": LAMP_ID, "ip": "1.1.1.1", "sku": "H6076"},
           "junk", {"id": "x"}]
    assert govee.load_devices(raw) == [govee.GoveeDevice(LAMP_ID, LAMP_IP, "H6076")]
    assert govee.load_devices(None) == []


# -- real UDP against a fake lamp on loopback ---------------------------------------

class FakeLamp(asyncio.DatagramProtocol):
    """A Govee lamp on loopback: it answers the port that asked, as a real one does (the
    connector sends from the very socket it waits on for the answer)."""

    def __init__(self):
        self.commands = []
        self.replied_to = set()  # the reply ports the connector sent from
        self.transport = None

    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        cmd, payload = decode(data)
        self.commands.append((cmd, payload))
        self.replied_to.add(addr[1])
        reply_to = addr
        if cmd == "scan":
            reply = json.loads(json.dumps(SCAN_REPLY))
            reply["msg"]["data"]["ip"] = "127.0.0.1"
            self.transport.sendto(json.dumps(reply).encode(), reply_to)
            self.transport.sendto(b"noise", reply_to)
        elif cmd == "devStatus":
            self.transport.sendto(json.dumps({"msg": {"cmd": "devStatus", "data": {
                "onOff": 1, "brightness": 40, "color": {"r": 255, "g": 120, "b": 0},
                "colorTemInKelvin": 0}}}).encode(), reply_to)


async def start_lamp(loop):
    """The fake lamp, on a port the kernel picks and the transport reports.

    Neither port is guessed here and bound later, so nothing else can take one in between. (These
    were the fixed 8931/8932, so a second copy of the suite, or another run of the app's tests at
    the same time, got "Only one usage of each socket address" instead of a lamp. The kernel's
    ephemeral range is far above 4001, so Govee's real ports are never used: CLAUDE.md.)"""
    transport, lamp = await loop.create_datagram_endpoint(FakeLamp, local_addr=("127.0.0.1", 0))
    return transport, lamp, transport.get_extra_info("sockname")[1]


def loopback_lan(device_port: int, listen_port: int = 0):
    """The real connector, talking to the fake lamp on loopback.

    listen_port 0: the connector picks its own reply port when it binds it (as it binds the real
    4002), so no reply port is picked here and then left free for it to claim."""
    return govee.GoveeLan(scan_to=("127.0.0.1", device_port), listen_host="127.0.0.1",
                          listen_port=listen_port, command_port=device_port,
                          accept=lambda ip: ip == "127.0.0.1", scan_seconds=0.3, status_seconds=0.3)


def port_is_free(port):
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


@pytest.mark.filterwarnings("error::ResourceWarning")
def test_udp_scan_status_and_commands_with_a_fake_lamp():
    async def run():
        loop = asyncio.get_running_loop()
        transport, lamp, device_port = await start_lamp(loop)
        lan = loopback_lan(device_port)
        try:
            found = await lan.scan()
            assert found == [govee.GoveeDevice(LAMP_ID, "127.0.0.1", "H6076")]
            assert lamp.commands[0] == ("scan", {"account_topic": "reserve"})
            assert await lan.status("127.0.0.1") == ORIGINAL
            lamp.commands.clear()
            await lan.send("127.0.0.1", [govee.turn(True), govee.brightness(55)])
            await until(lambda: len(lamp.commands) == 2)
            assert lamp.commands == [("turn", {"value": 1}), ("brightness", {"value": 55})]
            with pytest.raises(govee.ConnectorError):
                await lan.send("8.8.8.8", [govee.turn(True)])
        finally:
            transport.close()
        # The lamp is gone: no reply, no exception (Windows reports an ICMP reset on read).
        assert await lan.status("127.0.0.1") is None
        # Every reply port the connector bound is closed again.
        assert lamp.replied_to and all(port_is_free(port) for port in lamp.replied_to)

    asyncio.run(run())


def test_a_busy_reply_port_is_reported():
    async def run():
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as holder:
            holder.bind(("127.0.0.1", 0))  # taken for as long as the holder is open
            busy = holder.getsockname()[1]
            lan = loopback_lan(busy, busy)  # never sends: the reply port fails to bind first
            with pytest.raises(govee.ConnectorError, match="port_busy"):
                await lan.scan()

    asyncio.run(run())


# -- the sync loop with a fake transport --------------------------------------------

class FakeTransport:
    def __init__(self):
        self.devices = [govee.GoveeDevice(LAMP_ID, LAMP_IP, "H6076")]
        self.online = True
        self.port_busy = False
        self.sent = []
        self.status_calls = 0
        self.scans = 0
        self.state = dict(ORIGINAL)

    async def scan(self):
        self.scans += 1
        return list(self.devices) if self.online else []

    async def status(self, ip):
        self.status_calls += 1
        if self.port_busy:
            raise govee.ConnectorError("port_busy")
        return dict(self.state) if self.online and ip == self.devices[0].ip else None

    async def send(self, ip, packets):
        self.sent.append((ip, [decode(p) for p in packets]))

    def colours(self):
        return [data["color"] for _, packets in self.sent for cmd, data in packets if cmd == "colorwc"]


@pytest.fixture
def grig(tmp_path, monkeypatch):
    monkeypatch.setattr(govee, "RETRY_MIN", 0.02)
    monkeypatch.setattr(govee, "RETRY_MAX", 0.05)
    messages = []

    async def publish(message):
        messages.append(message)

    cfg = Config(tmp_path / "config.json")
    fake = FakeTransport()

    def make(**kwargs):
        lights = controller.LightsController(cfg, tmp_path, publish, govee_transport=fake)
        lights.govee.min_interval = kwargs.get("min_interval", 0.0)
        return lights

    return make, fake, cfg, messages


def follow(cfg, lights, *targets, **settings):
    cfg.apply_settings({"lights_enabled": True, "lights_targets": list(targets), **settings})
    lights.settings_changed()


def test_scan_lists_saves_and_remembers_devices(grig, tmp_path):
    make, fake, cfg, messages = grig
    lights = make()

    async def run():
        lights.start()
        try:
            lights.request({"action": "govee_scan"})
            await until(lambda: lights.message["govee"]["devices"])
            assert any(m["govee"]["state"] == "searching" for m in messages)
            assert lights.message["govee"] == {"state": "idle", "error": None, "devices": [{
                "id": TARGET, "name": "Govee Floor Lamp", "sku": "H6076", "ip": LAMP_IP, "online": True}]}
            assert lights.message["state"] == "off"  # Hue is untouched
            assert cfg.data["govee"] == {"devices": [{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}]}

            fake.devices = []
            lights.request({"action": "govee_scan"})
            await until(lambda: lights.message["govee"]["error"] == "not_found")
            assert lights.message["govee"]["devices"] == []
            assert "govee" not in cfg.data
        finally:
            await lights.stop()

    asyncio.run(run())
    assert fake.sent == []  # scanning alone never changes a light

    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    again = make()
    assert again.message["govee"]["devices"][0]["id"] == TARGET


def test_followed_lamp_syncs_coalesces_and_restores(grig, tmp_path):
    make, fake, cfg, _ = grig
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make(min_interval=0.3)
    snapshot = tmp_path / "govee-snapshot.json"

    async def run():
        lights.start()
        try:
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await asyncio.sleep(0.05)
            assert fake.sent == []  # not followed yet
            follow(cfg, lights, TARGET)
            await until(lambda: len(fake.sent) == 1)
            assert fake.sent[0] == (LAMP_IP, [("turn", {"value": 1}), (
                "colorwc", {"color": {"r": 255, "g": 0, "b": 0}, "colorTemInKelvin": 0}),
                ("brightness", {"value": 70})])
            assert json.loads(snapshot.read_text()) == {LAMP_ID: ORIGINAL}

            # A burst of 30 track changes: only a few updates go out, and the last one wins.
            for i in range(30):
                lights.set_playback(Playback(f"song{i}", True, f"#00{i:02x}ff", ()))
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.4)
            assert 2 <= len(fake.sent) <= 4
            assert fake.colours()[-1] == {"r": 0, "g": 2, "b": 255}  # #001dff (the last track), made linear

            # Nothing playing: the lamp keeps its last colour.
            count = len(fake.sent)
            lights.set_playback(None)
            await asyncio.sleep(0.1)
            assert len(fake.sent) == count

            cfg.apply_settings({"lights_enabled": False})
            lights.settings_changed()
            await until(lambda: not snapshot.exists())
            assert fake.sent[-1][1] == [
                ("colorwc", {"color": {"r": 255, "g": 120, "b": 0}, "colorTemInKelvin": 0}),
                ("brightness", {"value": 40}), ("turn", {"value": 1})]
        finally:
            await lights.stop()

    asyncio.run(run())


def test_shutdown_and_crash_restore(grig, tmp_path):
    make, fake, cfg, _ = grig
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    snapshot = tmp_path / "govee-snapshot.json"

    async def run():
        lights = make()
        lights.start()
        follow(cfg, lights, TARGET)
        lights.set_playback(Playback("song", True, "#ff0000", ()))
        await until(lambda: len(fake.sent) == 1)
        await lights.stop()
        assert fake.sent[-1][1][-1] == ("turn", {"value": 1})
        assert not snapshot.exists()

        # A crash left a snapshot and sync is now off: it's restored on the next start.
        snapshot.write_text(json.dumps({LAMP_ID: {"on": False, "brightness": 10, "color": [0, 0, 0], "kelvin": 0}}))
        cfg.apply_settings({"lights_enabled": False})
        lights = make()
        lights.start()
        await until(lambda: not snapshot.exists())
        await lights.stop()
        assert fake.sent[-1][1] == [("turn", {"value": 0})]

    asyncio.run(run())


def test_an_offline_lamp_is_retried_quietly_and_recovers(grig, caplog):
    make, fake, cfg, _ = grig
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make()
    fake.online = False

    async def run():
        lights.start()
        try:
            follow(cfg, lights, TARGET)
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: fake.status_calls >= 6)
            assert fake.sent == []
            assert lights.message["govee"]["devices"][0]["online"] is False
            assert fake.scans >= 2  # it looks for a new address too

            # It comes back on a new address.
            fake.devices = [govee.GoveeDevice(LAMP_ID, "192.168.1.77", "H6076")]
            fake.online = True
            await until(lambda: fake.sent)
            assert fake.sent[0][0] == "192.168.1.77"
            assert lights.message["govee"]["devices"][0] == {
                "id": TARGET, "name": "Govee Floor Lamp", "sku": "H6076", "ip": "192.168.1.77", "online": True}
            assert cfg.data["govee"]["devices"][0]["ip"] == "192.168.1.77"
        finally:
            await lights.stop()

    with caplog.at_level(logging.INFO, logger="afterglow.lights.govee"):
        asyncio.run(run())
    warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warnings) == 1 and "not answering" in warnings[0].getMessage()
    assert LAMP_IP not in caplog.text and LAMP_ID not in caplog.text


def test_hue_and_govee_follow_the_music_together(grig, tmp_path, monkeypatch):
    make, fake, cfg, _ = grig
    bridge = FakeBridge(monkeypatch)

    async def mdns():
        return [Bridge(BRIDGE_ID, HOST)]

    monkeypatch.setattr(hue, "mdns_bridges", mdns)
    monkeypatch.setattr(controller, "PAIR_POLL", 0.02)
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make()
    bridge.button = True

    async def run():
        lights.start()
        try:
            follow(cfg, lights, "room:room", "light:a", TARGET, lights_source="accent", accent_color="#00ff00")
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            assert lights.message["targets"] and lights.message["govee"]["devices"]
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: bridge.writes and fake.sent)
            assert bridge.writes[0][0] == BASE + "/grouped_light/roomlights"
            assert fake.colours() == [{"r": 0, "g": 255, "b": 0}]
            # Govee targets don't confuse Hue's selection, and vice versa.
            assert all("govee" not in path for path, _ in bridge.writes)
        finally:
            await lights.stop()
        assert bridge.writes[-2:] == [(BASE + "/light/a", ORIGINAL_A), (BASE + "/light/b", ORIGINAL_B)]
        assert fake.sent[-1][1][-1] == ("turn", {"value": 1})
        assert not (tmp_path / "govee-snapshot.json").exists()

    try:
        asyncio.run(run())
    finally:
        bridge.client.close()


def test_a_busy_reply_port_is_shown_not_mistaken_for_an_offline_lamp(grig, monkeypatch):
    make, fake, cfg, _ = grig
    monkeypatch.setattr(govee, "RETRY_MAX", 0.2)
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    lights = make()
    fake.port_busy = True

    async def run():
        lights.start()
        try:
            follow(cfg, lights, TARGET)
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: lights.message["govee"]["error"] == "port_busy")
            assert lights.message["govee"]["devices"][0]["online"] is None
            assert fake.sent == []  # no colour without the lamp's own state to restore
            fake.port_busy = False
            await until(lambda: fake.sent)
            assert lights.message["govee"]["error"] is None
        finally:
            await lights.stop()

    asyncio.run(run())


def test_non_finite_numbers_in_a_status_reply_are_rejected():
    parsed = govee.parse_message(b'{"msg":{"cmd":"devStatus","data":{"onOff":1,"brightness":Infinity}}}')
    assert govee.parse_status(parsed[1]) is None
    assert govee.parse_status({"onOff": 1, "brightness": 50,
                               "color": {"r": float("-inf"), "g": float("nan"), "b": 3}}) == {
        "on": True, "brightness": 50, "color": [0, 0, 3], "kelvin": 0}


def test_a_scan_that_fails_unexpectedly_still_ends_the_search(grig):
    make, fake, cfg, messages = grig
    lights = make()

    async def broken():
        raise OSError("no network")

    fake.scan = broken

    async def run():
        lights.start()
        try:
            lights.request({"action": "govee_scan"})
            await until(lambda: lights.message["govee"]["error"] == "failed")
            assert lights.message["govee"]["state"] == "idle"
        finally:
            await lights.stop()

    asyncio.run(run())


def test_a_lamp_marked_online_by_a_scan_syncs_with_an_early_clock(grig):
    make, fake, cfg, _ = grig
    lights = make()
    lights.govee.clock = lambda: 1.0  # just after boot: well inside the 30 s check interval

    async def run():
        lights.start()
        try:
            lights.request({"action": "govee_scan"})
            await until(lambda: lights.message["govee"]["devices"])
            follow(cfg, lights, TARGET)
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: fake.sent)
            assert fake.status_calls == 1  # the lamp's own state was read before the first colour
        finally:
            await lights.stop()

    asyncio.run(run())


def test_a_scan_right_after_start_keeps_a_lamp_waiting_to_be_restored(grig, tmp_path):
    make, fake, cfg, _ = grig
    cfg.save_govee_devices([{"id": LAMP_ID, "ip": LAMP_IP, "sku": "H6076"}])
    snapshot = tmp_path / "govee-snapshot.json"
    snapshot.write_text(json.dumps({LAMP_ID: ORIGINAL}))
    fake.online = False  # unplugged, not followed, and not found by the scan
    lights = make()

    async def run():
        lights.request({"action": "govee_scan"})  # queued before the loop's first step
        lights.start()
        try:
            await until(lambda: lights.message["govee"]["error"] == "not_found")
            assert [d["id"] for d in lights.message["govee"]["devices"]] == [TARGET]
            assert cfg.data["govee"]["devices"][0]["id"] == LAMP_ID
        finally:
            await lights.stop()
        assert json.loads(snapshot.read_text()) == {LAMP_ID: ORIGINAL}

    asyncio.run(run())
