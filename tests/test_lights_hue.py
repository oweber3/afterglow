"""The Hue controller and CLIP API tested with an in-process bridge."""

import asyncio
import json
import logging
import secrets
import ssl
import struct

import httpx
import pytest

from afterglow.config import Config
from afterglow.lights import controller, hue
from afterglow.lights.colour import GAMUTS, clamp_gamut, srgb_to_xy
from afterglow.lights.discovery import lan_host, parse_mdns
from afterglow.lights.model import Bridge, ConnectorError, Playback
from afterglow.lights.show import kelvin_xy
from afterglow.lights.sync import RateLimit, fades
from afterglow.protocol import LIGHTS_DEFAULTS

BRIDGE_ID = "001788fffe123456"
HOST = "192.168.1.20"
BASE = "/clip/v2/resource"
ORIGINAL_A = {"on": {"on": False}, "dimming": {"brightness": 34.0},
              "color_temperature": {"mirek": 240}}
ORIGINAL_B = {"on": {"on": True}, "dimming": {"brightness": 50.0},
              "color": {"xy": {"x": 0.4, "y": 0.4}}}


class FakeBridge:
    def __init__(self, monkeypatch):
        self.key = secrets.token_hex(24)
        self.button = False
        self.offline = False
        self.host = HOST
        self.revoked = False
        self.pair_attempts = 0
        self.requests = []
        self.writes = []
        self.a_name = "Desk"
        self.refuse_off_colour = False
        self.missing = set()
        self.client = httpx.Client(transport=httpx.MockTransport(self.handle))
        monkeypatch.setattr(hue, "_https", self.exchange)

    def exchange(self, context, peer, bridge, method, path, body, key):
        if self.offline or bridge.host != self.host:
            raise OSError("fake bridge offline")
        headers = {} if key is None else {"hue-application-key": key}
        response = self.client.request(method, f"https://{HOST}{path}", json=body, headers=headers)
        return BRIDGE_ID, response.status_code, response.json()

    def handle(self, request):
        path = request.url.path
        self.requests.append((request.method, path))
        if path == "/api":
            self.pair_attempts += 1
            if json.loads(request.content)["generateclientkey"] is not True:
                return httpx.Response(400, json={})
            result = {"success": {"username": self.key}} if self.button else {"error": {"type": 101}}
            return httpx.Response(200, json=[result])
        if self.revoked or request.headers.get("hue-application-key") != self.key:
            return httpx.Response(403, json={})
        if request.method == "PUT":
            body = json.loads(request.content)
            if path.rsplit("/", 1)[-1] in self.missing:
                return httpx.Response(404, json={"data": [], "errors": [{"description": "not found"}]})
            if self.refuse_off_colour and body.get("on") == {"on": False} and len(body) > 1:
                return httpx.Response(400, json={"data": [], "errors": [{"description": "device off"}]})
            self.writes.append((path, body))
            return httpx.Response(200, json={"data": [], "errors": []})
        return httpx.Response(200, json={"data": [
            {"id": "b", "type": "light", "metadata": {"name": "Accent"},
             "owner": {"rid": "dev-b"}, **ORIGINAL_B, "color": {
                 **ORIGINAL_B["color"], "gamut_type": "C"}},
            {"id": "c", "type": "light", "metadata": {"name": "White lamp"},
             "owner": {"rid": "dev-c"}, "on": {"on": True}},
            {"id": "a", "type": "light", "metadata": {"name": self.a_name},
             "owner": {"rid": "dev-a"}, **ORIGINAL_A,
             "color_temperature": {"mirek": 240, "mirek_valid": True},
             "color": {"xy": {"x": 0.5, "y": 0.4}, "gamut_type": "C"}},
            {"id": "room", "type": "room", "metadata": {"name": "Kitchen"},
             "children": [{"rid": "dev-a", "rtype": "device"}, {"rid": "dev-b", "rtype": "device"}],
             "services": [{"rtype": "grouped_light", "rid": "roomlights"}]},
            {"id": "zone", "type": "zone", "metadata": {"name": "Downstairs"},
             "children": [{"rid": "a", "rtype": "light"}, {"rid": "c", "rtype": "light"}],
             "services": [{"rtype": "grouped_light", "rid": "zonelights"}]},
        ], "errors": []})


@pytest.fixture
def bridge(monkeypatch):
    fake = FakeBridge(monkeypatch)
    yield fake
    fake.client.close()


@pytest.fixture
def rig(tmp_path, monkeypatch, bridge):
    async def mdns():
        return [Bridge(BRIDGE_ID, HOST)]

    monkeypatch.setattr(hue, "mdns_bridges", mdns)
    monkeypatch.setattr(controller, "PAIR_POLL", 0.02)
    messages = []

    async def publish(message):
        messages.append(message)

    cfg = Config(tmp_path / "config.json")
    lights = controller.LightsController(cfg, tmp_path, publish)
    return lights, messages, cfg


async def until(condition):
    async with asyncio.timeout(4):
        while not condition():
            await asyncio.sleep(0.01)


def test_pairing_discovers_waits_and_lists_targets(rig, bridge, caplog):
    lights, messages, cfg = rig
    caplog.set_level(logging.DEBUG)

    async def run():
        lights.start()
        try:
            await asyncio.sleep(0.03)
            assert not bridge.requests
            lights.request({"action": "discover"})
            await until(lambda: lights.message["state"] == "not_paired")
            assert [m["state"] for m in messages] == ["searching", "not_paired"]
            lights.request({"action": "pair", "bridge_id": BRIDGE_ID})
            await until(lambda: lights.message["state"] == "press_button")
            await until(lambda: bridge.pair_attempts >= 2)
            # A bridge response containing the key as a display name must not
            # leak it in a topic message.
            bridge.a_name = "Desk " + bridge.key
            bridge.button = True
            await until(lambda: lights.message["state"] == "connected")
            assert list(cfg.data["hue"]) == ["bridge_id", "host", "app_key"]
            assert lights.message["bridge"] == {"id": BRIDGE_ID, "name": "Hue Bridge"}
            assert [target["id"] for target in lights.message["targets"]] == [
                "room:room", "zone:zone", "light:b", "light:a"]
            for rendered in (json.dumps(messages), json.dumps(cfg.settings), caplog.text):
                if bridge.key in rendered:
                    pytest.fail("pairing credential exposed", pytrace=False)
            assert all(not m["targets"] for m in messages if m["state"] != "connected")
        finally:
            await lights.stop()

    asyncio.run(run())


def test_pairing_times_out_and_can_be_cancelled(rig, monkeypatch):
    lights, messages, cfg = rig
    monkeypatch.setattr(controller, "PAIR_TIMEOUT", 0.25)

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "press_button")
            lights.request({"action": "identify", "target": "light:a"})
            await until(lambda: lights.message["state"] == "error")
            assert lights.message["error"] == "button_timeout"
            assert any(m["state"] == "press_button" for m in messages)
            assert "hue" not in cfg.data
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "press_button")
            lights.request({"action": "forget"})
            await until(lambda: lights.message["state"] == "off")
            assert "hue" not in cfg.data
        finally:
            await lights.stop()

    asyncio.run(run())


def test_revoked_pairing_is_dropped(rig, bridge, caplog):
    lights, messages, cfg = rig
    bridge.button = True
    bridge.revoked = True

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["error"] == "unauthorized")
            assert lights.message["state"] == "not_paired"
            assert lights.message["bridge"] is None
            assert "hue" not in cfg.data
            if bridge.key in json.dumps(messages) or bridge.key in caplog.text:
                pytest.fail("pairing credential exposed", pytrace=False)
        finally:
            await lights.stop()

    asyncio.run(run())


def test_bridge_recovers_after_disconnect(rig, bridge):
    lights, messages, cfg = rig
    cfg.apply_settings({"lights_enabled": True})
    lights.settings_changed()
    bridge.button = True

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            bridge.offline = True
            cfg.apply_settings({"lights_targets": ["light:a"]})
            lights.settings_changed()
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: lights.message["state"] == "unreachable")
            assert lights.message["targets"] == []
            bridge.offline = False
            await until(lambda: lights.message["state"] == "connected")
            assert lights.message["targets"]
            await until(lambda: len(bridge.writes) == 1)
        finally:
            await lights.stop()

    asyncio.run(run())


@pytest.mark.parametrize("exit_kind", ["disable", "forget", "shutdown"])
def test_sync_journals_dims_and_restores(rig, bridge, tmp_path, exit_kind):
    lights, _, cfg = rig
    cfg.apply_settings({"lights_enabled": True, "lights_source": "accent", "accent_color": "#00ff00",
                        "lights_targets": ["room:room", "light:a"], "lights_speed": "fast"})
    lights.settings_changed()
    bridge.button = True
    snapshot = tmp_path / f"hue-snapshot-{BRIDGE_ID}.json"

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            lights.set_playback(Playback("song", True, "#ff0000", ()))
            await until(lambda: len(bridge.writes) == 1)
            path, payload = bridge.writes[0]
            assert path == BASE + "/grouped_light/roomlights"
            assert payload["dimming"] == {"brightness": 70.0}
            assert payload["color"]["xy"] == dict(zip(("x", "y"), clamp_gamut(
                srgb_to_xy("#00ff00")[0], GAMUTS["C"])))
            assert payload["dynamics"] == {"duration": 800}
            assert json.loads(snapshot.read_text()) == {"a": ORIGINAL_A, "b": ORIGINAL_B}

            # After a burst, only the final pause is applied.
            for playing in (False, True, False):
                lights.set_playback(Playback("song", playing, "#ff0000", ()))
            await until(lambda: len(bridge.writes) == 2)
            assert bridge.writes[1][1]["dimming"] == {"brightness": 21.0}
            lights.set_playback(None)
            await asyncio.sleep(0.13)
            assert len(bridge.writes) == 2

            if exit_kind == "disable":
                cfg.apply_settings({"lights_enabled": False})
                lights.settings_changed()
                await until(lambda: lights.message["state"] == "off")
            elif exit_kind == "forget":
                lights.request({"action": "forget"})
                await until(lambda: lights.message["state"] == "not_paired")
                assert "hue" not in cfg.data
        finally:
            await lights.stop()

        assert bridge.writes[-2:] == [(BASE + "/light/a", ORIGINAL_A), (BASE + "/light/b", ORIGINAL_B)]
        assert not snapshot.exists()

    asyncio.run(run())


@pytest.mark.parametrize("moved", [False, True])
def test_startup_retries_crash_snapshot_with_sync_disabled(tmp_path, bridge, monkeypatch, moved):
    cfg = Config(tmp_path / "config.json")
    cfg.save_hue_pairing({"bridge_id": BRIDGE_ID, "host": HOST, "app_key": bridge.key})
    snapshot = tmp_path / f"hue-snapshot-{BRIDGE_ID}.json"
    snapshot.write_text(json.dumps({"a": ORIGINAL_A, "b": ORIGINAL_B}), encoding="utf-8")
    messages = []

    async def publish(message):
        messages.append(message)

    bridge.offline = True
    if moved:
        bridge.host = "192.168.1.21"

    async def mdns():
        return [Bridge(BRIDGE_ID, bridge.host)]

    monkeypatch.setattr(hue, "mdns_bridges", mdns)

    async def run():
        lights = controller.LightsController(cfg, tmp_path, publish)
        lights.start()
        try:
            await until(lambda: lights.message["state"] == "unreachable")
            assert snapshot.exists()
            bridge.offline = False
            await until(lambda: lights.message["state"] == "off")
            assert not snapshot.exists()
            assert bridge.writes == [(BASE + "/light/a", ORIGINAL_A), (BASE + "/light/b", ORIGINAL_B)]
            assert cfg.data["hue"]["host"] == bridge.host
            assert [m["state"] for m in messages] == ["unreachable", "off"]
        finally:
            await lights.stop()

    asyncio.run(run())


def test_identify_group_uses_the_bridge_alert(rig, bridge):
    lights, _, _ = rig
    bridge.button = True

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            lights.request({"action": "identify", "target": "zone:zone"})
            await until(lambda: bool(bridge.writes))
            assert bridge.writes == [(BASE + "/grouped_light/zonelights", {"alert": {"action": "breathe"}})]
        finally:
            await lights.stop()

    asyncio.run(run())


def test_rate_limit_caps_groups_independently_and_the_whole_bridge():
    now = [10.0]
    limiter = RateLimit(lambda: now[0])
    limiter.record("grouped_light", "room")
    assert limiter.delay("light", "desk") == pytest.approx(0.1)
    assert limiter.delay("grouped_light", "room") == 1
    now[0] += 0.1
    assert limiter.delay("grouped_light", "other") == 0
    limiter.record("grouped_light", "other")
    assert limiter.delay("grouped_light", "room") == pytest.approx(0.9)
    now[0] += 1.0
    assert limiter.delay("grouped_light", "room") == 0


def test_gamma_correct_conversion_and_gamut_projection():
    mixed, luminance = srgb_to_xy("#808000")
    assert mixed == pytest.approx((0.44416, 0.51657), abs=0.00002)
    assert luminance == pytest.approx(0.2056, abs=0.0002)
    red, _ = srgb_to_xy("#ff0000")
    assert clamp_gamut(red, GAMUTS["B"]) == GAMUTS["B"][0]
    assert clamp_gamut((0.31, 0.33), GAMUTS["C"]) == (0.31, 0.33)
    assert srgb_to_xy("#000000")[1] == 0


def test_album_assigns_palette_in_stable_order_and_keeps_dark_colours_lit():
    lamps = [{"id": rid, "type": "light", "color": {"gamut_type": "C"}} for rid in "dcba"]
    inventory = hue.parse_inventory(lamps)
    playback = Playback("song", True, "#000000", ("#ff0000", "#ffffff", "#00ff00"))
    settings = LIGHTS_DEFAULTS | {"lights_targets": ["light:d", "light:b", "light:a", "light:c"]}
    commands = fades(inventory, playback, settings, inventory.coloured)
    assert [command.rid for command in commands] == list("abcd")
    assert commands[0].body["dimming"]["brightness"] > 0
    # Black and white become white light (4000 K for a neutral grey); colours keep their xy.
    white = dict(zip(("x", "y"), clamp_gamut(kelvin_xy(4000), GAMUTS["C"])))
    assert [command.body["color"]["xy"] for command in commands] == [
        white, dict(zip(("x", "y"), clamp_gamut(srgb_to_xy("#ff0000")[0], GAMUTS["C"]))),
        white, dict(zip(("x", "y"), clamp_gamut(srgb_to_xy("#00ff00")[0], GAMUTS["C"]))),
    ]
    # The black accent dims its lamp but keeps it lit.
    assert commands[0].body["dimming"]["brightness"] == pytest.approx(70 * 0.35, abs=0.1)
    assert all(command.body["dynamics"] == {"duration": 2000} for command in commands)


def test_tls_trusts_signify_roots_and_checks_the_bridge_common_name():
    context = hue._context()
    assert context.verify_mode == ssl.CERT_REQUIRED
    # A Python distribution may already populate a fresh store with rejected roots.
    baseline = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).cert_store_stats()["x509_ca"]
    assert context.cert_store_stats()["x509_ca"] == baseline + 2
    cert = {"subject": ((("commonName", BRIDGE_ID.upper()),),)}
    assert hue._bridge_cn(cert, BRIDGE_ID) == BRIDGE_ID
    assert hue._bridge_cn(cert, "") == BRIDGE_ID
    with pytest.raises(ConnectorError):
        hue._bridge_cn(cert, "001788fffe654321")


@pytest.mark.parametrize("value", ["https://192.168.0.1", "192.168.0.1:8900", "192.168.0.1/path",
                                  "127.0.0.1", "100.64.0.1", "8.8.8.8", "::1", [], {}])
def test_manual_pairing_rejects_non_lan_hosts(value):
    assert lan_host(value) is None


def test_mdns_parses_hue_bridge_id_and_address():
    def dns_name(name):
        return b"".join(bytes([len(p)]) + p.encode("ascii") for p in name.split(".")) + b"\0"

    def record(name, typ, data):
        return dns_name(name) + struct.pack("!HHIH", typ, 1, 60, len(data)) + data

    service = "_hue._tcp.local"
    instance = "Hue Bridge." + service
    data = f"bridgeid={BRIDGE_ID.upper()}".encode()
    packet = struct.pack("!6H", 0, 0x8400, 0, 1, 0, 3)
    packet += record(service, 12, dns_name(instance))
    packet += record(instance, 16, bytes([len(data)]) + data)
    packet += record(instance, 33, struct.pack("!HHH", 0, 0, 443) + dns_name("bridge.local"))
    packet += record("bridge.local", 1, bytes((192, 168, 1, 20)))
    assert parse_mdns(packet, "192.168.1.10") == [Bridge(BRIDGE_ID, HOST)]
    assert parse_mdns(packet[:-1], "192.168.1.10") == []


def test_cancel_stops_the_button_wait_and_keeps_an_existing_pairing(rig, bridge):
    lights, messages, cfg = rig
    bridge.button = True

    async def run():
        lights.start()
        try:
            lights.request({"action": "discover"})
            await until(lambda: lights.message["state"] == "not_paired")
            bridge.button = False
            lights.request({"action": "pair", "bridge_id": BRIDGE_ID})
            await until(lambda: lights.message["state"] == "press_button")
            lights.request({"action": "cancel"})
            # Back to the found bridges at once, not after the 30 s timeout.
            await until(lambda: lights.message["state"] == "not_paired")
            assert lights.message["bridges"] and lights.message["error"] is None
            attempts = bridge.pair_attempts
            await asyncio.sleep(0.1)
            assert bridge.pair_attempts == attempts

            bridge.button = True
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            saved = dict(cfg.data["hue"])
            bridge.button = False
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "press_button")
            lights.request({"action": "cancel"})
            await until(lambda: lights.message["state"] in ("connecting", "connected"))
            assert cfg.data["hue"] == saved
            assert lights.message["bridge"]["id"] == BRIDGE_ID
            # Outside a wait, cancel changes nothing.
            await until(lambda: lights.message["state"] == "connected")
            before = list(messages)
            lights.request({"action": "cancel"})
            await asyncio.sleep(0.1)
            assert messages == before
        finally:
            await lights.stop()

    asyncio.run(run())


def test_restore_falls_back_to_power_when_the_bridge_refuses_the_old_colour(rig, bridge, tmp_path):
    lights, _, cfg = rig
    cfg.apply_settings({"lights_enabled": True, "lights_targets": ["light:a", "light:b"]})
    lights.settings_changed()
    bridge.button = True
    snapshot = tmp_path / f"hue-snapshot-{BRIDGE_ID}.json"

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            lights.set_playback(Playback("song", True, "#ff0000", ("#00ff00",)))
            await until(lambda: len(bridge.writes) == 2)
            bridge.refuse_off_colour = True
            cfg.apply_settings({"lights_enabled": False})
            lights.settings_changed()
            await until(lambda: lights.message["state"] == "off")
        finally:
            await lights.stop()
        # Light a was off: its colour is refused, so at least its power comes back.
        assert bridge.writes[-2:] == [(BASE + "/light/a", {"on": {"on": False}}),
                                      (BASE + "/light/b", ORIGINAL_B)]
        assert not snapshot.exists()

    asyncio.run(run())


def test_a_corrupt_snapshot_is_set_aside(tmp_path, bridge):
    cfg = Config(tmp_path / "config.json")
    cfg.save_hue_pairing({"bridge_id": BRIDGE_ID, "host": HOST, "app_key": bridge.key})
    snapshot = tmp_path / f"hue-snapshot-{BRIDGE_ID}.json"
    snapshot.write_text("{not json", encoding="utf-8")
    cfg.apply_settings({"lights_enabled": True})

    async def publish(message):
        pass

    async def run():
        lights = controller.LightsController(cfg, tmp_path, publish)
        lights.start()
        try:
            await until(lambda: lights.message["state"] == "connected")
            assert snapshot.with_suffix(".bad").exists()
        finally:
            await lights.stop()

    asyncio.run(run())


def test_a_failed_identify_keeps_the_targets(rig, bridge):
    lights, _, _ = rig
    bridge.button = True
    bridge.missing.add("zonelights")

    async def run():
        lights.start()
        try:
            lights.request({"action": "pair", "host": HOST})
            await until(lambda: lights.message["state"] == "connected")
            lights.request({"action": "identify", "target": "zone:zone"})
            await until(lambda: lights.message["error"] is not None)
            assert lights.message["state"] == "connected"
            assert lights.message["error"] == "not_found"
            assert lights.message["targets"]
        finally:
            await lights.stop()

    asyncio.run(run())


@pytest.mark.parametrize("status", [429, 503])
def test_a_busy_bridge_is_retried_like_a_dropped_one(monkeypatch, status):
    def busy(*_args):
        return BRIDGE_ID, status, None

    monkeypatch.setattr(hue, "_https", busy)

    async def run():
        with pytest.raises(ConnectorError, match="unreachable"):
            await hue.HueConnector().write(hue.Pairing(Bridge(BRIDGE_ID, HOST), "k" * 40), "light", "a", {})

    asyncio.run(run())
