"""Serialise bridge work away from the playback and WebSocket loops."""

from __future__ import annotations

import asyncio
import logging
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

from ..config import Config
from ..protocol import BLUETOOTH_ACTIONS, GOVEE_ACTIONS, LIGHTS_ACTIONS, lights_msg
from .bluetooth import BluetoothLights
from .bluetooth import Transport as BluetoothTransport
from .discovery import lan_host
from .govee import GoveeLights, Transport
from .hue import HueConnector, load_pairing
from .model import Bridge, Connector, ConnectorError, Inventory, Pairing, Playback
from .show import Beat, next_change
from .sync import HUE_HOLD_S, HUE_LEAD_S, Journal, RateLimit, fades, selected_lamps

log = logging.getLogger(__name__)

PAIR_TIMEOUT = 30.0
PAIR_POLL = 1.0
RETRY_MAX = 30.0
INVENTORY_INTERVAL = 20.0
CONNECTION_ERRORS = ("unreachable", "identity")
Publish = Callable[[dict[str, Any]], Awaitable[None]]


class LightsController:
    def __init__(self, config: Config, cache_dir: Path, publish: Publish,
                 connector: Connector | None = None, govee_transport: Transport | None = None,
                 bluetooth_transport: BluetoothTransport | None = None):
        self.config = config
        self.cache_dir = cache_dir
        self.publish = publish
        self.connector = connector or HueConnector()
        self.pairing = load_pairing(config.data.get("hue"))
        # The beat clock as the lamps see it, fed the same audio frames as the screens.
        self.beat = Beat()
        # Govee runs its own loop beside the Hue one and shares the settings,
        # the beat and the row of lamps the colours are spread across.
        self.govee = GoveeLights(config, cache_dir, self._republish, govee_transport,
                                 beat=self.beat, hue_lamps=self._hue_lamp_count,
                                 after=lambda: self.bluetooth.followed_count())
        # Bluetooth strips: a third loop, after the Hue and Govee lamps in the row.
        self.bluetooth = BluetoothLights(config, self._republish, bluetooth_transport,
                                         beat=self.beat, before=self._lamps_before_bluetooth)
        self.bridges: dict[str, Bridge] = {}
        self.inventory: Inventory | None = None
        self.playback: Playback | None = None
        self._journal: Journal | None = None
        self._applied: dict[str, dict[str, Any]] = {}
        self._rate = RateLimit()
        self._wake = asyncio.Event()
        self._interrupt_action = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._command: dict[str, Any] | None = None
        self._closing = False
        self._preview = False
        self._forgetting = False
        self._recovering = False
        self._retry_at = 0.0
        self._backoff = 1.0
        self._inventory_at = 0.0
        self._enabled = config.data["lights_enabled"]
        state = ("connecting" if self.pairing else "not_paired") if self._enabled else "off"
        self._message = lights_msg(state,
                                   provider=self.connector.provider,
                                   bridge=self.pairing.bridge.public() if self.pairing else None,
                                   govee=self.govee.public(), bluetooth=self.bluetooth.public())

    @property
    def message(self) -> dict[str, Any]:
        return self._message

    def start(self) -> None:
        self._closing = False
        self._wake = asyncio.Event()
        self._interrupt_action = asyncio.Event()
        self._task = asyncio.create_task(self._run(), name="afterglow-lights")
        self.govee.start()
        self.bluetooth.start()

    async def stop(self) -> None:
        self._closing = True
        self._wake.set()
        self._interrupt_action.set()
        try:
            if self._task is not None:
                await self._task
                self._task = None
        finally:
            try:
                await self.govee.stop()
            finally:
                await self.bluetooth.stop()

    def set_playback(self, playback: Playback | None) -> None:
        self.govee.set_playback(playback)
        self.bluetooth.set_playback(playback)
        if playback != self.playback:
            self.playback = playback
            self._wake.set()

    def wants_audio(self) -> bool:
        """Whether the lamps follow the beat, so the audio must run even with no
        screen open."""
        settings = self.config.data
        return (settings["lights_enabled"] and settings.get("lights_beat", "off") != "off"
                and bool(settings["lights_targets"]) and not settings.get("reduced_motion"))

    def set_audio(self, msg: dict[str, Any] | None) -> None:
        """One `audio` message as it goes to the screens (None: audio stopped)."""
        if self.beat.update(msg) and self.wants_audio():
            self._wake.set()
            self.govee.wake()
            self.bluetooth.wake()

    def _hue_lamp_count(self) -> int:
        """The selected Hue lamps: the first slots of the row (show.py)."""
        if self.inventory is None or not self._enabled:
            return 0
        return len(selected_lamps(self.inventory, self.config.data["lights_targets"]))

    def _lamps_before_bluetooth(self) -> int:
        return self._hue_lamp_count() + self.govee.followed_count()

    def settings_changed(self) -> None:
        enabled = self.config.data["lights_enabled"]
        if self._enabled != enabled:
            self._retry_at = 0
            if not enabled:
                self._preview = False
        self._enabled = enabled
        self._wake.set()
        self.govee.wake()
        self.bluetooth.wake()

    def request(self, message: dict[str, Any]) -> None:
        action = message.get("action")
        if action in GOVEE_ACTIONS:
            self.govee.request(action)
            return
        if action in BLUETOOTH_ACTIONS:
            self.bluetooth.request(message)
            return
        if action == "identify" and self.message["state"] != "connected":
            return
        if action in LIGHTS_ACTIONS:
            # New choices replace pending actions. In particular, Forget can
            # cancel a press-button wait without waiting out the full timeout.
            self._command = message
            self._interrupt_action.set()
            self._wake.set()

    def _public(self, value: dict[str, Any]) -> dict[str, Any]:
        # A device can choose arbitrary resource names. Avoid echoing a
        # credential even if a bridge repeats it in a display name or ID.
        key = self.pairing.key if self.pairing else None
        return {name: (item.replace(key, "") if key and isinstance(item, str) else item)
                for name, item in value.items()}

    async def _publish(self, state: str, error: str | None = None) -> None:
        message = lights_msg(
            state, provider=self.connector.provider,
            bridge=self._public(self.pairing.bridge.public()) if self.pairing else None,
            bridges=[self._public(b.public(discovered=True)) for b in self.bridges.values()],
            targets=[self._public(t.public()) for t in self.inventory.targets] if self.inventory else [],
            error=error, govee=self.govee.public(), bluetooth=self.bluetooth.public(),
        )
        if self._message != message:
            self._message = message
            await self.publish(message)

    async def _republish(self) -> None:
        """Govee or Bluetooth changed: send the same Hue state with the new part."""
        await self._publish(self._message["state"], self._message["error"])

    def _open_journal(self, pairing: Pairing) -> Journal:
        path = self.cache_dir / f"hue-snapshot-{pairing.bridge.id}.json"
        try:
            return Journal(path)
        except ValueError:
            # An unreadable snapshot can't be restored. Keeping it would make
            # every start fail, so set it aside and start a new one.
            log.warning("Hue lights: the saved light snapshot is unreadable; set aside")
            path.replace(path.with_suffix(".bad"))
            return Journal(path)

    async def _run(self) -> None:
        try:
            while not self._closing:
                self._wake.clear()
                command, self._command = self._command, None
                try:
                    if command is not None:
                        self._interrupt_action.clear()
                        await self._action(command)
                        continue
                    delay = await self._step()
                except ConnectorError as exc:
                    delay = await self._failure(str(exc), action=command["action"] if command else None)
                except Exception:
                    # Neither exceptions nor wire responses are logged here:
                    # they can contain data supplied by the bridge.
                    log.warning("Hue lights operation failed")
                    await self._publish("error", "failed")
                    delay = self._retry()
                if delay is None or delay > 0:
                    try:
                        await asyncio.wait_for(self._wake.wait(), delay)
                    except TimeoutError:
                        pass
        finally:
            try:
                await self._restore()
            except Exception:
                log.warning("Hue lights could not be restored at shutdown; kept snapshot")

    def _retry(self) -> float:
        delay = self._backoff
        self._retry_at = time.monotonic() + delay
        self._backoff = min(RETRY_MAX, delay * 2)
        return delay

    async def _failure(self, code: str, *, action: str | None) -> float | None:
        log.warning("Hue lights: %s", code if code in (
            "unauthorized", "unreachable", "not_found", "bad_host", "button_timeout", "failed"
        ) else "failed")
        if code == "unauthorized" and self.pairing is not None:
            self.inventory = self._journal = None
            self._applied.clear()
            self._preview = self._forgetting = self._recovering = False
            self.pairing = None
            try:
                await asyncio.to_thread(self.config.save_hue_pairing, None)
            except OSError:
                log.warning("Hue lights could not clear the revoked pairing from config")
            await self._publish("not_paired", "unauthorized")
            return None
        if (self.pairing and action in ("identify", "discover") and code not in CONNECTION_ERRORS
                and self.message["state"] == "connected"):
            # A failed Identify or Search keeps the connection and its targets.
            await self._publish("connected", "not_found" if code == "not_found" else "failed")
            return 0
        if self.pairing and (action is None or action == "identify" and code in CONNECTION_ERRORS):
            self.inventory = None
            self._applied.clear()
            await self._publish("unreachable", None if code == "unreachable" else "failed")
            return self._retry()
        await self._publish("error", code if code in ("not_found", "bad_host", "button_timeout") else "failed")
        return 0

    async def _action(self, message: dict[str, Any]) -> None:
        action = message["action"]
        if action == "discover":
            await self._publish("searching")
            found = await self.connector.discover(fallback=True)
            self.bridges = {b.id: b for b in sorted(found, key=lambda b: (b.name.casefold(), b.id))}
            if self.pairing:
                self._preview = True
                self._retry_at = 0
                await self._publish("connected" if self.inventory else "connecting")
            else:
                await self._publish("not_paired" if found else "error",
                                    None if found else "not_found")
        elif action == "pair":
            if "host" in message:
                host = lan_host(message["host"])
                if not host:
                    raise ConnectorError("bad_host")
                await self._pair(Bridge("", host))
            else:
                bridge_id = message.get("bridge_id")
                bridge = self.bridges.get(bridge_id) if isinstance(bridge_id, str) else None
                if bridge is None:
                    raise ConnectorError("not_found")
                await self._pair(bridge)
        elif action == "cancel":
            # Stops a press-button wait (request() already interrupted it)
            # without touching an existing pairing.
            if self.message["state"] not in ("press_button", "connecting", "error"):
                return
            if self.pairing:
                self._retry_at = 0
                await self._publish("connected" if self.inventory else "connecting")
            else:
                await self._publish("not_paired" if self._enabled or self.bridges else "off")
        elif action == "forget":
            self._forgetting = True
            self._retry_at = 0
        elif action == "identify":
            await self._identify(message.get("target"))

    async def _pair(self, bridge: Bridge) -> None:
        await self._publish("connecting")
        try:
            async with asyncio.timeout(PAIR_TIMEOUT):
                while not self._interrupt_action.is_set():
                    try:
                        paired = await self.connector.pair(bridge)
                    except ConnectorError as exc:
                        if str(exc) == "unauthorized":
                            raise ConnectorError("failed") from None
                        raise
                    if self._interrupt_action.is_set():
                        return
                    if paired is not None:
                        break
                    await self._publish("press_button")
                    try:
                        await asyncio.wait_for(self._interrupt_action.wait(), PAIR_POLL)
                    except TimeoutError:
                        pass
                else:
                    return
        except TimeoutError:
            raise ConnectorError("button_timeout") from None
        await self._restore()
        await asyncio.to_thread(self.config.save_hue_pairing, paired.saved())
        if self.pairing is None or self.pairing.bridge.id != paired.bridge.id:
            self._rate = RateLimit()
        self.pairing = paired
        self._journal = self.inventory = None
        self._recovering = False
        self._applied.clear()
        self._preview, self._forgetting = True, False
        self._retry_at, self._backoff = 0.0, 1.0
        await self._publish("connecting")

    async def _write(self, kind: str, rid: str, body: dict[str, Any]) -> None:
        assert self.pairing is not None
        delay = self._rate.delay(kind, rid)
        if delay > 0:
            await asyncio.sleep(delay)
        self._rate.record(kind, rid)
        await self.connector.write(self.pairing, kind, rid, body)

    async def _inventory(self, pairing: Pairing) -> Inventory:
        await asyncio.sleep(self._rate.delay("read", ""))
        self._rate.record("read", "")
        inventory = await self.connector.inventory(pairing)
        self._inventory_at = time.monotonic() + INVENTORY_INTERVAL
        return inventory

    async def _identify(self, target_id: object) -> None:
        if not self.inventory:
            return
        target = next((t for t in self.inventory.targets if t.id == target_id), None)
        if target is None:
            return
        alert = {"alert": {"action": "breathe"}}
        if target.group:
            await self._write("grouped_light", target.group, alert)
        else:
            for rid in target.members:
                await self._write("light", rid, alert)

    async def _restore(self, ids: set[str] | None = None) -> None:
        if self.pairing is None or self._journal is None:
            return
        states = self._journal.states
        restore = states.keys() if ids is None else states.keys() & ids
        if not restore:
            return
        for rid in sorted(restore):
            try:
                try:
                    await self._write("light", rid, states[rid])
                except ConnectorError as exc:
                    if str(exc) not in CONNECTION_ERRORS or not await self._find_moved_bridge():
                        raise
                    await self._write("light", rid, states[rid])
            except ConnectorError as exc:
                if str(exc) == "failed" and "on" in states[rid]:
                    # The bridge refused part of the old state (for example a
                    # colour for a light that is off). Restore the power at
                    # least, instead of retrying the same refusal forever.
                    try:
                        await self._write("light", rid, {"on": states[rid]["on"]})
                    except ConnectorError as again:
                        if str(again) != "failed":
                            raise
                        log.warning("Hue lights: the bridge refused to restore a light")
                elif str(exc) == "failed":
                    log.warning("Hue lights: the bridge refused to restore a light")
                elif str(exc) != "not_found":  # deleting a lamp makes it unrestorable
                    raise
            if self.inventory and rid in self.inventory.lamps:
                self.inventory.lamps[rid].state = states[rid]
            self._applied.pop(rid, None)
        await asyncio.to_thread(self._journal.store, {rid: state for rid, state in states.items()
                                                       if rid not in restore})

    async def _find_moved_bridge(self) -> Inventory | None:
        assert self.pairing is not None
        if self._backoff == 1.0:
            return None
        # A DHCP address can change. Recover by bridge ID even when a journal
        # must be restored before the controller can make a regular connection.
        old = self.pairing
        bridges = await self.connector.discover(fallback=False)
        bridge = next((b for b in bridges if b.id == old.bridge.id and b.host != old.bridge.host), None)
        if bridge is None:
            return None
        updated = Pairing(bridge, old.key)
        inventory = await self._inventory(updated)
        await asyncio.to_thread(self.config.save_hue_pairing, updated.saved())
        self.pairing = updated
        return inventory

    async def _connect(self) -> None:
        assert self.pairing is not None
        if self.message["state"] != "unreachable":
            await self._publish("connecting")
        try:
            inventory = await self._inventory(self.pairing)
        except ConnectorError as exc:
            if str(exc) not in CONNECTION_ERRORS:
                raise
            inventory = await self._find_moved_bridge()
            if inventory is None:
                raise
        self.inventory = inventory
        self._backoff, self._retry_at = 1.0, 0.0
        await self._publish("connected")

    async def _step(self) -> float | None:
        if self._forgetting and not self.pairing:
            self._forgetting = False
            await self._publish("not_paired" if self._enabled else "off")
        if self.pairing is None:
            if self._enabled and self.message["state"] == "off":
                await self._publish("not_paired")
            elif not self._enabled and self.message["state"] == "not_paired" and not self.bridges:
                if self.message["error"] is None:
                    await self._publish("off")
            return None

        remaining = self._retry_at - time.monotonic()
        if remaining > 0:
            return remaining
        if self._journal is None:
            self._journal = await asyncio.to_thread(self._open_journal, self.pairing)
            self._recovering = bool(self._journal.states)
        if self._recovering:
            await self._restore()
            self._recovering = False
        if self._forgetting:
            await self._restore()
            await asyncio.to_thread(self.config.save_hue_pairing, None)
            self.pairing = self.inventory = self._journal = None
            self._preview = self._forgetting = False
            await self._publish("not_paired" if self._enabled else "off")
            return None
        if not self._enabled:
            await self._restore()
            if not self._preview:
                self.inventory = None
                if self.message["state"] in ("connecting", "connected", "not_paired", "unreachable"):
                    await self._publish("off")
                return None
        if self.inventory is None:
            await self._connect()
        if not self._enabled:
            return None
        if time.monotonic() >= self._inventory_at:
            self.inventory = await self._inventory(self.pairing)
            await self._publish("connected")
        delay = await self._sync()
        refresh_after = max(0.0, self._inventory_at - time.monotonic())
        return refresh_after if delay is None else min(delay, refresh_after)

    async def _sync(self) -> float | None:
        assert self.inventory is not None and self._journal is not None
        settings = self.config.data
        selected = selected_lamps(self.inventory, settings["lights_targets"])
        if self._journal.states.keys() - selected:
            await self._restore(set(self._journal.states) - selected)
            return 0
        if not self.playback or not selected:
            return None
        if selected - self._journal.states.keys():
            # Reading again captures what the user set while sync was off,
            # even if the target picker has been open for a while.
            assert self.pairing is not None
            self.inventory = await self._inventory(self.pairing)
            await self._publish("connected")
            if not self._enabled or self._closing or not self.playback or self._command:
                return 0
            selected = selected_lamps(self.inventory, self.config.data["lights_targets"])
            states = {rid: self.inventory.lamps[rid].state
                      for rid in selected - self._journal.states.keys()}
            if states:
                await asyncio.to_thread(self._journal.store, self._journal.states | states)
            return 0

        # What each lamp should show when this command lands, not now: a pulse
        # sent HUE_LEAD_S early lights up on the beat.
        at = time.monotonic() + HUE_LEAD_S
        slots = len(selected) + self.govee.followed_count() + self.bluetooth.followed_count()
        pending = [fade for fade in fades(self.inventory, self.playback, settings, selected,
                                          self.beat, at, slots=slots)
                   if any(self._applied.get(rid) != fade.body for rid in fade.members)]
        if not pending:
            when = next_change(self.playback, settings, self.beat, at, hold=HUE_HOLD_S)
            return None if when is None else max(0.0, when - at)
        # Recompute after every write or wait. Fast playback/setting changes
        # replace old fades instead of filling a request queue.
        fade = min(pending, key=lambda cmd: self._rate.delay(cmd.kind, cmd.rid))
        delay = self._rate.delay(fade.kind, fade.rid)
        if delay > 0:
            return delay
        await self._write(fade.kind, fade.rid, fade.body)
        self._applied.update({rid: fade.body for rid in fade.members})
        return 0
