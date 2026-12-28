import type { ExamSession } from '@/src/domain';

/**
 * Safely applies a partial mutation response (e.g. from deploy/start/finish/status)
 * onto an already-loaded full ExamSession detail without wiping security_events,
 * security_events_total, examiners, or activity_log.
 */
export function mergeMutatedSession(
  prev: ExamSession | null,
  updated: ExamSession,
): ExamSession | null {
  if (!prev || prev.id !== updated.id) return prev;
  return {
    ...prev,
    status: updated.status,
    policy: updated.policy ?? prev.policy,
    gateway_policy_hash: updated.gateway_policy_hash ?? prev.gateway_policy_hash,
    gateway_restored: updated.gateway_restored ?? prev.gateway_restored,
    force_started: updated.force_started ?? prev.force_started,
    force_start_reason: updated.force_start_reason ?? prev.force_start_reason,
    updated_at: updated.updated_at || prev.updated_at,
  };
}

/**
 * Verifies an async session mutation/refresh response still belongs to the
 * currently mounted session AND request generation (guards against A -> B,
 * A -> B -> A round-trips, and unmount).
 */
export function isActiveSessionRequest(
  currentSessionId: string | undefined,
  targetSessionId: string,
  currentEpoch: number,
  requestEpoch: number,
): boolean {
  return currentSessionId === targetSessionId && currentEpoch === requestEpoch;
}
