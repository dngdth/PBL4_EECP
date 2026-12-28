import { Workstation, Agent } from './workstation';
import { PolicyConfig, PolicyRules } from './security-policy';
import { ActivityItem } from './activity';

export type SessionStatus =
  | 'CREATED'
  | 'DEPLOYING'
  | 'PREFLIGHT'
  | 'READY'
  | 'DEGRADED'
  | 'RUNNING'
  | 'FINISHED'
  | 'RESTORING'
  | 'NORMAL';

export interface AssignedExaminer {
  id: string;
  username: string;
  full_name: string;
  role: string;
  is_active: boolean;
}

export interface CreateSessionRequest {
  name: string;
  room?: string;
  room_id?: string;
  gateway_id?: string | null;
  agent_ids?: string[];
  workstation_ids?: string[];
  policy_name?: string;
  policy_profile?: string;
  examiner_ids?: string[];
}

export interface DeployPolicyRequest {
  profile?: string;
  policy_name?: string;
  /** Legacy flag: toggles applications.deny list termination. NOT Kiosk Mode. */
  strict_mode?: boolean;
  /** Legacy flag: toggles network.block category rules. */
  network_lockdown?: boolean;
  usb_storage_blocked?: boolean;
  allowed_processes?: string[];
  denied_processes?: string[];
  rules?: PolicyRules;
}

export interface ExamSession {
  id: string;
  name: string;
  room: string;
  room_id: string;
  gateway_id: string | null;
  gateway_policy_hash?: string | null;
  gateway_restored?: boolean;
  force_started?: boolean;
  force_start_reason?: string | null;
  status: SessionStatus;
  workstations: Workstation[];
  agents?: Agent[];
  agent_count?: number;
  examiners?: AssignedExaminer[];
  policy?: PolicyConfig;
  created_at: string;
  updated_at: string;
  activity_log: ActivityItem[];
  security_events: SecurityEvent[];
  /** Authoritative total count returned by Backend /security-events pagination metadata. */
  security_events_total?: number;
  security_events_offset?: number;
  security_events_limit?: number;
}

export interface SecurityEvent {
  event_id: string;
  session_id: string;
  agent_id: string;
  event_type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  category: string;
  action: string;
  destination?: string | null;
  correlation_id?: string | null;
  occurred_at: string;
  source?: string | null;
  process_name?: string | null;
  pid?: number | null;
  username?: string | null;
  target?: string | null;
  enforcement_result?: string | null;
  recovery_status?: string | null;
  payload: Record<string, unknown>;
}
