"""Hue DNS-SD discovery using a legacy-unicast mDNS browse."""

import asyncio
import ipaddress
import re
import socket
import struct
import time

from .model import Bridge

SERVICE = "_hue._tcp.local"
BRIDGE_ID = re.compile(r"[0-9a-f]{16}")
_LOCAL_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+local")
_LAN_V4 = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def lan_address(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(value)
    except ValueError:
        return False
    return ip.is_link_local or any(ip in net for net in _LAN_V4)


def lan_host(value: object) -> str | None:
    if not isinstance(value, str) or len(value) > 253:
        return None
    host = value.strip().lower()
    if lan_address(host):
        return host
    host = host.removesuffix(".")
    return host if _LOCAL_NAME.fullmatch(host) else None


def _name(packet: bytes, start: int) -> tuple[str, int]:
    labels = []
    end = None
    pos = start
    # Compression pointers point backwards. Enforcing that also rules out cycles.
    for _ in range(128):
        size = packet[pos]
        if size == 0:
            return ".".join(labels), end if end is not None else pos + 1
        if size & 0xC0 == 0xC0:
            target = ((size & 0x3F) << 8) + packet[pos + 1]
            if target >= pos:
                break
            if end is None:
                end = pos + 2
            pos = target
        elif size <= 63 and pos + 1 + size <= len(packet):
            labels.append(packet[pos + 1:pos + 1 + size].decode("utf-8"))
            pos += 1 + size
        else:
            break
    raise ValueError("invalid mDNS name")


def _records(packet: bytes):
    _, flags, questions, answers, authority, extra = struct.unpack_from("!6H", packet)
    if not flags & 0x8000:
        return
    pos = 12
    for _ in range(questions):
        _, pos = _name(packet, pos)
        pos += 4
    for _ in range(answers + authority + extra):
        owner, pos = _name(packet, pos)
        kind, cls, _, length = struct.unpack_from("!HHIH", packet, pos)
        start, pos = pos + 10, pos + 10 + length
        if pos > len(packet):
            raise ValueError("truncated mDNS record")
        if cls & 0x7FFF == 1:
            yield owner, kind, start, pos


def _txt_values(data: bytes):
    while data:
        size = data[0]
        if len(data) <= size:
            break
        yield data[1:1 + size].decode("utf-8")
        data = data[1 + size:]


def parse_mdns(packet: bytes, sender: str) -> list[Bridge]:
    instances, ids, hosts, addresses = {}, {}, {}, {}
    try:
        for name, kind, start, end in _records(packet):
            owner = name.lower()
            if kind == 12 and owner == SERVICE:
                instance, _ = _name(packet, start)
                instances[instance.lower()] = instance
            elif kind == 16 and owner.endswith("." + SERVICE):
                for item in _txt_values(packet[start:end]):
                    key, _, value = item.lower().partition("=")
                    if key == "bridgeid" and BRIDGE_ID.fullmatch(value):
                        ids[owner] = value
            elif kind == 33 and end - start >= 7:
                host, _ = _name(packet, start + 6)
                hosts[owner] = host.lower()
            elif kind == 1 and end - start == 4:
                addresses[owner] = str(ipaddress.IPv4Address(packet[start:end]))
    except (IndexError, ValueError, struct.error):
        return []
    return [
        Bridge(bridge_id, host, instances.get(owner, owner).rsplit(".", 3)[0])
        for owner, bridge_id in ids.items()
        if (host := lan_host(addresses.get(hosts.get(owner, ""), sender)))
    ]


async def mdns_bridges(timeout: float = 1.5) -> list[Bridge]:
    labels = b"".join(bytes([len(label)]) + label.encode("ascii") for label in SERVICE.split("."))
    query = struct.pack("!6H", 0, 0, 1, 0, 0, 0) + labels + b"\0" + struct.pack("!HH", 12, 1)
    found: dict[str, Bridge] = {}
    loop = asyncio.get_running_loop()
    deadline = time.monotonic() + timeout
    try:
        # An ephemeral port requests unicast replies and coexists with the OS mDNS listener.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.bind(("", 0))
            sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
            sock.setblocking(False)
            await loop.sock_sendto(sock, query, ("224.0.0.251", 5353))
            while (remaining := deadline - time.monotonic()) > 0:
                packet, (sender, _) = await asyncio.wait_for(loop.sock_recvfrom(sock, 9000), remaining)
                for bridge in parse_mdns(packet, sender):
                    found[bridge.id] = bridge
    except (OSError, TimeoutError):
        pass
    return list(found.values())
