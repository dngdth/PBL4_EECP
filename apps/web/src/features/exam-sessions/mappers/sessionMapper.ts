import {
  ExamSession,
  Workstation,
  WorkstationConnectionStatus,
  PreflightCheckItem,
  PreflightDetails,
  PolicyComplianceState,
  ActivityItem,
  PolicyConfig,
  SessionStatus,
} from '@/src/domain';

function hashesMatch(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const na = a.trim();
  const nb = b.trim();
  return Boolean(na && nb && na === nb);
}

function normalizeConnectionStatus(agent: any): WorkstationConnectionStatus {
  const dbStatus = String(agent?.status || '').toUpperCase();
  const presenceRaw = String(agent?.presence_health || '').toUpperCase();

  // Backend DB refreshes liveness at 15s OFFLINE_TIMEOUT while presence TTL is 30s.
  // Never show ONLINE when DB already marked the agent OFFLINE.
  if (dbStatus === 'OFFLINE') return 'OFFLINE';
  if (presenceRaw === 'OFFLINE') return 'OFFLINE';
  if (presenceRaw === 'DEGRADED') return 'DEGRADED';
  if (presenceRaw === 'ONLINE') return 'ONLINE';
  if (dbStatus === 'ONLINE') return 'ONLINE';
  if (dbStatus === 'DEGRADED') return 'DEGRADED';
  return 'UNKNOWN';
}

function normalizePreflightChecks(rawChecks: unknown): PreflightCheckItem[] {
  if (!Array.isArray(rawChecks)) return [];
  return rawChecks
    .filter((check): check is Record<string, any> => Boolean(check && typeof check === 'object' && typeof check.name === 'string'))
    .map((check) => ({
      name: String(check.name),
      passed: Boolean(check.passed),
      critical: typeof check.critical === 'boolean' ? check.critical : true,
      details: typeof check.details === 'string' ? check.details : null,
    }));
}

function buildPreflightDetails(checks: PreflightCheckItem[]): PreflightDetails | undefined {
  if (checks.length === 0) return undefined;

  const findCheckResult = (...names: string[]): boolean | null => {
    const matches = checks.filter((check) => names.includes(check.name));
    if (matches.length === 0) return null;
    // If multiple checks map to the same group, all must pass to be true.
    return matches.every((match) => match.passed);
  };

  const notes = checks
    .map((check) => (check.details ? check.details.trim() : ''))
    .filter(Boolean)
    .join('; ');

  return {
    os_lockdown: findCheckResult('os_lockdown', 'exam_app', 'kiosk_mode'),
    network_firewall: findCheckResult('network_firewall', 'dns_policy', 'policy_compliant'),
    agent_health: findCheckResult('agent_health', 'agent_online'),
    peripheral_check: findCheckResult('peripheral_check', 'display_peripherals'),
    notes: notes || undefined,
  };
}

function derivePreflightStatus(
  readinessRaw: unknown,
  checks: PreflightCheckItem[],
): Workstation['preflight_status'] {
  const readiness = typeof readinessRaw === 'string' ? readinessRaw.toUpperCase() : '';
  if (readiness === 'READY') return 'PASSED';
  if (readiness === 'WARNING') return 'WARNING';
  if (readiness === 'FAILED') return 'FAILED';
  if (readiness === 'PENDING') return 'PENDING';
  if (readiness === 'UNKNOWN') return 'UNKNOWN';

  // Fallback only when raw readiness is absent AND explicit checks exist
  if (checks.length > 0) {
    if (checks.some((check) => check.critical !== false && !check.passed)) return 'FAILED';
    if (checks.some((check) => !check.passed)) return 'WARNING';
    return 'PASSED';
  }

  // Never infer FAILED from OFFLINE or PASSED from ONLINE
  return 'UNKNOWN';
}

function derivePolicyState(
  agent: any,
  sessionWorkstation: any,
  sessionPolicyHash: string | null,
  hasSessionPolicy: boolean,
): { state: PolicyComplianceState; compliant: boolean | null } {
  const wsDesired =
    typeof sessionWorkstation?.desired_policy_hash === 'string' &&
    sessionWorkstation.desired_policy_hash.trim()
      ? sessionWorkstation.desired_policy_hash.trim()
      : null;
  const actual =
    typeof sessionWorkstation?.actual_policy_hash === 'string' &&
    sessionWorkstation.actual_policy_hash.trim()
      ? sessionWorkstation.actual_policy_hash.trim()
      : null;
  const expected = sessionPolicyHash || wsDesired;
  const agentPolicyStatus = String(agent?.policy_status || '').toUpperCase();

  // STRICT: COMPLIANT requires non-empty actual_policy_hash matching the current
  // session's expected policy hash (never treat two empty/null hashes as matched,
  // and reject stale desired_policy_hash mismatches).
  if (expected) {
    if (actual && hashesMatch(actual, expected) && (!wsDesired || hashesMatch(wsDesired, expected))) {
      return { state: 'COMPLIANT', compliant: true };
    }
    if (actual && !hashesMatch(actual, expected)) {
      return { state: 'NON_COMPLIANT', compliant: false };
    }
    // Trust Backend policy_status directly (fixed in fix/monitoring-state-accuracy
    // to derive FAILED strictly from APPLY_POLICY commands, not preflight readiness).
    if (agentPolicyStatus === 'FAILED') {
      return { state: 'FAILED', compliant: false };
    }
    return { state: 'PENDING', compliant: null };
  }

  if (!hasSessionPolicy) {
    return { state: 'NOT_APPLICABLE', compliant: null };
  }
  return { state: 'UNKNOWN', compliant: null };
}

function deriveCompositeStatus(
  connectionStatus: WorkstationConnectionStatus,
  preflightStatus: Workstation['preflight_status'],
  policyState: PolicyComplianceState,
): Workstation['status'] {
  // Never report a machine as READY when currently OFFLINE, even if an earlier preflight PASSED.
  if (connectionStatus === 'OFFLINE') return 'OFFLINE';
  if (preflightStatus === 'FAILED' || policyState === 'FAILED') return 'FAILED';
  if (preflightStatus === 'WARNING' || connectionStatus === 'DEGRADED') return 'WARNING';
  // READY strictly requires currently ONLINE + preflight PASSED + policy compliant/not-applicable
  if (
    connectionStatus === 'ONLINE' &&
    preflightStatus === 'PASSED' &&
    (policyState === 'COMPLIANT' || policyState === 'NOT_APPLICABLE')
  ) {
    return 'READY';
  }
  if (preflightStatus === 'PENDING' || (preflightStatus === 'PASSED' && policyState === 'PENDING')) {
    return 'PENDING';
  }
  return connectionStatus;
}

/**
 * Maps an AssignedAgentView from Backend management API into a Workstation entity for UI.
 */
function mapAgentToWorkstation(
  agent: any,
  sessionWorkstation?: any,
  sessionPolicyHash: string | null = null,
  hasSessionPolicy = false,
): Workstation {
  if (!agent) {
    return {
      id: 'unknown',
      ip: '',
      status: 'UNKNOWN',
      connection_status: 'UNKNOWN',
      preflight_status: 'UNKNOWN',
      policy_state: 'UNKNOWN',
      policy_compliant: null,
      last_heartbeat: '',
      agent_version: '',
    };
  }

  const connection_status = normalizeConnectionStatus(agent);
  const preflight_checks = normalizePreflightChecks(sessionWorkstation?.preflight_checks);
  const preflight_status = derivePreflightStatus(sessionWorkstation?.readiness, preflight_checks);
  const preflight_details = buildPreflightDetails(preflight_checks);
  const { state: policy_state, compliant: policy_compliant } = derivePolicyState(
    agent,
    sessionWorkstation,
    sessionPolicyHash,
    hasSessionPolicy,
  );
  const status = deriveCompositeStatus(connection_status, preflight_status, policy_state);

  const serviceHealth =
    agent.service_health === 'HEALTHY' ||
    agent.service_health === 'DEGRADED' ||
    agent.service_health === 'UNAVAILABLE'
      ? agent.service_health
      : null;

  return {
    id: agent.id,
    ip: agent.ip_address || '',
    status,
    connection_status,
    preflight_status,
    preflight_details,
    preflight_checks,
    last_heartbeat: agent.last_seen || '',
    agent_version: agent.agent_version || '',
    gateway_id: agent.gateway_id || null,
    // Strictly from Backend/Agent Presence — never inferred from connection_status
    service_health: serviceHealth,
    agent_policy_status: typeof agent.policy_status === 'string' ? agent.policy_status : null,
    active_policy_hash: agent.active_policy_hash || null,
    actual_policy_hash: sessionWorkstation?.actual_policy_hash || null,
    desired_policy_hash: sessionWorkstation?.desired_policy_hash || null,
    policy_state,
    policy_compliant,
    restored: Boolean(sessionWorkstation?.restored),
    latest_incident: agent.latest_incident || null,
  };
}

/**
 * Maps legacy workstation dictionary format from pipeline API.
 */
function mapLegacyWorkstations(
  workstationsDict: Record<string, any>,
  sessionPolicyHash: string | null = null,
  hasSessionPolicy = false,
): Workstation[] {
  if (!workstationsDict || typeof workstationsDict !== 'object') return [];
  return Object.entries(workstationsDict).map(([wsId, val]) => {
    const preflight_checks = normalizePreflightChecks(val?.preflight_checks);
    const preflight_status = derivePreflightStatus(val?.readiness, preflight_checks);
    const preflight_details = buildPreflightDetails(preflight_checks);
    const { state: policy_state, compliant: policy_compliant } = derivePolicyState(
      null,
      val,
      sessionPolicyHash,
      hasSessionPolicy,
    );
    const status = deriveCompositeStatus('UNKNOWN', preflight_status, policy_state);

    return {
      id: wsId,
      ip: '',
      status,
      connection_status: 'UNKNOWN',
      preflight_status,
      preflight_details,
      preflight_checks,
      last_heartbeat: '',
      agent_version: '',
      service_health: null,
      active_policy_hash: null,
      actual_policy_hash: val?.actual_policy_hash || null,
      desired_policy_hash: val?.desired_policy_hash || null,
      policy_state,
      policy_compliant,
      restored: Boolean(val?.restored),
    };
  });
}

/**
 * Maps raw policy dictionary to structured PolicyConfig.
 */
function mapPolicy(rawPolicy: any): PolicyConfig | undefined {
  if (!rawPolicy || typeof rawPolicy !== 'object') return undefined;

  const rules = rawPolicy.rules || {};
  const network = rules.network || {};
  const devices = rules.devices || {};
  const applications = rules.applications || {};

  const blockedCategories = network.block || network.blocked_categories || [];
  const networkLockdown = Boolean(
    network.network_lockdown ??
      rawPolicy.network_lockdown ??
      (Array.isArray(blockedCategories) && blockedCategories.length > 0),
  );

  const rawUsb =
    rules.usb_storage_blocked ??
    devices.usb_storage_blocked ??
    (devices.usb !== undefined
      ? devices.usb === 'deny'
      : devices.usb_storage !== undefined
        ? devices.usb_storage === 'deny'
        : undefined);
  const usbBlocked = Boolean(rawUsb);

  const deniedProcesses = Array.isArray(applications.deny) ? applications.deny : [];
  // strict_mode is active only if denylist is non-empty
  const strictMode = deniedProcesses.length > 0;
  const rawAllowed = applications.allow || rawPolicy.allowed_processes;
  const allowedProcesses = Array.isArray(rawAllowed)
    ? rawAllowed
    : typeof rawAllowed === 'string' && rawAllowed.trim()
      ? [rawAllowed]
      : [];

  return {
    policy_id: rawPolicy.policy_hash || rawPolicy.policy_id || '',
    name: rawPolicy.profile || rawPolicy.name || 'Chính sách chưa đặt tên',
    strict_mode: strictMode,
    network_lockdown: networkLockdown,
    usb_storage_blocked: usbBlocked,
    allowed_processes: allowedProcesses,
    denied_processes: deniedProcesses,
    deployed_at: rawPolicy.deployed_at,
  };
}

function normalizeTimestampKey(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? String(parsed) : value.trim();
}

function violationFingerprint(params: {
  workstation_id?: unknown;
  category?: unknown;
  action?: unknown;
  occurred_at?: unknown;
  destination?: unknown;
  process_name?: unknown;
}): string {
  const ws = String(params.workstation_id || '').trim().toUpperCase();
  const cat = String(params.category || '').trim().toUpperCase();
  const act = String(params.action || '').trim().toUpperCase();
  const ts = normalizeTimestampKey(params.occurred_at);
  const target = String(params.destination || params.process_name || '').trim().toLowerCase();
  return `${ws}::${cat}::${act}::${ts}::${target}`;
}

/**
 * Extracts and synthesizes timeline activity logs from violations and lifecycle timestamps.
 * Deduplicates raw.violations against raw.security_events without dropping violations
 * that only exist in raw.violations.
 */
function mapActivityLog(raw: any): ActivityItem[] {
  const logs: ActivityItem[] = Array.isArray(raw.activity_log)
    ? [...raw.activity_log]
    : [];

  const seenEventIds = new Set<string>();
  const seenViolationFingerprints = new Set<string>();

  if (Array.isArray(raw.security_events)) {
    raw.security_events.forEach((event: any, idx: number) => {
      if (!event) return;
      if (typeof event.event_id === 'string' && event.event_id.trim()) {
        seenEventIds.add(event.event_id.trim());
      }
      seenViolationFingerprints.add(
        violationFingerprint({
          workstation_id: event.agent_id,
          category: event.category,
          action: event.action,
          occurred_at: event.occurred_at,
          destination: event.destination,
          process_name: event.process_name || event.payload?.process_name,
        }),
      );
      const actor = event.username ? ` — ${event.username}` : '';
      const process = event.process_name
        ? ` — ${event.process_name}${event.pid ? ` (PID ${event.pid})` : ''}`
        : '';
      const result =
        event.enforcement_result ||
        event.recovery_status ||
        event.action ||
        'Chưa xác định';
      logs.push({
        id:
          event.event_id ||
          `evt-${event.occurred_at || 'no-ts'}-${event.agent_id || 'agent'}-${idx}`,
        timestamp: event.occurred_at || '',
        level:
          event.severity === 'CRITICAL'
            ? 'ERROR'
            : event.severity === 'WARNING'
              ? 'WARNING'
              : 'INFO',
        message: `${event.agent_id || 'AGENT'}${actor}${process} — ${event.category || 'BẢO MẬT'} — ${result}`,
        source: event.source || 'AGENT_SERVICE',
        details: {
          code: event.event_type || undefined,
          payload: {
            ...(event.payload && typeof event.payload === 'object' ? event.payload : {}),
            workstation_id: event.agent_id || undefined,
            event_id: event.event_id || undefined,
            event_type: event.event_type || undefined,
            category: event.category || undefined,
            action: event.action || undefined,
            enforcement_result: event.enforcement_result || undefined,
            recovery_status: event.recovery_status || undefined,
          },
        },
      });
    });
  }

  // 1. Violations from Backend PolicyViolationView (skip only if already in security_events)
  if (Array.isArray(raw.violations)) {
    raw.violations.forEach((v: any, idx: number) => {
      if (!v) return;
      const vid =
        typeof v.event_id === 'string' && v.event_id.trim()
          ? v.event_id.trim()
          : typeof v.id === 'string' && v.id.trim()
            ? v.id.trim()
            : null;
      if (vid && seenEventIds.has(vid)) return;

      const fp = violationFingerprint({
        workstation_id: v.workstation_id,
        category: v.category,
        action: v.action,
        occurred_at: v.occurred_at,
        destination: v.destination,
      });
      if (seenViolationFingerprints.has(fp)) return;
      seenViolationFingerprints.add(fp);

      const isObserved = v.action === 'OBSERVED';
      logs.push({
        id: vid || `act-viol-${v.occurred_at || 'no-ts'}-${v.workstation_id || 'ws'}-${idx}`,
        timestamp: v.occurred_at || '',
        level: 'WARNING',
        message: isObserved
          ? `Ghi nhận DNS trên máy ${v.workstation_id || 'Chưa có thông tin'}${v.destination ? `: ${v.destination}` : ''}`
          : `Máy ${v.workstation_id || 'Chưa có thông tin'} bị chặn truy cập${v.destination ? `: ${v.destination}` : ''}`,
        source: 'AGENT',
        details: {
          payload: {
            workstation_id: v.workstation_id || undefined,
            destination: v.destination || undefined,
            category: v.category || undefined,
            action: v.action || undefined,
          },
        },
      });
    });
  }

  // 2. Lifecycle milestones
  if (raw.finished_at) {
    logs.push({
      id: `act-finish-${raw.id}`,
      timestamp: raw.finished_at,
      level: 'SUCCESS',
      message: 'Ca thi đã kết thúc.',
      source: 'TEACHER',
    });
  }

  if (raw.started_at) {
    logs.push({
      id: `act-start-${raw.id}`,
      timestamp: raw.started_at,
      level: 'SUCCESS',
      message: 'Ca thi đã bắt đầu chính thức.',
      source: 'TEACHER',
    });
  }

  if (raw.created_at) {
    logs.push({
      id: `act-init-${raw.id}`,
      timestamp: raw.created_at,
      level: 'INFO',
      message: `Hệ thống đã khởi tạo ca thi [${raw.name || raw.exam_name || raw.id}].`,
      source: 'BACKEND',
    });
  }

  return logs.sort((left, right) =>
    String(right?.timestamp || '').localeCompare(String(left?.timestamp || '')),
  );
}

/**
 * Maps and normalizes raw SessionDetailView/SessionView DTOs from Backend FastAPI
 * into clean Frontend Domain/View entities.
 */
export function normalizeSession(raw: any): ExamSession {
  if (!raw) return raw;

  const hasSessionPolicy = Boolean(raw.policy && typeof raw.policy === 'object');
  const mappedPolicy = mapPolicy(raw.policy);
  const sessionPolicyHash =
    mappedPolicy?.policy_id && mappedPolicy.policy_id.trim()
      ? mappedPolicy.policy_id.trim()
      : null;

  // Extract workstations: prefer raw.agents (Management API), then raw.workstations
  let workstations: Workstation[] = [];
  if (Array.isArray(raw.agents) && raw.agents.length > 0) {
    workstations = raw.agents
      .filter((agent: any) => agent && typeof agent === 'object')
      .map((agent: any) =>
        mapAgentToWorkstation(
          agent,
          agent.id ? raw.workstations?.[agent.id] : undefined,
          sessionPolicyHash,
          hasSessionPolicy,
        ),
      );
  } else if (Array.isArray(raw.workstations)) {
    workstations = raw.workstations.filter((w: any) => w && typeof w === 'object');
  } else if (raw.workstations && typeof raw.workstations === 'object') {
    workstations = mapLegacyWorkstations(
      raw.workstations,
      sessionPolicyHash,
      hasSessionPolicy,
    );
  }

  const rawStatus = (raw.status || raw.state || 'CREATED').toUpperCase();
  const status: SessionStatus = rawStatus === 'COMPLETED' ? 'FINISHED' : (rawStatus as SessionStatus);
  const securityEvents = Array.isArray(raw.security_events) ? raw.security_events : [];

  return {
    id: raw.id,
    name: raw.name || raw.exam_name || 'Ca thi không tên',
    room: raw.room || raw.room_id || 'Chưa chỉ định',
    room_id: raw.room || raw.room_id || 'Chưa chỉ định',
    gateway_id: raw.gateway_id ?? null,
    gateway_policy_hash: raw.gateway_policy_hash ?? null,
    gateway_restored: Boolean(raw.gateway_restored),
    force_started: Boolean(raw.force_started),
    force_start_reason:
      typeof raw.force_start_reason === 'string' && raw.force_start_reason.trim()
        ? raw.force_start_reason.trim()
        : null,
    status,
    workstations,
    agents: Array.isArray(raw.agents) ? raw.agents : undefined,
    agent_count: raw.agent_count ?? (Array.isArray(raw.agents) ? raw.agents.length : workstations.length),
    examiners: Array.isArray(raw.examiners) ? raw.examiners : [],
    policy: mappedPolicy,
    activity_log: mapActivityLog(raw),
    security_events: securityEvents,
    security_events_total:
      typeof raw.security_events_total === 'number'
        ? raw.security_events_total
        : securityEvents.length,
    security_events_offset:
      typeof raw.security_events_offset === 'number' ? raw.security_events_offset : 0,
    security_events_limit:
      typeof raw.security_events_limit === 'number' ? raw.security_events_limit : undefined,
    created_at: raw.created_at || '',
    updated_at: raw.updated_at || '',
  };
}
