import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Usb } from 'lucide-react';
import type { SecurityEvent, SessionStatus } from '@/src/domain';
import { listSecurityEvents } from '@/src/features/exam-sessions/services/sessionApi';
import { classifySecurityEvent, extractEventEvidenceId, normalizeEventResult } from '@/src/features/alerts';
import { formatDateTime } from '@/src/shared/lib/formatters';
import { cn } from '@/src/shared/lib/cn';
import { createUsbEventPoller, scopedUsbEvents, type UsbEventState } from '../model/usbEvents';

interface UsbEventPanelProps extends UsbEventState {
  sessionId: string;
  agentId: string;
  sessionStatus?: SessionStatus;
  onRefresh: () => void;
  onSelectEvidence?: (id: string) => void;
}

/** Device metadata stays visible above screenshots, including when no image was captured. */
export function UsbEventPanel({
  sessionId, agentId, sessionStatus, events, loading, error, onRefresh, onSelectEvidence,
}: UsbEventPanelProps) {
  const scoped = scopedUsbEvents(events, { sessionId, agentId });
  return (
    <section aria-label={`Sự kiện USB của ${agentId}`} className="border border-border rounded-lg p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-text">
          <Usb className="h-4 w-4 text-primary" /> USB lưu trữ · {agentId}
        </h4>
        <button type="button" onClick={onRefresh} disabled={loading}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-primary disabled:opacity-50">
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          Làm mới USB
        </button>
      </div>
      {['FINISHED', 'RESTORING', 'NORMAL'].includes(sessionStatus || '') && (
        <p className="text-xs text-text-muted">
          Ca thi đã kết thúc: khung này hiển thị lịch sử USB của ca.
          USB cắm sau khi khôi phục cấu hình không thuộc ca thi này.
        </p>
      )}
      {error ? <p role="alert" className="text-xs text-error-dark">{error}</p>
        : loading && scoped.length === 0 ? <p role="status" className="text-xs text-text-muted">Đang tải sự kiện USB…</p>
          : scoped.length === 0 ? (
            <div className="text-xs text-text-muted space-y-1">
              <p>Chưa nhận được sự kiện USB từ {agentId}.</p>
              <p>Chưa có dữ liệu để xác nhận máy có cắm USB hay không. Kiểm tra Agent Service và kênh gửi sự kiện trên máy này.</p>
            </div>
          ) : (
            <div className="space-y-2" aria-live="polite">
              {scoped.slice(0, 5).map((event: SecurityEvent) => {
                const violation = classifySecurityEvent(event) === 'POLICY_VIOLATION';
                const evidenceId = extractEventEvidenceId(event);
                const name = typeof event.payload?.device_name === 'string'
                  ? event.payload.device_name : event.target;
                return (
                  <article key={event.event_id} className={cn('rounded-md border p-2.5 space-y-1',
                    violation ? 'bg-warning-soft border-warning/40' : 'bg-surface-subtle border-border-subtle')}>
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-semibold text-text">{normalizeEventResult(event).label}</p>
                      <time className="text-[11px] text-text-muted whitespace-nowrap">{formatDateTime(event.occurred_at)}</time>
                    </div>
                    {name && <p className="text-xs text-text break-all">{name}</p>}
                    {event.category === 'USB_STORAGE' && (
                      <p className="text-[11px] text-text-muted">
                        {event.payload?.policy_usb_deny === true ? 'Chính sách cấm USB lưu trữ.'
                          : event.payload?.policy_usb_deny === false ? 'Chính sách cho phép USB lưu trữ.'
                            : 'Chưa xác định chính sách USB.'}
                        {' '}Ghi nhận thiết bị; chưa xác minh đọc/ghi hay sao chép dữ liệu.
                      </p>
                    )}
                    {evidenceId && onSelectEvidence && (
                      <button type="button" onClick={() => onSelectEvidence(evidenceId)}
                        className="text-xs font-semibold text-primary hover:underline">Xem ảnh gắn với sự kiện USB</button>
                    )}
                  </article>
                );
              })}
              {scoped.length > 5 && <p className="text-[11px] text-text-muted">Đang hiển thị 5 sự kiện USB gần nhất.</p>}
            </div>
          )}
      <p className="text-[11px] text-text-muted">Tự cập nhật mỗi 5 giây khi mở tab Bằng chứng.</p>
    </section>
  );
}

export function WorkstationUsbEvents({
  sessionId, agentId, sessionStatus, active, onSelectEvidence,
}: { sessionId: string; agentId: string; sessionStatus?: SessionStatus; active: boolean; onSelectEvidence?: (id: string) => void }) {
  const [state, setState] = useState<UsbEventState>({ events: [], loading: true, error: null });
  const refreshRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!active) return;
    const poller = createUsbEventPoller({ sessionId, agentId }, listSecurityEvents, setState);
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
  return <UsbEventPanel {...state} sessionId={sessionId} agentId={agentId} sessionStatus={sessionStatus} onRefresh={refresh}
    onSelectEvidence={onSelectEvidence} />;
}
