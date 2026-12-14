from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
from collections.abc import Callable, Iterable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any

from agent.domain.policy import (
    CATEGORY_DOMAINS,
    PolicySpecification,
    parse_policy_payload,
)
from agent.infrastructure.windows.domain_resolver import (
    DomainResolver,
    WindowsDomainResolver,
    traffic_address,
)
from agent.infrastructure.windows.firewall_enforcer import (
    FirewallEnforcer,
    FirewallRule,
    WindowsFirewallEnforcer,
    domain_traffic_rules,
)
from contracts.v2.policy import validate_hostname

POLICY_MARKER_START = "# BEGIN EECP MANAGED POLICY"
POLICY_MARKER_END = "# END EECP MANAGED POLICY"
USBSTOR_KEY = r"HKLM\SYSTEM\CurrentControlSet\Services\USBSTOR"
CHROME_POLICY_KEY = r"HKLM\SOFTWARE\Policies\Google\Chrome"
EDGE_POLICY_KEY = r"HKLM\SOFTWARE\Policies\Microsoft\Edge"
BROWSER_POLICY_KEYS = (CHROME_POLICY_KEY, EDGE_POLICY_KEY)
BROWSER_POLICY_VALUES = {"DnsOverHttpsMode": "off", "ProxyMode": "direct"}
REG_SZ = 1

LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class ProcessIdentity:
    name: str
    pid: int
    creation_time: str
    username: str | None = None
    original_filename: str | None = None


class ProcessIdentityStatus(StrEnum):
    EXISTS = "EXISTS"
    NOT_FOUND = "NOT_FOUND"
    QUERY_FAILED = "QUERY_FAILED"


@dataclass(frozen=True, slots=True)
class ProcessEnforcementResult:
    process: ProcessIdentity
    detected: bool
    termination_attempted: bool
    outcome: str
    error: str | None = None


class AuditPolicyEnforcer:
    """Explicit demo adapter that persists policy without changing the OS."""

    def __init__(self, state_path: Path):
        self._state_path = state_path

    def apply(self, payload: dict[str, Any]) -> str:
        specification = parse_policy_payload(payload)
        state = _state_from_specification(specification, mode="audit")
        _write_state(self._state_path, state)
        return specification.policy_hash

    def restore(self) -> None:
        self._state_path.unlink(missing_ok=True)

    def maintain(self) -> None:
        return


class WindowsBrowserRegistry:
    """Read and restore original registry data without formatting it as command output."""

    def __init__(self, registry=None):
        if registry is None:
            import winreg

            registry = winreg
        self._registry = registry

    def read(self, key: str, name: str) -> dict[str, Any] | None:
        registry = self._registry
        try:
            with registry.OpenKey(
                registry.HKEY_LOCAL_MACHINE, key.removeprefix("HKLM\\")
            ) as handle:
                value, kind = registry.QueryValueEx(handle, name)
        except FileNotFoundError:
            return None
        entry = {"type": kind, "value": value}
        if isinstance(value, bytes):
            entry.update(value=value.hex(), binary=True)
        return entry

    def write(self, key: str, name: str, entry: dict[str, Any] | None) -> None:
        registry = self._registry
        subkey = key.removeprefix("HKLM\\")
        if entry is None:
            with suppress(FileNotFoundError), registry.OpenKey(
                registry.HKEY_LOCAL_MACHINE, subkey, access=registry.KEY_SET_VALUE
            ) as handle:
                registry.DeleteValue(handle, name)
            return
        value = bytes.fromhex(entry["value"]) if entry.get("binary") else entry["value"]
        with registry.CreateKeyEx(
            registry.HKEY_LOCAL_MACHINE, subkey, access=registry.KEY_SET_VALUE
        ) as handle:
            registry.SetValueEx(handle, name, 0, entry["type"], value)


class WindowsPolicyEnforcer:
    """Windows adapter for reversible application, network, and USB controls."""

    def __init__(
        self,
        state_path: Path,
        hosts_path: Path | None = None,
        runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
        firewall: FirewallEnforcer | None = None,
        event_sink: Callable[..., None] | None = None,
        process_provider: Callable[[], tuple[ProcessIdentity, ...]] | None = None,
        process_identity_checker: (
            Callable[[ProcessIdentity], ProcessIdentityStatus | bool] | None
        ) = None,
        process_owner_provider: Callable[[int], str | None] | None = None,
        domain_resolver: DomainResolver | None = None,
        domain_refresh_seconds: float = 60.0,
        clock: Callable[[], float] = time.monotonic,
        browser_baseline_path: Path | None = None,
    ):
        if domain_refresh_seconds <= 0:
            raise ValueError("domain_refresh_seconds must be positive")
        self._state_path = state_path
        self._browser_baseline_path = browser_baseline_path or state_path.with_name(
            f"{state_path.name}.browser-baseline"
        )
        self._browser_registry = WindowsBrowserRegistry()
        self._hosts_path = hosts_path or (
            Path(os.getenv("SYSTEMROOT", r"C:\Windows")) / "System32" / "drivers" / "etc" / "hosts"
        )
        def bounded_runner(arguments, **options):
            options.setdefault("timeout", 30.0)
            try:
                return runner(arguments, **options)
            except subprocess.TimeoutExpired as exc:
                raise OSError(f"Windows policy command timed out: {arguments[0]}") from exc

        self._runner = bounded_runner
        self._firewall = firewall or WindowsFirewallEnforcer(runner=runner)
        self._event_sink = event_sink
        self._process_provider = process_provider or self._windows_processes
        self._process_identity_checker = process_identity_checker or (
            self._windows_process_identity_exists
            if process_provider is None
            else lambda process: any(
                candidate.pid == process.pid
                and candidate.creation_time == process.creation_time
                for candidate in self._process_provider()
            )
        )
        self._process_owner_provider = process_owner_provider or (
            self._windows_process_owner if process_provider is None else lambda _pid: None
        )
        self._operation_lock = threading.RLock()
        self._seen_processes: set[tuple[int, str]] = set()
        self._process_outcomes: dict[tuple[int, str], str] = {}
        self._degraded_error: str | None = None
        self._domain_resolver = domain_resolver or WindowsDomainResolver(runner=runner, clock=clock)
        self._domain_refresh_seconds = domain_refresh_seconds
        self._clock = clock
        self._next_domain_refresh = 0.0

    def set_event_sink(self, sink: Callable[..., None]) -> None:
        self._event_sink = sink

    @property
    def health_error(self) -> str | None:
        return self._degraded_error

    def apply(self, payload: dict[str, Any]) -> str:
        with self._operation_lock:
            return self._apply_locked(payload)

    def _apply_locked(self, payload: dict[str, Any]) -> str:
        self._degraded_error = None
        specification = parse_policy_payload(payload)
        current = self._load_state()
        if (
            current
            and current.get("mode") == "enforce"
            and current.get("policy_hash") == specification.policy_hash
            and current.get("session_id") == specification.session_id
            and "managed_firewall_rules" in current
            and "domain_addresses" in current
        ):
            self.maintain()
            return specification.policy_hash
        state = _state_from_specification(specification, mode="enforce")
        # Discover real/cached destinations before hosts redirects names and
        # flushdns destroys cache entries belonging to already-open connections.
        state["domain_addresses"] = self._discover_domain_addresses(state, current)
        desired_rules = self._rules_from_state(state)
        state["managed_firewall_rules"] = [rule.name for rule in desired_rules]
        LOGGER.info(
            "policy operation=apply session_id=%s policy_hash=%s firewall_rules=%d",
            specification.session_id,
            specification.policy_hash,
            len(desired_rules),
        )
        self._seen_processes.clear()
        self._process_outcomes.clear()
        previous_usb_deny = bool(
            current and current.get("mode") == "enforce" and current.get("usb_deny")
        )
        usb_before = None
        if previous_usb_deny != specification.usb_deny:
            usb_before = self._read_usb_start()
        if specification.usb_deny and previous_usb_deny:
            state["usb_previous"] = current.get("usb_previous")
        elif specification.usb_deny:
            state["usb_previous"] = usb_before
        else:
            state["usb_previous"] = None
        previous_hosts = self._read_hosts()
        previous_rules = self._rules_from_state(current)
        current_names = self._managed_rule_names(current)
        browser_attempted = False
        try:
            # Block packets before modifying name resolution. Inbound + outbound
            # rules cover existing responses as well as subsequent requests.
            self._firewall.reconcile(desired_rules, current_names)
            self._write_blocked_domains(state["blocked_domains"])
            browser_attempted = True
            if state["blocked_domains"]:
                self._enforce_browser_policies()
            else:
                self._restore_browser_policies()
            if specification.usb_deny and not previous_usb_deny:
                self._set_usb_start(4)
            elif previous_usb_deny and not specification.usb_deny:
                previous = current.get("usb_previous") if current else None
                self._set_usb_start(previous if isinstance(previous, int) else 3)
            self._terminate_denied(
                list(specification.denied_applications),
                session_id=specification.session_id,
            )
            self._store_process_observations(state)
            if not state["blocked_domains"]:
                self._browser_baseline_path.unlink(missing_ok=True)
            _write_state(self._state_path, state)
            self._next_domain_refresh = self._clock() + self._domain_refresh_seconds
            LOGGER.info(
                "policy operation=apply session_id=%s policy_hash=%s result=succeeded",
                specification.session_id,
                specification.policy_hash,
            )
        except (OSError, ValueError) as exc:
            with suppress(OSError, ValueError):
                self._write_hosts(previous_hosts)
            browser_error = None
            if browser_attempted:
                try:
                    if (
                        current
                        and current.get("mode") == "enforce"
                        and current.get("blocked_domains")
                    ):
                        self._enforce_browser_policies()
                    else:
                        self._restore_browser_policies()
                        self._browser_baseline_path.unlink(missing_ok=True)
                except (OSError, ValueError) as rollback_error:
                    browser_error = f"cannot roll back Windows browser policies: {rollback_error}"
                    self._degraded_error = browser_error
            with suppress(OSError, ValueError):
                self._firewall.reconcile(
                    previous_rules,
                    tuple(rule.name for rule in desired_rules),
                )
            if usb_before is not None:
                with suppress(OSError):
                    self._set_usb_start(usb_before)
            LOGGER.error(
                "policy operation=apply session_id=%s policy_hash=%s result=failed",
                specification.session_id,
                specification.policy_hash,
            )
            if browser_error:
                raise OSError(f"{exc}; {browser_error}") from exc
            raise exc
        return specification.policy_hash

    def restore(self) -> None:
        with self._operation_lock:
            self._restore_locked()

    def _restore_locked(self) -> None:
        self._degraded_error = None
        state = self._load_state()
        if state and state.get("mode") == "audit":
            self._restore_browser_policies()
            self._browser_baseline_path.unlink(missing_ok=True)
            self._state_path.unlink(missing_ok=True)
            return
        rule_names = set(self._managed_rule_names(state))
        inventory = getattr(self._firewall, "owned_rule_names", None)
        if inventory is not None:
            rule_names.update(inventory())
        self._write_blocked_domains([])
        self._restore_browser_policies()
        if state and state.get("usb_deny"):
            previous = state.get("usb_previous")
            self._set_usb_start(previous if isinstance(previous, int) else 3)
        self._firewall.remove_rules(sorted(rule_names))
        self._browser_baseline_path.unlink(missing_ok=True)
        self._state_path.unlink(missing_ok=True)
        self._seen_processes.clear()
        self._process_outcomes.clear()
        self._next_domain_refresh = 0.0

    def maintain(self) -> None:
        with self._operation_lock:
            try:
                self._maintain_locked()
            except (OSError, ValueError) as exc:
                self._degraded_error = str(exc)
                raise

    def _maintain_locked(self) -> None:
        self._degraded_error = None
        # The real Service observes even before a policy exists, so expired DNS
        # entries used by an open tab can still be attributed when Apply arrives.
        observation_error = None
        observer = getattr(self._domain_resolver, "observe", None)
        if observer is not None:
            try:
                observer()
            except (OSError, ValueError) as exc:
                observation_error = f"DNS cache observation failed: {exc}"
                LOGGER.warning("domain_observation result=failed error=%s", str(exc)[:500])
        state = self._load_state()
        if not state or state.get("mode") != "enforce" or not state.get("blocked_domains"):
            self._restore_browser_policies()
            self._browser_baseline_path.unlink(missing_ok=True)
        if state:
            if state.get("mode") != "enforce":
                return
            session_id = str(state.get("session_id", ""))
            self._load_process_observations(state)
            rules = self._rules_from_state(state)
            if not self._firewall.verify_rules(rules):
                self._record(
                    session_id,
                    "ENFORCEMENT_TAMPER",
                    "FIREWALL_INTEGRITY",
                    "CONFIG_CHANGED",
                    "WARNING",
                    target="windows-firewall",
                )
                try:
                    self._firewall.reconcile(rules, self._managed_rule_names(state))
                    recovered = self._firewall.verify_rules(rules)
                except (OSError, ValueError) as exc:
                    recovered = False
                    error = str(exc)[:500]
                else:
                    error = None
                self._record(
                    session_id,
                    "ENFORCEMENT_TAMPER",
                    "FIREWALL_INTEGRITY",
                    "RECOVERED" if recovered else "RECOVERY_FAILED",
                    "WARNING" if recovered else "CRITICAL",
                    target="windows-firewall",
                    recovery_status="RECOVERY_SUCCEEDED" if recovered else "RECOVERY_FAILED",
                    error=error,
                )
                if not recovered:
                    self._degraded_error = error or "Firewall recovery verification failed"
            expected_domains = _state_string_list(state, "blocked_domains")
            if not self._hosts_match(expected_domains):
                self._recover_hosts(session_id, expected_domains)
            if expected_domains:
                self._enforce_browser_policies()
            if bool(state.get("usb_deny")) and self._read_usb_start() != 4:
                self._recover_usb(session_id)
            denied = state.get("denied_applications", [])
            if isinstance(denied, list):
                self._terminate_denied(denied, session_id=session_id)
                self._store_process_observations(state)
                _write_state(self._state_path, state)
            domains = _state_string_list(state, "blocked_domains")
            full_refresh = bool(domains) and self._clock() >= self._next_domain_refresh
            cached = None
            cache_reader = getattr(self._domain_resolver, "cached_addresses", None)
            if domains and not full_refresh and cache_reader is not None:
                cached = cache_reader(domains)
            known = _domain_addresses(state)
            newly_observed = cached is not None and any(
                set(values) - set(known.get(domain, ())) for domain, values in cached.items()
            )
            if full_refresh or newly_observed:
                # Rate-limit retries too. Existing rules remain installed on DNS
                # failure; the Service reports maintenance_error instead of
                # silently declaring full coverage.
                if full_refresh:
                    self._next_domain_refresh = self._clock() + self._domain_refresh_seconds
                refreshed = dict(state)
                refreshed["domain_addresses"] = self._discover_domain_addresses(
                    refreshed, state, resolved=None if full_refresh else cached,
                )
                desired = self._rules_from_state(refreshed)
                refreshed["managed_firewall_rules"] = [rule.name for rule in desired]
                try:
                    self._firewall.reconcile(desired, self._managed_rule_names(state))
                    _write_state(self._state_path, refreshed)
                except (OSError, ValueError):
                    with suppress(OSError, ValueError):
                        self._firewall.reconcile(rules, tuple(rule.name for rule in desired))
                    raise
        if observation_error:
            self._degraded_error = self._degraded_error or observation_error

    def _load_state(self) -> dict[str, Any] | None:
        try:
            value = json.loads(self._state_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None
        except (OSError, json.JSONDecodeError) as exc:
            raise OSError(f"cannot read EECP policy state: {exc}") from exc
        if not isinstance(value, dict):
            raise OSError("EECP policy state is invalid")
        return value

    def _read_hosts(self) -> str:
        try:
            return self._hosts_path.read_text(encoding="utf-8")
        except OSError as exc:
            raise OSError("cannot read Windows hosts policy") from exc

    def _write_hosts(self, content: str) -> None:
        try:
            self._hosts_path.write_text(content, encoding="utf-8")
        except OSError as exc:
            raise OSError("cannot restore Windows hosts policy") from exc
        self._runner(["ipconfig", "/flushdns"], capture_output=True, text=True, check=False)

    @staticmethod
    def _managed_rule_names(state: dict[str, Any] | None) -> tuple[str, ...]:
        values = state.get("managed_firewall_rules", []) if state else []
        if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
            raise OSError("EECP managed Firewall state is invalid")
        return tuple(values)

    def _rules_from_state(self, state: dict[str, Any] | None) -> tuple[FirewallRule, ...]:
        if not state or state.get("mode") != "enforce":
            return ()
        explicit = self._firewall.plan(
            str(state.get("session_id", "")),
            _state_string_list(state, "blocked_ips"),
            _state_string_list(state, "blocked_cidrs"),
        )
        discovered = _domain_addresses(state)
        domain_rules = self._firewall.plan(
            str(state.get("session_id", "")),
            sorted({address for values in discovered.values() for address in values}),
            (),
        )
        return (*explicit, *domain_traffic_rules(domain_rules))

    def _discover_domain_addresses(
        self, state: dict[str, Any], previous: dict[str, Any] | None,
        *, resolved: Mapping[str, Iterable[str]] | None = None,
    ) -> dict[str, list[str]]:
        domains = _state_string_list(state, "blocked_domains")
        if not domains:
            return {}
        retained = _domain_addresses(previous) if previous else {}
        # Keep addresses until this policy is removed, including DNS answers no
        # longer advertised but still used by persistent browser connections.
        previous_is_enforced = previous and previous.get("mode") == "enforce"
        if resolved is None:
            resolved = self._domain_resolver.resolve(domains)
        resolved = {domain: tuple(values) for domain, values in resolved.items()}
        discovered: dict[str, list[str]] = {}
        diagnostics = {}
        evidence = getattr(self._domain_resolver, "last_evidence", {})
        for domain in domains:
            known = {
                address
                for old_domain, values in retained.items()
                if previous_is_enforced
                and (old_domain == domain or old_domain.endswith(f".{domain}"))
                for address in values
            }
            for value in resolved.get(domain, ()):
                address = traffic_address(value)
                if address is not None:
                    known.add(address)
            if not known:
                raise OSError(f"cannot enforce domain traffic policy: no real IP for {domain}")
            discovered[domain] = sorted(known)
            retained_addresses = sorted(known - set(resolved.get(domain, ())))
            diagnostics[domain] = {
                "observations": evidence.get(domain, []),
                "retained_addresses": retained_addresses,
            }
            LOGGER.info(
                "domain_discovery domain=%s addresses=%s retained=%s coverage=best-effort",
                domain, ",".join(discovered[domain]), ",".join(retained_addresses),
            )
        state["domain_resolution"] = diagnostics
        state["network_enforcement"] = {
            "method": "destination-ip", "coverage": "best-effort",
            "packet_enforcement": "not-verified",
        }
        return discovered

    def _write_blocked_domains(self, domains: list[str]) -> None:
        for domain in domains:
            validate_hostname(domain, field="hosts domain")
        try:
            content = self._read_hosts()
            cleaned = _remove_managed_hosts_block(content).rstrip()
            if domains:
                entries = []
                for domain in sorted(domains):
                    entries.extend((f"127.0.0.1 {domain}", f"127.0.0.1 www.{domain}"))
                block = "\n".join((POLICY_MARKER_START, *entries, POLICY_MARKER_END))
                cleaned = f"{cleaned}\n\n{block}"
            self._hosts_path.write_text(f"{cleaned}\n", encoding="utf-8")
        except OSError as exc:
            raise OSError(
                "cannot update Windows hosts policy; run the Agent as Administrator"
            ) from exc
        self._runner(["ipconfig", "/flushdns"], capture_output=True, text=True, check=False)

    def _read_usb_start(self) -> int:
        result = self._runner(
            ["reg", "query", USBSTOR_KEY, "/v", "Start"],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise OSError("cannot read USB storage baseline; run the Agent as Administrator")
        match = re.search(r"REG_DWORD\s+0x([0-9a-f]+)", result.stdout, re.IGNORECASE)
        if match is None:
            raise OSError("cannot parse the current USB storage baseline")
        return int(match.group(1), 16)

    def _set_usb_start(self, value: int) -> None:
        result = self._runner(
            [
                "reg",
                "add",
                USBSTOR_KEY,
                "/v",
                "Start",
                "/t",
                "REG_DWORD",
                "/d",
                str(value),
                "/f",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise OSError("cannot update USB storage policy; run the Agent as Administrator")

    def _enforce_browser_policies(self) -> None:
        try:
            baseline = self._load_browser_baseline()
            current = {
                key: {
                    name: self._browser_registry.read(key, name) for name in BROWSER_POLICY_VALUES
                }
                for key in BROWSER_POLICY_KEYS
            }
            if baseline is None:
                _write_state(self._browser_baseline_path, current, durable=True)
            for key in BROWSER_POLICY_KEYS:
                for name, value in BROWSER_POLICY_VALUES.items():
                    desired = {"type": REG_SZ, "value": value}
                    if current[key][name] != desired:
                        self._browser_registry.write(key, name, desired)
        except (OSError, ValueError) as exc:
            raise OSError(f"cannot apply Windows browser policies: {exc}") from exc

    def _restore_browser_policies(self) -> None:
        try:
            baseline = self._load_browser_baseline()
            if baseline is None:
                return
            for key in BROWSER_POLICY_KEYS:
                for name, original in baseline[key].items():
                    if self._browser_registry.read(key, name) != original:
                        self._browser_registry.write(key, name, original)
        except (OSError, ValueError, TypeError, OverflowError) as exc:
            raise OSError(f"cannot restore Windows browser policies: {exc}") from exc

    def _load_browser_baseline(self) -> dict[str, dict[str, Any]] | None:
        try:
            baseline = json.loads(self._browser_baseline_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            # An older Agent cannot tell us which values it changed.
            return None
        if not isinstance(baseline, dict) or baseline.keys() != set(BROWSER_POLICY_KEYS):
            raise ValueError("invalid saved browser policy keys")
        for values in baseline.values():
            if not isinstance(values, dict) or values.keys() != BROWSER_POLICY_VALUES.keys():
                raise ValueError("invalid saved browser policy names")
            for entry in values.values():
                if entry is not None:
                    _validate_browser_registry_entry(entry)
        return baseline

    def _terminate_denied(
        self, applications: list[str], *, session_id: str | None = None
    ) -> tuple[ProcessEnforcementResult, ...]:
        denied = {application.casefold() for application in applications}
        running = self._process_provider()
        active_identities = {(item.pid, item.creation_time) for item in running}
        self._seen_processes.intersection_update(active_identities)
        self._process_outcomes = {
            identity: outcome
            for identity, outcome in self._process_outcomes.items()
            if identity in active_identities
        }
        results: list[ProcessEnforcementResult] = []
        if session_id is None:
            state = self._load_state()
            session_id = str(state.get("session_id", "")) if state else ""
        for process in running:
            identity = (process.pid, process.creation_time)
            orig = process.original_filename.casefold() if process.original_filename else None
            is_denied = (process.name.casefold() in denied) or (orig is not None and orig in denied)
            if not is_denied:
                continue
            if process.username is None:
                process = ProcessIdentity(
                    name=process.name,
                    pid=process.pid,
                    creation_time=process.creation_time,
                    username=self._process_owner_provider(process.pid),
                    original_filename=process.original_filename,
                )
            orig_renamed = (
                process.original_filename
                and process.original_filename.casefold() != process.name.casefold()
            )
            reported_name = (
                f"{process.name} (orig: {process.original_filename})"
                if orig_renamed
                else process.name
            )
            is_new = identity not in self._seen_processes
            if is_new:
                self._seen_processes.add(identity)
                self._record(
                    session_id,
                    "FORBIDDEN_PROCESS_DETECTED",
                    "FORBIDDEN_PROCESS",
                    "DETECTED",
                    "WARNING",
                    process_name=reported_name,
                    pid=process.pid,
                    username=process.username,
                    process_creation_time=process.creation_time,
                    original_filename=process.original_filename,
                )
            before = self._identity_status(process)
            if before == ProcessIdentityStatus.QUERY_FAILED:
                enforcement = ProcessEnforcementResult(
                    process=process,
                    detected=True,
                    termination_attempted=False,
                    outcome="QUERY_FAILED",
                    error="process identity query failed before termination",
                )
                results.append(enforcement)
                if self._process_outcomes.get(identity) != "QUERY_FAILED":
                    self._record(
                        session_id,
                        "ENFORCEMENT_ACTION",
                        "FORBIDDEN_PROCESS",
                        "QUERY_FAILED",
                        "CRITICAL",
                        process_name=reported_name,
                        pid=process.pid,
                        username=process.username,
                        process_creation_time=process.creation_time,
                        enforcement_result="QUERY_FAILED",
                        original_filename=process.original_filename,
                        error=enforcement.error,
                    )
                self._process_outcomes[identity] = "QUERY_FAILED"
                self._degraded_error = enforcement.error
                continue
            if before == ProcessIdentityStatus.NOT_FOUND:
                enforcement = ProcessEnforcementResult(
                    process=process,
                    detected=True,
                    termination_attempted=False,
                    outcome="ALREADY_EXITED",
                )
                results.append(enforcement)
                if self._process_outcomes.get(identity) != "ALREADY_EXITED":
                    self._record(
                        session_id,
                        "ENFORCEMENT_ACTION",
                        "FORBIDDEN_PROCESS",
                        "ALREADY_EXITED",
                        "WARNING",
                        process_name=reported_name,
                        pid=process.pid,
                        username=process.username,
                        process_creation_time=process.creation_time,
                        original_filename=process.original_filename,
                        enforcement_result="ALREADY_EXITED",
                    )
                self._process_outcomes[identity] = "ALREADY_EXITED"
                continue
            result = self._runner(
                ["taskkill", "/F", "/PID", str(process.pid)],
                capture_output=True,
                text=True,
                check=False,
            )
            after = self._identity_status(process)
            if after == ProcessIdentityStatus.NOT_FOUND:
                outcome = "TERMINATED" if result.returncode == 0 else "ALREADY_EXITED"
                error = None
            elif after == ProcessIdentityStatus.QUERY_FAILED:
                outcome = "QUERY_FAILED"
                error = "process identity query failed after termination"
            else:
                outcome = "FAILED"
                error = "process remained active"
            enforcement = ProcessEnforcementResult(
                process=process,
                detected=True,
                termination_attempted=True,
                outcome=outcome,
                error=error,
            )
            results.append(enforcement)
            if self._process_outcomes.get(identity) != outcome:
                self._record(
                    session_id,
                    "ENFORCEMENT_ACTION",
                    "FORBIDDEN_PROCESS",
                    "BLOCKED" if outcome == "TERMINATED" else outcome,
                    "CRITICAL" if outcome in {"FAILED", "QUERY_FAILED"} else "WARNING",
                    process_name=reported_name,
                    pid=process.pid,
                    username=process.username,
                    process_creation_time=process.creation_time,
                    original_filename=process.original_filename,
                    enforcement_result=outcome,
                )
            self._process_outcomes[identity] = outcome
            if outcome in {"FAILED", "QUERY_FAILED"}:
                self._degraded_error = error or (
                    f"denied process remained active: {process.name} pid={process.pid}"
                )
        return tuple(results)

    def _identity_status(self, process: ProcessIdentity) -> ProcessIdentityStatus:
        """Normalize legacy injected boolean checkers while production uses tri-state."""
        result = self._process_identity_checker(process)
        if isinstance(result, ProcessIdentityStatus):
            return result
        return ProcessIdentityStatus.EXISTS if result else ProcessIdentityStatus.NOT_FOUND

    def _load_process_observations(self, state: dict[str, Any]) -> None:
        values = state.get("observed_processes", [])
        if not isinstance(values, list):
            return
        for value in values:
            if not isinstance(value, dict):
                continue
            pid = value.get("pid")
            creation_time = value.get("creation_time")
            outcome = value.get("outcome")
            if isinstance(pid, int) and isinstance(creation_time, str):
                identity = (pid, creation_time)
                self._seen_processes.add(identity)
                if isinstance(outcome, str):
                    self._process_outcomes[identity] = outcome

    def _store_process_observations(self, state: dict[str, Any]) -> None:
        state["observed_processes"] = [
            {
                "pid": pid,
                "creation_time": creation_time,
                "outcome": self._process_outcomes.get((pid, creation_time)),
            }
            for pid, creation_time in sorted(self._seen_processes)
        ]

    def _windows_processes(self) -> tuple[ProcessIdentity, ...]:
        script = (
            "$procs = try { Get-CimInstance Win32_Process -ErrorAction Stop } catch { $null }; "
            "if ($procs) { "
            "  @($procs | ForEach-Object { "
            "    $orig = $null; "
            "    if ($_.ExecutablePath) { "
            "      try { "
            "        $orig = [System.Diagnostics.FileVersionInfo]::"
            "GetVersionInfo($_.ExecutablePath).OriginalFilename "
            "      } catch {} "
            "    }; "
            "    [PSCustomObject]@{Name=$_.Name;Pid=$_.ProcessId;"
            "CreationTime=$_.CreationDate;OriginalFilename=$orig} "
            "  }) | ConvertTo-Json -Compress "
            "} else { "
            "  @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object { "
            "    $orig = $null; "
            "    try { $orig = $_.MainModule.FileVersionInfo.OriginalFilename } catch {}; "
            "    [PSCustomObject]@{Name=($_.ProcessName + '.exe');Pid=$_.Id;"
            "CreationTime=([string]$_.StartTime);OriginalFilename=$orig} "
            "  }) | ConvertTo-Json -Compress "
            "}"
        )
        result = self._runner(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            raise OSError("cannot enumerate Windows processes")
        try:
            raw = json.loads(result.stdout or "[]")
        except json.JSONDecodeError as exc:
            raise OSError("Windows process inventory returned invalid data") from exc
        values = raw if isinstance(raw, list) else [raw]
        return tuple(
            ProcessIdentity(
                name=str(item["Name"]).lower(),
                pid=int(item["Pid"]),
                creation_time=str(item["CreationTime"]),
                username=None,
                original_filename=(
                    str(item["OriginalFilename"]).lower()
                    if item.get("OriginalFilename")
                    else None
                ),
            )
            for item in values
            if isinstance(item, dict)
            and item.get("Name")
            and item.get("Pid") is not None
            and item.get("CreationTime") is not None
        )

    def _windows_process_identity_exists(
        self, process: ProcessIdentity
    ) -> ProcessIdentityStatus:
        script = (
            "& { param([int]$ProcessId) "
            "$process=Get-CimInstance Win32_Process -Filter "
            "(\"ProcessId = $ProcessId\") -ErrorAction SilentlyContinue;"
            "if($null -eq $process){exit 3};"
            "[PSCustomObject]@{Pid=$process.ProcessId;CreationTime=$process.CreationDate}|"
            "ConvertTo-Json -Compress }"
        )
        result = self._runner(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                script,
                str(process.pid),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode == 3:
            return ProcessIdentityStatus.NOT_FOUND
        if result.returncode != 0:
            return ProcessIdentityStatus.QUERY_FAILED
        try:
            value = json.loads(result.stdout)
        except (json.JSONDecodeError, TypeError):
            return ProcessIdentityStatus.QUERY_FAILED
        matches = bool(
            isinstance(value, dict)
            and value.get("Pid") == process.pid
            and str(value.get("CreationTime")) == process.creation_time
        )
        return ProcessIdentityStatus.EXISTS if matches else ProcessIdentityStatus.NOT_FOUND

    def _windows_process_owner(self, process_id: int) -> str | None:
        script = (
            "& { param([int]$ProcessId) "
            "$process=Get-CimInstance Win32_Process -Filter "
            "(\"ProcessId = $ProcessId\") -ErrorAction SilentlyContinue;"
            "if($null -eq $process){exit 3};"
            "$owner=Invoke-CimMethod -InputObject $process -MethodName GetOwner;"
            "if($owner.ReturnValue -eq 0){$owner.Domain+'\\'+$owner.User} }"
        )
        result = self._runner(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                script,
                str(process_id),
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        owner = result.stdout.strip() if result.returncode == 0 else ""
        return owner or None

    def _hosts_match(self, expected_domains: tuple[str, ...]) -> bool:
        content = self._read_hosts()
        expected = {
            line
            for domain in expected_domains
            for line in (f"127.0.0.1 {domain}", f"127.0.0.1 www.{domain}")
        }
        match = re.search(
            rf"{re.escape(POLICY_MARKER_START)}\s*(.*?)\s*{re.escape(POLICY_MARKER_END)}",
            content,
            re.DOTALL,
        )
        if match is None:
            return not expected
        actual = {line.strip() for line in match.group(1).splitlines() if line.strip()}
        return actual == expected

    def _recover_hosts(self, session_id: str, domains: tuple[str, ...]) -> None:
        self._record(
            session_id, "ENFORCEMENT_TAMPER", "HOSTS_INTEGRITY", "CONFIG_CHANGED",
            "WARNING", target=str(self._hosts_path)
        )
        try:
            self._write_blocked_domains(list(domains))
            recovered = self._hosts_match(domains)
        except OSError as exc:
            recovered, error = False, str(exc)[:500]
        else:
            error = None
        self._record(
            session_id, "ENFORCEMENT_TAMPER", "HOSTS_INTEGRITY",
            "RECOVERED" if recovered else "RECOVERY_FAILED",
            "WARNING" if recovered else "CRITICAL", target=str(self._hosts_path),
            recovery_status="RECOVERY_SUCCEEDED" if recovered else "RECOVERY_FAILED",
            error=error,
        )
        if not recovered:
            self._degraded_error = error or "hosts recovery verification failed"

    def _recover_usb(self, session_id: str) -> None:
        self._record(
            session_id, "ENFORCEMENT_TAMPER", "USB_INTEGRITY", "CONFIG_CHANGED",
            "WARNING", target=USBSTOR_KEY
        )
        try:
            self._set_usb_start(4)
            recovered = self._read_usb_start() == 4
        except OSError as exc:
            recovered, error = False, str(exc)[:500]
        else:
            error = None
        self._record(
            session_id, "ENFORCEMENT_TAMPER", "USB_INTEGRITY",
            "RECOVERED" if recovered else "RECOVERY_FAILED",
            "WARNING" if recovered else "CRITICAL", target=USBSTOR_KEY,
            recovery_status="RECOVERY_SUCCEEDED" if recovered else "RECOVERY_FAILED",
            error=error,
        )
        if not recovered:
            self._degraded_error = error or "USB recovery verification failed"

    def _record(
        self,
        session_id: str,
        event_type: str,
        category: str,
        action: str,
        severity: str,
        **details: Any,
    ) -> None:
        if self._event_sink is None or not session_id:
            return
        try:
            self._event_sink(
                session_id=session_id,
                event_type=event_type,
                category=category,
                action=action,
                severity=severity,
                source="privileged-service",
                details={key: value for key, value in details.items() if value is not None},
            )
        except Exception as exc:
            self._degraded_error = "security event journal unavailable"
            LOGGER.error("security event journal write failed: %s", str(exc)[:500])


def _state_from_specification(specification: PolicySpecification, mode: str) -> dict[str, Any]:
    domains = sorted(
        {
            domain
            for category in specification.blocked_categories
            for domain in CATEGORY_DOMAINS[category]
        }
        | set(specification.blocked_domains)
    )
    return {
        "mode": mode,
        "policy_hash": specification.policy_hash,
        "profile": specification.profile,
        "version": specification.version,
        "session_id": specification.session_id,
        "denied_applications": list(specification.denied_applications),
        "blocked_domains": domains,
        "blocked_ips": list(specification.blocked_ips),
        "blocked_cidrs": list(specification.blocked_cidrs),
        "usb_deny": specification.usb_deny,
    }


def _remove_managed_hosts_block(content: str) -> str:
    pattern = re.compile(
        rf"\n?{re.escape(POLICY_MARKER_START)}.*?{re.escape(POLICY_MARKER_END)}\n?",
        re.DOTALL,
    )
    return pattern.sub("\n", content)


def _write_state(path: Path, state: dict[str, Any], *, durable: bool = False) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(f"{path.suffix}.tmp")
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(state, stream, indent=2, sort_keys=True)
            if durable:
                stream.flush()
                os.fsync(stream.fileno())
        temporary.replace(path)
    except OSError as exc:
        raise OSError(f"cannot persist EECP policy state: {exc}") from exc


def _validate_browser_registry_entry(entry: Any) -> None:
    if not isinstance(entry, dict) or type(entry.get("type")) is not int or "value" not in entry:
        raise ValueError("invalid saved browser registry value")
    value = entry["value"]
    if entry.get("binary") is True and isinstance(value, str):
        bytes.fromhex(value)
    elif entry.get("binary") or not (
        value is None
        or type(value) in {str, int}
        or (isinstance(value, list) and all(isinstance(part, str) for part in value))
    ):
        raise ValueError("invalid saved browser registry data")


def _state_string_list(state: dict[str, Any], key: str) -> tuple[str, ...]:
    values = state.get(key, [])
    if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
        raise OSError(f"EECP policy state field {key} is invalid")
    return tuple(values)


def _domain_addresses(state: dict[str, Any]) -> dict[str, list[str]]:
    values = state.get("domain_addresses", {})
    if not isinstance(values, dict):
        raise OSError("EECP domain address state is invalid")
    result: dict[str, list[str]] = {}
    for domain, addresses in values.items():
        validate_hostname(domain, field="persisted traffic domain")
        if not isinstance(addresses, list) or not all(
            isinstance(value, str) for value in addresses
        ):
            raise OSError("EECP domain address state is invalid")
        result[domain] = []
        for value in addresses:
            address = traffic_address(value)
            if address is None:
                raise OSError("EECP domain address state contains a sinkhole address")
            result[domain].append(address)
    return result
