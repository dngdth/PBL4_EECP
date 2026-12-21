from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import Protocol


class GatewaySocket(Protocol):
    async def send_text(self, data: str) -> None: ...
    async def close(self, code: int = 1000, reason: str | None = None) -> None: ...


class GatewayConnectionRegistry:
    """Ephemeral WebSocket state; never persisted in domain entities."""

    def __init__(self):
        self._connections: dict[str, GatewaySocket] = {}
        self._lifecycle_locks: dict[str, asyncio.Lock] = {}
        self._lock = asyncio.Lock()

    def lifecycle_lock(self, gateway_id: str) -> asyncio.Lock:
        lock = self._lifecycle_locks.get(gateway_id)
        if lock is None:
            lock = asyncio.Lock()
            self._lifecycle_locks[gateway_id] = lock
        return lock

    async def is_current(self, gateway_id: str, socket: GatewaySocket) -> bool:
        async with self._lock:
            return self._connections.get(gateway_id) is socket

    async def connect(self, gateway_id: str, socket: GatewaySocket) -> None:
        async with self._lock:
            previous = self._connections.get(gateway_id)
            self._connections[gateway_id] = socket
        if previous is not None and previous is not socket:
            with suppress(RuntimeError):
                await previous.close(code=4001, reason="replaced by newer Gateway connection")

    async def disconnect(self, gateway_id: str, socket: GatewaySocket) -> bool:
        async with self._lock:
            if self._connections.get(gateway_id) is socket:
                self._connections.pop(gateway_id, None)
                return True
            return False

    async def send(self, gateway_id: str, message: str) -> bool:
        async with self._lock:
            socket = self._connections.get(gateway_id)
        if socket is None:
            return False
        await socket.send_text(message)
        return True

    async def is_connected(self, gateway_id: str) -> bool:
        async with self._lock:
            return gateway_id in self._connections

    async def list_connected(self) -> tuple[str, ...]:
        async with self._lock:
            return tuple(sorted(self._connections))
