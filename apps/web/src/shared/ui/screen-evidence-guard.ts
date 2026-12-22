export interface EvidenceScopeItem {
  id: string;
  agent_id: string;
  replay_available: boolean;
}

/**
 * Filters evidence strictly to the requested agent (and optional evidenceId)
 * so records from another workstation can never leak into the active view.
 */
export function filterEvidenceForScope<T extends EvidenceScopeItem>(
  values: T[],
  agent: string,
  evidenceId?: string,
): T[] {
  const scoped = agent ? values.filter((item) => item.agent_id === agent) : values;
  return evidenceId ? scoped.filter((item) => item.id === evidenceId) : scoped;
}

/**
 * Authoritative guard preventing REPLAY capture from targeting a different
 * machine's evidence or firing while loading/errored/forbidden.
 */
export function canReplayEvidenceItem(params: {
  selected: EvidenceScopeItem | undefined;
  agent: string;
  loading: boolean;
  forbidden: boolean;
  error: string;
  waiting: boolean;
}): boolean {
  const { selected, agent, loading, forbidden, error, waiting } = params;
  if (loading || forbidden || Boolean(error) || waiting) return false;
  if (!selected?.replay_available) return false;
  if (agent && selected.agent_id !== agent) return false;
  return true;
}
