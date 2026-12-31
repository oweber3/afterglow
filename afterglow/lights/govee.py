"""Govee lights over Govee's official LAN API: UDP on the home network, no account.

Protocol (https://app-h5.govee.com/user-manual/wlan-guide): a scan goes to the
multicast group 239.255.255.250 port 4001, devices answer on port 4002, and
commands (`turn`, `brightness`, `colorwc`, `devStatus`) go to the device on port
4003. Only `devStatus` gets a reply, so a device that stops answering it is
treated as offline. The user must switch on "LAN Control" for the device in the
Govee Home app.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import socket
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Awaitable, Callable, Protocol

from .colour import led_value
from .discovery import lan_address
from .model import ConnectorError, Playback
from .show import Beat, LampLook, looks, mode, next_change
from .sync import Journal

log = logging.getLogger(__name__)

MULTICAST = ("239.255.255.250", 4001)
LISTEN_PORT = 4002
COMMAND_PORT = 4003
SCAN_SECONDS = 2.0
STATUS_SECONDS = 1.0
MIN_INTERVAL = 0.4      # between updates to one device: at most 2.5 a second
BEAT_INTERVAL = 0.1     # ... while following the beat: up to 10 a second
LEAD_S = 0.05           # a LAN command takes about this long to show
HOLD_S = 0.15           # a pulse stays up this long, then steps back down (a Govee lamp can't fade)
CHECK_INTERVAL = 30.0   # how often a followed device is asked whether it's still there
FRESH_SECONDS = 2.0     # a status this recent still counts as the lamp's own state
RETRY_MIN = 1.0
RETRY_MAX = 60.0
MAX_PACKET = 2048
MAX_DEVICES = 32
TARGET_PREFIX = "govee:"
DEVICE_ID = re.compile(r"[0-9A-F]{2}(?::[0-9A-F]{2}){5,7}")
SKU = re.compile(r"[A-Z0-9]{3,12}")

# Friendly names for common lamps from Govee's LAN-supported list. Others show as "Govee light".
NAMES = {
    "H1630": "Govee Lantern Floor Lamp", "H16B0": "Govee Floor Lamp 3",
    "H16C0": "Govee Floor Lamp 3 Lite", "H6072": "Govee Floor Lamp", "H6073": "Govee Floor Lamp",
    "H6076": "Govee Floor Lamp", "H6078": "Govee Cylinder Floor Lamp", "H607C": "Govee Floor Lamp 2",
    "H60B0": "Govee Uplighter Floor Lamp", "H60B1": "Govee Torchiere Floor Lamp",
    "H60B2": "Govee Tree Floor Lamp", "H60B3": "Govee Uplighter Floor Lamp",
    "H8076": "Govee Floor Lamp", "H807C": "Govee Corner Floor Lamp 2",
    "H6022": "Govee Table Lamp 2", "H6052": "Govee Table Lamp", "H8022": "Govee Table Lamp 2S",
}


@dataclass(frozen=True)
class GoveeDevice:
    id: str   # the device's MAC-like identity, e.g. 1F:80:C5:32:32:36:72:4E
    ip: str
    sku: str

    @property
    def target(self) -> str:
        return TARGET_PREFIX + self.id

    @property
    def name(self) -> str:
        return NAMES.get(self.sku, "Govee light")

    def saved(self) -> dict[str, str]:
        return {"id": self.id, "ip": self.ip, "sku": self.sku}


# -- messages ------------------------------------------------------------------

def command(cmd: str, data: dict[str, Any]) -> bytes:
    return json.dumps({"msg": {"cmd": cmd, "data": data}}, separators=(",", ":")).encode()


def scan_request() -> bytes:
    return command("scan", {"account_topic": "reserve"})


def turn(on: bool) -> bytes:
    return command("turn", {"value": 1 if on else 0})


def brightness(value: int) -> bytes:
    return command("brightness", {"value": max(1, min(100, int(value)))})


def colour(rgb: tuple[int, int, int]) -> bytes:
    r, g, b = (max(0, min(255, int(c))) for c in rgb)
    # A colour temperature of 0 tells the device to use the RGB value.
    return command("colorwc", {"color": {"r": r, "g": g, "b": b}, "colorTemInKelvin": 0})


def colour_temperature(kelvin: int) -> bytes:
    return command("colorwc", {"color": {"r": 0, "g": 0, "b": 0},
                               "colorTemInKelvin": max(2000, min(9000, int(kelvin)))})


def status_request() -> bytes:
    return command("devStatus", {})


def parse_message(packet: bytes) -> tuple[str, dict[str, Any]] | None:
    if len(packet) > MAX_PACKET:
        return None
    try:
        msg = json.loads(packet)["msg"]
        cmd, data = msg["cmd"], msg["data"]
    except (ValueError, KeyError, TypeError):
        return None
    if not isinstance(cmd, str) or not isinstance(data, dict):
        return None
    return cmd, data


def parse_scan(packet: bytes, accept: Callable[[str], bool] = lan_address) -> GoveeDevice | None:
    parsed = parse_message(packet)
    if parsed is None or parsed[0] != "scan":
        return None
    data = parsed[1]
    return _device(data.get("device"), data.get("ip"), data.get("sku"), accept)


def _device(device_id: object, ip: object, sku: object,
            accept: Callable[[str], bool] = lan_address) -> GoveeDevice | None:
    if not all(isinstance(v, str) for v in (device_id, ip, sku)):
        return None
    device_id, sku = device_id.strip().upper(), sku.strip().upper()
    ip = ip.strip()
    if not DEVICE_ID.fullmatch(device_id) or not SKU.fullmatch(sku) or not accept(ip):
        return None
    return GoveeDevice(device_id, ip, sku)


def _int(value: object, low: int, high: int) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return max(low, min(high, int(value)))


def parse_status(data: dict[str, Any]) -> dict[str, Any] | None:
    """A devStatus reply as a snapshot we can restore later, or None."""
    on = data.get("onOff")
    level = _int(data.get("brightness"), 1, 100)
    if on not in (0, 1) or level is None:
        return None
    rgb = data.get("color") if isinstance(data.get("color"), dict) else {}
    channels = [_int(rgb.get(c), 0, 255) for c in "rgb"]
    kelvin = _int(data.get("colorTemInKelvin"), 0, 9000) or 0
    return {"on": bool(on), "brightness": level,
            "color": [c or 0 for c in channels], "kelvin": kelvin if kelvin >= 2000 else 0}


def load_devices(raw: object) -> list[GoveeDevice]:
    """The remembered devices from config.json, skipping anything malformed."""
    devices: dict[str, GoveeDevice] = {}
    for entry in raw if isinstance(raw, list) else []:
        if isinstance(entry, dict):
            device = _device(entry.get("id"), entry.get("ip"), entry.get("sku"))
            if device is not None:
                devices[device.id] = device
    return list(devices.values())[:MAX_DEVICES]


def lamp_state(look: LampLook) -> dict[str, Any]:
    """A lamp's look as a Govee state. Like Hue's xy colour, the colour is at
    full value and the brightness sets the level, so dark colours aren't muddy.
    The colour is made linear like a Bluetooth strip's, or a purple shows as lilac.
    A white is sent as a colour temperature (``kelvin``)."""
    hex_colour = look.colour.hex
    rgb = [led_value(int(hex_colour[i:i + 2], 16)) for i in (1, 3, 5)]
    state = {"on": True, "brightness": max(1, min(100, round(look.level * 100))), "color": rgb}
    if look.colour.kelvin:
        state["kelvin"] = max(2000, min(9000, look.colour.kelvin))
    return state


def desired_state(playback: Playback, settings: dict[str, Any]) -> dict[str, Any]:
    """A lone lamp with no beat: the main colour, picked the way Hue picks it."""
    return lamp_state(looks(1, playback, settings, None, 0.0)[0])


def update_packets(want: dict[str, Any], applied: dict[str, Any] | None) -> list[bytes]:
    """Only what changed since the last update. A fresh device gets everything."""
    applied = applied or {}
    packets = []
    if applied.get("on") is not True:
        packets.append(turn(True))
    if applied.get("color") != want["color"] or applied.get("kelvin") != want.get("kelvin"):
        packets.append(colour_temperature(want["kelvin"]) if want.get("kelvin")
                       else colour(tuple(want["color"])))
    if applied.get("brightness") != want["brightness"]:
        packets.append(brightness(want["brightness"]))
    return packets


def restore_packets(snapshot: dict[str, Any]) -> list[bytes]:
    if not snapshot.get("on"):
        return [turn(False)]
    kelvin = snapshot.get("kelvin") or 0
    rgb = snapshot.get("color") or [255, 255, 255]
    return [colour_temperature(kelvin) if kelvin else colour(tuple(rgb)),
            brightness(snapshot.get("brightness") or 100), turn(True)]


# -- transport -----------------------------------------------------------------

class Transport(Protocol):
    async def scan(self) -> list[GoveeDevice]: ...
    async def status(self, ip: str) -> dict[str, Any] | None: ...
    async def send(self, ip: str, packets: list[bytes]) -> None: ...


class GoveeLan:
    """Real UDP. Each call opens and closes its own socket, so nothing is left open."""

    def __init__(self, *, scan_to: tuple[str, int] = MULTICAST, listen_host: str = "",
                 listen_port: int = LISTEN_PORT, command_port: int = COMMAND_PORT,
                 accept: Callable[[str], bool] = lan_address,
                 scan_seconds: float = SCAN_SECONDS, status_seconds: float = STATUS_SECONDS):
        self.scan_to = scan_to
        self.listen = (listen_host, listen_port)
        self.command_port = command_port
        self.accept = accept
        self.scan_seconds = scan_seconds
        self.status_seconds = status_seconds
        self._lock = asyncio.Lock()  # one listener on the fixed reply port at a time

    def _listener(self) -> socket.socket:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.bind(self.listen)
        except OSError:
            # Another app (for example a home-automation hub) is using the reply port.
            sock.close()
            raise ConnectorError("port_busy") from None
        sock.setblocking(False)
        return sock

    async def _replies(self, sock: socket.socket, seconds: float):
        loop = asyncio.get_running_loop()
        deadline = time.monotonic() + seconds
        while (remaining := deadline - time.monotonic()) > 0:
            try:
                packet, (sender, _) = await asyncio.wait_for(
                    loop.sock_recvfrom(sock, MAX_PACKET + 1), remaining)
            except TimeoutError:
                return
            except OSError:
                # Windows reports an earlier ICMP "port unreachable" on the next read.
                await asyncio.sleep(0.01)
                continue
            yield packet, sender

    async def scan(self) -> list[GoveeDevice]:
        found: dict[str, GoveeDevice] = {}
        loop = asyncio.get_running_loop()
        async with self._lock:
            with self._listener() as sock:
                sent = False
                # With a VPN, WSL or a second adapter the default route can miss the
                # home network, so ask on every local IPv4 interface.
                for interface in [None, *await asyncio.to_thread(_local_ipv4)]:
                    try:
                        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
                        if interface is not None:
                            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF,
                                            socket.inet_aton(interface))
                        await loop.sock_sendto(sock, scan_request(), self.scan_to)
                        sent = True
                    except OSError:
                        continue
                if not sent:
                    raise ConnectorError("failed")
                async for packet, _ in self._replies(sock, self.scan_seconds):
                    device = parse_scan(packet, self.accept)
                    if device is not None and len(found) < MAX_DEVICES:
                        found[device.id] = device
        return list(found.values())

    async def status(self, ip: str) -> dict[str, Any] | None:
        """The device's state, or None if it doesn't answer. Raises port_busy."""
        if not self.accept(ip):
            return None
        async with self._lock:
            with self._listener() as sock:
                try:
                    await asyncio.get_running_loop().sock_sendto(
                        sock, status_request(), (ip, self.command_port))
                except OSError:
                    return None
                async for packet, sender in self._replies(sock, self.status_seconds):
                    parsed = parse_message(packet)
                    if sender == ip and parsed and parsed[0] == "devStatus":
                        return parse_status(parsed[1])
        return None

    async def send(self, ip: str, packets: list[bytes]) -> None:
        if not self.accept(ip):
            raise ConnectorError("bad_host")
        loop = asyncio.get_running_loop()
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.setblocking(False)
                for packet in packets:
                    await loop.sock_sendto(sock, packet, (ip, self.command_port))
        except OSError:
            raise ConnectorError("unreachable") from None


def _local_ipv4() -> list[str]:
    try:
        infos = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return []
    return sorted({info[4][0] for info in infos if lan_address(info[4][0])})


# -- the sync loop -------------------------------------------------------------

class GoveeLights:
    """Keeps the followed Govee lights on the song's main colour.

    Runs beside the Hue loop and shares its settings: Sync lights, colour source,
    brightness, dim on pause and `lights_targets` (as "govee:<device id>").
    """

    def __init__(self, config, cache_dir: Path, changed: Callable[[], Awaitable[None]],
                 transport: Transport | None = None, *, min_interval: float = MIN_INTERVAL,
                 check_interval: float = CHECK_INTERVAL, clock: Callable[[], float] = time.monotonic,
                 beat: Beat | None = None, hue_lamps: Callable[[], int] = lambda: 0,
                 after: Callable[[], int] = lambda: 0):
        """`beat`: the shared beat (show.py). `hue_lamps`: how many Hue lamps
        come before these in the row the colours are spread across; `after`:
        how many lamps (Bluetooth strips) come after them."""
        self.config = config
        self.beat = beat
        self.hue_lamps = hue_lamps
        self.after = after
        self.cache_dir = cache_dir
        self.changed = changed
        self.transport = transport or GoveeLan()
        self.min_interval = min_interval
        self.check_interval = check_interval
        self.clock = clock
        raw = config.data.get("govee")
        self.devices = {d.id: d for d in load_devices(raw.get("devices") if isinstance(raw, dict) else None)}
        self.playback: Playback | None = None
        self.searching = False
        self.error: str | None = None
        self._online: dict[str, bool] = {}
        self._status: dict[str, dict[str, Any]] = {}
        self._applied: dict[str, dict[str, Any]] = {}
        self._next_send: dict[str, float] = {}
        self._checked_at: dict[str, float] = {}
        self._retry_at: dict[str, float] = {}
        self._backoff: dict[str, float] = {}
        self._journal: Journal | None = None
        self._scan_requested = False
        self._closing = False
        self._wake: asyncio.Event | None = None
        self._task: asyncio.Task[None] | None = None

    # -- public --------------------------------------------------------------
    def public(self) -> dict[str, Any]:
        devices = sorted(self.devices.values(), key=lambda d: (d.name.casefold(), d.id))
        return {"state": "searching" if self.searching else "idle", "error": self.error,
                "devices": [{"id": d.target, "name": d.name, "sku": d.sku, "ip": d.ip,
                             "online": self._online.get(d.id)} for d in devices]}

    def start(self) -> None:
        self._closing = False
        self._wake = asyncio.Event()
        self._task = asyncio.create_task(self._run(), name="afterglow-govee")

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

    def request(self, action: str) -> None:
        if action == "govee_scan":
            self._scan_requested = True
            self.wake()

    # -- loop ----------------------------------------------------------------
    async def _run(self) -> None:
        assert self._wake is not None
        try:
            while not self._closing:
                self._wake.clear()
                try:
                    if self._scan_requested:
                        self._scan_requested = False
                        await self._scan()
                        continue
                    delay = await self._step()
                except Exception:
                    # Nothing from the network is logged: it's device-supplied data.
                    log.warning("Govee lights operation failed")
                    delay = 5.0
                if delay is None or delay > 0:
                    try:
                        await asyncio.wait_for(self._wake.wait(), delay)
                    except TimeoutError:
                        pass
        finally:
            try:
                await self._restore_all()
            except Exception:
                log.warning("Govee lights could not be restored at shutdown; kept snapshot")

    def followed_count(self) -> int:
        """The lamps this loop drives: the slots after the Hue lamps."""
        return len(self._followed()) if self.config.data["lights_enabled"] else 0

    def _followed(self) -> set[str]:
        targets = self.config.data["lights_targets"]
        return {did for did in self.devices if TARGET_PREFIX + did in targets}

    async def _save_devices(self) -> None:
        try:
            await asyncio.to_thread(self.config.save_govee_devices,
                                    [d.saved() for d in self.devices.values()])
        except OSError:
            log.warning("Govee lights could not save the found lights to config")

    async def _scan(self) -> None:
        # Load the snapshot first: a lamp still waiting to be restored must survive the scan.
        await self._get_journal()
        self.searching, self.error = True, None
        await self.changed()
        try:
            found = await self.transport.scan()
        except Exception as exc:  # never leave the page on "Scanning…"
            found = []
            self.error = "port_busy" if str(exc) == "port_busy" else "failed"
        finally:
            self.searching = False
        # Keep a followed lamp that is off right now, and one still waiting to be restored.
        keepers = self._followed() | (self._journal.states.keys() if self._journal else set())
        devices = {d.id: d for d in found[:MAX_DEVICES]}
        for did in keepers - devices.keys():
            if did in self.devices:
                devices[did] = self.devices[did]
        for device in found:
            self._mark_online(device.id)
        before = [d.saved() for d in self.devices.values()]
        self.devices = devices
        if [d.saved() for d in devices.values()] != before:
            await self._save_devices()
        if not found and self.error is None:
            self.error = "not_found"
        await self.changed()

    async def _relocate(self, device: GoveeDevice) -> None:
        """A DHCP address can change: look for the same device ID quietly."""
        try:
            found = await self.transport.scan()
        except ConnectorError:
            return
        moved = next((d for d in found if d.id == device.id and d.ip != device.ip), None)
        if moved is not None:
            self.devices[device.id] = moved
            await self._save_devices()

    def _mark_online(self, did: str) -> None:
        self._online[did] = True
        self._backoff.pop(did, None)
        self._retry_at.pop(did, None)

    async def _ensure_online(self, did: str, *, fresh: bool) -> float | None:
        """None when the device answers; otherwise seconds until the next try."""
        now = self.clock()
        checked = self._checked_at.get(did)
        if self._online.get(did) is True and did in self._status and checked is not None and (
                now < checked + (FRESH_SECONDS if fresh else self.check_interval)):
            return None
        if now < self._retry_at.get(did, 0.0):
            return self._retry_at[did] - now
        was = self._online.get(did)
        if was is False:
            await self._relocate(self.devices[did])
        try:
            status = await self.transport.status(self.devices[did].ip)
        except ConnectorError as exc:
            if str(exc) == "port_busy":
                # Another app holds the reply port: say so, rather than calling the lamp offline.
                if self.error != "port_busy":
                    self.error = "port_busy"
                    log.warning("Govee lights: another program is using UDP port %d", LISTEN_PORT)
                    await self.changed()
                self._retry_at[did] = self.clock() + RETRY_MAX / 4
                return RETRY_MAX / 4
            status = None
        if self.error == "port_busy":
            self.error = None
            await self.changed()
        if status is None:
            if was is not False:
                # Logged once per outage, not on every retry.
                log.warning("Govee lights: a %s is not answering; will keep trying",
                            self.devices[did].sku)
            self._online[did] = False
            self._applied.pop(did, None)
            delay = self._backoff.get(did, RETRY_MIN)
            self._backoff[did] = min(RETRY_MAX, delay * 2)
            self._retry_at[did] = self.clock() + delay
            if was is not False:
                await self.changed()
            return delay
        self._mark_online(did)
        self._checked_at[did] = self.clock()
        self._status[did] = status
        if was is not True:
            if was is False:
                log.info("Govee lights: a %s is answering again", self.devices[did].sku)
            await self.changed()
        return None

    async def _get_journal(self) -> Journal:
        if self._journal is None:
            path = self.cache_dir / "govee-snapshot.json"

            def open_journal() -> Journal:
                try:
                    return Journal(path)
                except ValueError:
                    log.warning("Govee lights: the saved light snapshot is unreadable; set aside")
                    path.replace(path.with_suffix(".bad"))
                    return Journal(path)

            self._journal = await asyncio.to_thread(open_journal)
        return self._journal

    async def _step(self) -> float | None:
        settings = self.config.data
        journal = await self._get_journal()
        keep = self._followed() if settings["lights_enabled"] else set()
        wants: dict[str, dict[str, Any]] = {}
        delays: list[float] = []
        moving = mode(self.playback, settings) != "off"
        interval = min(self.min_interval, BEAT_INTERVAL) if moving else self.min_interval
        if keep and self.playback:
            # What each lamp should show when the command lands (LEAD_S from now),
            # in the row after the Hue lamps.
            at = self.clock() + LEAD_S
            offset = self.hue_lamps()
            order = sorted(keep)
            shown = looks(offset + len(order) + self.after(), self.playback, settings, self.beat, at,
                          hold=HOLD_S, limited=offset, step=interval)
            wants = {did: lamp_state(look) for did, look in zip(order, shown[offset:])}
            if moving:
                when = next_change(self.playback, settings, self.beat, at, hold=HOLD_S, step=interval)
                if when is not None:
                    delays.append(when - at)
        # With no track the lights keep their last colour, as Hue's do.
        active = (keep if wants else set()) | (journal.states.keys() - keep)
        for did in sorted(active):
            if did not in self.devices:
                # A snapshot for a device we no longer know: nowhere to send it.
                await asyncio.to_thread(journal.store, {k: v for k, v in journal.states.items() if k != did})
                continue
            fresh = did in keep and did not in journal.states
            wait = await self._ensure_online(did, fresh=fresh)
            if wait is not None:
                delays.append(wait)
                continue
            wait = self._next_send.get(did, 0.0) - self.clock()
            if did in keep:
                want = wants[did]
                packets = update_packets(want, self._applied.get(did))
                if not packets:
                    delays.append(self._checked_at[did] + self.check_interval - self.clock())
                    continue
                if wait > 0:
                    delays.append(wait)
                    continue
                if did not in journal.states:
                    # Commit the lamp's own state before changing it.
                    await asyncio.to_thread(journal.store, journal.states | {did: self._status[did]})
                await self._send(did, packets, interval)
                self._applied[did] = want
            else:
                if wait > 0:
                    delays.append(wait)
                    continue
                await self._send(did, restore_packets(journal.states[did]))
                self._applied.pop(did, None)
                await asyncio.to_thread(journal.store, {k: v for k, v in journal.states.items() if k != did})
            # Look again at once: the latest playback replaces anything older.
            delays.append(0.0)
        return max(0.0, min(delays)) if delays else None

    async def _send(self, did: str, packets: list[bytes], interval: float | None = None) -> None:
        self._next_send[did] = self.clock() + (self.min_interval if interval is None else interval)
        await self.transport.send(self.devices[did].ip, packets)

    async def _restore_all(self) -> None:
        journal = self._journal
        if journal is None or not journal.states:
            return
        left = {}
        for did, snapshot in journal.states.items():
            device = self.devices.get(did)
            if device is None:
                continue
            if self._online.get(did) is False:
                left[did] = snapshot  # restore on a later start, once it answers
                continue
            try:
                await self.transport.send(device.ip, restore_packets(snapshot))
            except ConnectorError:
                left[did] = snapshot
        await asyncio.to_thread(journal.store, left)
