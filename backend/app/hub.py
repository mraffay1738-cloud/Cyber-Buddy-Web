"""Real-time hub: the ESP32 connection, live website viewers, history and activity.

Device status shown on the website comes ONLY from what the ESP32 reports here.
Nothing is hard-coded: if no heartbeat arrives for DEVICE_OFFLINE_AFTER_S
seconds, the device is reported OFFLINE.
"""

import asyncio
import itertools
import logging
import time
from collections import deque
from dataclasses import dataclass, field

from fastapi import WebSocket

from .config import Settings

log = logging.getLogger("cyberbuddy.hub")

# Fields the ESP32 may report in "heartbeat" / "state" messages.
# Anything else is ignored, so a device can't inject arbitrary data.
DEVICE_FIELDS = {
    "uptime_s": int, "rssi": int, "ssid": str, "ip": str,
    "mood": str, "expression": str, "chat_emotion": str, "thinking": bool,
    "last_interaction_s": int, "free_heap": int,
    "wifi_reconnects": int, "server_reconnects": int,
}
# Visible to everyone; the rest (ssid, ip, heap, counters) only to the owner.
PUBLIC_DEVICE_FIELDS = {"uptime_s", "rssi", "mood", "expression", "chat_emotion",
                        "thinking", "last_interaction_s"}


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _clean_text(value: object, limit: int = 120) -> str:
    text = str(value) if value is not None else ""
    return "".join(ch for ch in text if ch.isprintable())[:limit]


@dataclass
class DeviceState:
    device_id: str
    websocket: WebSocket | None = None
    firmware: str = ""
    connected_at: float | None = None          # wall clock (time.time())
    last_seen_mono: float | None = None        # monotonic, for timeouts
    last_seen_wall: float | None = None
    report: dict = field(default_factory=dict)
    errors: deque = field(default_factory=lambda: deque(maxlen=10))
    connections: int = 0


@dataclass(eq=False)       # compared by identity, so viewers can live in a set
class Viewer:
    websocket: WebSocket
    owner: bool = False


class Hub:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.started_at = time.time()
        self.device = DeviceState(device_id=settings.device_id)
        self.viewers: set[Viewer] = set()
        self.history: deque = deque(maxlen=settings.history_size)
        self.activity: deque = deque(maxlen=30)
        self._ids = itertools.count(1)
        self._lock = asyncio.Lock()
        self._watchdog: asyncio.Task | None = None
        self._was_online = False

    # ---------------- lifecycle ----------------

    def start(self) -> None:
        if self._watchdog is None:
            self._watchdog = asyncio.create_task(self._watch_heartbeats())

    async def stop(self) -> None:
        if self._watchdog:
            self._watchdog.cancel()
            self._watchdog = None

    async def _watch_heartbeats(self) -> None:
        """Marks the device offline when heartbeats stop, and tells the website."""
        while True:
            await asyncio.sleep(2)
            online = self.device_online()
            if self._was_online and not online:
                log.warning("Device %s: no heartbeat for %ss, marking OFFLINE",
                            self.device.device_id, self.settings.device_offline_after_s)
                self.add_activity("Cyber Buddy went offline (no heartbeat)")
                stale = self.device.websocket
                self.device.websocket = None
                if stale is not None:
                    try:
                        await stale.close(code=4408)
                    except Exception:
                        pass
                await self.broadcast_status()
            self._was_online = online

    # ---------------- device ----------------

    def device_online(self) -> bool:
        d = self.device
        if d.websocket is None or d.last_seen_mono is None:
            return False
        return time.monotonic() - d.last_seen_mono <= self.settings.device_offline_after_s

    async def device_connected(self, websocket: WebSocket, firmware: str) -> None:
        old = self.device.websocket
        d = self.device
        d.websocket = websocket
        d.firmware = _clean_text(firmware, 40)
        d.connected_at = time.time()
        d.connections += 1
        self.touch_device()
        self._was_online = True
        if old is not None and old is not websocket:
            # The ESP32 reconnected before the old socket timed out: drop the old one.
            try:
                await old.close(code=4409)
            except Exception:
                pass
        log.info("Device %s connected (firmware %s, connection #%d)",
                 d.device_id, d.firmware or "?", d.connections)
        self.add_activity("Cyber Buddy connected to the server")
        await self.broadcast_status()

    async def device_disconnected(self, websocket: WebSocket) -> None:
        if self.device.websocket is websocket:
            self.device.websocket = None
            log.info("Device %s disconnected", self.device.device_id)
            self.add_activity("Cyber Buddy disconnected")
            await self.broadcast_status()

    def touch_device(self) -> None:
        self.device.last_seen_mono = time.monotonic()
        self.device.last_seen_wall = time.time()

    async def update_report(self, data: dict) -> None:
        """Applies a heartbeat/state message from the ESP32."""
        old_mood = self.device.report.get("mood")

        for key, kind in DEVICE_FIELDS.items():
            if key in data:
                value = data[key]
                try:
                    if kind is bool:
                        value = bool(value)
                    elif kind is int:
                        value = int(value)
                    else:
                        value = _clean_text(value, 64)
                except (TypeError, ValueError):
                    continue
                self.device.report[key] = value
        self.touch_device()

        new_mood = self.device.report.get("mood")
        if old_mood is not None and new_mood != old_mood and new_mood in ("HAPPY", "SAD", "ANGRY"):
            self.add_activity(f"Touch sensor: Cyber Buddy feels {new_mood.lower()}")
        elif old_mood is not None and new_mood != old_mood and new_mood == "SLEEPING":
            self.add_activity("Cyber Buddy fell asleep")
        elif old_mood == "SLEEPING" and new_mood != "SLEEPING":
            self.add_activity("Cyber Buddy woke up")

        # Every heartbeat refreshes the website (last heartbeat, uptime, Wi-Fi signal).
        await self.broadcast_status()

    def add_device_error(self, message: object) -> None:
        text = _clean_text(message, 160)
        if text:
            self.device.errors.append({"time": now_iso(), "message": text})
            log.warning("Device reported: %s", text)

    async def send_to_device(self, message: dict) -> bool:
        ws = self.device.websocket
        if ws is None or not self.device_online():
            return False
        try:
            await ws.send_json(message)
            return True
        except Exception:
            log.info("Sending to device failed; it will reconnect")
            return False

    # ---------------- viewers (website) ----------------

    def add_viewer(self, viewer: Viewer) -> None:
        self.viewers.add(viewer)

    def remove_viewer(self, viewer: Viewer) -> None:
        self.viewers.discard(viewer)

    async def broadcast(self, message: dict, owner_only: bool = False) -> None:
        dead = []
        for viewer in list(self.viewers):
            if owner_only and not viewer.owner:
                continue
            try:
                await viewer.websocket.send_json(message)
            except Exception:
                dead.append(viewer)
        for viewer in dead:
            self.viewers.discard(viewer)

    async def broadcast_status(self) -> None:
        await self.broadcast({"type": "status", "status": self.status(owner=False)})
        await self.broadcast({"type": "status", "status": self.status(owner=True)}, owner_only=True)

    # ---------------- history & activity ----------------

    def add_history(self, role: str, text: str, source: str, emotion: str | None = None) -> dict:
        entry = {
            "id": next(self._ids),
            "role": role,               # "user" or "ai"
            "text": text,
            "source": source,           # "web" or "device"
            "emotion": emotion,
            "time": now_iso(),
        }
        self.history.append(entry)
        return entry

    def clear_history(self) -> None:
        self.history.clear()

    def add_activity(self, text: str) -> None:
        self.activity.appendleft({"time": now_iso(), "text": text})

    # ---------------- status snapshot ----------------

    def status(self, owner: bool) -> dict:
        d = self.device
        online = self.device_online()
        report = d.report if owner else {k: v for k, v in d.report.items() if k in PUBLIC_DEVICE_FIELDS}
        heartbeat_age = (time.monotonic() - d.last_seen_mono) if d.last_seen_mono else None

        device = {
            "id": d.device_id,
            "online": online,
            "has_reported": bool(d.report),
            "firmware": d.firmware or None,
            "last_heartbeat": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(d.last_seen_wall)) if d.last_seen_wall else None,
            "last_heartbeat_age_s": round(heartbeat_age, 1) if heartbeat_age is not None else None,
            "connected_since": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(d.connected_at)) if (online and d.connected_at) else None,
            "report": report,
        }
        if owner:
            device["errors"] = list(d.errors)
            device["connections"] = d.connections

        return {
            "server": {
                "online": True,
                "uptime_s": int(time.time() - self.started_at),
                "time": now_iso(),
            },
            "device": device,
            "activity": list(self.activity)[:10],
            "heartbeat_interval_s": self.settings.heartbeat_interval_s,
            "offline_after_s": self.settings.device_offline_after_s,
        }
