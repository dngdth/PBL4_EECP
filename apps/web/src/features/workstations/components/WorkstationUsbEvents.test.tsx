import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SecurityEvent } from '@/src/domain';
import { normalizeSession } from '@/src/features/exam-sessions/mappers/sessionMapper';
import { WorkstationInspectModal } from './WorkstationInspectModal';
import { UsbEventPanel } from './WorkstationUsbEvents';

const event: SecurityEvent = {
  event_id: 'usb-1', session_id: 'SES-USB', agent_id: 'AGT-001',
  event_type: 'DEVICE_EVENT', category: 'USB_STORAGE', action: 'DETECTED', severity: 'WARNING',
  occurred_at: '2026-12-29T00:00:00Z',
  payload: { device_name: 'USB Mass Storage Device', policy_usb_deny: true, detection_kind: 'ARRIVAL' },
};

test('AGT-001 USB alert is visible without an image and cannot show another agent or session data', () => {
  const html = renderToStaticMarkup(<UsbEventPanel sessionId="SES-USB" agentId="AGT-001"
    events={[event,
      { ...event, event_id: 'other-agent', agent_id: 'AGT-002', payload: { device_name: 'SECRET-AGT2' } },
      { ...event, event_id: 'other-session', session_id: 'SES-OTHER', payload: { device_name: 'SECRET-SESSION' } },
    ]} loading={false} error={null} onRefresh={() => {}} />);
  assert.match(html, /Phát hiện cắm USB lưu trữ/);
  assert.match(html, /USB Mass Storage Device/);
  assert.match(html, /Chính sách cấm USB lưu trữ/);
  assert.match(html, /chưa xác minh đọc\/ghi hay sao chép/);
  assert.doesNotMatch(html, /SECRET-AGT2|SECRET-SESSION|Xem ảnh gắn với sự kiện USB/);
});

test('empty USB data states that no event was received rather than claiming no USB is connected', () => {
  const html = renderToStaticMarkup(<UsbEventPanel sessionId="SES-USB" agentId="AGT-001"
    events={[]} loading={false} error={null} onRefresh={() => {}} />);
  assert.match(html, /Chưa nhận được sự kiện USB từ AGT-001/);
  assert.match(html, /Chưa có dữ liệu để xác nhận/);
  assert.match(html, /Làm mới USB/);
});

test('finished-session USB panel explains that later connections are outside this exam history', () => {
  const html = renderToStaticMarkup(<UsbEventPanel sessionId="SES-USB" agentId="AGT-001"
    sessionStatus="FINISHED" events={[]} loading={false} error={null} onRefresh={() => {}} />);
  assert.match(html, /Ca thi đã kết thúc/);
  assert.match(html, /USB cắm sau khi khôi phục cấu hình không thuộc ca thi này/);
});

test('USB panel is placed above screenshot evidence in the workstation evidence tab', () => {
  const session = normalizeSession({
    id: 'SES-USB', status: 'RUNNING', agents: [{ id: 'AGT-001', presence_health: 'ONLINE' }],
    workstations: { 'AGT-001': { readiness: 'UNKNOWN' } },
  });
  const html = renderToStaticMarkup(<WorkstationInspectModal isOpen onClose={() => {}}
    workstation={session.workstations[0]} sessionId="SES-USB" sessionStatus="RUNNING"
    initialTab="evidence" />);
  const usbIndex = html.indexOf('USB lưu trữ');
  const processIndex = html.indexOf('Ứng dụng bị cấm');
  const imageIndex = html.indexOf('Ảnh màn hình');
  assert.ok(usbIndex >= 0 && imageIndex > usbIndex);
  assert.ok(processIndex >= 0 && imageIndex > processIndex);
});
