import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, RefreshCw } from 'lucide-react';
import type { SessionStatus } from '@/src/domain';
import { listSecurityEvents } from '@/src/features/exam-sessions/services/sessionApi';
import { normalizeEventResult } from '@/src/features/alerts';
import { formatDateTime } from '@/src/shared/lib/formatters';
import { createProcessEventPoller, scopedProcessEvents } from '../model/processEvents';
import type { EventState } from '../model/securityEventPolling';

interface Props extends EventState {
  sessionId: string; agentId: string; sessionStatus?: SessionStatus; onRefresh: () => void;
}

export function ProcessEventPanel({ sessionId, agentId, sessionStatus, events, loading, error, onRefresh }: Props) {
  const scoped = scopedProcessEvents(events, { sessionId, agentId });
  return (
    <section aria-label={`Ứng dụng bị cấm của ${agentId}`} className="border border-border rounded-lg p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-text">
          <AppWindow className="h-4 w-4 text-primary" /> Ứng dụng bị cấm · {agentId}
        </h4>
        <button type="button" disabled={loading} onClick={onRefresh}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary disabled:opacity-50">
          <RefreshCw className="h-3.5 w-3.5" /> Làm mới ứng dụng
        </button>
      </div>
      {['FINISHED', 'RESTORING', 'NORMAL'].includes(sessionStatus || '') && (
        <p className="text-xs text-text-muted">Ca thi đã kết thúc: đang hiển thị lịch sử ứng dụng của ca.</p>
      )}
      {error ? <p role="alert" className="text-xs text-error-dark">{error}</p>
        : loading && scoped.length === 0 ? <p role="status" className="text-xs text-text-muted">Đang tải sự kiện ứng dụng…</p>
          : scoped.length === 0 ? <p className="text-xs text-text-muted">Chưa nhận được sự kiện ứng dụng bị cấm từ {agentId}.</p>
            : <div className="space-y-2" aria-live="polite">
              {scoped.slice(0, 5).map((event) => (
                <article key={event.event_id} className="rounded-md border border-warning/40 bg-warning-soft p-2.5 space-y-1">
                  <div className="flex justify-between gap-2">
                    <p className="text-xs font-semibold text-text break-all">
                      {event.process_name || (typeof event.payload?.process_name === 'string'
                        ? event.payload.process_name : event.target || 'Ứng dụng chưa rõ tên')}
                    </p>
                    <time className="text-[11px] text-text-muted whitespace-nowrap">{formatDateTime(event.occurred_at)}</time>
                  </div>
                  <p className="text-xs text-text">{normalizeEventResult(event).label}</p>
                </article>
              ))}
              {scoped.length > 5 && <p className="text-[11px] text-text-muted">Đang hiển thị 5 sự kiện ứng dụng gần nhất.</p>}
            </div>}
      <p className="text-[11px] text-text-muted">Tự cập nhật mỗi 5 giây khi mở tab Bằng chứng.</p>
    </section>
  );
}

export function WorkstationProcessEvents({ sessionId, agentId, sessionStatus, active }: {
  sessionId: string; agentId: string; sessionStatus?: SessionStatus; active: boolean;
}) {
  const [state, setState] = useState<EventState>({ events: [], loading: true, error: null });
  const refreshRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!active) return;
    const poller = createProcessEventPoller({ sessionId, agentId }, listSecurityEvents, setState);
    const refresh = () => { void poller.refresh(); };
    refreshRef.current = refresh;
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      clearInterval(timer);
      poller.dispose();
      if (refreshRef.current === refresh) refreshRef.current = null;
    };
  }, [sessionId, agentId, active]);
  const refresh = useCallback(() => refreshRef.current?.(), []);
  return <ProcessEventPanel {...state} sessionId={sessionId} agentId={agentId}
    sessionStatus={sessionStatus} onRefresh={refresh} />;
}
