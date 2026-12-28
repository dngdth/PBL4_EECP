import type { SecurityEvent } from '@/src/domain';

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

type LoadEvents = (
  sessionId: string,
  query: { agent_id: string; event_type: string; limit: number; offset: number },
) => Promise<{ items: SecurityEvent[] }>;

/** One active request per modal scope; disposed requests cannot update another workstation. */
export function createUsbEventPoller(
  scope: UsbEventScope,
  load: LoadEvents,
  update: (state: UsbEventState) => void,
) {
  let disposed = false;
  let busy = false;
  let state: UsbEventState = { events: [], loading: false, error: null };
  return {
    async refresh(): Promise<void> {
      if (disposed || busy) return;
      busy = true;
      state = { ...state, loading: true };
      update(state);
      try {
        const page = await load(scope.sessionId, {
          agent_id: scope.agentId, event_type: 'DEVICE_EVENT', limit: 100, offset: 0,
        });
        if (disposed) return;
        state = { events: scopedUsbEvents(page.items, scope), loading: false, error: null };
      } catch (error) {
        if (disposed) return;
        const status = (error as { statusCode?: number; status?: number })?.statusCode
          ?? (error as { status?: number })?.status;
        state = {
          events: [], loading: false,
          error: status === 403
            ? 'Bạn không có quyền xem sự kiện USB của máy trạm này.'
            : 'Không tải được sự kiện USB. Hãy làm mới để kiểm tra lại kết nối.',
        };
      } finally {
        busy = false;
        if (!disposed) update(state);
      }
    },
    dispose() { disposed = true; },
  };
}
