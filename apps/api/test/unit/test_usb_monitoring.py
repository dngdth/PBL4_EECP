from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from agent.infrastructure.windows.usb_storage import UsbStorageDevice, WindowsUsbStorageInventory
from agent.service.runtime import AgentServiceRuntime
from agent.service.security_event_journal import SecurityEventJournal
from agent.service.usb_monitor import UsbStorageMonitor

DEVICE = UsbStorageDevice(r"USB\VID_1234&PID_5678\EXAMPLE", "USB lưu trữ", "USBSTOR", 32)


def policy(path: Path, *, session="SES-USB", denied=True, policy_hash="hash-1", mode="enforce"):
    path.write_text(
        json.dumps(
            {
                "mode": mode,
                "session_id": session,
                "policy_hash": policy_hash,
                "usb_deny": denied,
            }
        ),
        encoding="utf-8",
    )


def pending(journal, session="SES-USB"):
    return [event for _, event in journal.pending(session_id=session)]


def test_inventory_detects_disabled_storage_and_uasp_but_excludes_hid_and_disk_children():
    rows = [
        {
            "device_id": DEVICE.device_id,
            "name": DEVICE.name,
            "service": "",
            "error_code": 32,
            "compatible_ids": [r"USB\Class_08&SubClass_06&Prot_50"],
        },
        {"device_id": r"USB\VID_2222\UASP", "name": "External SSD", "service": "UASPStor"},
        {
            "device_id": r"USB\VID_3333\MOUSE",
            "service": "HidUsb",
            "compatible_ids": [r"USB\Class_03&SubClass_01"],
        },
        {"device_id": r"USBSTOR\DISK\EXAMPLE", "service": "USBSTOR"},
    ]
    calls = []

    def runner(args, **options):
        calls.append(options)
        return subprocess.CompletedProcess(args, 0, json.dumps(rows), "")

    devices = WindowsUsbStorageInventory(runner).snapshot()
    assert {device.device_id for device in devices} == {DEVICE.device_id, r"USB\VID_2222\UASP"}
    assert (
        next(device for device in devices if device.device_id == DEVICE.device_id).error_code == 32
    )
    assert calls[0]["timeout"] == 5
    assert calls[0]["encoding"] == "utf-8"


@pytest.mark.parametrize("raw", ["", "{}", "null", '[{"device_id":42}]'])
def test_inventory_failure_is_not_reported_as_empty_inventory(raw):
    inventory = WindowsUsbStorageInventory(
        lambda args, **options: subprocess.CompletedProcess(args, 0, raw, "")
    )
    with pytest.raises(OSError):
        inventory.snapshot()


def test_inventory_timeout_and_provider_failure():
    def timeout(args, **options):
        raise subprocess.TimeoutExpired(args, options["timeout"])

    with pytest.raises(OSError, match="timed out"):
        WindowsUsbStorageInventory(timeout).snapshot()
    with pytest.raises(OSError, match="cannot enumerate"):
        WindowsUsbStorageInventory(
            lambda args, **options: subprocess.CompletedProcess(args, 1, "", "denied")
        ).snapshot()


@pytest.mark.skipif(sys.platform != "win32", reason="Windows PowerShell inventory serialization")
def test_actual_powershell_inventory_serializes_utf8_and_arrays_without_hardware_access():
    def runner(args, **options):
        args = list(args)
        args[-1] = r"""
function Get-CimInstance {
    param($ClassName, $Filter)
    if ($ClassName -ne 'Win32_PnPEntity' -or $Filter -ne 'Present = TRUE') { throw 'bad query' }
    [pscustomobject]@{PNPDeviceID='USB\VID_1234\DEVICE';Name='USB dữ liệu';
        Service='';CompatibleID=@('USB\Class_08&SubClass_06');ConfigManagerErrorCode=32}
    [pscustomobject]@{PNPDeviceID='USB\VID_1234\MOUSE';Name='Mouse';
        Service='HidUsb';CompatibleID=@('USB\Class_03');ConfigManagerErrorCode=0}
    [pscustomobject]@{PNPDeviceID='USBSTOR\DISK\DEVICE';Name='Disk';
        Service='USBSTOR';CompatibleID=@();ConfigManagerErrorCode=0}
}
""" + args[-1]
        return subprocess.run(args, **options)

    devices = WindowsUsbStorageInventory(runner).snapshot()
    assert len(devices) == 1
    assert devices[0].name == "USB dữ liệu"
    assert devices[0].error_code == 32


def test_arrival_removal_reinsert_and_service_restart_are_not_spammed(tmp_path):
    state = tmp_path / "policy.json"
    policy(state)
    journal_path = tmp_path / "events.db"
    journal = SecurityEventJournal(journal_path)
    devices = []
    monitor = UsbStorageMonitor(state, journal, lambda: tuple(devices))
    monitor.poll()  # Baseline without USB.
    devices.append(DEVICE)
    monitor.poll()
    monitor.poll()
    assert len(pending(journal)) == 1
    detected = pending(journal)[0]
    assert detected.action == "DETECTED"
    assert detected.severity == "WARNING"
    assert detected.details["detection_kind"] == "ARRIVAL"
    assert detected.details["access_verified"] is False
    assert "BLOCKED" not in detected.action
    restarted_journal = SecurityEventJournal(journal_path)
    UsbStorageMonitor(state, restarted_journal, lambda: tuple(devices)).poll()
    assert len(pending(restarted_journal)) == 1
    devices.clear()
    monitor.poll()
    monitor.poll()
    assert [event.action for event in pending(journal)] == ["DETECTED", "REMOVED"]
    assert pending(journal)[1].severity == "INFO"
    devices.append(DEVICE)
    monitor.poll()
    assert [event.action for event in pending(journal)] == ["DETECTED", "REMOVED", "DETECTED"]
    assert len({event.event_id for event in pending(journal)}) == 3


def test_already_present_device_policy_change_and_new_session(tmp_path):
    state = tmp_path / "policy.json"
    policy(state, denied=False)
    journal = SecurityEventJournal(tmp_path / "events.db")
    monitor = UsbStorageMonitor(state, journal, lambda: (DEVICE,))
    monitor.poll()
    assert pending(journal)[0].details["detection_kind"] == "INITIAL_INVENTORY"
    assert pending(journal)[0].severity == "INFO"
    policy(state, denied=True, policy_hash="hash-2")
    monitor.poll()
    assert pending(journal)[1].details["detection_kind"] == "POLICY_CHANGED"
    assert pending(journal)[1].severity == "WARNING"
    policy(state, denied=True, policy_hash="hash-3")
    monitor.poll()
    assert len(pending(journal)) == 2  # Unrelated policy update is not another USB arrival.
    policy(state, session="SES-NEXT")
    monitor.poll()
    assert pending(journal, "SES-NEXT")[0].details["detection_kind"] == "INITIAL_INVENTORY"


def test_restore_and_audit_mode_do_not_read_inventory_or_emit_device_events(tmp_path):
    state = tmp_path / "policy.json"
    journal = SecurityEventJournal(tmp_path / "events.db")

    def unexpected():
        raise AssertionError("inactive policies must not enumerate USB")

    monitor = UsbStorageMonitor(state, journal, unexpected)
    monitor.poll()
    policy(state, mode="audit")
    monitor.poll()
    assert not pending(journal)


def test_inventory_error_keeps_snapshot_reports_once_and_recovers(tmp_path):
    state = tmp_path / "policy.json"
    policy(state)
    journal = SecurityEventJournal(tmp_path / "events.db")
    failing = [False]

    def inventory():
        if failing[0]:
            raise OSError("CIM unavailable")
        return (DEVICE,)

    monitor = UsbStorageMonitor(state, journal, inventory)
    monitor.poll()
    failing[0] = True
    for _ in range(2):
        with pytest.raises(OSError, match="USB monitoring unavailable"):
            monitor.poll()
    assert [event.action for event in pending(journal)] == ["DETECTED", "QUERY_FAILED"]
    failing[0] = False
    monitor.poll()
    assert [event.action for event in pending(journal)] == ["DETECTED", "QUERY_FAILED", "RECOVERED"]


def test_full_journal_does_not_advance_snapshot_or_lose_removal(tmp_path):
    state = tmp_path / "policy.json"
    policy(state)
    journal = SecurityEventJournal(tmp_path / "events.db", max_rows=1)
    devices = [DEVICE]
    monitor = UsbStorageMonitor(state, journal, lambda: tuple(devices))
    monitor.poll()
    first = pending(journal)[0]
    devices.clear()
    with pytest.raises(OSError, match="journal is full"):
        monitor.poll()
    journal.acknowledge("SES-USB", (first.event_id,))
    monitor.poll()
    assert [event.action for event in pending(journal)] == ["REMOVED"]


def test_policy_restore_during_inventory_cannot_misattribute_events(tmp_path):
    state = tmp_path / "policy.json"
    policy(state)
    journal = SecurityEventJournal(tmp_path / "events.db")

    def restore_during_query():
        state.unlink()
        return (DEVICE,)

    UsbStorageMonitor(state, journal, restore_during_query).poll()
    assert not pending(journal)


def test_locked_journal_is_a_recoverable_monitoring_error(tmp_path, monkeypatch):
    state = tmp_path / "policy.json"
    policy(state)
    journal = SecurityEventJournal(tmp_path / "events.db")

    def locked(*args, **kwargs):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(journal, "update_observation", locked)
    with pytest.raises(OSError, match="journal unavailable"):
        UsbStorageMonitor(state, journal, lambda: (DEVICE,)).poll()


def test_usb_monitor_runs_even_if_regular_enforcement_maintenance_fails(tmp_path):
    calls = []
    monitor = SimpleNamespace(poll=lambda: calls.append("usb"))
    runtime = AgentServiceRuntime.build(
        policy_mode="audit",
        state_path=tmp_path / "state.json",
        service_version="test",
        device_monitor=monitor,
    )

    def failing_enforcement():
        calls.append("enforce")
        raise OSError("DNS unavailable")

    runtime.privileged_executor.maintain = failing_enforcement
    with pytest.raises(OSError, match="DNS unavailable"):
        runtime.maintain_once()
    assert calls == ["enforce", "usb"]
