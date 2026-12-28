from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

from app.application.use_cases.exam_sessions.management import _policy_status
from app.application.use_cases.gateways.management import ListGateways
from app.domain.entities.exam_session import (
    ExamSession,
    PolicyDocument,
    PreflightCheck,
    WorkstationSession,
)
from app.domain.entities.gateway import AgentGatewayBinding, Gateway, GatewayStatus
from app.domain.entities.operations import Command
from app.domain.value_objects.enums import CommandStatus, CommandType, Readiness, SessionState
from app.infrastructure.persistence.database import SqliteDatabase
from app.infrastructure.presence import MemoryPresenceStore
from app.presentation.api.routers.gateways import _handle_gateway_message

from agent.client.infrastructure.gateway_control_client import GatewayControlClient
from agent.client.sensors.service_health_sensor import ServiceHealthSensor
from agent.domain.identity import WorkstationIdentity
from apps.gateway.app.application.routing import GatewayRouter
from apps.gateway.app.presence import PresenceStore as GatewayPresenceStore
from contracts.v2 import (
    AckStatus,
    ErrorCode,
    GatewayEnvelope,
    GatewayMessageType,
    Presence,
    PresenceHealth,
    ServiceHealth,
    ServiceResult,
)


def _now() -> datetime:
    return datetime(2026, 12, 21, 9, 0, 0, tzinfo=UTC)


def test_gateway_liveness_timeout_boundary_and_reconnect(tmp_path: Path) -> None:
    t0 = _now()
    current = [t0]
    db = SqliteDatabase(tmp_path / "gw.db")
    db.initialize()
    timeout = timedelta(seconds=30)

    with db.unit_of_work() as uow:
        gw = Gateway.register("GW-1", "LAB-A1", "2.0.0", t0)
        gw.update_health(
            t0,
            connected_agent_count=3,
            backend_uplink_status=GatewayStatus.DEGRADED,
            status=GatewayStatus.ONLINE,
        )
        uow.gateways.add(gw)
        uow.commit()

    list_gw = ListGateways(
        db.unit_of_work, clock=lambda: current[0], offline_timeout=timeout
    )

    # Fresh gateway keeps independent status vs backend_uplink_status
    current[0] = t0 + timedelta(seconds=10)
    [active] = list_gw()
    assert active.status == GatewayStatus.ONLINE
    assert active.backend_uplink_status == GatewayStatus.DEGRADED

    # Exact timeout boundary stays alive (strictly > timeout expires)
    current[0] = t0 + timedelta(seconds=30)
    [boundary] = list_gw()
    assert boundary.status == GatewayStatus.ONLINE
    assert boundary.backend_uplink_status == GatewayStatus.DEGRADED

    # Past timeout transitions both status and uplink to OFFLINE and persists
    current[0] = t0 + timedelta(seconds=31)
    [expired] = list_gw()
    assert expired.status == GatewayStatus.OFFLINE
    assert expired.backend_uplink_status == GatewayStatus.OFFLINE
    assert expired.last_seen == t0  # preserved, never fabricated

    # Re-reading already-OFFLINE gateway does not fail or alter last_seen
    current[0] = t0 + timedelta(seconds=60)
    [still_offline] = list_gw()
    assert still_offline.status == GatewayStatus.OFFLINE
    assert still_offline.last_seen == t0

    # Reconnect restores ONLINE cleanly
    reconnect_at = t0 + timedelta(seconds=70)
    with db.unit_of_work() as uow:
        gw = uow.gateways.get("GW-1")
        gw.update_health(
            reconnect_at,
            connected_agent_count=3,
            backend_uplink_status=GatewayStatus.ONLINE,
            status=GatewayStatus.ONLINE,
        )
        uow.gateways.save(gw)
        uow.commit()

    current[0] = reconnect_at + timedelta(seconds=5)
    [reconnected] = list_gw()
    assert reconnected.status == GatewayStatus.ONLINE
    assert reconnected.backend_uplink_status == GatewayStatus.ONLINE


def test_policy_status_separates_preflight_readiness_from_policy_ack(tmp_path: Path) -> None:
    t0 = _now()
    db = SqliteDatabase(tmp_path / "pol.db")
    db.initialize()
    pol_v2 = PolicyDocument(profile="TEST", rules={}, version=2, policy_hash="hash-v2")

    def make_session(ws: WorkstationSession, policy: PolicyDocument | None = pol_v2) -> ExamSession:
        return ExamSession(
            id="SES-1",
            exam_name="Test",
            room_id="A1",
            gateway_id="GW-1",
            workstations={ws.workstation_id: ws},
            state=SessionState.DEGRADED,
            policy=policy,
        )

    # 1. Preflight FAILED, policy ACK matches current hash -> APPLIED (NOT FAILED!)
    ws_applied = WorkstationSession(
        workstation_id="AGT-1",
        readiness=Readiness.FAILED,
        desired_policy_hash="hash-v2",
        actual_policy_hash="hash-v2",
        preflight_checks=[PreflightCheck(name="net", passed=False, critical=True)],
    )
    assert _policy_status(make_session(ws_applied), "AGT-1") == "APPLIED"

    # 2. Preflight FAILED, policy still unacked (no failed command) -> PENDING (NOT FAILED!)
    ws_pending = WorkstationSession(
        workstation_id="AGT-2",
        readiness=Readiness.FAILED,
        desired_policy_hash="hash-v2",
        actual_policy_hash=None,
    )
    assert _policy_status(make_session(ws_pending), "AGT-2") == "PENDING"

    # 3. Empty hashes are NEVER compliant or APPLIED
    ws_empty = WorkstationSession(
        workstation_id="AGT-3",
        desired_policy_hash="",
        actual_policy_hash="",
    )
    assert ws_empty.policy_compliant is False
    assert _policy_status(make_session(ws_empty, policy=None), "AGT-3") == "NOT_ASSIGNED"

    # 4. Old ACK for previous policy hash does NOT confirm current policy v2
    ws_old_ack = WorkstationSession(
        workstation_id="AGT-4",
        readiness=Readiness.READY,
        desired_policy_hash="hash-v1",
        actual_policy_hash="hash-v1",
    )
    assert _policy_status(make_session(ws_old_ack), "AGT-4") == "PENDING"

    # 5. Preflight READY, latest APPLY_POLICY command FAILED -> FAILED
    ws_cmd_fail = WorkstationSession(
        workstation_id="AGT-5",
        readiness=Readiness.READY,
        desired_policy_hash="hash-v2",
        actual_policy_hash=None,
    )
    # 6. Commands with empty policy_hash, wrong session, or wrong hash MUST be ignored
    ws_unrelated_fail = WorkstationSession(
        workstation_id="AGT-6",
        readiness=Readiness.READY,
        desired_policy_hash="hash-v2",
        actual_policy_hash=None,
    )
    # 7. Newer retry command at same created_at (higher id) supersedes older FAILED
    ws_retried = WorkstationSession(
        workstation_id="AGT-7",
        readiness=Readiness.READY,
        desired_policy_hash="hash-v2",
        actual_policy_hash=None,
    )
    with db.unit_of_work() as uow:
        uow.gateways.add(Gateway.register("GW-1", "A1", "2.0.0", t0))
        uow.sessions.add(make_session(ws_cmd_fail))
        ses_other = ExamSession(
            id="SES-OTHER",
            exam_name="Other",
            room_id="A1",
            gateway_id="GW-1",
            workstations={"AGT-6": WorkstationSession(workstation_id="AGT-6")},
            state=SessionState.DEGRADED,
            policy=pol_v2,
        )
        uow.sessions.add(ses_other)
        uow.commands.add_many(
            [
                Command(
                    id="cmd-1",
                    session_id="SES-1",
                    target_id="AGT-5",
                    type=CommandType.APPLY_POLICY,
                    payload={"policy_hash": "hash-v2"},
                    status=CommandStatus.FAILED,
                    created_at=t0,
                ),
                Command(
                    id="cmd-empty-hash",
                    session_id="SES-1",
                    target_id="AGT-6",
                    type=CommandType.APPLY_POLICY,
                    payload={},
                    status=CommandStatus.FAILED,
                    created_at=t0,
                ),
                Command(
                    id="cmd-other-hash",
                    session_id="SES-1",
                    target_id="AGT-6",
                    type=CommandType.APPLY_POLICY,
                    payload={"policy_hash": "hash-v1"},
                    status=CommandStatus.FAILED,
                    created_at=t0,
                ),
                Command(
                    id="cmd-other-session",
                    session_id="SES-OTHER",
                    target_id="AGT-6",
                    type=CommandType.APPLY_POLICY,
                    payload={"policy_hash": "hash-v2"},
                    status=CommandStatus.FAILED,
                    created_at=t0,
                ),
                Command(
                    id="cmd-retry-1",
                    session_id="SES-1",
                    target_id="AGT-7",
                    type=CommandType.APPLY_POLICY,
                    payload={"policy_hash": "hash-v2"},
                    status=CommandStatus.FAILED,
                    created_at=t0,
                ),
                Command(
                    id="cmd-retry-2",
                    session_id="SES-1",
                    target_id="AGT-7",
                    type=CommandType.APPLY_POLICY,
                    payload={"policy_hash": "hash-v2"},
                    status=CommandStatus.PENDING,
                    created_at=t0,
                ),
            ]
        )
        assert _policy_status(make_session(ws_cmd_fail), "AGT-5", uow) == "FAILED"
        assert _policy_status(make_session(ws_unrelated_fail), "AGT-6", uow) == "PENDING"
        assert _policy_status(make_session(ws_retried), "AGT-7", uow) == "PENDING"


def test_list_gateways_does_not_overwrite_concurrent_heartbeat(tmp_path: Path) -> None:
    t0 = _now()
    heartbeat_at = t0 + timedelta(seconds=35)
    check_at = t0 + timedelta(seconds=40)
    db = SqliteDatabase(tmp_path / "gw-race.db")
    db.initialize()

    with db.unit_of_work() as uow:
        gw = Gateway.register("GW-1", "LAB-A1", "2.0.0", t0)
        gw.update_health(
            t0,
            connected_agent_count=2,
            backend_uplink_status=GatewayStatus.ONLINE,
            status=GatewayStatus.ONLINE,
        )
        uow.gateways.add(gw)
        uow.commit()

    def racing_uow_factory():
        uow = db.unit_of_work()

        class RacingUow:
            def __enter__(self):
                inner = uow.__enter__()
                orig_list_all = inner.gateways.list_all

                def list_all_then_heartbeat():
                    rows = orig_list_all()
                    # Simulate a concurrent READ COMMITTED heartbeat/reconnect (e.g. Postgres)
                    # committing a newer ONLINE row between SELECT and conditional UPDATE.
                    fresh = Gateway.register("GW-1", "LAB-A1", "2.0.0", t0)
                    fresh.update_health(
                        heartbeat_at,
                        connected_agent_count=4,
                        backend_uplink_status=GatewayStatus.ONLINE,
                        status=GatewayStatus.ONLINE,
                    )
                    inner.gateways.save(fresh)
                    inner.commit()
                    return rows

                inner.gateways.list_all = list_all_then_heartbeat
                return inner

            def __exit__(self, *args):
                return uow.__exit__(*args)

        return RacingUow()

    [returned] = ListGateways(
        racing_uow_factory, clock=lambda: check_at, offline_timeout=timedelta(seconds=30)
    )()
    assert returned.status == GatewayStatus.ONLINE
    assert returned.backend_uplink_status == GatewayStatus.ONLINE
    assert returned.last_seen == heartbeat_at
    assert returned.connected_agent_count == 4

    with db.unit_of_work() as uow:
        stored = uow.gateways.get("GW-1")
        assert stored.status == GatewayStatus.ONLINE
        assert stored.backend_uplink_status == GatewayStatus.ONLINE
        assert stored.last_seen == heartbeat_at


def test_agent_restart_without_service_health_clears_gateway_and_backend_presence() -> None:
    t0 = _now()
    gw_presence = GatewayPresenceStore()
    backend_presence = MemoryPresenceStore(ttl_seconds=60)
    forwarded: list[GatewayEnvelope] = []

    class FakeConnections:
        async def touch(self, _agent_id: str) -> None:
            return

    class FakeBackend:
        async def send(self, envelope: GatewayEnvelope) -> None:
            forwarded.append(envelope)

    router = GatewayRouter(
        gateway_id="GW-1",
        connections=FakeConnections(),
        presence=gw_presence,
        backend=FakeBackend(),
    )
    container = SimpleNamespace(
        resolve_gateway_for_agent=lambda _agent_id: AgentGatewayBinding("AGT-1", "GW-1", t0),
        heartbeat_agent=lambda _agent_id: None,
    )

    async def send_presence(service_health: ServiceHealth | None, ts: datetime) -> None:
        payload = Presence(
            protocol_version=2,
            agent_id="AGT-1",
            gateway_id="GW-1",
            last_seen=ts,
            health=PresenceHealth.ONLINE,
            service_health=service_health,
        ).model_dump(mode="json", exclude_none=True)
        env = GatewayEnvelope(
            protocol_version=2,
            message_type=GatewayMessageType.PRESENCE,
            message_id=f"p_{int(ts.timestamp())}",
            correlation_id=f"p_{int(ts.timestamp())}",
            source_id="AGT-1",
            target_id="backend",
            payload=payload,
        )
        await router.route_agent("AGT-1", env)
        await _handle_gateway_message("GW-1", forwarded[-1], container, backend_presence)

    asyncio.run(send_presence(ServiceHealth.HEALTHY, t0))
    assert asyncio.run(gw_presence.get("AGT-1")).service_health == ServiceHealth.HEALTHY
    assert backend_presence.get_agent("AGT-1")["service_health"] == "HEALTHY"

    # Simulate Agent restart: Presence omits service_health (excluded when None)
    asyncio.run(send_presence(None, t0 + timedelta(seconds=5)))
    assert "service_health" not in forwarded[-1].payload
    assert asyncio.run(gw_presence.get("AGT-1")).service_health is None
    assert backend_presence.get_agent("AGT-1").get("service_health") is None


def test_agent_service_health_is_unknown_until_first_health_check() -> None:
    client = GatewayControlClient(
        gateway_url="ws://127.0.0.1:8765/ws/agent",
        bootstrap_token="tok",
        agent_version="2.0.0",
        allow_plaintext_ws=True,
    )
    client._identity = WorkstationIdentity(
        agent_id="AGT-1", hostname="PC-1", ip_address="10.0.0.1", agent_version="2.0.0"
    )
    client._connected.set()

    # Before any HEALTH_CHECK runs, service_health MUST be None (not optimistically HEALTHY)
    assert client._service_health is None
    client.heartbeat("AGT-1")
    envelope = client._outbound.get_nowait()
    presence = Presence.model_validate(envelope.payload)
    assert presence.health == PresenceHealth.ONLINE
    assert presence.service_health is None

    # ServiceHealthSensor lifecycle: None -> HEALTHY -> DEGRADED -> UNAVAILABLE -> HEALTHY -> None
    events: list[tuple[str, str]] = []
    outcomes: list[ServiceResult] = []

    class FakeExecutor:
        def execute(self, request):
            result = outcomes.pop(0)
            return result.model_copy(
                update={"request_id": request.request_id, "command_id": request.command_id}
            )

    t = [0.0]
    sensor = ServiceHealthSensor(
        FakeExecutor(),
        lambda sid, state: events.append(("health", state)),
        lambda sid, exp, act: events.append(("mismatch", f"{exp}:{act}")),
        interval_seconds=1.0,
        clock=lambda: t[0],
    )
    hash_ok = "a" * 64
    hash_wrong = "b" * 64
    assert sensor.service_health is None
    sensor.activate("SES-1", {"policy_hash": hash_ok})

    # 1. Success with matching hash -> HEALTHY
    outcomes.append(
        ServiceResult(
            protocol_version=2,
            request_id="r",
            command_id="c",
            status=AckStatus.SUCCEEDED,
            applied_hash=hash_ok,
            service_version="2.0.0",
            occurred_at=_now(),
            correlation_id="x",
        )
    )
    sensor.poll()
    assert sensor.service_health == ServiceHealth.HEALTHY

    # 2. Hash mismatch -> DEGRADED
    t[0] = 2.0
    outcomes.append(
        ServiceResult(
            protocol_version=2,
            request_id="r",
            command_id="c",
            status=AckStatus.SUCCEEDED,
            applied_hash=hash_wrong,
            service_version="2.0.0",
            occurred_at=_now(),
            correlation_id="x",
        )
    )
    sensor.poll()
    assert sensor.service_health == ServiceHealth.DEGRADED
    assert ("mismatch", f"{hash_ok}:{hash_wrong}") in events

    # 3. Failure / timeout -> UNAVAILABLE
    t[0] = 4.0
    outcomes.append(
        ServiceResult(
            protocol_version=2,
            request_id="r",
            command_id="c",
            status=AckStatus.FAILED,
            error_code=ErrorCode.EXECUTION_FAILED,
            error_message="pipe timeout",
            service_version="2.0.0",
            occurred_at=_now(),
            correlation_id="x",
        )
    )
    sensor.poll()
    assert sensor.service_health == ServiceHealth.UNAVAILABLE
    assert ("health", "UNAVAILABLE") in events

    # 4. Recovery -> HEALTHY + emits RECOVERED
    t[0] = 6.0
    outcomes.append(
        ServiceResult(
            protocol_version=2,
            request_id="r",
            command_id="c",
            status=AckStatus.SUCCEEDED,
            applied_hash=hash_ok,
            service_version="2.0.0",
            occurred_at=_now(),
            correlation_id="x",
        )
    )
    sensor.poll()
    assert sensor.service_health == ServiceHealth.HEALTHY
    assert ("health", "RECOVERED") in events

    # 5. Deactivate resets to unknown (None)
    sensor.deactivate()
    assert sensor.service_health is None
