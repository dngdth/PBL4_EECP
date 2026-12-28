# Enforce security monitoring

## Architecture

Security evidence created by the privileged Agent Service (`agent/service/security_event_journal.py`)
is written first to `%ProgramData%\EECP\security-events.db`. The Agent Service data
directory removes inherited ACLs and grants full control only to LocalSystem and
Built-in Administrators.

The normal-user Agent Client (`agent/client/sensors/security_event_sensor.py`)
reads bounded batches over the existing local-only Named Pipe (`agent/ipc/security_events.py`)
using `LIST_PENDING_SECURITY_SESSIONS` and `READ_SECURITY_EVENTS`. The listing is
metadata-only and every request is bound to the configured Agent identity plus the
machine-local token. This lets a reconnecting Agent Client drain events after Session
FINISHED without reactivating Enforce. After each event has been durably written to
the `AgentEventSpool` (`agent/client/infrastructure/event_spool.py`), it sends
`ACK_SECURITY_EVENTS`. None of these operations can execute SQL, access an arbitrary
file, run a shell command, or mutate enforcement. The original event ID and occurrence
time are preserved. A Backend permanent reject is quarantined rather than retried
forever or silently deleted.

```text
Agent Service -> Service SQLite journal -> authenticated read/ack Named Pipe IPC
  -> AgentEventSpool -> Local Gateway durable buffer -> Backend telemetry
  -> scoped Realtime notification (/api/v1/ws) -> Examiner Dashboard security timeline
```

### Process alerts during the exam

`APPLY_POLICY` can enforce application restrictions before `START_SESSION`, but
the Backend only accepts live `FORBIDDEN_PROCESS_DETECTED` and process-category
`ENFORCEMENT_ACTION` alerts once the exam is RUNNING. During CREATED, DEPLOYING,
PREFLIGHT, READY and DEGRADED these events are rejected and do not create Web
alerts or incidents. Existing late-delivery rules for evidence from an exam that
has already run remain in place.

The workstation's **Bằng chứng** tab shows **Ứng dụng bị cấm** above screenshots,
including the application name, occurrence time and actual enforcement outcome.
It refreshes every five seconds while that tab is open and queries process events
separately so website event volume cannot hide them.

An `ACCEPTED` receipt from `GW-A` means the Gateway persisted the event, not that the
Backend committed it. Terminally rejected historical events remain quarantined;
deploying this fix does not silently replay them into an already finished exam.

Provision a machine-local secret for the Windows account that runs the Agent Client
from an elevated PowerShell window:

```powershell
.\scripts\windows\setup-security-event-ipc.ps1 -Action Install -AgentUser "STUDENT01"
```

The script writes a random secret below `%ProgramData%\EECP-Client` and grants read
access only to that Agent user, LocalSystem, and Administrators. An environment value
`EECP_LOCAL_SECURITY_EVENT_TOKEN` can be used by development processes instead. If
neither source is configured, enforcement remains active and the Client retains its
legacy process sensor fallback, but Service journal delivery is unavailable.

## Evidence semantics

- `FORBIDDEN_PROCESS_DETECTED / DETECTED`: the Service observed a concrete PID and
  process creation time.
- `ENFORCEMENT_ACTION / BLOCKED`: Windows no longer reports that same PID/creation
  identity after `taskkill` returned success.
- `ENFORCEMENT_ACTION / ALREADY_EXITED`: the process disappeared before termination
  could be confirmed as the result of EECP.
- `ENFORCEMENT_ACTION / QUERY_FAILED`: Windows did not establish whether the exact
  PID/creation-time identity still existed. It is not treated as exit or success;
  Service health degrades and the next maintenance cycle retries.
- `ENFORCEMENT_ACTION / FAILED`: the same process identity remained active.
- `ENFORCEMENT_TAMPER / CONFIG_CHANGED`: current OS state differs from the active
  policy. This is integrity evidence, not proof of intentional user tampering.
- `RECOVERED` is written only after verification; otherwise `RECOVERY_FAILED` is
  CRITICAL.
- `USER_SESSION_CHANGED` comes from SCM session-change notification, not network
  logon events or website authentication.
- `DEVICE_EVENT / USB_STORAGE / DETECTED`: a present USB storage interface was
  observed. WARNING under a deny policy, INFO when allowed. Initial inventory
  and USB policy changes are distinguished from a new arrival. This does not
  assert that files were copied or that storage access was successfully blocked.
- `DEVICE_EVENT / USB_STORAGE / REMOVED`: the interface disappeared from a
  successful present-device inventory; informational only.

## USB storage monitoring

The Service-owned `UsbStorageMonitor` reads present mass-storage PnP interfaces,
including ones whose storage driver is disabled. HID keyboard/mouse interfaces
are excluded. Observation state and resulting journal events commit atomically;
repeated polls and a Service restart do not repeat the same connection alert.
An inventory failure keeps the last snapshot and reports `USB_MONITOR` health
events. Monitoring runs even if another enforcement maintenance operation fails.

The current policy hash and USB rule bind observations received before RUNNING;
receiving them does not acknowledge policy application or bypass readiness gates.
Polling can miss a connection removed entirely between samples. Metadata does
not establish USB file I/O or universal enforcement coverage, including UASP.
See [USB storage monitoring](usb-storage-monitoring.md) for rationale, semantics,
limitations and the hardware acceptance steps on the two Windows clients.

## Windows auditing

The implementation does not silently enable global Windows audit policy or install
SACLs. Therefore `ATTEMPT_DENIED` is not emitted by default. To attribute a denied
attempt, administrators must separately configure an approved Windows audit policy
and SACL for the specific protected object, then collect and correlate the relevant
Security log record. A state mismatch alone is reported as `CONFIG_CHANGED`.

## Limitations requiring Windows validation

- `Get-CimInstance Win32_Process`, owner lookup, PID/creation-time identity, and
  termination verification.
- SCM `SERVICE_CONTROL_SESSIONCHANGE` delivery and WTS username/domain lookup.
- ProgramData ACL application through `icacls`.
- Exact `Get-NetFirewallRule`/address-filter verification and recovery.
- Hosts and USBSTOR recovery under LocalSystem.

These paths require an isolated elevated Windows VM for acceptance. No result from a
mock or non-Windows test should be described as Windows E2E evidence.

Firewall rules are now created with explicit, identical PowerShell `-Name` and
`-DisplayName` values. Verification and deletion select the unique internal `Name`,
then verify `DisplayName`, Group, Enabled, Direction, Action, Profile, and
RemoteAddress before considering the rule healthy. EECP refuses deletion for names
outside its deterministic ownership format.

See `docs/v2/two-machine-demo-runbook.md` for installation, read-only preflight,
six acceptance scenarios, evidence collection, and cleanup.
