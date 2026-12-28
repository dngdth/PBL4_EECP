import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeSession } from './sessionMapper';

test('maps security events to INFO, WARNING and ERROR timeline entries', () => {
  const session = normalizeSession({
    id: 'SES-1',
    name: 'Exam',
    room: 'LAB',
    status: 'RUNNING',
    security_events: [
      {
        event_id: 'evt-login',
        session_id: 'SES-1',
        agent_id: 'PC01',
        event_type: 'USER_SESSION_CHANGED',
        severity: 'INFO',
        category: 'WINDOWS_SESSION',
        action: 'LOGON',
        occurred_at: '2026-10-27T03:00:00Z',
        username: 'STUDENT01',
        payload: {},
      },
      {
        event_id: 'evt-process',
        session_id: 'SES-1',
        agent_id: 'PC02',
        event_type: 'ENFORCEMENT_ACTION',
        severity: 'WARNING',
        category: 'FORBIDDEN_PROCESS',
        action: 'BLOCKED',
        occurred_at: '2026-10-27T03:00:01Z',
        process_name: 'zalo.exe',
        pid: 42,
        enforcement_result: 'TERMINATED',
        payload: {},
      },
      {
        event_id: 'evt-recovery',
        session_id: 'SES-1',
        agent_id: 'PC03',
        event_type: 'ENFORCEMENT_TAMPER',
        severity: 'CRITICAL',
        category: 'FIREWALL_INTEGRITY',
        action: 'RECOVERY_FAILED',
        occurred_at: '2026-10-27T03:00:02Z',
        recovery_status: 'RECOVERY_FAILED',
        payload: {},
      },
    ],
  });

  assert.deepEqual(
    session.activity_log.map((item) => [item.id, item.level]),
    [
      ['evt-recovery', 'ERROR'],
      ['evt-process', 'WARNING'],
      ['evt-login', 'INFO'],
    ],
  );
  assert.match(session.activity_log[1].message, /zalo\.exe.*PID 42.*TERMINATED/);
  assert.match(session.activity_log[2].message, /STUDENT01.*LOGON/);
});

test('accepts missing optional security event fields without inventing BLOCKED', () => {
  const session = normalizeSession({
    id: 'SES-1',
    status: 'RUNNING',
    security_events: [
      {
        event_id: 'evt-detected',
        session_id: 'SES-1',
        agent_id: 'PC01',
        event_type: 'FORBIDDEN_PROCESS_DETECTED',
        severity: 'WARNING',
        category: 'FORBIDDEN_PROCESS',
        action: 'DETECTED',
        occurred_at: '2026-10-27T03:00:00Z',
        payload: {},
      },
    ],
  });

  assert.match(session.activity_log[0].message, /DETECTED/);
  assert.doesNotMatch(session.activity_log[0].message, /BLOCKED/);
});

test('handles missing, null, or corrupted timestamps without throwing localeCompare TypeError', () => {
  const session = normalizeSession({
    id: 'SES-NULL-TIMESTAMP',
    status: 'RUNNING',
    activity_log: [
      { id: 'act-1', message: 'No timestamp', level: 'INFO' },
      { id: 'act-2', timestamp: null, message: 'Null timestamp', level: 'INFO' },
      { id: 'act-3', timestamp: '2026-10-27T03:00:00Z', message: 'Valid timestamp', level: 'INFO' },
    ],
    security_events: [
      {
        event_id: 'evt-no-occurred-at',
        occurred_at: null,
        severity: 'INFO',
        action: 'LOGON',
      },
      null, // corrupted null event
    ],
    violations: [
      { workstation_id: 'PC01', occurred_at: null, destination: null },
      null, // corrupted null violation
    ],
  });

  assert.equal(session.id, 'SES-NULL-TIMESTAMP');
  assert.ok(Array.isArray(session.activity_log));
  assert.equal(session.activity_log[0].id, 'act-3');
});

test('handles corrupted checks and non-array allowed_processes safely without crash', () => {
  const session = normalizeSession({
    id: 'SES-CORRUPT-CHECKS',
    status: 'DEPLOYING',
    policy: {
      applications: {
        allow: null,
      },
    },
    agents: [
      {
        id: 'PC01',
        presence_health: 'ONLINE',
      },
      null, // corrupted agent element
    ],
    workstations: {
      PC01: {
        readiness: 'READY',
        preflight_checks: [null, { name: 'os_lockdown', passed: true }, { details: null }],
      },
    },
  });

  assert.equal(session.workstations.length, 1);
  assert.equal(session.workstations[0].preflight_details?.os_lockdown, true);
  // Missing checks must stay null (never coerced to false)
  assert.equal(session.workstations[0].preflight_details?.network_firewall, null);
  assert.equal(session.workstations[0].preflight_details?.agent_health, null);
  assert.equal(session.workstations[0].preflight_details?.peripheral_check, null);
  // Do not fabricate fake allowed process ['exam-browser.exe'] when Backend returns null
  assert.ok(Array.isArray(session.policy?.allowed_processes));
  assert.deepEqual(session.policy?.allowed_processes, []);
});

test('keeps ONLINE separate from READY and never infers service_health from connection', () => {
  const session = normalizeSession({
    id: 'SES-ONLINE-NO-PREFLIGHT',
    status: 'DEPLOYING',
    agents: [
      {
        id: 'AGT-001',
        presence_health: 'ONLINE',
        status: 'ONLINE',
        policy_status: 'PENDING',
      },
      {
        id: 'AGT-002',
        presence_health: 'OFFLINE',
        status: 'OFFLINE',
        policy_status: 'PENDING',
      },
    ],
    workstations: {
      'AGT-001': { readiness: 'UNKNOWN' },
      'AGT-002': { readiness: 'UNKNOWN' },
    },
  });

  const agt1 = session.workstations.find((w) => w.id === 'AGT-001')!;
  assert.equal(agt1.connection_status, 'ONLINE');
  assert.equal(agt1.preflight_status, 'UNKNOWN');
  assert.equal(agt1.status, 'ONLINE');
  assert.notEqual(agt1.status, 'READY');
  assert.equal(agt1.service_health, null);
  assert.equal(agt1.preflight_details, undefined);

  const agt2 = session.workstations.find((w) => w.id === 'AGT-002')!;
  assert.equal(agt2.connection_status, 'OFFLINE');
  assert.equal(agt2.preflight_status, 'UNKNOWN');
  assert.notEqual(agt2.preflight_status, 'FAILED');
  assert.equal(agt2.service_health, null);
});

test('separates preflight PASSED, WARNING, FAILED and policy compliance state', () => {
  const session = normalizeSession({
    id: 'SES-POLICY-STATES',
    status: 'PREFLIGHT',
    policy: { profile: 'TEST', rules: {} },
    agents: [
      { id: 'AGT-PASS', presence_health: 'ONLINE', policy_status: 'APPLIED', service_health: 'HEALTHY' },
      { id: 'AGT-FAIL-POL', presence_health: 'ONLINE', policy_status: 'FAILED' },
      { id: 'AGT-WARN', presence_health: 'ONLINE', policy_status: 'PENDING' },
    ],
    workstations: {
      'AGT-PASS': {
        readiness: 'READY',
        desired_policy_hash: 'abc123',
        actual_policy_hash: 'abc123',
        preflight_checks: [
          { name: 'network_firewall', passed: true, critical: true },
          { name: 'peripheral_check', passed: true, critical: false },
        ],
      },
      'AGT-FAIL-POL': {
        readiness: 'READY',
        desired_policy_hash: 'abc123',
        actual_policy_hash: null,
      },
      'AGT-WARN': {
        readiness: 'WARNING',
        desired_policy_hash: 'abc123',
        actual_policy_hash: null,
        preflight_checks: [
          { name: 'peripheral_check', passed: false, critical: false, details: 'USB detected' },
        ],
      },
    },
  });

  const passWs = session.workstations.find((w) => w.id === 'AGT-PASS')!;
  assert.equal(passWs.preflight_status, 'PASSED');
  assert.equal(passWs.status, 'READY');
  assert.equal(passWs.service_health, 'HEALTHY');
  assert.equal(passWs.policy_state, 'COMPLIANT');
  assert.equal(passWs.policy_compliant, true);
  assert.equal(passWs.preflight_details?.os_lockdown, null);
  assert.equal(passWs.preflight_details?.network_firewall, true);

  const failPolWs = session.workstations.find((w) => w.id === 'AGT-FAIL-POL')!;
  // Policy failure MUST NOT rewrite preflight_status to FAILED
  assert.equal(failPolWs.preflight_status, 'PASSED');
  assert.equal(failPolWs.policy_state, 'FAILED');
  assert.equal(failPolWs.policy_compliant, false);
  assert.equal(failPolWs.status, 'FAILED');

  const warnWs = session.workstations.find((w) => w.id === 'AGT-WARN')!;
  assert.equal(warnWs.preflight_status, 'WARNING');
  assert.equal(warnWs.policy_state, 'PENDING');
  assert.equal(warnWs.policy_compliant, null);
  assert.equal(warnWs.preflight_details?.peripheral_check, false);
  assert.equal(warnWs.preflight_details?.os_lockdown, null);
});

test('prefers DB OFFLINE over stale 30s presence ONLINE', () => {
  const session = normalizeSession({
    id: 'SES-STALE',
    status: 'RUNNING',
    agents: [
      { id: 'AGT-STALE', status: 'OFFLINE', presence_health: 'ONLINE' },
    ],
    workstations: { 'AGT-STALE': { readiness: 'UNKNOWN' } },
  });

  const ws = session.workstations[0];
  assert.equal(ws.connection_status, 'OFFLINE');
  assert.equal(ws.status, 'OFFLINE');
});

test('never treats empty or mismatched policy hashes as compliant and preserves accurate Backend APPLIED/FAILED when preflight failed', () => {
  const session = normalizeSession({
    id: 'SES-HASH',
    status: 'PREFLIGHT',
    policy: { profile: 'TEST', policy_hash: 'hash-current', rules: {} },
    agents: [
      { id: 'AGT-EMPTY', presence_health: 'ONLINE', policy_status: 'PENDING' },
      { id: 'AGT-OLD', presence_health: 'ONLINE', policy_status: 'APPLIED' },
      { id: 'AGT-POL-FAIL', presence_health: 'ONLINE', policy_status: 'FAILED' },
      { id: 'AGT-POL-OK-PRE-FAIL', presence_health: 'ONLINE', policy_status: 'APPLIED' },
      { id: 'AGT-OK', presence_health: 'ONLINE', policy_status: 'APPLIED' },
    ],
    workstations: {
      'AGT-EMPTY': { readiness: 'READY', desired_policy_hash: '', actual_policy_hash: '', policy_compliant: true },
      'AGT-OLD': { readiness: 'READY', desired_policy_hash: 'hash-old', actual_policy_hash: 'hash-old', policy_compliant: true },
      'AGT-POL-FAIL': { readiness: 'FAILED', desired_policy_hash: 'hash-current', actual_policy_hash: null },
      'AGT-POL-OK-PRE-FAIL': { readiness: 'FAILED', desired_policy_hash: '', actual_policy_hash: 'hash-current' },
      'AGT-OK': { readiness: 'READY', desired_policy_hash: 'hash-current', actual_policy_hash: 'hash-current' },
    },
  });

  const emptyWs = session.workstations.find((w) => w.id === 'AGT-EMPTY')!;
  assert.notEqual(emptyWs.policy_state, 'COMPLIANT');
  assert.notEqual(emptyWs.policy_compliant, true);
  assert.notEqual(emptyWs.status, 'READY');

  const oldWs = session.workstations.find((w) => w.id === 'AGT-OLD')!;
  assert.equal(oldWs.policy_state, 'NON_COMPLIANT');
  assert.equal(oldWs.policy_compliant, false);

  const polFailWs = session.workstations.find((w) => w.id === 'AGT-POL-FAIL')!;
  assert.equal(polFailWs.preflight_status, 'FAILED');
  assert.equal(polFailWs.policy_state, 'FAILED');
  assert.equal(polFailWs.policy_compliant, false);

  const polOkPreFailWs = session.workstations.find((w) => w.id === 'AGT-POL-OK-PRE-FAIL')!;
  assert.equal(polOkPreFailWs.preflight_status, 'FAILED');
  assert.equal(polOkPreFailWs.policy_state, 'COMPLIANT');
  assert.equal(polOkPreFailWs.policy_compliant, true);

  const okWs = session.workstations.find((w) => w.id === 'AGT-OK')!;
  assert.equal(okWs.policy_state, 'COMPLIANT');
  assert.equal(okWs.status, 'READY');
});

test('deduplicates violations already in security_events while keeping violations-only entries', () => {
  const session = normalizeSession({
    id: 'SES-DEDUPE',
    status: 'RUNNING',
    security_events: [
      {
        event_id: 'evt-dup',
        session_id: 'SES-DEDUPE',
        agent_id: 'AGT-001',
        event_type: 'POLICY_VIOLATION',
        severity: 'WARNING',
        category: 'PROHIBITED_WEBSITE',
        action: 'OBSERVED',
        destination: 'chat.openai.com',
        occurred_at: '2026-12-20T09:00:00Z',
        payload: {},
      },
    ],
    violations: [
      {
        workstation_id: 'AGT-001',
        category: 'PROHIBITED_WEBSITE',
        action: 'OBSERVED',
        destination: 'chat.openai.com',
        occurred_at: '2026-12-20T09:00:00.000Z',
      },
      {
        workstation_id: 'AGT-002',
        category: 'PROHIBITED_WEBSITE',
        action: 'BLOCKED',
        destination: 'claude.ai',
        occurred_at: '2026-12-20T08:55:00Z',
      },
    ],
  });

  // 1 duplicate skipped, 1 unique violation preserved -> total 2 activity entries
  assert.equal(session.activity_log.length, 2);
  assert.ok(session.activity_log.some((a) => a.id === 'evt-dup'));
  assert.ok(session.activity_log.some((a) => a.message.includes('claude.ai')));
});

test('uses deterministic ID and neutral result when security event fields are missing', () => {
  const raw = {
    id: 'SES-MISSING-EVT',
    status: 'RUNNING',
    security_events: [
      {
        agent_id: 'AGT-001',
        occurred_at: '2026-10-27T03:00:00Z',
        severity: 'WARNING',
        category: 'FORBIDDEN_PROCESS',
      },
    ],
    security_events_total: 250,
  };
  const s1 = normalizeSession(raw);
  const s2 = normalizeSession(raw);
  assert.equal(s1.activity_log[0].id, s2.activity_log[0].id);
  assert.match(s1.activity_log[0].message, /Chưa xác định/);
  assert.doesNotMatch(s1.activity_log[0].message, /THỰC THI/);
  assert.equal(s1.security_events_total, 250);
});

test('keeps composite status OFFLINE when connection is OFFLINE even if prior preflight PASSED', () => {
  const session = normalizeSession({
    id: 'SES-OFF-PASS',
    status: 'RUNNING',
    policy: { policy_hash: 'pol-1', profile: 'TEST' },
    agents: [
      {
        id: 'AGT-OFF',
        status: 'OFFLINE',
        presence_health: 'OFFLINE',
      },
    ],
    workstations: {
      'AGT-OFF': {
        readiness: 'READY',
        desired_policy_hash: 'pol-1',
        actual_policy_hash: 'pol-1',
      },
    },
  });

  const ws = session.workstations[0];
  assert.equal(ws.connection_status, 'OFFLINE');
  assert.equal(ws.preflight_status, 'PASSED');
  assert.equal(ws.policy_state, 'COMPLIANT');
  // OFFLINE must NEVER be promoted to READY composite status
  assert.equal(ws.status, 'OFFLINE');
});
