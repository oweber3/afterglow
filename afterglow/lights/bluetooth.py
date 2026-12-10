"""Bluetooth LED strips: the cheap controllers most no-name and store-brand strips use.

No account or hub: the computer talks to the strip over Bluetooth Low Energy, the
way the strip's phone app does. Three command sets cover most strips; which one a
strip speaks is read from its Bluetooth services when Afterglow connects:

- "elk": ELK-BLEDOM / MELK / LEDBLE controllers (apps: Lotus Lantern, duoCo Strip,
  Lotus Lamp X, Keepsmile...). Writes 9-byte ``7E .. EF`` frames to FFF3 (or FFE1).
- "triones": Triones / LEDBlue / Dream~ / QHM controllers (apps: HappyLighting,
  Triones, LED BLE). Writes ``56 RR GG BB 00 F0 AA`` to FFD9 (or FFE9).
- "bj": BJ_LED controllers (app: MohuanLED). Writes ``69 96 ..`` to EE01.

Sources (MIT): github.com/dave-code-ruiz/elkbledom, github.com/Bluetooth-Devices/led-ble
(with flux_led's LEDENET original protocol), github.com/8none1/bj_led.

None of these strips can say what colour they were showing, so unlike Hue and Govee
a strip keeps the last colour when sync stops. A strip takes one Bluetooth
connection at a time: while Afterglow follows it, its phone app can't connect.

``bleak`` is imported only when Bluetooth is first used, so a computer without
Bluetooth (or a broken Bluetooth stack) never stops the backend from starting.
"""

from __future__ import annotations

import asyncio
import logging
import math
import re
import time
from dataclasses import dataclass, field, replace
from typing import Any, Awaitable, Callable, Protocol

from .model import ConnectorError, Playback
from .show import Beat, LampLook, looks, mode, next_change

log = logging.getLogger(__name__)

TARGET_PREFIX = "ble:"
SCAN_SECONDS = 6.0
CONNECT_SECONDS = 15.0
MIN_INTERVAL = 0.2      # between updates to one strip
BEAT_INTERVAL = 0.08    # ... while following the beat
LEAD_S = 0.04           # a Bluetooth write takes about this long to show
HOLD_S = 0.15           # a pulse stays up this long
RETRY_MIN = 2.0
RETRY_MAX = 60.0
MAX_DEVICES = 16
MAX_NAME = 40
# A Windows Bluetooth address (AA:BB:CC:DD:EE:FF) or a Mac's CoreBluetooth UUID.
DEVICE_ID = re.compile(r"[0-9A-F]{2}(?::[0-9A-F]{2}){5}|[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}")


def uuid16(short: str) -> str:
    return f"0000{short}-0000-1000-8000-00805f9b34fb"


# The write characteristic of each command set, most specific first.
WRITE_CHARS: tuple[tuple[str, str], ...] = (
    (uuid16("fff3"), "elk"),
    (uuid16("ffd9"), "triones"),
    (uuid16("ee01"), "bj"),
    (uuid16("ffe1"), "elk"),       # LEDBLE / LED- / JACKYLED: ELK frames on FFE1
    (uuid16("ffe9"), "triones"),   # older Triones firmware
)

# Advertised names of strips we know how to drive (compared upper-case, by prefix).
NAME_PREFIXES = (
    "ELK-", "MELK", "LEDBLE", "LED-", "JACKYLED", "XSL-", "LED LIGHT STRIP", "DUOCO",
    "TRIONES", "LEDBLUE", "DREAM~", "QHM-", "BJ_LED",
    # Store brands that use these controllers under their own name. A strip whose
    # services match none of the command sets is reported as unsupported.
    "MONSTER", "ILLUMINESSENCE",
)
# Strips that take ELK frames with green and blue swapped.
RBG_PREFIXES = ("LED-", "JACKYLED")
# The user's fix for a strip whose colours come out wrong (two of its wires swapped):
# "rgb" as sent, "rbg" green and blue swapped, "grb" red and green swapped.
ORDERS = ("rgb", "rbg", "grb")
# What a strip does when Afterglow stops driving it: keep its last colour, or switch off.
ON_STOP = ("keep", "off")
IDENTIFY = ((255, 0, 0), (0, 255, 0), (0, 0, 255))  # red, green, blue: shows the colours are right
IDENTIFY_S = 0.8
REST_RGB = (255, 255, 255)  # what a strip that isn't following shows after Identify
# Screen colours are gamma-encoded; an LED's light is linear in the value sent. Without
# this, mid-tones come out too light and oranges turn yellow.
GAMMA = 2.2
MATCH_S = 300.0  # Match colors gives up after this long if the page never says it's done


@dataclass(frozen=True)
class BleLight:
    id: str     # the Bluetooth address (Windows) or CoreBluetooth UUID (Mac), upper-case
    name: str   # the advertised name, cleaned
    rssi: int | None = field(default=None, compare=False)  # signal at the last scan, dBm
    # The user's preferences (Settings → Lights → a strip's options).
    label: str | None = None    # their own name for it
    order: str = "rgb"          # ORDERS
    on_stop: str = "keep"       # ON_STOP
    warmth: float = 0.0         # Match colors, -1 (cooler) .. 1 (warmer)
    tint: float = 0.0           # Match colors, -1 (greener) .. 1 (pinker)

    @property
    def target(self) -> str:
        return TARGET_PREFIX + self.id

    @property
    def shown_name(self) -> str:
        return self.label or self.name

    def saved(self) -> dict[str, str]:
        out = {"id": self.id, "name": self.name}
        if self.label:
            out["label"] = self.label
        if self.order != "rgb":
            out["order"] = self.order
        if self.on_stop != "keep":
            out["on_stop"] = self.on_stop
        if self.warmth:
            out["warmth"] = self.warmth
        if self.tint:
            out["tint"] = self.tint
        return out

    def prefs(self) -> tuple[Any, ...]:
        """Everything that changes what the strip is sent for a colour."""
        return (self.order, self.warmth, self.tint)

    def prefs_from(self, other: "BleLight") -> "BleLight":
        """This strip (as just found) with the preferences remembered for it."""
        return replace(self, label=other.label, order=other.order, on_stop=other.on_stop,
                       warmth=other.warmth, tint=other.tint)


def clean_name(value: object) -> str | None:
    """An advertised name made safe to show: printable, trimmed, at most MAX_NAME."""
    if not isinstance(value, str):
        return None
    name = "".join(c for c in value if c.isprintable()).strip()[:MAX_NAME].strip()
    return name or None


def known_name(name: str | None) -> bool:
    return bool(name) and name.upper().startswith(NAME_PREFIXES)


def make_light(device_id: object, name: object) -> BleLight | None:
    if not isinstance(device_id, str):
        return None
    did = device_id.strip().upper()
    clean = clean_name(name)
    if not DEVICE_ID.fullmatch(did) or clean is None:
        return None
    return BleLight(did, clean)


def with_prefs(light: BleLight, entry: dict[str, Any]) -> BleLight:
    """`light` with whichever valid preferences `entry` holds; anything else is ignored."""
    changes: dict[str, Any] = {}
    if "label" in entry:
        changes["label"] = clean_name(entry["label"])  # "" or junk clears it
    if entry.get("order") in ORDERS:
        changes["order"] = entry["order"]
    if entry.get("on_stop") in ON_STOP:
        changes["on_stop"] = entry["on_stop"]
    for key in ("warmth", "tint"):
        value = entry.get(key)
        if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value):
            changes[key] = round(max(-1.0, min(1.0, float(value))), 2)
    return replace(light, **changes)


def load_devices(raw: object) -> list[BleLight]:
    """The remembered strips from config.json, skipping anything malformed."""
    devices: dict[str, BleLight] = {}
    for entry in raw if isinstance(raw, list) else []:
        if isinstance(entry, dict):
            light = make_light(entry.get("id"), entry.get("name"))
            if light is not None:
                devices[light.id] = with_prefs(light, entry)
    return list(devices.values())[:MAX_DEVICES]


def signal(rssi: int | None) -> str | None:
    """How close a strip seemed at the last scan: neighbours' strips show up too."""
    if rssi is None:
        return None
    return "strong" if rssi >= -65 else "fair" if rssi >= -80 else "weak"


def pick_write_char(char_uuids: list[str]) -> tuple[str, str] | None:
    """(characteristic UUID, command set) for a strip's characteristics, or None."""
    have = {u.lower() for u in char_uuids}
    for uuid, family in WRITE_CHARS:
        if uuid in have:
            return uuid, family
    return None


# -- frames --------------------------------------------------------------------

def _byte(v: float) -> int:
    return max(0, min(255, round(v)))


def elk_frame(cmd: int, a: int = 0, b: int = 0, c: int = 0, d: int = 0, e: int = 0) -> bytes:
    return bytes([0x7E, 0x00, cmd, a, b, c, d, e, 0xEF])


def setup_frames(family: str, name: str) -> list[bytes]:
    """Sent once after connecting: wake the strip, switch it on, full brightness
    (the colour carries the level, so a brightness left low in the phone app
    would otherwise dim everything)."""
    if family == "elk":
        frames = []
        if name.upper().startswith("MELK") and not name.upper().startswith("MELK-OF21"):
            frames += [bytes([0x7E, 0x07, 0x83]), bytes([0x7E, 0x04, 0x04])]  # MELK login
        if name.upper().startswith(("LEDBLE", "LED-", "JACKYLED")):
            frames.append(elk_frame(0x04, 0x01))
        else:
            frames.append(elk_frame(0x04, 0xF0, 0x00, 0x01, 0xFF))
        return frames + [elk_frame(0x01, 100)]
    if family == "triones":
        return [bytes([0xCC, 0x23, 0x33])]
    if family == "bj":
        return [bytes([0x69, 0x96, 0x02, 0x01, 0x01])]
    raise ValueError(family)


def off_frames(family: str, name: str) -> list[bytes]:
    """Switch the strip off (the next connect's setup frames switch it on again).
    Black first: some controllers ignore their power-off command (an ELK-BLEDOM
    here did) but every one goes dark on black."""
    black = colour_frame(family, name, (0, 0, 0))
    if family == "elk":
        if name.upper().startswith(("LEDBLE", "LED-", "JACKYLED")):
            return [black, elk_frame(0x04, 0x00)]
        return [black, elk_frame(0x04, 0x00, 0x00, 0x00, 0xFF)]
    if family == "triones":
        return [black, bytes([0xCC, 0x24, 0x33])]
    if family == "bj":
        return [black, bytes([0x69, 0x96, 0x02, 0x01, 0x00])]
    raise ValueError(family)


def reorder(rgb: tuple[int, int, int], order: str) -> tuple[int, int, int]:
    """The colour as a strip with swapped wires needs it (each fix is its own inverse)."""
    r, g, b = rgb
    if order == "rbg":
        return r, b, g
    if order == "grb":
        return g, r, b
    return rgb


def balance(warmth: float, tint: float) -> tuple[float, float, float]:
    """Channel gains for Match colors. Warmer takes blue (and a little green) out,
    cooler takes red out; pinker takes green out, greener takes red and blue out."""
    r = g = b = 1.0
    if warmth > 0:
        b *= 1 - 0.6 * warmth
        g *= 1 - 0.15 * warmth
    elif warmth < 0:
        r *= 1 + 0.6 * warmth
        g *= 1 + 0.15 * warmth
    if tint > 0:
        g *= 1 - 0.5 * tint
    elif tint < 0:
        r *= 1 + 0.5 * tint
        b *= 1 + 0.5 * tint
    return r, g, b


def strip_rgb(rgb: tuple[int, int, int], light: BleLight) -> tuple[int, int, int]:
    """What to send a strip for a screen colour: made linear, matched, wires fixed.
    A channel that is on never rounds down to off, so a dim colour keeps its hue."""
    gains = balance(light.warmth, light.tint)
    out = []
    for value, gain in zip(rgb, gains):
        v = max(0, min(255, int(value)))
        sent = round(255 * (v / 255) ** GAMMA * gain)
        out.append(max(1, sent) if v and gain > 0 else sent)
    return reorder(tuple(out), light.order)  # type: ignore[arg-type]


def colour_frame(family: str, name: str, rgb: tuple[int, int, int]) -> bytes:
    r, g, b = (_byte(c) for c in rgb)
    if family == "elk":
        if name.upper().startswith(RBG_PREFIXES):
            g, b = b, g
        return elk_frame(0x05, 0x03, r, g, b)
    if family == "triones":
        return bytes([0x56, r, g, b, 0x00, 0xF0, 0xAA])
    if family == "bj":
        return bytes([0x69, 0x96, 0x05, 0x02, r, g, b])
    raise ValueError(family)


def kelvin_rgb(kelvin: float) -> tuple[float, float, float]:
    """A white of this colour temperature as RGB (Tanner Helland's fit), for
    strips with no white LEDs."""
    t = max(1000.0, min(40000.0, kelvin)) / 100
    if t <= 66:
        r = 255.0
        g = 99.4708025861 * math.log(t) - 161.1195681661
        b = 0.0 if t <= 19 else 138.5177312231 * math.log(t - 10) - 305.0447927307
    else:
        r = 329.698727446 * (t - 60) ** -0.1332047592
        g = 288.1221695283 * (t - 60) ** -0.0755148492
        b = 255.0
    return tuple(max(0.0, min(255.0, c)) for c in (r, g, b))  # type: ignore[return-value]


def lamp_rgb(look: LampLook) -> tuple[int, int, int]:
    """A lamp's look as the RGB a strip shows: the colour scaled by its level."""
    if look.colour.kelvin:
        base = kelvin_rgb(look.colour.kelvin)
    else:
        h = look.colour.hex
        base = (int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16))
    level = max(0.0, min(1.0, look.level))
    return tuple(_byte(c * level) for c in base)  # type: ignore[return-value]


# -- transport -----------------------------------------------------------------

class Transport(Protocol):
    async def scan(self) -> list[BleLight]: ...
    async def set_colour(self, light: BleLight, rgb: tuple[int, int, int]) -> None: ...
    async def turn_off(self, light: BleLight) -> None: ...
    async def disconnect(self, did: str) -> None: ...


def _bleak():
    try:
        import bleak
    except Exception:  # not installed, or the platform's Bluetooth bindings are missing
        raise ConnectorError("no_bluetooth") from None
    return bleak


def _bluetooth_error(exc: BaseException) -> ConnectorError:
    """A public error code for a Bluetooth failure. Off, missing or not allowed
    (macOS privacy settings) → no_bluetooth."""
    if isinstance(exc, ConnectorError):
        return exc
    if type(exc).__name__ == "BleakBluetoothNotAvailableError":
        return ConnectorError("no_bluetooth")
    text = f"{type(exc).__name__} {exc}".lower()
    if any(w in text for w in ("radio", "adapter", "powered off", "turned off", "not available",
                               "unauthorized", "no bluetooth")):
        return ConnectorError("no_bluetooth")
    return ConnectorError("unreachable")


class _Link:
    def __init__(self, client: Any, char: str, family: str) -> None:
        self.client = client
        self.char = char
        self.family = family


class BleakTransport:
    """Real Bluetooth, through bleak. Keeps one connection per followed strip."""

    def __init__(self, *, scan_seconds: float = SCAN_SECONDS, connect_seconds: float = CONNECT_SECONDS):
        self.scan_seconds = scan_seconds
        self.connect_seconds = connect_seconds
        self._links: dict[str, _Link] = {}
        self._lock = asyncio.Lock()  # Windows handles one scan or connect at a time best

    async def scan(self) -> list[BleLight]:
        bleak = _bleak()
        async with self._lock:
            try:
                found = await bleak.BleakScanner.discover(self.scan_seconds, return_adv=True)
            except Exception as exc:
                raise _bluetooth_error(exc) from None
        lights: dict[str, BleLight] = {}
        others = 0
        for device, adv in found.values():
            name = clean_name(adv.local_name or device.name)
            if not known_name(name):
                others += 1
                continue
            light = make_light(device.address, name)
            if light is not None and len(lights) < MAX_DEVICES:
                rssi = adv.rssi if isinstance(adv.rssi, int) and -127 <= adv.rssi <= 20 else None
                lights[light.id] = replace(light, rssi=rssi)
        log.info("Bluetooth lights: scan found %d strip(s) and %d other device(s)", len(lights), others)
        return list(lights.values())

    async def _connect(self, light: BleLight) -> _Link:
        link = self._links.get(light.id)
        if link is not None and link.client.is_connected:
            return link
        self._links.pop(light.id, None)
        bleak = _bleak()
        async with self._lock:
            client = bleak.BleakClient(light.id, timeout=self.connect_seconds)
            try:
                await client.connect()
            except Exception as exc:
                raise _bluetooth_error(exc) from None
            chars = [str(c.uuid) for s in client.services for c in s.characteristics]
            picked = pick_write_char(chars)
            if picked is None:
                log.warning("Bluetooth lights: %s speaks none of the known command sets (%d characteristics)",
                            light.name, len(chars))
                await _quiet_disconnect(client)
                raise ConnectorError("unsupported")
            link = _Link(client, picked[0], picked[1])
            log.info("Bluetooth lights: connected to a strip (%s command set)", link.family)
            try:
                for frame in setup_frames(link.family, light.name):
                    await client.write_gatt_char(link.char, frame, response=False)
                    await asyncio.sleep(0.05)
            except Exception as exc:
                await _quiet_disconnect(client)
                raise _bluetooth_error(exc) from None
            self._links[light.id] = link
            return link

    async def set_colour(self, light: BleLight, rgb: tuple[int, int, int]) -> None:
        link = await self._connect(light)
        await self._write(light, link, [colour_frame(link.family, light.name, strip_rgb(rgb, light))])

    async def turn_off(self, light: BleLight) -> None:
        link = await self._connect(light)
        await self._write(light, link, off_frames(link.family, light.name))

    async def _write(self, light: BleLight, link: _Link, frames: list[bytes]) -> None:
        try:
            for frame in frames:
                await link.client.write_gatt_char(link.char, frame, response=False)
        except Exception as exc:
            self._links.pop(light.id, None)
            await _quiet_disconnect(link.client)
            raise _bluetooth_error(exc) from None

    async def disconnect(self, did: str) -> None:
        link = self._links.pop(did, None)
        if link is not None:
            await _quiet_disconnect(link.client)


async def _quiet_disconnect(client: Any) -> None:
    try:
        await asyncio.wait_for(client.disconnect(), 5.0)
    except Exception:
        pass


# -- the sync loop -------------------------------------------------------------

class BluetoothLights:
    """Keeps the followed Bluetooth strips on the song's colours.

    Runs beside the Hue and Govee loops and shares their settings: Sync lights,
    colour source, brightness, dim on pause, the beat, and `lights_targets`
    (as "ble:<device id>"). Its strips come after the Hue and Govee lamps in
    the row the colours are spread across.

    Each strip also has its own options (README.md, `bluetooth_set`): a name,
    a fix for swapped wires, Match colors (warmth and tint), and whether it
    switches off when Afterglow stops driving it. `bluetooth_identify` shows
    red, green and blue on it; `bluetooth_match` shows white while the user
    matches it to the screen.
    """

    def __init__(self, config, changed: Callable[[], Awaitable[None]],
                 transport: Transport | None = None, *, min_interval: float = MIN_INTERVAL,
                 clock: Callable[[], float] = time.monotonic,
                 beat: Beat | None = None, before: Callable[[], int] = lambda: 0,
                 identify_s: float = IDENTIFY_S):
        """`before`: how many Hue and Govee lamps come before these in the row."""
        self.config = config
        self.changed = changed
        self.transport = transport or BleakTransport()
        self.min_interval = min_interval
        self.clock = clock
        self.beat = beat
        self.before = before
        self.identify_s = identify_s
        raw = config.data.get("bluetooth")
        self.devices = {d.id: d for d in load_devices(raw.get("devices") if isinstance(raw, dict) else None)}
        self.playback: Playback | None = None
        self.searching = False
        self.error: str | None = None
        self._online: dict[str, bool] = {}
        self._problem: dict[str, str] = {}
        # What each connected strip was last sent: (colour, the strip's prefs()).
        self._applied: dict[str, tuple[tuple[int, int, int], tuple[Any, ...]]] = {}
        self._connected: set[str] = set()
        self._next_send: dict[str, float] = {}
        self._retry_at: dict[str, float] = {}
        self._backoff: dict[str, float] = {}
        self._matching: dict[str, float] = {}  # strip -> when Match colors gives up
        self._ops: list[dict[str, Any]] = []  # identify / set / forget, in order
        self._scan_requested = False
        self._closing = False
        self._wake: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None

    # -- public --------------------------------------------------------------
    def public(self) -> dict[str, Any]:
        devices = sorted(self.devices.values(), key=lambda d: (d.shown_name.casefold(), d.id))
        return {"state": "searching" if self.searching else "idle", "error": self.error,
                "devices": [{"id": d.target, "name": d.name, "online": self._online.get(d.id),
                             "problem": self._problem.get(d.id), "signal": signal(d.rssi),
                             "label": d.label, "order": d.order, "on_stop": d.on_stop,
                             "warmth": d.warmth, "tint": d.tint, "matching": d.id in self._matching}
                            for d in devices]}

    def start(self) -> None:
        self._closing = False
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._run(), name="afterglow-bluetooth")

    async def stop(self) -> None:
        self._closing = True
        self.wake()
        if self._task is not None:
            await self._task
            self._task = None

    def wake(self) -> None:
        if self._wake is not None:
            self._wake.set()

    def set_playback(self, playback: Playback | None) -> None:
        if playback != self.playback:
            self.playback = playback
            self.wake()

    def request(self, message: dict[str, Any]) -> None:
        """A `lights_action` for the Bluetooth strips (BLUETOOTH_ACTIONS)."""
        action = message.get("action")
        if action == "bluetooth_scan":
            self._scan_requested = True
        elif action in ("bluetooth_identify", "bluetooth_set", "bluetooth_forget", "bluetooth_match"):
            did = self._device_id(message.get("target"))
            if did is None:
                return
            self._ops.append({**message, "did": did})
        else:
            return
        self.wake()

    def followed_count(self) -> int:
        return len(self._followed()) if self.config.data["lights_enabled"] else 0

    def _device_id(self, target: object) -> str | None:
        if not isinstance(target, str) or not target.startswith(TARGET_PREFIX):
            return None
        did = target[len(TARGET_PREFIX):]
        return did if did in self.devices else None

    # -- loop ----------------------------------------------------------------
    async def _run(self) -> None:
        assert self._wake is not None
        try:
            while not self._closing:
                self._wake.clear()
                try:
                    if self._ops:
                        await self._op(self._ops.pop(0))
                        continue
                    if self._scan_requested:
                        self._scan_requested = False
                        await self._scan()
                        continue
                    delay = await self._step()
                except Exception:
                    log.warning("Bluetooth lights operation failed", exc_info=True)
                    delay = 5.0
                if delay is None or delay > 0:
                    try:
                        await asyncio.wait_for(self._wake.wait(), delay)
                    except TimeoutError:
                        pass
        finally:
            self._matching.clear()
            for did in list(self._connected):
                await self._drop(did)

    def _followed(self) -> set[str]:
        targets = self.config.data["lights_targets"]
        return {did for did in self.devices if TARGET_PREFIX + did in targets}

    def _driven(self) -> set[str]:
        """The strips this loop keeps a colour on: followed ones while sync is on."""
        return self._followed() if self.config.data["lights_enabled"] else set()

    async def _save_devices(self) -> None:
        try:
            await asyncio.to_thread(self.config.save_bluetooth_devices,
                                    [d.saved() for d in self.devices.values()])
        except OSError:
            log.warning("Bluetooth lights could not save the found strips to config")

    async def _scan(self) -> None:
        self.searching, self.error = True, None
        await self.changed()
        try:
            found = await self.transport.scan()
        except Exception as exc:  # never leave the page on "Scanning…"
            found = []
            self.error = "no_bluetooth" if str(exc) == "no_bluetooth" else "failed"
        finally:
            self.searching = False
        # A strip that is followed, connected or has its own settings stays on the list.
        keep = self._followed() | self._connected | {
            did for did, d in self.devices.items() if d.saved().keys() - {"id", "name"}}
        devices = {}
        for d in found[:MAX_DEVICES]:
            old = self.devices.get(d.id)
            devices[d.id] = d.prefs_from(old) if old is not None else d
        for did in keep - devices.keys():
            if did in self.devices:
                devices[did] = self.devices[did]
        before = [d.saved() for d in self.devices.values()]
        self.devices = devices
        if [d.saved() for d in devices.values()] != before:
            await self._save_devices()
        if not found and self.error is None:
            self.error = "not_found"
        await self.changed()

    async def _op(self, op: dict[str, Any]) -> None:
        did = op["did"]
        if did not in self.devices:
            return  # forgotten meanwhile
        action = op["action"]
        if action == "bluetooth_set":
            await self._set(did, op)
        elif action == "bluetooth_forget":
            self._matching.pop(did, None)
            if did in self._connected:
                await self._drop(did)
            self.devices.pop(did)
            for state in (self._online, self._problem, self._retry_at, self._backoff, self._next_send):
                state.pop(did, None)
            await self._save_devices()
            await self.changed()
        elif action == "bluetooth_match":
            if op.get("on") is True:
                self._matching[did] = self.clock() + MATCH_S
            else:
                self._matching.pop(did, None)
            await self.changed()
        elif action == "bluetooth_identify":
            await self._identify(did)

    async def _set(self, did: str, op: dict[str, Any]) -> None:
        light = self.devices[did]
        changed = with_prefs(light, {k: op[k] for k in ("label", "order", "on_stop", "warmth", "tint")
                                     if k in op})
        if changed == light:
            return
        self.devices[did] = changed
        await self._save_devices()
        await self.changed()

    async def _identify(self, did: str) -> None:
        """Red, green, blue on the strip, then back to what it should show."""
        light = self.devices[did]
        try:
            for rgb in IDENTIFY:
                await self.transport.set_colour(light, rgb)
                await asyncio.sleep(self.identify_s)
        except ConnectorError as exc:
            await self._failed(did, str(exc))
            return
        self._connected.add(did)
        self._applied.pop(did, None)  # the next step puts the song's colour back
        if did not in self._driven() and did not in self._matching:
            # Not following: rest on white, or off if that's what it does when sync stops.
            try:
                if light.on_stop == "off":
                    await self.transport.turn_off(light)
                else:
                    await self.transport.set_colour(light, REST_RGB)
            except ConnectorError:
                pass

    async def _drop(self, did: str) -> None:
        """Stop driving a strip: switch it off if the user asked for that, then let go
        of it so its phone app can connect again."""
        self._connected.discard(did)
        self._applied.pop(did, None)
        light = self.devices.get(did)
        if light is not None and light.on_stop == "off":
            try:
                await self.transport.turn_off(light)
            except Exception:
                pass
        try:
            await self.transport.disconnect(did)
        except Exception:
            pass

    async def _step(self) -> float | None:
        settings = self.config.data
        now = self.clock()
        for did, until in list(self._matching.items()):
            if now >= until or did not in self.devices:
                self._matching.pop(did)
                await self.changed()
        keep = self._driven()
        active = keep | self._matching.keys()
        # A strip no longer driven is let go, so its phone app can connect again.
        for did in sorted(self._connected - active):
            await self._drop(did)
        for did in list(self._online):
            if did not in active:
                self._online.pop(did, None)
                self._problem.pop(did, None)
        wants: dict[str, tuple[int, int, int]] = {did: REST_RGB for did in self._matching}
        delays: list[float] = [until - now for until in self._matching.values()]
        moving = False
        if keep and self.playback:
            moving = mode(self.playback, settings) != "off"
            at = self.clock() + LEAD_S
            offset = self.before()
            order = sorted(keep)
            shown = looks(offset + len(order), self.playback, settings, self.beat, at,
                          hold=HOLD_S, limited=offset)
            for did, look in zip(order, shown[offset:]):
                wants.setdefault(did, lamp_rgb(look))  # Match colors wins over the song
            if moving:
                when = next_change(self.playback, settings, self.beat, at, hold=HOLD_S)
                if when is not None:
                    delays.append(when - at)
        # With no track the strips keep their last colour, as Hue's do.
        interval = BEAT_INTERVAL if moving or self._matching else self.min_interval
        for did in sorted(wants):
            light = self.devices[did]
            want = (wants[did], light.prefs())
            if self._applied.get(did) == want:
                continue
            now = self.clock()
            if now < self._retry_at.get(did, 0.0):
                delays.append(self._retry_at[did] - now)
                continue
            wait = self._next_send.get(did, 0.0) - now
            if wait > 0:
                delays.append(wait)
                continue
            self._next_send[did] = now + interval
            try:
                await self.transport.set_colour(light, want[0])
            except ConnectorError as exc:
                await self._failed(did, str(exc))
                delays.append(self._retry_at[did] - self.clock())
                continue
            self._connected.add(did)
            self._applied[did] = want
            if self._online.get(did) is not True:
                self._online[did] = True
                self._problem.pop(did, None)
                self._backoff.pop(did, None)
                await self.changed()
            delays.append(0.0)  # look again at once: the latest playback replaces anything older
        return max(0.0, min(delays)) if delays else None

    async def _failed(self, did: str, code: str) -> None:
        self._connected.discard(did)
        self._applied.pop(did, None)
        delay = self._backoff.get(did, RETRY_MIN)
        if code == "unsupported":
            delay = RETRY_MAX  # it won't start speaking a known command set; check rarely
        self._backoff[did] = min(RETRY_MAX, delay * 2)
        self._retry_at[did] = self.clock() + delay
        problem = code if code in ("unsupported", "no_bluetooth") else None
        if self._online.get(did) is not False or self._problem.get(did) != problem:
            log.warning("Bluetooth lights: a strip is not answering (%s); will keep trying", code)
            self._online[did] = False
            if problem:
                self._problem[did] = problem
            else:
                self._problem.pop(did, None)
            await self.changed()
