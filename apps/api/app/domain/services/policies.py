from __future__ import annotations

from collections.abc import Sequence
from hashlib import sha256
from typing import Any

from app.domain.entities.operations import Incident, TelemetryEvent
from app.domain.value_objects.enums import Severity
from app.domain.value_objects.primitives import canonical_json


class IncidentPolicy:
    """Pure incident rules for explicit violations and correlated infrastructure faults."""

    DNS_THRESHOLD = 3

    def evaluate(
        self,
        current: TelemetryEvent,
        session_events: Sequence[TelemetryEvent],
        open_incident_categories: set[tuple[str | None, str]] | set[str],
    ) -> Incident | None:
        def is_open(category: str, workstation_id: str | None = None) -> bool:
            return (
                (workstation_id, category) in open_incident_categories
                or (None, category) in open_incident_categories
                or category in open_incident_categories
            )

        if (
            current.event_type == "POLICY_VIOLATION"
            and current.action in {"BLOCKED", "OBSERVED"}
            and not is_open("POLICY_VIOLATION", current.workstation_id)
        ):
            return Incident(
                session_id=current.session_id,
                workstation_id=current.workstation_id,
                category="POLICY_VIOLATION",
                severity=Severity.WARNING,
                evidence={
                    "event_ids": [current.id],
                    "destination": current.destination,
                    "action": current.action,
                },
            )

        if (
            current.event_type == "DEVICE_EVENT"
            and current.category == "USB_STORAGE"
            and current.action == "DETECTED"
            and current.payload.get("policy_usb_deny") is True
            and current.severity in {Severity.WARNING, Severity.CRITICAL}
            and not is_open("USB_STORAGE", current.workstation_id)
        ):
            return Incident(
                session_id=current.session_id,
                workstation_id=current.workstation_id,
                category="USB_STORAGE",
                severity=current.severity,
                evidence={
                    "event_ids": [current.id],
                    "device_id": current.payload.get("device_id"),
                    "device_name": current.payload.get("device_name"),
                    "action": current.action,
                    "reason": "USB_STORAGE_DENIED_BY_POLICY",
                    "access_verified": False,
                },
            )

        if current.severity == Severity.CRITICAL:
            category = f"CRITICAL_{current.category}"
            if not is_open(category, current.workstation_id):
                return Incident(
                    session_id=current.session_id,
                    workstation_id=current.workstation_id,
                    category=category,
                    severity=Severity.CRITICAL,
                    evidence={"event_ids": [current.id]},
                )

        if (
            current.event_type == "FORBIDDEN_PROCESS_DETECTED"
            and not is_open("FORBIDDEN_PROCESS", current.workstation_id)
        ):
            return Incident(
                session_id=current.session_id,
                workstation_id=current.workstation_id,
                category="FORBIDDEN_PROCESS",
                severity=current.severity,
                evidence={
                    "event_ids": [current.id],
                    "process_name": current.payload.get("process_name")
                    or current.destination,
                    "action": current.action,
                },
            )

        if current.event_type == "DNS_FAILURE":
            dns_events = [event for event in session_events if event.event_type == "DNS_FAILURE"]
            affected = sorted({event.workstation_id for event in dns_events})
            category = "INFRASTRUCTURE_DNS"
            if (
                len(affected) >= self.DNS_THRESHOLD
                and not is_open(category)
            ):
                return Incident(
                    session_id=current.session_id,
                    category=category,
                    severity=Severity.WARNING,
                    evidence={
                        "affected_workstations": affected,
                        "event_ids": [event.id for event in dns_events],
                        "reason": "correlated DNS failures across multiple workstations",
                    },
                )
        return None


def compute_audit_hash(previous_hash: str, payload: dict[str, Any]) -> str:
    return sha256(f"{previous_hash}|{canonical_json(payload)}".encode()).hexdigest()
