import type { SecurityEvent } from '@/src/domain';
import { createSecurityEventPoller, type EventScope, type EventState, type LoadEvents } from './securityEventPolling';

export function scopedProcessEvents(events: SecurityEvent[], scope: EventScope): SecurityEvent[] {
  return events.filter((event) => event?.session_id === scope.sessionId && event.agent_id === scope.agentId
    && ['FORBIDDEN_PROCESS_DETECTED', 'ENFORCEMENT_ACTION'].includes(event.event_type)
    && event.category === 'FORBIDDEN_PROCESS')
    .sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')));
}

export function createProcessEventPoller(scope: EventScope, load: LoadEvents, update: (state: EventState) => void) {
  return createSecurityEventPoller(scope, load, update, {
    eventTypes: ['FORBIDDEN_PROCESS_DETECTED', 'ENFORCEMENT_ACTION'],
    select: scopedProcessEvents,
    label: 'ứng dụng bị cấm',
  });
}
