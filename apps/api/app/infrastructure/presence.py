from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol


class PresenceStore(Protocol):
    def set_agent(self, agent_id: str, values: dict[str, Any]) -> None: ...
    def set_gateway(self, gateway_id: str, values: dict[str, Any]) -> None: ...
    def get_agent(self, agent_id: str) -> dict[str, Any] | None: ...
    def get_gateway(self, gateway_id: str) -> dict[str, Any] | None: ...
    def health(self) -> bool: ...


@dataclass(slots=True)
class MemoryPresenceStore:
    ttl_seconds: int
    _values: dict[str, tuple[datetime, dict[str, Any]]] = field(
        init=False, default_factory=dict
    )
    _lock: threading.Lock = field(init=False, default_factory=threading.Lock)

    def _set(self, key: str, values: dict[str, Any]) -> None:
        with self._lock:
            self._values[key] = (datetime.now(UTC), dict(values))

    def _get(self, key: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._values.get(key)
            if item is None:
                return None
            created, values = item
            if (datetime.now(UTC) - created).total_seconds() >= self.ttl_seconds:
                self._values.pop(key, None)
                return None
            return dict(values)

    def set_agent(self, agent_id: str, values: dict[str, Any]) -> None:
        self._set(f"presence:agent:{agent_id}", values)

    def set_gateway(self, gateway_id: str, values: dict[str, Any]) -> None:
        self._set(f"presence:gateway:{gateway_id}", values)

    def get_agent(self, agent_id: str) -> dict[str, Any] | None:
        return self._get(f"presence:agent:{agent_id}")

    def get_gateway(self, gateway_id: str) -> dict[str, Any] | None:
        return self._get(f"presence:gateway:{gateway_id}")

    def health(self) -> bool:
        return True


class RedisPresenceStore:
    """TTL-only operational state. Never a business source of truth."""

    def __init__(self, redis_url: str, ttl_seconds: int):
        try:
            from redis import Redis
        except ImportError as exc:  # pragma: no cover - deployment dependency guard
            raise RuntimeError("Redis presence requires the redis package") from exc
        self._redis = Redis.from_url(redis_url, decode_responses=True)
        self._ttl = ttl_seconds

    def _set(self, key: str, values: dict[str, Any]) -> None:
        payload = {**values, "refreshed_at": datetime.now(UTC).isoformat()}
        self._redis.set(key, json.dumps(payload, separators=(",", ":")), ex=self._ttl)
        self._redis.publish("presence:changed", json.dumps({"key": key, **payload}))

    def _get(self, key: str) -> dict[str, Any] | None:
        raw = self._redis.get(key)
        return json.loads(raw) if raw else None

    def set_agent(self, agent_id: str, values: dict[str, Any]) -> None:
        self._set(f"presence:agent:{agent_id}", values)

    def set_gateway(self, gateway_id: str, values: dict[str, Any]) -> None:
        self._set(f"presence:gateway:{gateway_id}", values)

    def get_agent(self, agent_id: str) -> dict[str, Any] | None:
        return self._get(f"presence:agent:{agent_id}")

    def get_gateway(self, gateway_id: str) -> dict[str, Any] | None:
        return self._get(f"presence:gateway:{gateway_id}")

    def health(self) -> bool:
        try:
            return bool(self._redis.ping())
        except Exception:
            return False


class TokenRevocationStore(Protocol):
    def revoke(self, jti: str, expires_at: datetime | None = None) -> None: ...
    def is_revoked(self, jti: str) -> bool: ...


@dataclass(slots=True)
class MemoryTokenRevocationStore:
    _revoked: dict[str, datetime] = field(init=False, default_factory=dict)

    def _prune(self, now: datetime) -> None:
        expired = [key for key, exp in self._revoked.items() if exp <= now]
        for key in expired:
            self._revoked.pop(key, None)

    def revoke(self, jti: str, expires_at: datetime | None = None) -> None:
        if not jti:
            return
        now = datetime.now(UTC)
        self._prune(now)
        target_exp = expires_at if expires_at and expires_at > now else now
        if target_exp > now:
            self._revoked[jti] = target_exp

    def is_revoked(self, jti: str) -> bool:
        if not jti:
            return False
        now = datetime.now(UTC)
        exp = self._revoked.get(jti)
        if exp is None:
            return False
        if exp <= now:
            self._revoked.pop(jti, None)
            return False
        return True


class RedisTokenRevocationStore:
    def __init__(self, redis_url: str):
        try:
            from redis import Redis
        except ImportError as exc:  # pragma: no cover - deployment dependency guard
            raise RuntimeError("Redis revocation store requires the redis package") from exc
        self._redis = Redis.from_url(redis_url, decode_responses=True)

    def revoke(self, jti: str, expires_at: datetime | None = None) -> None:
        if not jti:
            return
        now = datetime.now(UTC)
        ttl = 3600 if expires_at is None else int((expires_at - now).total_seconds())
        if ttl <= 0:
            return
        self._redis.set(f"revoked:token:{jti}", "1", ex=ttl)

    def is_revoked(self, jti: str) -> bool:
        if not jti:
            return False
        return bool(self._redis.exists(f"revoked:token:{jti}"))
