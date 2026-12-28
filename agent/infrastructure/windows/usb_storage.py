from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Callable
from dataclasses import asdict, dataclass

# Inspect PnP interfaces, not mounted drive letters: a denied USBSTOR driver
# can prevent a disk/volume from appearing while the USB interface is present.
USB_STORAGE_INVENTORY_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$rows = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter 'Present = TRUE' -ErrorAction Stop |
    Where-Object { $_.PNPDeviceID -like 'USB\*' } |
    ForEach-Object {
        [PSCustomObject]@{
            device_id = [string]$_.PNPDeviceID
            name = [string]$_.Name
            service = [string]$_.Service
            compatible_ids = @($_.CompatibleID)
            hardware_ids = @($_.HardwareID)
            error_code = $_.ConfigManagerErrorCode
        }
    })
ConvertTo-Json -InputObject $rows -Depth 4 -Compress
"""


@dataclass(frozen=True, slots=True)
class UsbStorageDevice:
    device_id: str
    name: str
    service: str
    error_code: int | None = None

    def to_dict(self) -> dict:
        return asdict(self)


class WindowsUsbStorageInventory:
    """Read present mass-storage interfaces, including ones with a disabled driver."""

    def __init__(
        self,
        runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
        *,
        timeout_seconds: float = 5.0,
    ):
        if timeout_seconds <= 0:
            raise ValueError("USB inventory timeout must be positive")
        self._runner = runner
        self._timeout = timeout_seconds

    def snapshot(self) -> tuple[UsbStorageDevice, ...]:
        try:
            result = self._runner(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    USB_STORAGE_INVENTORY_SCRIPT,
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=False,
                timeout=self._timeout,
            )
        except subprocess.TimeoutExpired as exc:
            raise OSError("USB storage inventory timed out") from exc
        if result.returncode != 0:
            raise OSError("cannot enumerate present USB storage devices")
        try:
            rows = json.loads(result.stdout)
        except (TypeError, json.JSONDecodeError) as exc:
            raise OSError("USB storage inventory returned invalid JSON") from exc
        if not isinstance(rows, list) or len(rows) > 512:
            raise OSError("USB storage inventory returned invalid records")
        devices: dict[str, UsbStorageDevice] = {}
        for row in rows:
            if not isinstance(row, dict):
                raise OSError("USB storage inventory returned an invalid record")
            device_id = row.get("device_id")
            service = row.get("service", "")
            identifiers = []
            for key in ("compatible_ids", "hardware_ids"):
                values = row.get(key, [])
                if not isinstance(values, list) or any(
                    value is not None and not isinstance(value, str) for value in values
                ):
                    raise OSError("USB storage inventory returned invalid identifiers")
                identifiers.extend(value for value in values if value)
            if not isinstance(device_id, str) or not isinstance(service, str):
                raise OSError("USB storage inventory returned an invalid device")
            # Use the USB interface only, not its USBSTOR/SCSI disk child, to
            # avoid reporting the same storage device twice. HID stays excluded.
            if not device_id.upper().startswith("USB\\"):
                continue
            storage_class = any(
                re.match(r"^USB\\CLASS_08(?:&|$)", value, re.IGNORECASE) for value in identifiers
            )
            if service.casefold() not in {"usbstor", "uaspstor"} and not storage_class:
                continue
            name = row.get("name") or "USB storage device"
            error_code = row.get("error_code")
            if (
                len(device_id) > 512
                or not isinstance(name, str)
                or (error_code is not None and type(error_code) is not int)
            ):
                raise OSError("USB storage inventory returned invalid device details")
            identity = device_id.upper()
            devices[identity] = UsbStorageDevice(identity, name[:200], service[:80], error_code)
        return tuple(devices[key] for key in sorted(devices))
