export type WorkstationStatus =
  | 'READY'
  | 'WARNING'
  | 'FAILED'
  | 'PENDING'
  | 'ONLINE'
  | 'DEGRADED'
  | 'OFFLINE'
  | 'UNKNOWN';

export type WorkstationConnectionStatus = 'ONLINE' | 'DEGRADED' | 'OFFLINE' | 'UNKNOWN';

export type PreflightStatus = 'PASSED' | 'WARNING' | 'FAILED' | 'PENDING' | 'UNKNOWN';

export type PolicyComplianceState =
  | 'COMPLIANT'
  | 'NON_COMPLIANT'
  | 'PENDING'
  | 'FAILED'
  | 'NOT_APPLICABLE'
  | 'UNKNOWN';

export interface PreflightCheckItem {
  name: string;
  passed: boolean;
  critical?: boolean;
  details?: string | null;
}

export interface LatestIncident {
  id: string;
  session_id: string;
  category: string;
  severity: string;
  status: string;
  created_at: string;
}

export interface PreflightDetails {
  /** null means this criterion was NOT reported by Backend/Agent (never assume false). */
  os_lockdown: boolean | null;
  network_firewall: boolean | null;
  agent_health: boolean | null;
  peripheral_check: boolean | null;
  notes?: string;
}

export interface Workstation {
  id: string;
  ip: string;
  /** Composite display/legacy status — never conflates ONLINE with READY. */
  status: WorkstationStatus;
  /** Authoritative connection state from presence_health or agent.status. */
  connection_status?: WorkstationConnectionStatus;
  /** Authoritative preflight state from session readiness / preflight_checks. */
  preflight_status: PreflightStatus;
  preflight_details?: PreflightDetails;
  /** Raw preflight check records exactly as reported by Backend/Agent. */
  preflight_checks?: PreflightCheckItem[];
  last_heartbeat: string;
  agent_version: string;
  gateway_id?: string | null;
  /** Agent privileged service health reported in Presence. NEVER inferred from connection. */
  service_health?: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | null;
  /** Agent-level policy deployment status from management DB (e.g. APPLIED/PENDING/FAILED). */
  agent_policy_status?: string | null;
  /** Hash reported by Agent via Presence/heartbeat. Does NOT prove session command ACK. */
  active_policy_hash?: string | null;
  /** Actual policy hash recorded by Backend after valid command ACK. */
  actual_policy_hash?: string | null;
  /** Desired policy hash for this session. */
  desired_policy_hash?: string | null;
  /** Explicit policy compliance state separated from connection/preflight/violations. */
  policy_state?: PolicyComplianceState;
  /** Whether the workstation has successfully acknowledged the desired policy (null when indeterminate). */
  policy_compliant?: boolean | null;
  restored?: boolean;
  latest_incident?: LatestIncident | null;
}

export type AgentOnlineStatus = 'ONLINE' | 'DEGRADED' | 'OFFLINE';

export interface Agent {
  id: string;
  hostname?: string | null;
  ip_address?: string | null;
  status?: AgentOnlineStatus | null;
  last_seen?: string | null;
  agent_version?: string | null;
  presence_health?: AgentOnlineStatus | null;
  service_health?: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | null;
  active_policy_hash?: string | null;
  gateway_id?: string | null;
  latest_incident?: LatestIncident | null;
}
