from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterable
from pathlib import Path

from agent.infrastructure.windows.usb_storage import UsbStorageDevice
from agent.service.security_event_journal import SecurityEventJournal, SecurityEventRecord


class UsbStorageMonitor:
    """Journal storage presence transitions under the active Service policy.

    Presence is evidence of a device connection, not evidence of file I/O or
    proof that Windows successfully blocked access to that device.
    """

    def __init__(
        self,
        state_path: Path,
        journal: SecurityEventJournal,
        inventory: Callable[[], Iterable[UsbStorageDevice]],
    ):
        self._state_path = state_path
        self._journal = journal
        self._inventory = inventory

    def _policy(self) -> dict | None:
        try:
            state = json.loads(self._state_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (OSError, json.JSONDecodeError) as exc:
            raise OSError("cannot read policy for USB monitoring") from exc
        if not isinstance(state, dict):
            raise OSError("invalid USB monitoring policy state")
        if state.get("mode") != "enforce":
            return None
        session_id, policy_hash = state.get("session_id"), state.get("policy_hash")
        if (
            not isinstance(session_id, str)
            or not session_id
            or not isinstance(policy_hash, str)
            or not policy_hash
            or type(state.get("usb_deny")) is not bool
        ):
            raise OSError("invalid USB monitoring policy identity")
        return {"session_id": session_id, "policy_hash": policy_hash, "usb_deny": state["usb_deny"]}

    def poll(self) -> None:
        try:
            self._poll()
        except sqlite3.Error as exc:
            raise OSError("USB security event journal unavailable") from exc

    def _poll(self) -> None:
        policy = self._policy()
        if policy is None:
            self._journal.update_observation("usb-storage", None, lambda _previous: ())
            return
        try:
            devices = {device.device_id: device.to_dict() for device in self._inventory()}
        except (OSError, ValueError) as exc:
            if self._policy() == policy:
                self._health(policy, str(exc)[:300])
            raise OSError(f"USB monitoring unavailable: {exc}") from exc
        # Inventory can take seconds. Do not attribute a stale result to a
        # session that was restored/replaced while the query was running.
        if self._policy() != policy:
            return
        self._health(policy, None)
        snapshot = {**policy, "devices": devices}
        self._journal.update_observation(
            "usb-storage", snapshot, lambda previous: self._events(previous, snapshot)
        )

    def _health(self, policy: dict, error: str | None) -> None:
        current = {"session_id": policy["session_id"], "error": error}

        def events(previous):
            if error is None and not (
                previous
                and previous.get("session_id") == policy["session_id"]
                and previous.get("error")
            ):
                return ()
            return (
                SecurityEventRecord.create(
                    session_id=policy["session_id"],
                    event_type="DEVICE_EVENT",
                    category="USB_MONITOR",
                    action="QUERY_FAILED" if error else "RECOVERED",
                    severity="WARNING" if error else "INFO",
                    source="privileged-service",
                    details={
                        "target": "USB storage inventory",
                        "error": error,
                        "policy_hash": policy["policy_hash"],
                        "policy_usb_deny": policy["usb_deny"],
                    },
                ),
            )

        self._journal.update_observation("usb-storage-health", current, events)

    @staticmethod
    def _events(previous: dict | None, current: dict) -> Iterable[SecurityEventRecord]:
        same_session = bool(previous and previous.get("session_id") == current["session_id"])
        old_devices = previous.get("devices", {}) if same_session else {}
        same_policy = bool(same_session and previous["usb_deny"] == current["usb_deny"])
        devices = current["devices"]
        for device_id in sorted(devices):
            if device_id in old_devices and same_policy:
                continue
            kind = (
                "INITIAL_INVENTORY"
                if not same_session
                else "POLICY_CHANGED"
                if device_id in old_devices
                else "ARRIVAL"
            )
            yield UsbStorageMonitor._event(current, devices[device_id], "DETECTED", kind)
        for device_id in sorted(set(old_devices) - set(devices)):
            yield UsbStorageMonitor._event(current, old_devices[device_id], "REMOVED", "REMOVAL")

    @staticmethod
    def _event(snapshot: dict, device: dict, action: str, kind: str) -> SecurityEventRecord:
        denied = snapshot["usb_deny"]
        return SecurityEventRecord.create(
            session_id=snapshot["session_id"],
            event_type="DEVICE_EVENT",
            category="USB_STORAGE",
            action=action,
            severity="WARNING" if denied and action == "DETECTED" else "INFO",
            source="privileged-service",
            details={
                "device_id": device["device_id"],
                "device_name": device["name"],
                "target": device["name"],
                "device_service": device["service"],
                "pnp_error_code": device["error_code"],
                "detection_kind": kind,
                "policy_usb_deny": denied,
                "policy_hash": snapshot["policy_hash"],
                "access_verified": False,
                "reason": "USB_STORAGE_DENIED_BY_POLICY" if denied else "USB_STORAGE_ALLOWED",
            },
        )
