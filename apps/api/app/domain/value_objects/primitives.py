import json
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4


def utc_now() -> datetime:
    return datetime.now(UTC)


def assume_utc(value: datetime) -> datetime:
    """Interpret a timezone-less datetime as UTC."""
    return value.replace(tzinfo=UTC) if value.utcoffset() is None else value


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex}"


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
