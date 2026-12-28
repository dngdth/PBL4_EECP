import type { SecurityEvent } from '@/src/domain';
import { createSecurityEventPoller, type LoadEvents } from './securityEventPolling';

export interface UsbEventScope {
  sessionId: string;
  agentId: string;
}

export interface UsbEventState {
  events: SecurityEvent[];
  loading: boolean;
  error: string | null;
}

export function scopedUsbEvents(events: SecurityEvent[], scope: UsbEventScope): SecurityEvent[] {
  return events
    .filter((event) => event?.session_id === scope.sessionId && event.agent_id === scope.agentId
      && event.event_type === 'DEVICE_EVENT'
      && (event.category === 'USB_STORAGE' || event.category === 'USB_MONITOR'))
    .sort((a, b) => String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')));
}

/** One active request per modal scope; disposed requests cannot update another workstation. */
export function createUsbEventPoller(
  scope: UsbEventScope,
  load: LoadEvents,
  update: (state: UsbEventState) => void,
) {
  return createSecurityEventPoller(scope, load, update, {
    eventTypes: ['DEVICE_EVENT'], select: scopedUsbEvents, label: 'USB',
  });
}
