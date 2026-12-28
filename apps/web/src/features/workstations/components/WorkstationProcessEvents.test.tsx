import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SecurityEvent } from '@/src/domain';
import { ProcessEventPanel } from './WorkstationProcessEvents';

test('process alerts show application names and truthful outcomes without requiring screenshots', () => {
  const events: SecurityEvent[] = ['DETECTED', 'BLOCKED', 'FAILED', 'QUERY_FAILED'].map((action, index) => ({
    event_id: String(index), session_id: 'SES-1', agent_id: 'AGT-001',
    event_type: index ? 'ENFORCEMENT_ACTION' : 'FORBIDDEN_PROCESS_DETECTED',
    category: 'FORBIDDEN_PROCESS', action, severity: 'WARNING',
    occurred_at: '2026-12-29T00:00:00Z', payload: { process_name: index ? 'codex.exe' : 'zalo.exe' },
  }));
  const html = renderToStaticMarkup(<ProcessEventPanel sessionId="SES-1" agentId="AGT-001"
    events={events} loading={false} error={null} onRefresh={() => {}} />);
  for (const text of ['zalo.exe', 'codex.exe', 'Phát hiện ứng dụng bị cấm', 'Đã đóng ứng dụng',
    'Không chặn được ứng dụng', 'Không kiểm tra được ứng dụng', 'Tự cập nhật mỗi 5 giây']) {
    assert.ok(html.includes(text), text);
  }
});
