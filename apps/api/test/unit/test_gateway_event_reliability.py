from __future__ import annotations

import asyncio
import time
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.application.dtos.agents import RegisterAgentInput
from app.application.dtos.gateways import BindAgentToGatewayInput, RegisterGatewayInput
from app.config import Settings
from app.domain.entities.exam_session import ExamSession
from app.domain.value_objects.enums import SessionState
from app.infrastructure.di.container import build_container
from app.infrastructure.persistence.database import SqliteDatabase
from app.presentation.api.routers.gateways import _handle_gateway_message

from apps.gateway.app.application.event_flusher import EventFlusher
from apps.gateway.app.backend_client import BackendUplink
from apps.gateway.app.config import GatewaySettings
from apps.gateway.app.event_buffer import EventBuffer
from contracts.v2 import (
    ErrorCode,
    Event,
    EventReceipt,
    EventReceiptStatus,
    EventType,
    GatewayEnvelope,
    GatewayMessageType,
    PresenceHealth,
)


def _event(event_id: str, agent_id: str = "PC01", session_id: str = "SES-1") -> GatewayEnvelope:
    now = datetime.now(UTC)
    ev = Event(
        protocol_version=2,
        event_id=event_id,
        agent_id=agent_id,
        session_id=session_id,
        event_type=EventType.POLICY_VIOLATION,
        occurred_at=now,
        correlation_id=event_id,
        payload={
            "severity": "WARNING",
            "category": "PROHIBITED_WEBSITE",
            "action": "BLOCKED",
            "destination": f"blocked-{event_id}.invalid",
        },
    )
    return GatewayEnvelope(
        protocol_version=2,
        message_type=GatewayMessageType.EVENT,
        message_id=event_id,
        correlation_id=event_id,
        source_id=agent_id,
        target_id="backend",
        payload=ev.model_dump(mode="json"),
    )


def _receipt(
    event_id: str,
    status: EventReceiptStatus = EventReceiptStatus.ACCEPTED,
    *,
    error_message: str | None = None,
) -> GatewayEnvelope:
    receipt = EventReceipt(
        protocol_version=2,
        event_id=event_id,
        status=status,
        received_at=datetime.now(UTC),
        error_code=(
            ErrorCode.SESSION_MISMATCH if status == EventReceiptStatus.REJECTED else None
        ),
        error_message=error_message,
    )
    return GatewayEnvelope(
        protocol_version=2,
        message_type=GatewayMessageType.EVENT_RECEIPT,
        message_id=f"rcpt_{event_id}",
        correlation_id=event_id,
        source_id="backend",
        target_id="GW-1",
        payload=receipt.model_dump(mode="json", exclude_none=True),
    )


class _TrackingUplink:
    def __init__(self, status: PresenceHealth = PresenceHealth.ONLINE):
        self.status = status
        self.connection_generation = 1
        self.sent: list[str] = []

    async def send(self, envelope: GatewayEnvelope) -> None:
        if self.status != PresenceHealth.ONLINE:
            raise OSError("uplink offline")
        self.sent.append(str(envelope.payload["event_id"]))


def _setup_backend(path: Path, agents: list[str]):
    container = build_container(Settings(path))
    container.register_gateway(RegisterGatewayInput("GW-1", "LAB-1", "2.0.0"))
    for idx, agent_id in enumerate(agents):
        container.register_agent(RegisterAgentInput(agent_id, f"HOST-{idx}", "10.0.0.1", "2.0.0"))
        container.bind_agent_to_gateway(BindAgentToGatewayInput(agent_id, "GW-1"))
    session = ExamSession.create("Exam", "LAB-1", "GW-1", agents)
    session.id = "SES-1"
    session.state = SessionState.RUNNING
    with container.database.unit_of_work() as uow:
        uow.sessions.add(session)
        uow.commit()
    return container


def test_slow_receipt_within_timeout_sends_once_without_duplicate_retry(tmp_path: Path) -> None:
    async def scenario() -> None:
        buf = EventBuffer(tmp_path / "slow.db", max_rows=200, degraded_threshold=150)
        uplink = _TrackingUplink()
        flusher = EventFlusher(
            buf,
            uplink,
            initial_delay_seconds=0.1,
            max_delay_seconds=1.0,
            jitter_ratio=0.0,
            batch_size=50,
            poll_interval_seconds=0.02,
            receipt_timeout_seconds=2.0,
            jitter=lambda: 0.0,
        )
        for i in range(10):
            buf.put(_event(f"E{i}"))

        await flusher.start()
        try:
            # Receipt arrives slower than initial_delay (0.1s) but well within receipt_timeout (2s)
            await asyncio.sleep(0.35)
            assert len(uplink.sent) == 10
            assert flusher.events_retried == 0
            for i in range(10):
                await flusher.handle_receipt(_receipt(f"E{i}"))
        finally:
            await flusher.stop()

        assert flusher.events_delivered == 10
        assert buf.count() == 0

    asyncio.run(scenario())


def test_duplicate_and_late_receipts_do_not_double_count_or_mark_terminal(tmp_path: Path) -> None:
    async def scenario() -> None:
        buf = EventBuffer(tmp_path / "dup.db", max_rows=50, degraded_threshold=40)
        uplink = _TrackingUplink()
        flusher = EventFlusher(
            buf,
            uplink,
            initial_delay_seconds=0.5,
            max_delay_seconds=2.0,
            jitter_ratio=0.0,
            batch_size=10,
            poll_interval_seconds=0.05,
            receipt_timeout_seconds=1.0,
            jitter=lambda: 0.0,
        )
        buf.put(_event("E-ONCE"))
        await flusher.flush_once()

        await flusher.handle_receipt(_receipt("E-ONCE", EventReceiptStatus.ACCEPTED))
        # Late duplicate ACCEPTED, ALREADY_PROCESSED, and REJECTED MUST all be ignored.
        await flusher.handle_receipt(_receipt("E-ONCE", EventReceiptStatus.ACCEPTED))
        await flusher.handle_receipt(_receipt("E-ONCE", EventReceiptStatus.ALREADY_PROCESSED))
        await flusher.handle_receipt(
            _receipt("E-ONCE", EventReceiptStatus.REJECTED, error_message="late reject")
        )

        assert flusher.events_delivered == 1
        assert flusher.events_duplicate_accepted == 0
        assert flusher.events_failed_terminal == 0
        assert buf.count() == 0

    asyncio.run(scenario())


def test_reconnect_purges_stale_queued_events_and_retries_in_flight_once(tmp_path: Path) -> None:
    async def scenario() -> None:
        settings = GatewaySettings(
            gateway_id="GW-1",
            room_id="LAB-1",
            version="2.0.0",
            listen_host="127.0.0.1",
            listen_port=8443,
            tls_certfile=None,
            tls_keyfile=None,
            backend_ws_url="ws://127.0.0.1:8000/api/v2/gateways/ws",
            gateway_bootstrap_token="tok",
            agent_bootstrap_token="atok",
            allow_plaintext_ws=True,
            reconnect_initial_seconds=0.1,
            reconnect_max_seconds=0.5,
            presence_timeout_seconds=15,
            health_interval_seconds=5,
        )

        async def noop(*_args):
            return

        uplink = BackendUplink(settings, noop, noop, lambda: asyncio.sleep(0, result=0))
        # Queue a control message + duplicate EVENT envelopes on old connection
        hello = GatewayEnvelope(
            protocol_version=2,
            message_type=GatewayMessageType.AGENT_HELLO,
            message_id="h1",
            correlation_id="h1",
            source_id="PC01",
            target_id="backend",
            payload={},
        )
        await uplink.send(hello)
        await uplink.send(_event("E-STALE"))
        await uplink.send(_event("E-STALE"))  # deduplicated in active outbound queue
        assert uplink.outbound_queue_depth == 2

        uplink._purge_stale_events()
        # Control frame preserved, stale EVENT dropped cleanly
        assert uplink.outbound_queue_depth == 1
        assert "E-STALE" not in uplink._queued_event_ids

        # Simulate EventFlusher noticing new connection generation
        buf = EventBuffer(tmp_path / "reconnect.db", max_rows=50, degraded_threshold=40)
        now = datetime.now(UTC)
        buf.put(_event("E-STALE"), now=now)
        buf.mark_in_flight("E-STALE", now + timedelta(seconds=30))
        uplink.connection_generation += 1
        uplink.status = PresenceHealth.ONLINE
        flusher = EventFlusher(
            buf,
            uplink,
            initial_delay_seconds=0.5,
            max_delay_seconds=2.0,
            jitter_ratio=0.0,
            batch_size=10,
            poll_interval_seconds=0.05,
            receipt_timeout_seconds=5.0,
            clock=lambda: now,
        )
        flusher._last_generation = uplink.connection_generation - 1
        await flusher.flush_once()
        # Reset from old generation and re-queued exactly once on new generation
        assert "E-STALE" in uplink._queued_event_ids
        assert uplink.outbound_queue_depth == 2

    asyncio.run(scenario())


def test_backlog_and_concurrent_agents_deliver_all_unique_events_without_blocking_heartbeat(
    tmp_path: Path,
) -> None:
    async def scenario() -> None:
        agents = [f"PC{i:02d}" for i in range(10)]
        backend = _setup_backend(tmp_path / "api.db", agents)
        buf = EventBuffer(tmp_path / "backlog.db", max_rows=500, degraded_threshold=400)
        # Normal, slow-free ingestion: 10 agents x 5 events = 50 unique events
        envelopes = [_event(f"E-{a}-{n}", agent_id=a) for a in agents for n in range(5)]
        for env in envelopes:
            buf.put(env)
        assert buf.count() == 50

        max_lag_ms = 0.0
        stop_hb = False

        async def heartbeat_probe() -> None:
            nonlocal max_lag_ms
            while not stop_hb:
                ts = time.perf_counter()
                await asyncio.sleep(0.01)
                lag = (time.perf_counter() - ts - 0.01) * 1000
                if lag > max_lag_ms:
                    max_lag_ms = lag

        hb_task = asyncio.create_task(heartbeat_probe())

        async def process_one(env: GatewayEnvelope) -> GatewayEnvelope:
            receipt = await _handle_gateway_message("GW-1", env, backend)
            assert receipt is not None
            return receipt

        receipts = await asyncio.gather(*[process_one(env) for env in envelopes])
        stop_hb = True
        await hb_task

        for r in receipts:
            assert buf.complete(str(r.payload["event_id"]), datetime.now(UTC))
        assert buf.count() == 0

        with backend.database.unit_of_work() as uow:
            stored = uow.telemetry.list_for_session("SES-1")
        assert len(stored) == 50
        assert len({e.id for e in stored}) == 50
        # Heartbeat probe keeps scheduling while DB work runs in worker threads.
        assert max_lag_ms < 250.0

    asyncio.run(scenario())


def test_sqlite_database_enables_wal_and_allows_concurrent_reads(tmp_path: Path) -> None:
    db_path = tmp_path / "wal-check.db"
    db = SqliteDatabase(db_path)
    db.initialize()
    with closing(db.connect()) as conn:
        journal_mode = str(conn.execute("PRAGMA journal_mode").fetchone()[0]).lower()
        busy_timeout = int(conn.execute("PRAGMA busy_timeout").fetchone()[0])
    assert journal_mode == "wal"
    assert busy_timeout >= 10000
    # Verify WAL allows concurrent read connection while a write transaction is open
    with closing(db.connect()) as writer, closing(db.connect()) as reader:
        writer.execute("BEGIN IMMEDIATE")
        writer.execute(
            "INSERT INTO gateways(id, room_id, status, version, last_seen, created_at) "
            "VALUES ('GW-WAL', 'R1', 'ONLINE', '1', '2026-01-01T00:00:00+00:00', "
            "'2026-01-01T00:00:00+00:00')"
        )
        rows = reader.execute("SELECT id FROM gateways").fetchall()
        assert rows == []
        writer.commit()
        rows_after = reader.execute("SELECT id FROM gateways").fetchall()
        assert [r["id"] for r in rows_after] == ["GW-WAL"]
