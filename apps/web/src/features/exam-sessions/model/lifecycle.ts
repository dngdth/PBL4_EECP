import { SessionStatus } from '@/src/domain';
import { SESSION_STATUS_LABELS } from '@/src/shared/config/labels';

export interface SessionStatusConfig {
  stepIndex: number;
  label: string;
  badgeClass: string;
  dotClass: string;
  isTerminal?: boolean;
}

export const SESSION_STATUS_CONFIG: Record<SessionStatus, SessionStatusConfig> = {
  CREATED: {
    stepIndex: 0,
    label: SESSION_STATUS_LABELS.CREATED,
    badgeClass: 'bg-surface-subtle text-text-muted border-border-subtle font-medium',
    dotClass: 'bg-text-subtle',
  },
  DEPLOYING: {
    stepIndex: 1,
    label: SESSION_STATUS_LABELS.DEPLOYING,
    badgeClass: 'bg-primary-soft text-primary-dark border-primary/30 font-semibold',
    dotClass: 'bg-primary',
  },
  PREFLIGHT: {
    stepIndex: 2,
    label: SESSION_STATUS_LABELS.PREFLIGHT,
    badgeClass: 'bg-warning-soft text-warning-dark border-warning/30 font-semibold',
    dotClass: 'bg-warning',
  },
  READY: {
    stepIndex: 3,
    label: SESSION_STATUS_LABELS.READY,
    badgeClass: 'bg-success-soft/70 text-success-dark border-success/30 font-semibold',
    dotClass: 'bg-success',
  },
  DEGRADED: {
    stepIndex: 3,
    label: SESSION_STATUS_LABELS.DEGRADED,
    badgeClass: 'bg-warning-soft text-warning-dark border-warning/40 font-semibold',
    dotClass: 'bg-warning',
  },
  RUNNING: {
    stepIndex: 4,
    label: SESSION_STATUS_LABELS.RUNNING,
    badgeClass: 'bg-success-soft text-success-dark border-success/40 font-semibold',
    dotClass: 'bg-success',
  },
  FINISHED: {
    stepIndex: 6,
    label: SESSION_STATUS_LABELS.FINISHED,
    badgeClass: 'bg-surface-subtle text-text-muted border-border-subtle font-medium',
    dotClass: 'bg-text-subtle',
    isTerminal: true,
  },
  RESTORING: {
    stepIndex: 5,
    label: SESSION_STATUS_LABELS.RESTORING,
    badgeClass: 'bg-primary-soft text-primary-dark border-primary/30 font-medium',
    dotClass: 'bg-primary',
  },
  NORMAL: {
    stepIndex: 6,
    label: SESSION_STATUS_LABELS.NORMAL,
    badgeClass: 'bg-surface-subtle text-text-muted border-border-subtle font-medium',
    dotClass: 'bg-text-subtle',
    isTerminal: true,
  },
};

export const PIPELINE_LIFECYCLE_STEPS: Array<{ key: SessionStatus; label: string; index: number }> = [
  { key: 'CREATED', label: SESSION_STATUS_LABELS.CREATED, index: 0 },
  { key: 'DEPLOYING', label: SESSION_STATUS_LABELS.DEPLOYING, index: 1 },
  { key: 'PREFLIGHT', label: SESSION_STATUS_LABELS.PREFLIGHT, index: 2 },
  { key: 'READY', label: SESSION_STATUS_LABELS.READY, index: 3 },
  { key: 'RUNNING', label: SESSION_STATUS_LABELS.RUNNING, index: 4 },
  { key: 'RESTORING', label: 'Khôi phục cấu hình', index: 5 },
  { key: 'NORMAL', label: SESSION_STATUS_LABELS.NORMAL, index: 6 },
];

export const MANAGEMENT_LIFECYCLE_STEPS: Array<{ key: SessionStatus; label: string; index: number }> = [
  { key: 'CREATED', label: SESSION_STATUS_LABELS.CREATED, index: 0 },
  { key: 'READY', label: SESSION_STATUS_LABELS.READY, index: 1 },
  { key: 'RUNNING', label: SESSION_STATUS_LABELS.RUNNING, index: 2 },
  { key: 'FINISHED', label: SESSION_STATUS_LABELS.FINISHED, index: 3 },
];

export const LIFECYCLE_STEPS = PIPELINE_LIFECYCLE_STEPS;

export function getLifecycleSteps(hasGateway = false) {
  return hasGateway ? PIPELINE_LIFECYCLE_STEPS : MANAGEMENT_LIFECYCLE_STEPS;
}

export function getStepIndex(status: SessionStatus, hasGateway = false): number {
  if (hasGateway) {
    return SESSION_STATUS_CONFIG[status]?.stepIndex ?? 0;
  }
  switch (status) {
    case 'CREATED':
    case 'DEPLOYING':
    case 'PREFLIGHT':
      return 0;
    case 'READY':
    case 'DEGRADED':
      return 1;
    case 'RUNNING':
      return 2;
    case 'FINISHED':
    case 'RESTORING':
    case 'NORMAL':
      return 3;
    default:
      return 0;
  }
}

export interface SessionHeaderActions {
  isPipeline: boolean;
  isCompleted: boolean;
  canDeployPolicy: boolean;
  canMarkReady: boolean;
  canStartNormally: boolean;
  canForceStart: boolean;
  canIntervene: boolean;
  canFinish: boolean;
  canRetryRestore: boolean;
}

/**
 * Authoritative FE action matrix matching Backend ExamSession domain rules:
 * - Pipeline (has gateway_id):
 *   - PATCH /status is forbidden (no markReady, no intervene, no retryRestore).
 *   - POST /start allowed from READY (normal) or DEGRADED (force=true with reason).
 *   - POST /finish allowed ONLY from RUNNING.
 * - Management (gateway_id === null):
 *   - PATCH /status transitions: CREATED -> READY -> RUNNING -> FINISHED.
 *   - FINISHED allowed from CREATED, READY, or RUNNING.
 */
export function getSessionHeaderActions(params: {
  status: SessionStatus;
  gatewayId: string | null;
  hasPolicy: boolean;
}): SessionHeaderActions {
  const { status, gatewayId, hasPolicy } = params;
  const isPipeline = Boolean(gatewayId);
  const isCompleted = status === 'FINISHED' || status === 'NORMAL';

  return {
    isPipeline,
    isCompleted,
    // Matches Backend ExamSession.deploy_policy() & assign_management_policy() strictly:
    // - Pipeline: CREATED or DEGRADED only.
    // - Management: CREATED only.
    canDeployPolicy: isPipeline
      ? status === 'CREATED' || status === 'DEGRADED'
      : status === 'CREATED',
    canMarkReady: !isPipeline && status === 'CREATED' && hasPolicy,
    canStartNormally: status === 'READY',
    canForceStart: isPipeline && status === 'DEGRADED',
    canIntervene: !isPipeline && !isCompleted,
    canFinish: isPipeline
      ? status === 'RUNNING'
      : status === 'CREATED' || status === 'READY' || status === 'RUNNING',
    canRetryRestore: !isPipeline && status === 'FINISHED',
  };
}
