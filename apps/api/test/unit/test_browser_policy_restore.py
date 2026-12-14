import json
import subprocess
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agent.infrastructure.policy_enforcement import (
    CHROME_POLICY_KEY,
    EDGE_POLICY_KEY,
    WindowsPolicyEnforcer,
)
from contracts.v2 import PolicyRules, compute_policy_hash


def _policy(*, domains=(), version=1):
    rules = PolicyRules.model_validate({"network": {"blocked_domains": list(domains)}})
    return {
        "format": "eecp-policy/v1",
        "profile": "BROWSER",
        "session_id": "SES-BROWSER",
        "version": version,
        "policy_hash": compute_policy_hash("BROWSER", version, rules),
        "rules": rules.model_dump(mode="json", exclude_none=True),
    }


def _enforcer(tmp_path, *, process_provider=tuple):
    hosts = tmp_path / "hosts"
    if not hosts.exists():
        hosts.write_text("127.0.0.1 localhost\n", encoding="utf-8")
    firewall = Mock()
    firewall.plan.return_value = ()
    firewall.verify_rules.return_value = True
    firewall.owned_rule_names.return_value = ()
    return WindowsPolicyEnforcer(
        tmp_path / "policy.json",
        hosts_path=hosts,
        runner=lambda args, **kwargs: subprocess.CompletedProcess(args, 0, "", ""),
        firewall=firewall,
        process_provider=process_provider,
        domain_resolver=SimpleNamespace(
            resolve=lambda domains: {domain: ("203.0.113.20",) for domain in domains}
        ),
        clock=lambda: 0.0,
    )


def test_browser_baseline_survives_reapply_maintenance_and_restart(tmp_path, browser_registry):
    original = {
        (CHROME_POLICY_KEY, "DnsOverHttpsMode"): ("secure", 1),
        (CHROME_POLICY_KEY, "ProxyMode"): (bytes.fromhex("0011ff"), 3),
        (EDGE_POLICY_KEY, "ProxyMode"): ("%EXAMPLE%", 2),
        (EDGE_POLICY_KEY, "ProxyServer"): ("proxy.example:8080", 1),
    }
    browser_registry.values.update(original)
    first = _enforcer(tmp_path)
    first.apply(_policy(domains=("first.example",)))
    assert browser_registry.values[EDGE_POLICY_KEY, "DnsOverHttpsMode"] == ("off", 1)

    browser_registry.values[CHROME_POLICY_KEY, "ProxyMode"] = ("system", 1)
    first.maintain()
    assert browser_registry.values[CHROME_POLICY_KEY, "ProxyMode"] == ("direct", 1)
    first.apply(_policy(domains=("second.example",), version=2))
    _enforcer(tmp_path).restore()

    assert browser_registry.values == original
    assert not (tmp_path / "policy.json.browser-baseline").exists()


def test_removing_browser_controls_restores_the_previous_values(tmp_path, browser_registry):
    original = {(CHROME_POLICY_KEY, "ProxyMode"): ("fixed_servers", 1)}
    browser_registry.values.update(original)
    enforcer = _enforcer(tmp_path)
    enforcer.apply(_policy(domains=("blocked.example",)))
    enforcer.apply(_policy(version=2))
    assert browser_registry.values == original

    browser_registry.values[EDGE_POLICY_KEY, "ProxyMode"] = ("system", 1)
    enforcer.restore()
    assert browser_registry.values[EDGE_POLICY_KEY, "ProxyMode"] == ("system", 1)


def test_legacy_state_does_not_delete_registry_values_on_restore(tmp_path, browser_registry):
    enforcer = _enforcer(tmp_path)
    (tmp_path / "policy.json").write_text(
        json.dumps({"mode": "enforce", "blocked_domains": ["blocked.example"]}),
        encoding="utf-8",
    )
    original = {(EDGE_POLICY_KEY, "DnsOverHttpsMode"): ("secure", 1)}
    browser_registry.values.update(original)

    enforcer.restore()

    assert browser_registry.values == original


def test_failed_registry_write_rolls_back_partial_browser_changes(tmp_path, browser_registry):
    original = {(CHROME_POLICY_KEY, "DnsOverHttpsMode"): ("secure", 1)}
    browser_registry.values.update(original)

    def fail_for_proxy(key, name, value):
        if key == CHROME_POLICY_KEY and name == "ProxyMode" and value == "direct":
            raise PermissionError("test registry write denied")

    browser_registry.before_write = fail_for_proxy
    with pytest.raises(OSError, match="cannot apply Windows browser policies"):
        _enforcer(tmp_path).apply(_policy(domains=("blocked.example",)))

    assert browser_registry.values == original
    assert not (tmp_path / "policy.json").exists()
    assert not (tmp_path / "policy.json.browser-baseline").exists()


def test_failed_browser_restore_keeps_baseline_for_retry(tmp_path, browser_registry):
    original = {(CHROME_POLICY_KEY, "ProxyMode"): ("fixed_servers", 1)}
    browser_registry.values.update(original)
    enforcer = _enforcer(tmp_path)
    enforcer.apply(_policy(domains=("blocked.example",)))

    def fail_for_original(key, name, value):
        if value == "fixed_servers":
            raise PermissionError("test registry write denied")

    browser_registry.before_write = fail_for_original
    with pytest.raises(OSError, match="cannot restore Windows browser policies"):
        enforcer.restore()
    assert (tmp_path / "policy.json.browser-baseline").exists()

    browser_registry.before_write = lambda key, name, value: None
    _enforcer(tmp_path).restore()
    assert browser_registry.values == original
    assert not (tmp_path / "policy.json.browser-baseline").exists()


def test_failed_policy_update_keeps_previously_enforced_browser_state(tmp_path, browser_registry):
    original = {(CHROME_POLICY_KEY, "ProxyMode"): ("fixed_servers", 1)}
    browser_registry.values.update(original)
    _enforcer(tmp_path).apply(_policy(domains=("blocked.example",)))

    def fail_process_inventory():
        raise OSError("test process inventory failure")

    with pytest.raises(OSError, match="test process inventory failure"):
        _enforcer(tmp_path, process_provider=fail_process_inventory).apply(_policy(version=2))

    assert browser_registry.values[CHROME_POLICY_KEY, "ProxyMode"] == ("direct", 1)
    _enforcer(tmp_path).restore()
    assert browser_registry.values == original


def test_interrupted_first_apply_recovers_saved_registry_baseline(tmp_path, browser_registry):
    original = {(EDGE_POLICY_KEY, "ProxyMode"): ("system", 1)}
    browser_registry.values.update(original)

    def interrupt():
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        _enforcer(tmp_path, process_provider=interrupt).apply(_policy(domains=("blocked.example",)))
    assert browser_registry.values[EDGE_POLICY_KEY, "ProxyMode"] == ("direct", 1)
    assert not (tmp_path / "policy.json").exists()

    _enforcer(tmp_path).maintain()
    assert browser_registry.values == original


def test_browser_maintenance_failure_sets_health_error(tmp_path, browser_registry):
    enforcer = _enforcer(tmp_path)
    enforcer.apply(_policy(domains=("blocked.example",)))
    browser_registry.values[EDGE_POLICY_KEY, "ProxyMode"] = ("system", 1)

    def fail_write(key, name, value):
        raise PermissionError("test registry write denied")

    browser_registry.before_write = fail_write
    with pytest.raises(OSError, match="cannot apply Windows browser policies"):
        enforcer.maintain()
    assert "test registry write denied" in enforcer.health_error

    browser_registry.before_write = lambda key, name, value: None
    enforcer.maintain()
    assert enforcer.health_error is None
