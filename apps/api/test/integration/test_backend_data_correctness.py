import os
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier, Event
from uuid import uuid4

import pytest
from app.application.dtos.agents import RegisterAgentInput
from app.application.dtos.exam_pipeline import CreateSessionInput
from app.application.dtos.session_management import CreateExamSessionInput
from app.application.use_cases.agents.management import RegisterAgent
from app.application.use_cases.exam_sessions.management import CreateExamSession
from app.application.use_cases.exam_sessions.pipeline import ExamPipelineService
from app.domain.entities.operations import TelemetryEvent
from app.domain.exceptions.errors import SessionConflictError
from app.domain.value_objects.enums import Severity
from app.infrastructure.persistence.postgres import PostgresDatabase
from app.main import create_app
from fastapi.testclient import TestClient


@pytest.mark.parametrize("pipeline_first", [False, True])
def test_session_types_cannot_share_an_active_workstation(
    tmp_path: Path, pipeline_first: bool
) -> None:
    with TestClient(create_app(tmp_path / "sessions.db")) as client:
        assert (
            client.post(
                "/api/v1/agents/register",
                json={
                    "id": "PC01",
                    "hostname": "LAB-PC",
                    "ip_address": "192.0.2.10",
                    "agent_version": "1.0",
                },
            ).status_code
            == 201
        )
        management = {"name": "Managed exam", "room": "LAB", "agent_ids": ["PC01"]}
        pipeline = {
            "exam_name": "Gateway exam",
            "room_id": "LAB",
            "gateway_id": "GW-01",
            "workstation_ids": ["PC01"],
        }
        first, second = (pipeline, management) if pipeline_first else (management, pipeline)
        created = client.post("/api/v1/sessions", json=first)
        assert created.status_code == 201

        rejected = client.post("/api/v1/sessions", json=second)

        assert rejected.status_code == 409
        assert rejected.json()["code"] == "SESSION_CONFLICT"
        assert created.json()["id"] in rejected.json()["detail"]


def test_security_event_filters_use_utc_for_bare_and_legacy_timestamps(tmp_path: Path) -> None:
    app = create_app(tmp_path / "events.db")
    with TestClient(app) as client:
        created = client.post(
            "/api/v1/sessions",
            json={
                "exam_name": "Gateway exam",
                "room_id": "LAB",
                "gateway_id": "GW-01",
                "workstation_ids": ["PC01"],
            },
        )
        assert created.status_code == 201
        session_id = created.json()["id"]
        zone = timezone(timedelta(hours=7))
        event_times = {
            "outside-window": datetime(2026, 1, 1, 9, 59, 59, tzinfo=UTC),
            "legacy": datetime(2026, 1, 1, 10, 0),
            "with-offset": datetime(2026, 1, 1, 18, 0, tzinfo=zone),
        }
        with app.state.container.database.unit_of_work() as uow:
            for event_id, event_at in event_times.items():
                uow.telemetry.add(
                    TelemetryEvent(
                        id=event_id,
                        session_id=session_id,
                        workstation_id="PC01",
                        event_type="SERVICE_HEALTH",
                        severity=Severity.INFO,
                        category="SERVICE_HEALTH",
                        action="OBSERVED",
                        occurred_at=event_at,
                    )
                )
            uow.commit()

        response = client.get(
            f"/api/v1/sessions/{session_id}/security-events",
            params={
                "occurred_from": "2026-01-01T10:00:00",
                "occurred_to": "2026-01-01T11:00:00",
            },
        )

        assert response.status_code == 200
        page = response.json()
        assert page["total"] == 2
        assert [item["event_id"] for item in page["items"]] == ["with-offset", "legacy"]
        assert datetime.fromisoformat(page["items"][1]["occurred_at"]).tzinfo is not None


@pytest.fixture(scope="module")
def postgres_database() -> Iterator[PostgresDatabase]:
    url = os.getenv("EECP_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("EECP_TEST_POSTGRES_URL is required for the real PostgreSQL test")
    database = PostgresDatabase(url)
    try:
        database.migrate()
        yield database
    finally:
        database.close()


def test_postgres_serializes_competing_workstation_assignments(
    postgres_database: PostgresDatabase,
) -> None:
    agent_id = f"race-{uuid4().hex}"
    uow_factory = postgres_database.unit_of_work
    RegisterAgent(uow_factory)(RegisterAgentInput(agent_id, "LAB-PC", "192.0.2.10", "1.0"))
    create = CreateExamSession(uow_factory)
    pipeline = ExamPipelineService(uow_factory)
    start = Barrier(2, timeout=5)

    def create_managed():
        start.wait()
        return create(CreateExamSessionInput("Managed exam", "LAB", [agent_id])).session.id

    def create_pipeline():
        start.wait()
        return pipeline.create_session(
            CreateSessionInput("Gateway exam", "LAB", "GW-01", [agent_id], "examiner")
        ).id

    created = []
    conflicts = []
    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(create_managed), pool.submit(create_pipeline)]
        for attempt in attempts:
            try:
                created.append(attempt.result(timeout=10))
            except SessionConflictError as exc:
                conflicts.append(str(exc))

    assert len(created) == len(conflicts) == 1
    assert created[0] in conflicts[0]


def test_postgres_serializes_audit_appends_until_commit(
    postgres_database: PostgresDatabase,
) -> None:
    uow_factory = postgres_database.unit_of_work
    workstation_id = f"audit-{uuid4().hex}"
    session = ExamPipelineService(uow_factory).create_session(
        CreateSessionInput("Audit exam", "LAB", "GW-01", [workstation_id], "examiner")
    )
    writer_started = Event()
    writer_committed = Event()

    def append_in_second_transaction() -> None:
        with uow_factory() as uow:
            writer_started.set()
            uow.audits.append(session.id, "examiner-2", "EXAM_REVIEWED", session.id, {})
            uow.commit()
            writer_committed.set()

    with ThreadPoolExecutor(max_workers=1) as pool, uow_factory() as uow:
        first = uow.audits.append(session.id, "examiner-1", "EXAM_REVIEWED", session.id, {})
        pending = pool.submit(append_in_second_transaction)
        try:
            assert writer_started.wait(timeout=5)
            assert not writer_committed.wait(timeout=0.25)
        finally:
            uow.commit()
        pending.result(timeout=5)

    with uow_factory() as uow:
        second = uow.audits.list_for_session(session.id)[-1]
        assert second.previous_hash == first.chain_hash
        assert uow.audits.verify_chain(session.id)
