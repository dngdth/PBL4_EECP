import asyncio
from datetime import UTC, datetime

import pytest
from app.application.dtos.agents import RegisterAgentInput
from app.application.dtos.gateways import BindAgentToGatewayInput, RegisterGatewayInput
from app.domain.value_objects.enums import SessionState
from app.main import create_app
from app.presentation.api.routers.gateways import _handle_gateway_message
from fastapi.testclient import TestClient

from contracts.v2 import Event, EventType, GatewayEnvelope, GatewayMessageType


def _prepare(client):
    container = client.app.state.container
    container.register_gateway(RegisterGatewayInput("GW-A", "LAB", "test"))
    container.register_agent(RegisterAgentInput("PC01", "HOST", "192.0.2.10", "test"))
    container.bind_agent_to_gateway(BindAgentToGatewayInput("PC01", "GW-A"))
    created = client.post("/api/v1/sessions", json={
        "exam_name": "Process session gate", "room_id": "LAB", "gateway_id": "GW-A",
        "workstation_ids": ["PC01"],
    })
    assert created.status_code == 201, created.text
    session_id = created.json()["id"]
    deployed = client.post(f"/api/v1/sessions/{session_id}/policy/deploy", json={
        "profile": "PROCESS-TEST",
        "rules": {"applications": {"deny": ["zalo.exe", "codex.exe"]}},
    })
    assert deployed.status_code == 200, deployed.text
    return session_id


def _send(client, session_id, event_type, process_name, event_id):
    event = Event(
        protocol_version=2, event_id=event_id, session_id=session_id,
        agent_id="PC01", event_type=event_type, occurred_at=datetime.now(UTC),
        correlation_id=event_id, payload={
            "source": "privileged-service", "severity": "WARNING",
            "category": "FORBIDDEN_PROCESS",
            "action": (
                "DETECTED" if event_type == EventType.FORBIDDEN_PROCESS_DETECTED else "BLOCKED"
            ),
            "process_name": process_name, "pid": 42,
        },
    )
    envelope = GatewayEnvelope(
        protocol_version=2, message_type=GatewayMessageType.EVENT,
        message_id=event_id, correlation_id=event_id,
        source_id="PC01", target_id="backend", payload=event.model_dump(mode="json"),
    )
    return asyncio.run(_handle_gateway_message("GW-A", envelope, client.app.state.container))


@pytest.mark.parametrize("state", [
    SessionState.CREATED, SessionState.DEPLOYING, SessionState.PREFLIGHT,
    SessionState.READY, SessionState.DEGRADED,
])
@pytest.mark.parametrize("event_type", [
    EventType.FORBIDDEN_PROCESS_DETECTED, EventType.ENFORCEMENT_ACTION,
])
def test_process_alerts_before_running_never_create_web_events_or_incidents(
    tmp_path, state, event_type,
):
    with TestClient(create_app(tmp_path / "before-start.db")) as client:
        session_id = _prepare(client)
        with client.app.state.container.database.unit_of_work() as uow:
            session = uow.sessions.get(session_id)
            session.state = state
            uow.sessions.save(session)
            uow.commit()
        receipt = _send(client, session_id, event_type, "zalo.exe", "evt-before-start")
        assert receipt.payload["status"] == "REJECTED"
        listed = client.get(f"/api/v1/sessions/{session_id}/security-events").json()
        assert listed["total"] == 0
        with client.app.state.container.database.unit_of_work() as uow:
            assert not uow.incidents.list_for_session(session_id)
            assert uow.sessions.get(session_id).state == state


@pytest.mark.parametrize("process_name", ["zalo.exe", "codex.exe"])
def test_starting_exam_enables_process_web_alerts(tmp_path, process_name):
    with TestClient(create_app(tmp_path / "started.db")) as client:
        session_id = _prepare(client)
        before = _send(client, session_id, EventType.FORBIDDEN_PROCESS_DETECTED,
                       process_name, "evt-before-start")
        assert before.payload["status"] == "REJECTED"
        for target in ["GW-A", "PC01"]:
            command = client.get(f"/api/v1/agents/{target}/commands").json()[0]
            acknowledged = client.post(f"/api/v1/commands/{command['id']}/acknowledge", json={
                "success": True, "policy_hash": command["payload"]["policy_hash"], "actor": target,
            })
            assert acknowledged.status_code == 200, acknowledged.text
        ready = client.post(f"/api/v1/sessions/{session_id}/workstations/PC01/preflight", json={
            "checks": [{"name": "policy_compliant", "passed": True, "critical": True}],
        })
        assert ready.status_code == 200, ready.text
        assert ready.json()["state"] == "READY"
        started = client.post(f"/api/v1/sessions/{session_id}/start", json={"actor": "teacher"})
        assert started.status_code == 200, started.text
        assert started.json()["state"] == "RUNNING"
        for index, event_type in enumerate([
            EventType.FORBIDDEN_PROCESS_DETECTED, EventType.ENFORCEMENT_ACTION,
        ]):
            receipt = _send(client, session_id, event_type, process_name, f"evt-running-{index}")
            assert receipt.payload["status"] == "ACCEPTED", receipt
        listed = client.get(f"/api/v1/sessions/{session_id}/security-events").json()
        assert listed["total"] == 2
        assert {item["process_name"] for item in listed["items"]} == {process_name}
        with client.app.state.container.database.unit_of_work() as uow:
            incidents = uow.incidents.list_for_session(session_id)
            assert len(incidents) == 1
            assert incidents[0].evidence["process_name"] == process_name
