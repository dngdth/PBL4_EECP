import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, History, RefreshCw, AlertCircle, ImageOff } from 'lucide-react';
import { apiClient } from '@/src/shared/api/client';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';
import { formatDateTime } from '@/src/shared/lib/formatters';
import { frameTimeOffset, frameTimingLabel } from './screen-evidence-time';
import { canReplayEvidenceItem, filterEvidenceForScope } from './screen-evidence-guard';

interface Frame {
  frame_id: string;
  evidence_id: string;
  captured_at: string;
  event_occurred_at?: string;
  event_received_at?: string;
  kind: 'context' | 'event_context' | 'trigger' | 'snapshot';
  width: number;
  height: number;
  url: string;
}

interface Evidence {
  id: string;
  agent_id: string;
  event_id?: string;
  event_ids?: string[];
  status: string;
  reason?: string;
  replay_available: boolean;
  frames: Frame[];
}

interface CaptureRequest {
  id: string;
  status: string;
  response?: { reason?: string; evidence_id?: string };
}

const STATUS_LABELS: Record<string, string> = {
  capturing: 'Đang chụp ảnh',
  ready: 'Ảnh đang chờ gửi từ máy trạm',
  uploading: 'Đang tải ảnh lên máy chủ',
  available: 'Đã lưu ảnh',
  uploaded: 'Đã lưu ảnh',
  expired: 'Ảnh đã hết hạn lưu trữ',
  unavailable: 'Không có ảnh khả dụng',
};

function describeEvidenceOption(item: Evidence, index: number): string {
  const firstFrame = item.frames[0];
  const timeText = firstFrame?.event_occurred_at
    ? formatDateTime(firstFrame.event_occurred_at)
    : firstFrame?.captured_at
      ? formatDateTime(firstFrame.captured_at)
      : '';
  const typeLabel = item.event_id ? 'Bằng chứng sự kiện' : 'Ảnh chụp theo yêu cầu';
  const statusLabel = STATUS_LABELS[item.status] || item.status;
  return `${item.agent_id} · ${typeLabel} #${index + 1}${timeText ? ` (${timeText})` : ''} · ${statusLabel}`;
}

function EvidenceImage({ frame }: { frame: Frame }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setUrl(undefined);
    setError('');
    const token = sessionStorage.getItem('eecp_access_token');
    fetch(frame.url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Không tải được ảnh (${response.status})`);
        const blob = await response.blob();
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob);
          setUrl(objectUrl);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [frame.url]);

  const offsetText = frameTimeOffset(frame);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs bg-surface-subtle border border-border-subtle rounded px-3 py-2">
        <span className="font-semibold text-primary-dark bg-primary-soft border border-primary/25 px-1.5 py-0.5 rounded text-[11px]">
          {frameTimingLabel(frame)}
        </span>
        <span className="text-text-muted">
          Chụp lúc <strong className="font-mono text-text">{formatDateTime(frame.captured_at)}</strong>
        </span>
        <span className="text-text-muted">
          {frame.width} × {frame.height}
        </span>
        {frame.event_occurred_at && (
          <span className="text-text-muted">
            Sự kiện lúc <strong className="font-mono text-text">{formatDateTime(frame.event_occurred_at)}</strong>
          </span>
        )}
        {frame.event_received_at && (
          <span className="text-text-muted">
            Agent nhận lúc <strong className="font-mono text-text">{formatDateTime(frame.event_received_at)}</strong>
          </span>
        )}
        {offsetText && <span className="font-semibold text-text">{offsetText}</span>}
      </div>

      {error && (
        <div role="alert" className="p-2.5 rounded bg-error-soft border border-error/30 text-error-dark text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label="Mở ảnh kích thước đầy đủ"
          className="block bg-surface-subtle border border-border rounded p-2"
        >
          <img
            src={url}
            alt={`Màn hình được chụp lúc ${frame.captured_at}`}
            className="max-h-96 max-w-full mx-auto rounded"
          />
        </a>
      ) : (
        !error && (
          <div className="p-6 text-center bg-surface-subtle border border-border rounded text-xs text-text-muted">
            Đang tải ảnh bằng chứng…
          </div>
        )
      )}
    </div>
  );
}

export function ScreenEvidencePanel({
  sessionId,
  agentId,
  agentIds = [],
  evidenceId,
  allowCapture = true,
  onCountChange,
}: {
  sessionId: string;
  agentId?: string;
  agentIds?: string[];
  evidenceId?: string;
  allowCapture?: boolean;
  onCountChange?: (count: number | null) => void;
}) {
  const [agent, setAgent] = useState(agentId || '');
  const [items, setItems] = useState<Evidence[]>([]);
  const [selectedId, setSelectedId] = useState(evidenceId || '');
  const [frameIndex, setFrameIndex] = useState(0);
  const [pending, setPending] = useState<CaptureRequest>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const refreshRequestIdRef = useRef(0);
  const captureRequestIdRef = useRef(0);

  const resetViewState = useCallback(() => {
    refreshRequestIdRef.current += 1;
    captureRequestIdRef.current += 1;
    setBusy(false);
    setSelectedId(evidenceId || '');
    setItems([]);
    setPending(undefined);
    setFrameIndex(0);
    setError('');
    setForbidden(false);
    setLoading(true);
    if (!evidenceId) {
      onCountChange?.(null);
    }
  }, [evidenceId, onCountChange]);

  useEffect(() => {
    // Invalidate any in-flight responses when parent session/agent/evidence props change
    setAgent(agentId || '');
    resetViewState();
  }, [agentId, evidenceId, sessionId, resetViewState]);

  const refresh = useCallback(async () => {
    const reqId = ++refreshRequestIdRef.current;
    try {
      const values = await apiClient<Evidence[]>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/screen/evidence`,
        { params: { agent_id: agent || undefined } },
      );
      if (reqId !== refreshRequestIdRef.current) return;
      const next = filterEvidenceForScope(values, agent, evidenceId);
      setItems(next);
      setForbidden(false);
      if (!evidenceId) {
        onCountChange?.(next.length);
      }
      setError('');
    } catch (err: any) {
      if (reqId !== refreshRequestIdRef.current) return;
      // Clear stale items so evidence from a previously selected machine NEVER lingers
      setItems([]);
      setPending(undefined);
      if (!evidenceId) {
        onCountChange?.(null);
      }
      const status = err?.statusCode ?? err?.status;
      if (status === 403) {
        setForbidden(true);
        throw new Error('Bạn không có quyền xem ảnh bằng chứng của máy trạm này.');
      }
      setForbidden(false);
      throw err;
    } finally {
      if (reqId === refreshRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [sessionId, agent, evidenceId, onCountChange]);

  useEffect(() => {
    let active = true;
    const update = async () => {
      try {
        if (active) await refresh();
      } catch (err: any) {
        if (active) {
          setError(err.message);
          setLoading(false);
        }
      }
    };
    update();
    const timer = window.setInterval(update, 20000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useRealtimeRefresh(() => {
    refresh().catch((err: any) => setError(err.message));
  }, ['sessions']);

  useEffect(() => {
    if (!pending || !['capturing', 'uploading'].includes(pending.status)) return;
    let active = true;
    const timer = window.setInterval(async () => {
      try {
        const value = await apiClient<CaptureRequest>(`/api/v1/screen/requests/${pending.id}`);
        if (active) {
          setPending(value);
          if (value.response?.evidence_id) setSelectedId(value.response.evidence_id);
          await refresh();
        }
      } catch (err: any) {
        if (active) setError(err.message);
      }
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pending?.id, pending?.status, refresh]);

  const selected = items.find((value) => value.id === selectedId) || items[0];
  const canReplaySelected = Boolean(
    selected?.replay_available && (!agent || selected.agent_id === agent),
  );
  const frame = selected?.frames[Math.min(frameIndex, Math.max(0, selected.frames.length - 1))];

  const capture = async (mode: 'SNAPSHOT' | 'REPLAY') => {
    const target = mode === 'REPLAY' ? selected?.agent_id : agent;
    if (!target) return;
    if (mode === 'REPLAY' && agent && target !== agent) return;
    const reqId = ++captureRequestIdRef.current;
    setBusy(true);
    setError('');
    setFrameIndex(0);
    try {
      const value = await apiClient<CaptureRequest>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(target)}/screen/requests`,
        {
          method: 'POST',
          body: JSON.stringify({
            mode,
            ...(mode === 'REPLAY' ? { evidence_id: selected?.id } : {}),
          }),
        },
      );
      if (reqId !== captureRequestIdRef.current) return;
      setPending(value);
      if (value.response?.evidence_id) setSelectedId(value.response.evidence_id);
    } catch (err: any) {
      if (reqId !== captureRequestIdRef.current) return;
      setError(err.message);
    } finally {
      if (reqId === captureRequestIdRef.current) {
        setBusy(false);
      }
    }
  };

  const waiting = busy || Boolean(pending && ['capturing', 'uploading'].includes(pending.status));
  const actionsDisabled = loading || forbidden || Boolean(error) || waiting;
  const canReplay = canReplayEvidenceItem({
    selected,
    agent,
    loading,
    forbidden,
    error,
    waiting,
  });

  return (
    <section className="border border-border rounded-lg p-4 space-y-3 bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold text-sm text-text">
            Ảnh màn hình &amp; bằng chứng
          </h3>
          <p className="text-xs text-text-muted mt-0.5">
            Ảnh được chụp tại thời điểm ghi nhận bên dưới. Không phải video trực tiếp.
          </p>
        </div>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs font-semibold text-primary-dark hover:underline cursor-pointer"
          onClick={() => refresh().catch((err) => setError(err.message))}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Làm mới
        </button>
      </div>

      {!agentId && agentIds.length > 0 && (
        <label className="text-xs flex flex-wrap items-center gap-2">
          <span className="text-text-muted font-medium">Lọc theo máy trạm:</span>
          <select
            value={agent}
            aria-label="Chọn máy trạm xem ảnh bằng chứng"
            className="border border-border rounded-md px-2.5 py-1.5 bg-surface text-xs"
            onChange={(event) => {
              // Immediately isolate view state and invalidate in-flight requests for previous machine
              setAgent(event.target.value);
              resetViewState();
            }}
          >
            <option value="">Tất cả máy</option>
            {agentIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
      )}

      {allowCapture && (
        <div className="flex flex-wrap gap-2 text-xs">
          <button
            type="button"
            disabled={!agent || actionsDisabled}
            className="inline-flex items-center gap-1.5 border border-border bg-surface hover:bg-surface-subtle rounded-md px-3 py-1.5 font-medium disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
            onClick={() => capture('SNAPSHOT')}
          >
            <Camera className="w-3.5 h-3.5 text-primary-dark" />
            <span>Yêu cầu ảnh hiện tại{agent ? ` · ${agent}` : ''}</span>
          </button>
          <button
            type="button"
            disabled={!canReplay}
            className="inline-flex items-center gap-1.5 border border-border bg-surface hover:bg-surface-subtle rounded-md px-3 py-1.5 font-medium disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed transition-colors"
            onClick={() => capture('REPLAY')}
          >
            <History className="w-3.5 h-3.5 text-primary-dark" />
            <span>Lấy ảnh trước / sau sự kiện</span>
          </button>
        </div>
      )}

      {pending && (
        <p role="status" className="text-xs bg-primary-soft/60 border border-primary/25 text-primary-dark px-2.5 py-1.5 rounded">
          {STATUS_LABELS[pending.status] || pending.status}
          {pending.response?.reason && ` · ${pending.response.reason}`}
        </p>
      )}

      {error && (
        <div role="alert" className="p-2.5 bg-error-soft border border-error/30 rounded text-error-dark text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="p-6 text-center text-xs text-text-muted bg-surface-subtle border border-border rounded">
          Đang tải danh sách bằng chứng…
        </div>
      ) : items.length > 0 ? (
        <div className="space-y-3">
          <label className="text-xs block space-y-1">
            <span className="text-text-muted font-medium">Chọn bộ ảnh bằng chứng:</span>
            <select
              value={selected?.id || ''}
              className="w-full border border-border rounded px-2 py-1.5 bg-surface text-xs"
              onChange={(event) => {
                setSelectedId(event.target.value);
                setFrameIndex(0);
              }}
            >
              {items.map((item, idx) => (
                <option key={item.id} value={item.id}>
                  {describeEvidenceOption(item, idx)}
                </option>
              ))}
            </select>
          </label>

          {selected?.reason && (
            <p className="text-xs text-warning-dark bg-warning-soft/60 border border-warning/30 px-2.5 py-1.5 rounded">
              {selected.reason}
            </p>
          )}

          {frame ? (
            <>
              <EvidenceImage frame={frame} />
              {selected.frames.length > 1 && (
                <label className="block text-xs space-y-1">
                  <div className="flex items-center justify-between text-text-muted">
                    <span>
                      Khung hình <strong className="font-mono text-text">{Math.min(frameIndex + 1, selected.frames.length)} / {selected.frames.length}</strong>
                    </span>
                    <span className="text-[11px]">{frameTimingLabel(frame)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={selected.frames.length - 1}
                    value={Math.min(frameIndex, selected.frames.length - 1)}
                    className="w-full accent-primary"
                    aria-label="Chọn ảnh trước hoặc sau sự kiện"
                    onChange={(event) => setFrameIndex(Number(event.target.value))}
                  />
                </label>
              )}
            </>
          ) : (
            <div className="p-4 bg-surface-subtle border border-border rounded text-xs text-text-muted flex items-center gap-2">
              <ImageOff className="w-4 h-4 shrink-0" />
              <span>{STATUS_LABELS[selected?.status || 'unavailable'] || 'Không có ảnh khả dụng'}</span>
            </div>
          )}

          {selected && (
            <details className="text-[11px] text-text-muted border-t border-border-subtle pt-2">
              <summary className="cursor-pointer hover:text-text select-none">
                Thông tin kỹ thuật &amp; truy vết
              </summary>
              <div className="mt-1.5 p-2 bg-surface-subtle border border-border rounded font-mono break-all space-y-1">
                <div>evidence_id: <span className="text-text">{selected.id}</span></div>
                {selected.event_id && (
                  <div>event_id: <span className="text-text">{selected.event_id}</span></div>
                )}
                {selected.event_ids && selected.event_ids.length > 1 && (
                  <div>
                    <div>Các sự kiện dùng chung bộ ảnh ({selected.event_ids.length}):</div>
                    <ul className="list-disc pl-4 mt-0.5 space-y-0.5 text-text">
                      {selected.event_ids.map((id) => (
                        <li key={id}>{id}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}
        </div>
      ) : (
        <div className="p-4 text-center bg-surface-subtle border border-dashed border-border rounded text-xs text-text-muted flex items-center justify-center gap-2">
          <ImageOff className="w-4 h-4 text-text-subtle shrink-0" />
          <span>Chưa có ảnh bằng chứng.</span>
        </div>
      )}
    </section>
  );
}
