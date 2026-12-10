import secrets

import pytest
from fastapi.testclient import TestClient

from afterglow.config import Config
from afterglow.engine import Engine
from afterglow.protocol import lights_settings_fields
from afterglow.server import Hub, create_app
from mock.feed import State, create_app as create_mock


def test_lights_settings_validate_without_exposing_pairing(tmp_path):
    config = Config(tmp_path / "config.json")
    secret = secrets.token_hex(24)
    config.update(lambda data: data.update(hue={"app_key": secret}))
    assert config.data.get("lights_enabled") is False
    assert config.data["lights_brightness"] == 0.7
    assert config.data["lights_targets"] == []
    changes = {"hue": {}, "lights_enabled": True, "lights_color": "#AB0033",
               "lights_brightness": True, "lights_targets": ["light:a"] * 51}
    assert config.apply_settings(changes) == ["lights_color", "lights_brightness", "lights_targets"]
    assert config.data["lights_enabled"] is True
    if not secrets.compare_digest(config.data["hue"]["app_key"], secret):
        pytest.fail("set_settings replaced stored pairing", pytrace=False)
    assert "hue" not in lights_settings_fields(config.data)
    # Same rule as the Settings page (lights.mjs): each id 1 to 128 characters.
    assert config.apply_settings({"lights_targets": ["x" * 129]}) == ["lights_targets"]
    assert config.apply_settings({"lights_targets": ["x" * 128]}) == []
    config.update(lambda data: data.update(lights_speed="rapid", lights_source=[],
                                           lights_dim_on_pause=1, lights_brightness=900))
    reloaded = Config(config.path).data
    assert [reloaded[k] for k in ("lights_speed", "lights_source", "lights_dim_on_pause",
                                   "lights_brightness")] == ["medium", "album", True, 0.7]


def receive_type(ws, kind):
    for _ in range(300):
        msg = ws.receive_json()
        if msg["type"] == kind:
            return msg
    pytest.fail(f"no {kind} message")


def subscribe(ws, *topics):
    ws.send_json({"v": 1, "type": "subscribe", "topics": list(topics)})


def action(ws, name, **payload):
    ws.send_json({"v": 1, "type": "lights_action", "action": name, **payload})


def test_real_lights_topic_snapshots_and_keeps_debug(tmp_path):
    hub = Hub()
    config = Config(tmp_path / "config.json")
    config.update(lambda data: data.update(audio_enabled=False))
    engine = Engine(config, hub.broadcast, cache_dir=tmp_path)
    app = create_app(engine, hub, "127.0.0.1", 8900)
    with TestClient(app) as client, client.websocket_connect("/ws") as ws:
        settings = receive_type(ws, "settings")
        assert settings["lights_color"] == "#ff8a3d"
        assert settings["lights_enabled"] is False
        subscribe(ws, "debug", "lights", {})
        assert receive_type(ws, "lights") == {
            "v": 1, "type": "lights", "provider": "hue", "state": "off",
            "bridges": [], "bridge": None, "targets": [], "error": None,
            "govee": {"state": "idle", "error": None, "devices": []},
            "bluetooth": {"state": "idle", "error": None, "devices": []},
        }
        assert next(iter(hub.clients.values())) == {"debug", "lights"}
        subscribe(ws, "debug")
        ws.send_json({"v": 1, "type": "set_settings", "settings": {"lights_brightness": 0.5}})
        assert receive_type(ws, "settings")["lights_brightness"] == 0.5
        assert next(iter(hub.clients.values())) == {"debug"}
        subscribe(ws, "debug", "lights")
        assert receive_type(ws, "lights")["state"] == "off"
        action(ws, "pair", host="https://example.com")
        msg = receive_type(ws, "lights")
        assert (msg["state"], msg["error"]) == ("error", "bad_host")


@pytest.mark.parametrize("fail", [False, True])
def test_mock_search_pair_and_forget(fail):
    app = create_mock(State(), lights_fail=fail)
    with TestClient(app) as client, client.websocket_connect("/ws") as ws:
        subscribe(ws, "lights")
        assert receive_type(ws, "lights")["state"] == "off"
        action(ws, "discover")
        assert receive_type(ws, "lights")["state"] == "searching"
        found = receive_type(ws, "lights")
        assert found["state"] == "not_paired"
        action(ws, "pair", bridge_id=found["bridges"][0]["id"])
        assert receive_type(ws, "lights")["state"] == "press_button"
        result = receive_type(ws, "lights")
        assert result["state"] == ("error" if fail else "connected")
        assert len(result["targets"]) == (0 if fail else 3)
        action(ws, "forget")
        assert receive_type(ws, "lights")["state"] == "off"
