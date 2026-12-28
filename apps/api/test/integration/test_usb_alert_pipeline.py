from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from app.main import create_app
from fastapi.testclient import TestClient

from agent.client.sensors.security_event_sensor import SecurityEventSensor
from agent.infrastructure.windows.usb_storage import UsbStorageDevice
from agent.ipc.security_events import SecurityEventIpcHandler
from agent.service.security_event_journal import SecurityEventJournal
from agent.service.usb_monitor import UsbStorageMonitor
from apps.api.test.integration.test_security_events_api import _running_session
from apps.api.test.unit.test_usb_monitoring import policy


def test_usb_service_journal_ipc_to_api_alert_and_incident(tmp_path: Path):
    with TestClient(create_app(tmp_path / "api.db")) as client:
        session_id = _running_session(client)
        state = tmp_path / "policy.json"
        policy(state, session=session_id)
        journal = SecurityEventJournal(tmp_path / "service-events.db")
        device = UsbStorageDevice(r"USB\VID_1234\USBTEST", "Lab USB", "USBSTOR", 32)
        devices = []
        monitor = UsbStorageMonitor(state, journal, lambda: tuple(devices))
        token = "usb-test-local-ipc-token"
        handler = SecurityEventIpcHandler(journal, token, "PC01")
        responses = []

        def report(session_id, event_type, payload, **identity):
            response = client.post(
                f"/api/v1/sessions/{session_id}/telemetry",
                json={
                    "workstation_id": "PC01",
                    "event_type": event_type,
                    "severity": payload["severity"],
                    "category": payload["category"],
                    "action": payload["action"],
                    "payload": payload,
                    "event_id": identity["event_id"],
                    "correlation_id": identity["correlation_id"],
                    "occurred_at": identity["occurred_at"].isoformat(),
                },
            )
            assert response.status_code == 202, response.text
            responses.append(response.json())

        sensor = SecurityEventSensor(
            SimpleNamespace(request=handler.try_handle), token, "PC01", report
        )
        monitor.poll()
        devices.append(device)
        monitor.poll()
        sensor.poll()
        assert responses[0]["incident_id"] is not None
        assert not journal.pending(session_id=session_id)
        monitor.poll()
        sensor.poll()
        assert len(responses) == 1
        devices.clear()
        monitor.poll()
        sensor.poll()
        assert responses[1]["incident_id"] is None
        events = client.get(f"/api/v1/sessions/{session_id}/security-events").json()
        assert events["total"] == 2
        connected = next(event for event in events["items"] if event["action"] == "DETECTED")
        assert connected["category"] == "USB_STORAGE"
        assert connected["target"] == "Lab USB"
        assert connected["payload"]["access_verified"] is False


def test_preparation_usb_is_visible_before_start_without_acknowledging_policy(tmp_path):
    with TestClient(create_app(tmp_path / "preparation.db")) as client:
        assert (
            client.post(
                "/api/v1/agents/register",
                json={
                    "id": "PC01",
                    "hostname": "LAB-PC",
                    "ip_address": "192.0.2.10",
                    "agent_version": "test",
                },
            ).status_code
            == 201
        )
        created = client.post(
            "/api/v1/sessions",
            json={
                "name": "USB preparation",
                "room": "LAB",
                "agent_ids": ["PC01"],
            },
        ).json()
        session_id = created["id"]
        command = client.get("/api/v1/agents/PC01/commands").json()[0]
        document = command["payload"]
        denied = document["rules"].get("devices", {}).get("usb", "allow") == "deny"
        result = client.post(
            f"/api/v1/sessions/{session_id}/telemetry",
            json={
                "workstation_id": "PC01",
                "event_type": "DEVICE_EVENT",
                "category": "USB_STORAGE",
                "action": "DETECTED",
                "severity": "WARNING" if denied else "INFO",
                "payload": {
                    "source": "privileged-service",
                    "policy_hash": document["policy_hash"],
                    "policy_usb_deny": denied,
                    "device_name": "Lab USB",
                },
            },
        )
        assert result.status_code == 202, result.text
        detail = client.get(f"/api/v1/sessions/{session_id}").json()
        assert detail["status"] == "CREATED"
        assert detail["agents"][0]["policy_status"] != "APPLIED"
        assert client.get(f"/api/v1/sessions/{session_id}/security-events").json()["total"] == 1


@pytest.mark.parametrize("denied", [False, True])
def test_usb_preparation_events_require_current_policy_but_do_not_mark_ready(tmp_path, denied):
    from app.application.use_cases.exam_sessions.pipeline import ExamPipelineService
    from app.domain.entities.exam_session import ExamSession
    from app.domain.entities.operations import TelemetryEvent
    from app.domain.exceptions.errors import PolicyValidationError
    from app.domain.value_objects.enums import SessionState, Severity

    session = ExamSession.create("USB preparation", "LAB", "GW-1", ["PC01"])
    document = session.deploy_policy(
        "USB-TEST", {"devices": {"usb": "deny" if denied else "allow"}}
    )
    event = TelemetryEvent(
        session_id=session.id,
        workstation_id="PC01",
        event_type="DEVICE_EVENT",
        category="USB_STORAGE",
        action="DETECTED",
        severity=Severity.WARNING,
        payload={
            "source": "privileged-service",
            "policy_hash": document.policy_hash,
            "policy_usb_deny": denied,
        },
    )
    assert ExamPipelineService._is_preparation_usb_event(session, event)
    assert session.state == SessionState.DEPLOYING
    assert session.workstations["PC01"].actual_policy_hash is None
    for changes in (
        {"source": "agent-user-process"},
        {"policy_hash": "wrong"},
        {"policy_usb_deny": not denied},
    ):
        with pytest.raises(PolicyValidationError):
            ExamPipelineService._is_preparation_usb_event(
                session, replace(event, payload={**event.payload, **changes})
            )


@pytest.mark.parametrize(
    "denied,action,severity",
    [
        (False, "DETECTED", "INFO"),
        (True, "REMOVED", "INFO"),
    ],
)
def test_allowed_usb_or_removal_does_not_create_policy_incident(tmp_path, denied, action, severity):
    with TestClient(create_app(tmp_path / "allowed.db")) as client:
        session_id = _running_session(client)
        result = client.post(
            f"/api/v1/sessions/{session_id}/telemetry",
            json={
                "workstation_id": "PC01",
                "event_type": "DEVICE_EVENT",
                "category": "USB_STORAGE",
                "action": action,
                "severity": severity,
                "payload": {"policy_usb_deny": denied, "source": "privileged-service"},
            },
        )
        assert result.status_code == 202
        assert result.json()["incident_id"] is None
