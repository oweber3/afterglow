"""Philips Hue local discovery, pairing and CLIP v2 transport."""

from __future__ import annotations

import asyncio
import http.client
import json
import re
import socket
import ssl
from functools import cache
from typing import Any

import httpx

from ._roots import HUE_BRIDGE_ROOTS
from .colour import GAMUTS
from .discovery import BRIDGE_ID, lan_address, lan_host, mdns_bridges
from .model import Bridge, ConnectorError, Inventory, Lamp, Pairing, Target

TIMEOUT = 3.0
MAX_RESPONSE = 4 * 1024 * 1024
RESOURCE = "/clip/v2/resource"
_RID = re.compile(r"[a-zA-Z0-9_-]{1,64}")


def load_pairing(raw: Any) -> Pairing | None:
    if not isinstance(raw, dict):
        return None
    bridge_id, host, key = raw.get("bridge_id"), lan_host(raw.get("host")), raw.get("app_key")
    if not isinstance(bridge_id, str) or not BRIDGE_ID.fullmatch(bridge_id.lower()) or not host:
        return None
    if not isinstance(key, str) or not re.fullmatch(r"[!-~]{1,128}", key):
        return None
    return Pairing(Bridge(bridge_id.lower(), host), key)


@cache
def _context() -> ssl.SSLContext:
    # Hue certs name the bridge ID, not the IP address. Trust only the two
    # Signify roots and check the exact common name on the same TLS connection.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.load_verify_locations(cadata=HUE_BRIDGE_ROOTS)
    return context


def _bridge_cn(cert: dict[str, Any], expected: str) -> str:
    names = [value.lower() for rdn in cert.get("subject", ()) for key, value in rdn
             if key == "commonName"]
    if len(names) != 1 or not BRIDGE_ID.fullmatch(names[0]) or (expected and names[0] != expected):
        raise ConnectorError("identity")
    return names[0]


def _https(context: ssl.SSLContext, peer: tuple, bridge: Bridge, method: str, path: str,
           body: dict[str, Any] | None, key: str | None) -> tuple[str, int, Any]:
    family, kind, proto, _, address = peer
    headers = {"Accept": "application/json", "Connection": "close"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if key is not None:
        headers["hue-application-key"] = key
    with socket.socket(family, kind, proto) as sock:
        sock.settimeout(TIMEOUT)
        sock.connect(address)
        with context.wrap_socket(sock) as tls:
            # Manual pairing learns the bridge ID from the CA-verified peer.
            bridge_id = _bridge_cn(tls.getpeercert(), bridge.id)
            conn = http.client.HTTPConnection(bridge.host, port=443, timeout=TIMEOUT)
            conn.auto_open = False  # Never reconnect without TLS and the ID check.
            conn.sock = tls
            try:
                conn.request(method, path, None if body is None else json.dumps(body), headers)
                with conn.getresponse() as response:
                    if response.status in (401, 403):
                        return bridge_id, response.status, None
                    data = response.read(MAX_RESPONSE + 1)
                    if len(data) > MAX_RESPONSE:
                        raise ConnectorError("failed")
                    return bridge_id, response.status, json.loads(data)
            finally:
                conn.close()


def _items(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, list):
        return [item for item in value if isinstance(item, dict)]
    return []


def _name(resource: dict[str, Any], fallback: str) -> str:
    name = (resource.get("metadata") or {}).get("name")
    return name if isinstance(name, str) and name else fallback


def _gamut(color: dict[str, Any]):
    gamut = color.get("gamut")
    if isinstance(gamut, dict):
        try:
            triangle = tuple((float(gamut[c]["x"]), float(gamut[c]["y"]))
                             for c in ("red", "green", "blue"))
            if all(0 <= x <= 1 and 0 <= y <= 1 for x, y in triangle):
                a, b, c = triangle
                if abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 1e-8:
                    return triangle
        except (KeyError, TypeError, ValueError, OverflowError):
            pass
    return GAMUTS.get(color.get("gamut_type"))


def _original_state(resource: dict[str, Any]) -> dict[str, Any]:
    state = {}
    if "on" in resource:
        state["on"] = {"on": resource["on"]["on"]}
    if "dimming" in resource:
        state["dimming"] = {"brightness": resource["dimming"]["brightness"]}
    # The bridge marks the active colour temperature as valid. Otherwise its
    # reported xy is the active colour. Sending both would compete for the mode.
    ct = resource.get("color_temperature") or {}
    xy = (resource.get("color") or {}).get("xy")
    if ct.get("mirek_valid") and ct.get("mirek") is not None:
        state["color_temperature"] = {"mirek": ct["mirek"]}
    elif xy:
        state["color"] = {"xy": xy}
    return state


def parse_inventory(resources: list[dict[str, Any]]) -> Inventory:
    lamps = {}
    device_lamps: dict[str, set[str]] = {}
    coloured = set()
    for resource in resources:
        rid = resource.get("id")
        if resource.get("type") != "light" or not isinstance(rid, str) or not _RID.fullmatch(rid):
            continue
        color = resource.get("color")
        if isinstance(color, dict):
            coloured.add(rid)
        lamps[rid] = Lamp(rid, _name(resource, "Light"), _gamut(color or {}), _original_state(resource))
        owner = (resource.get("owner") or {}).get("rid")
        if isinstance(owner, str):
            device_lamps.setdefault(owner, set()).add(rid)

    targets = [Target(f"light:{rid}", lamps[rid].name, "light", (rid,)) for rid in coloured]
    for resource in resources:
        kind, rid = resource.get("type"), resource.get("id")
        if kind not in ("room", "zone") or not isinstance(rid, str) or not _RID.fullmatch(rid):
            continue
        members: set[str] = set()
        for child in _items(resource.get("children")):
            child_id = child.get("rid")
            if not isinstance(child_id, str):
                continue
            if child.get("rtype") == "device":
                members.update(device_lamps.get(child_id, ()))
            elif child.get("rtype") == "light" and child_id in lamps:
                members.add(child_id)
        groups = [service["rid"] for service in _items(resource.get("services"))
                  if service.get("rtype") == "grouped_light" and isinstance(service.get("rid"), str)
                  and _RID.fullmatch(service["rid"])]
        targets.append(Target(f"{kind}:{rid}", _name(resource, kind.title()), kind,
                              tuple(sorted(members)), next(iter(groups), None), members <= coloured))
    targets.sort(key=lambda t: (("room", "zone", "light").index(t.kind), t.name.casefold(), t.id))
    return Inventory(lamps, targets, coloured)


class HueConnector:
    provider = "hue"

    async def discover(self, *, fallback: bool) -> list[Bridge]:
        bridges = await mdns_bridges()
        if bridges or not fallback:
            return bridges
        # User-initiated fallback. The request contains no app or pairing data.
        try:
            async with httpx.AsyncClient(timeout=TIMEOUT, trust_env=False) as client:
                response = await client.get("https://discovery.meethue.com/")
                response.raise_for_status()
                entries = _items(response.json())
        except (httpx.HTTPError, ValueError):
            raise ConnectorError("failed") from None
        for entry in entries:
            bridge_id = str(entry.get("id", "")).lower()
            host = lan_host(entry.get("internalipaddress"))
            if host and BRIDGE_ID.fullmatch(bridge_id):
                bridges.append(Bridge(bridge_id, host))
        return bridges

    async def _request(self, bridge: Bridge, method: str, path: str,
                       body: dict[str, Any] | None = None, key: str | None = None) -> tuple[str, Any]:
        if not lan_host(bridge.host):
            raise ConnectorError("bad_host")
        loop = asyncio.get_running_loop()
        try:
            peers = await asyncio.wait_for(loop.getaddrinfo(bridge.host, 443, type=socket.SOCK_STREAM),
                                           TIMEOUT)
        except OSError:
            raise ConnectorError("unreachable") from None
        # Validate the resolved address, then connect to that numeric socket
        # address directly. A .local name cannot redirect an authenticated request.
        peer = next((p for p in peers if lan_address(p[4][0])), None)
        if peer is None:
            raise ConnectorError("bad_host")
        try:
            bridge_id, status, result = await asyncio.to_thread(
                _https, _context(), peer, bridge, method, path, body, key)
        except ssl.SSLError:
            raise ConnectorError("identity") from None
        except (OSError, http.client.HTTPException):
            raise ConnectorError("unreachable") from None
        except ValueError:
            raise ConnectorError("failed") from None
        if status in (401, 403):
            raise ConnectorError("unauthorized")
        if status == 404:
            raise ConnectorError("not_found")
        if status in (429, 503):  # busy bridge: retry later like a dropped connection
            raise ConnectorError("unreachable")
        if not 200 <= status < 300:
            raise ConnectorError("failed")
        return bridge_id, result

    async def pair(self, bridge: Bridge) -> Pairing | None:
        short_name = re.sub(r"[^a-zA-Z0-9-]", "-", socket.gethostname().split(".")[0])[:28]
        bridge_id, result = await self._request(
            bridge, "POST", "/api",
            {"devicetype": f"afterglow#{short_name}", "generateclientkey": True},
        )
        for entry in _items(result):
            if (entry.get("error") or {}).get("type") == 101:
                return None
            success = entry.get("success") or {}
            pairing = load_pairing({"bridge_id": bridge_id, "host": bridge.host,
                                    "app_key": success.get("username")})
            if pairing:
                return Pairing(Bridge(bridge_id, bridge.host, bridge.name), pairing.key)
        raise ConnectorError("failed")

    async def _clip(self, pairing: Pairing, method: str, path: str = "",
                    body: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        _, result = await self._request(pairing.bridge, method, RESOURCE + path, body, pairing.key)
        if not isinstance(result, dict):
            raise ConnectorError("failed")
        errors = _items(result.get("errors"))
        if any("unauthorized" in str(err.get("description", "")).lower() for err in errors):
            raise ConnectorError("unauthorized")
        if errors or not isinstance(result.get("data"), list):
            raise ConnectorError("failed")
        return _items(result["data"])

    async def inventory(self, pairing: Pairing) -> Inventory:
        return parse_inventory(await self._clip(pairing, "GET"))

    async def write(self, pairing: Pairing, kind: str, rid: str, body: dict[str, Any]) -> None:
        if kind not in ("light", "grouped_light") or not _RID.fullmatch(rid):
            raise ConnectorError("not_found")
        await self._clip(pairing, "PUT", f"/{kind}/{rid}", body)
