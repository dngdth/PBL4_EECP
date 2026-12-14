import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/src/shared/api/client';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';
import { frameTimeOffset, frameTimingLabel } from './screen-evidence-time';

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

const labels: Record<string, string> = {
  capturing: 'Đang thu ảnh', ready: 'Còn trong RAM client', uploading: 'Đang chuyển ảnh',
  available: 'Đã lưu ảnh', uploaded: 'Đã lưu ảnh', expired: 'Đã hết hạn',
  unavailable: 'Không lấy được ảnh',
};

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
      cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error(`Không tải được ảnh (${response.status})`);
      const blob = await response.blob();
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [frame.url]);
  return <div className="space-y-2">
    <p className="text-xs text-text-muted">
      Chụp lúc {new Date(frame.captured_at).toLocaleString('vi-VN')} · {frame.width} × {frame.height}
      {' · '}{frameTimingLabel(frame)}
      {frame.event_occurred_at && <> · Sự kiện lúc {
        new Date(frame.event_occurred_at).toLocaleString('vi-VN')
      }</>}
      {frame.event_received_at && <> · Agent nhận lúc {
        new Date(frame.event_received_at).toLocaleString('vi-VN')
      }</>}
      {frameTimeOffset(frame) && <> · {frameTimeOffset(frame)}</>}
    </p>
    {error && <p role="alert" className="text-error text-xs">{error}</p>}
    {url ? <a href={url} target="_blank" rel="noreferrer" aria-label="Mở ảnh kích thước đầy đủ">
      <img src={url} alt={`Màn hình được chụp lúc ${frame.captured_at}`}
        className="max-h-96 max-w-full mx-auto rounded border border-border" />
    </a> : !error && <p className="text-xs text-text-muted">Đang tải ảnh…</p>}
  </div>;
}

interface ScreenEvidencePanelProps {
  sessionId: string;
  agentId?: string;
  agentIds?: string[];
  evidenceId?: string;
  allowCapture?: boolean;
}

export function ScreenEvidencePanel({
  sessionId, agentId, agentIds = [], evidenceId, allowCapture = true,
}: ScreenEvidencePanelProps) {
  const scope = JSON.stringify([sessionId, agentId, evidenceId]);
  const [filter, setFilter] = useState<{ scope: string; agent: string }>();
  const agent = agentId || (filter?.scope === scope ? filter.agent : '');
  return <section className="border border-border rounded p-3 space-y-3 bg-surface">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold text-sm">Ảnh màn hình và bằng chứng</h3>
      {!agentId && agentIds.length > 0 && <label className="text-xs block">
        Máy cần chụp{' '}
        <select value={agent} className="border border-border rounded p-1 bg-surface"
          onChange={event => setFilter({ scope, agent: event.target.value })}>
          <option value="">Tất cả máy</option>
          {agentIds.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
    </div>
    <p className="text-xs text-text-muted">Ảnh được chụp tại thời điểm ghi bên dưới. Không phải video trực tiếp.</p>
    <div className="space-y-3" key={JSON.stringify([sessionId, agent, evidenceId])}>
      <ScreenEvidenceView
        sessionId={sessionId}
        agent={agent}
        evidenceId={evidenceId}
        allowCapture={allowCapture}
      />
    </div>
  </section>;
}

function ScreenEvidenceView({
  sessionId, evidenceId, allowCapture, agent,
}: Pick<ScreenEvidencePanelProps, 'sessionId' | 'evidenceId' | 'allowCapture'> & { agent: string }) {
  const [items, setItems] = useState<Evidence[]>([]);
  const [selectedId, setSelectedId] = useState(evidenceId || '');
  const [frameIndex, setFrameIndex] = useState(0);
  const [pending, setPending] = useState<CaptureRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const refreshOrder = useRef({ started: 0, finished: 0 });
  const refresh = useCallback(async () => {
    const order = refreshOrder.current;
    const request = ++order.started;
    try {
      const values = await apiClient<Evidence[]>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/screen/evidence`,
        { params: { agent_id: agent || undefined, evidence_id: evidenceId } },
      );
      if (request < order.finished) return;
      order.finished = request;
      setItems(values.filter((value) => (
        (!agent || value.agent_id === agent) && (!evidenceId || value.id === evidenceId)
      )));
      setListError('');
    } catch (error: any) {
      if (request < order.finished) return;
      order.finished = request;
      setListError(error.message);
    }
  }, [sessionId, agent, evidenceId]);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 20000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  useRealtimeRefresh(refresh, ['sessions']);
  useEffect(() => {
    if (!pending || !['capturing', 'uploading'].includes(pending.status)) return;
    let active = true;
    let timer: number;
    async function update() {
      try {
        const value = await apiClient<CaptureRequest>(`/api/v1/screen/requests/${pending.id}`);
        if (!active) return;
        setPending(value);
        if (value.response?.evidence_id) setSelectedId(value.response.evidence_id);
        setError('');
        refresh();
        if (!['capturing', 'uploading'].includes(value.status)) return;
      } catch (error: any) { if (active) setError(error.message); }
      if (active) timer = window.setTimeout(update, 1500);
    }
    timer = window.setTimeout(update, 1500);
    return () => { active = false; window.clearTimeout(timer); };
  }, [pending?.id, pending?.status, refresh]);
  const selected = items.find(value => value.id === selectedId) || items[0];
  const frame = selected?.frames[Math.min(frameIndex, Math.max(0, selected.frames.length - 1))];
  const capture = async (mode: 'SNAPSHOT' | 'REPLAY') => {
    const target = mode === 'REPLAY' ? selected?.agent_id : agent;
    if (!target) return;
    setBusy(true); setError(''); setFrameIndex(0);
    try {
      const value = await apiClient<CaptureRequest>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(target)}/screen/requests`,
        { method: 'POST', body: JSON.stringify({
          mode, ...(mode === 'REPLAY' ? { evidence_id: selected?.id } : {}),
        }) },
      );
      setPending(value);
      if (value.response?.evidence_id) setSelectedId(value.response.evidence_id);
      refresh();
    } catch (error: any) { setError(error.message); }
    finally { setBusy(false); }
  };
  const waiting = busy || Boolean(pending && ['capturing', 'uploading'].includes(pending.status));
  return <>
    <div className="flex flex-wrap gap-2 text-xs">
      <button type="button" className="text-primary underline" onClick={refresh}>Làm mới</button>
      {allowCapture && <button type="button" disabled={!agent || waiting}
        className="border border-border rounded px-2 py-1 disabled:opacity-40"
        onClick={() => capture('SNAPSHOT')}>Yêu cầu ảnh hiện tại{agent && ` · ${agent}`}</button>}
      {allowCapture && <button type="button" disabled={!selected?.replay_available || waiting}
        className="border border-border rounded px-2 py-1 disabled:opacity-40"
        onClick={() => capture('REPLAY')}>Lấy ảnh trước / sau sự kiện</button>}
    </div>
    {pending && <p role="status" className="text-xs">{
      labels[pending.status] || pending.status
    }{pending.response?.reason && ` · ${pending.response.reason}`}</p>}
    {error && <p role="alert" className="text-error text-xs">{error}</p>}
    {listError && <p role="alert" className="text-error text-xs">{listError}</p>}
    {items.length > 0 ? <>
      <label className="text-xs block">Bằng chứng{' '}
        <select value={selected?.id || ''} className="border border-border rounded p-1 bg-surface max-w-full"
          onChange={event => { setSelectedId(event.target.value); setFrameIndex(0); }}>
          {items.map(item => <option key={item.id} value={item.id}>
            {item.agent_id} · {item.event_id || 'Theo yêu cầu'} · {labels[item.status] || item.status}
          </option>)}
        </select>
      </label>
      {selected?.reason && <p className="text-xs text-warning-dark">{selected.reason}</p>}
      {selected && <p className="text-xs text-text-muted font-mono break-all">{selected.id}</p>}
      {selected?.event_ids && selected.event_ids.length > 1 && <details className="text-xs">
        <summary>Cùng bộ ảnh: {selected.event_ids.length} sự kiện riêng biệt</summary>
        <ul className="font-mono break-all">
          {selected.event_ids.map(id => <li key={id}>{id}</li>)}
        </ul>
      </details>}
      {frame ? <>
        <EvidenceImage frame={frame} />
        {selected.frames.length > 1 && <label className="block text-xs">
          Ảnh {Math.min(frameIndex + 1, selected.frames.length)} / {selected.frames.length}
          <input type="range" min={0} max={selected.frames.length - 1}
            value={Math.min(frameIndex, selected.frames.length - 1)} className="w-full"
            aria-label="Chọn ảnh trước hoặc sau sự kiện"
            onChange={event => setFrameIndex(Number(event.target.value))} />
        </label>}
      </> : <p className="text-xs text-text-muted">{labels[selected?.status || 'unavailable']}</p>}
    </> : <p className="text-xs text-text-muted">Chưa có ảnh bằng chứng được ghi nhận.</p>}
  </>;
}
