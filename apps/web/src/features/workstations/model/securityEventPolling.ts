import type { SecurityEvent } from '@/src/domain';

export interface EventScope { sessionId: string; agentId: string }
export interface EventState { events: SecurityEvent[]; loading: boolean; error: string | null }
export type LoadEvents = (
  sessionId: string,
  query: { agent_id: string; event_type: string; limit: number; offset: number },
) => Promise<{ items: SecurityEvent[] }>;

/** One active request per scope; late responses cannot update another workstation. */
export function createSecurityEventPoller(
  scope: EventScope, load: LoadEvents, update: (state: EventState) => void,
  options: { eventTypes: string[]; select: (events: SecurityEvent[], scope: EventScope) => SecurityEvent[]; label: string },
) {
  let disposed = false;
  let busy = false;
  let state: EventState = { events: [], loading: false, error: null };
  return {
    async refresh(): Promise<void> {
      if (disposed || busy) return;
      busy = true;
      update({ ...state, loading: true });
      try {
        const pages = await Promise.all(options.eventTypes.map((eventType) => load(scope.sessionId, {
          agent_id: scope.agentId, event_type: eventType, limit: 100, offset: 0,
        })));
        if (disposed) return;
        state = { events: options.select(pages.flatMap((page) => page.items), scope), loading: false, error: null };
      } catch (error) {
        if (disposed) return;
        const status = (error as { statusCode?: number; status?: number })?.statusCode
          ?? (error as { status?: number })?.status;
        state = {
          events: [], loading: false,
          error: status === 403
            ? `Bạn không có quyền xem sự kiện ${options.label} của máy trạm này.`
            : `Không tải được sự kiện ${options.label}. Hãy làm mới để kiểm tra lại kết nối.`,
        };
      } finally {
        busy = false;
        if (!disposed) update(state);
      }
    },
    dispose() { disposed = true; },
  };
}
