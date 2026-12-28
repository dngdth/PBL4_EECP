import assert from 'node:assert/strict';
import test from 'node:test';

import type { SecurityEvent } from '@/src/domain';
import {
  classifySecurityEvent,
  countEventsByAgent,
  describeSecurityEventKind,
  groupSecurityEvents,
  mergeSecurityEvents,
  normalizeEventResult,
  summarizeSecurityEvents,
} from './eventGrouping';

function makeEvent(overrides: Partial<SecurityEvent> = {}): SecurityEvent {
  return {
    event_id: overrides.event_id || 'evt-1',
    session_id: 'SES-1',
    agent_id: 'AGT-001',
    event_type: 'ENFORCEMENT_ACTION',
    severity: 'WARNING',
    category: 'FORBIDDEN_PROCESS',
    action: 'BLOCKED',
    occurred_at: '2026-12-20T09:00:00Z',
    payload: {},
    ...overrides,
  };
}

test('USB presence under deny policy is an alert without claiming access was blocked or files copied', () => {
  const event = makeEvent({
    event_type: 'DEVICE_EVENT', category: 'USB_STORAGE', action: 'DETECTED',
    payload: { policy_usb_deny: true, detection_kind: 'ARRIVAL', access_verified: false },
  });
  assert.equal(classifySecurityEvent(event), 'POLICY_VIOLATION');
  assert.equal(describeSecurityEventKind(event), 'USB lưu trữ xuất hiện khi chính sách đang cấm');
  assert.deepEqual(normalizeEventResult(event), {
    code: 'DETECTED', label: 'Phát hiện cắm USB lưu trữ',
  });
  const summary = summarizeSecurityEvents([event]);
  assert.equal(summary.policy_violation_count, 1);
  assert.equal(summary.blocked_count, 0);
});

test('allowed USB and removal are informational; initially present USB is not called a new plug-in', () => {
  const initial = makeEvent({
    event_type: 'DEVICE_EVENT', category: 'USB_STORAGE', action: 'DETECTED', severity: 'INFO',
    payload: { policy_usb_deny: false, detection_kind: 'INITIAL_INVENTORY' },
  });
  assert.equal(classifySecurityEvent(initial), 'SYSTEM_INFO');
  assert.equal(normalizeEventResult(initial).label, 'USB đang kết nối khi bắt đầu giám sát');
  const removed = { ...initial, action: 'REMOVED', payload: { policy_usb_deny: true } };
  assert.equal(classifySecurityEvent(removed), 'SYSTEM_INFO');
  assert.equal(normalizeEventResult(removed).code, 'REMOVED');
  assert.equal(normalizeEventResult(removed).label, 'Đã rút USB lưu trữ');
});

test('USB enumeration failure remains a technical alert rather than a USB policy violation', () => {
  const event = makeEvent({
    event_type: 'DEVICE_EVENT', category: 'USB_MONITOR', action: 'QUERY_FAILED',
  });
  assert.equal(classifySecurityEvent(event), 'TECHNICAL_ALERT');
  assert.equal(describeSecurityEventKind(event), 'Giám sát thiết bị USB');
  assert.equal(normalizeEventResult(event).label, 'Không đọc được thiết bị USB');
});

test('groups repeated identical events without merging distinct agents, types, or results', () => {
  const events: SecurityEvent[] = [
    makeEvent({ event_id: '1', agent_id: 'AGT-001', category: 'FORBIDDEN_PROCESS', enforcement_result: 'BLOCKED' }),
    makeEvent({ event_id: '2', agent_id: 'AGT-001', category: 'FORBIDDEN_PROCESS', enforcement_result: 'BLOCKED', occurred_at: '2026-12-20T09:01:00Z' }),
    makeEvent({ event_id: '3', agent_id: 'AGT-001', category: 'FORBIDDEN_PROCESS', enforcement_result: 'FAILED' }),
    makeEvent({ event_id: '4', agent_id: 'AGT-002', category: 'FORBIDDEN_PROCESS', enforcement_result: 'BLOCKED' }),
    makeEvent({ event_id: '5', agent_id: 'AGT-001', event_type: 'NETWORK_ATTEMPT', category: 'DOMAIN', enforcement_result: 'BLOCKED' }),
  ];

  const groups = groupSecurityEvents(events);
  assert.equal(groups.length, 4);

  const blockedAgt1 = groups.find((g) => g.agent_id === 'AGT-001' && g.category === 'FORBIDDEN_PROCESS' && g.result_code === 'BLOCKED');
  assert.ok(blockedAgt1);
  assert.equal(blockedAgt1.count, 2);
  assert.equal(blockedAgt1.latest_occurred_at, '2026-12-20T09:01:00Z');
  // Original raw events must be preserved without loss
  assert.deepEqual(blockedAgt1.events.map((e) => e.event_id), ['2', '1']);
});

test('distinguishes technical alerts, policy violations, and system info accurately', () => {
  assert.equal(
    classifySecurityEvent(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'FIREWALL_INTEGRITY' })),
    'TECHNICAL_ALERT',
  );
  assert.equal(
    classifySecurityEvent(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'USB_INTEGRITY', action: 'CONFIG_CHANGED' })),
    'TECHNICAL_ALERT',
  );
  assert.equal(
    classifySecurityEvent(makeEvent({ event_type: 'FORBIDDEN_PROCESS_DETECTED', category: 'FORBIDDEN_PROCESS' })),
    'POLICY_VIOLATION',
  );
  // DNS audit OBSERVED must NOT be classified as a confirmed policy violation
  assert.equal(
    classifySecurityEvent(makeEvent({ event_type: 'POLICY_VIOLATION', category: 'PROHIBITED_WEBSITE', action: 'OBSERVED' })),
    'SYSTEM_INFO',
  );
  assert.equal(
    classifySecurityEvent(makeEvent({ event_type: 'USER_SESSION_CHANGED', severity: 'INFO', category: 'WINDOWS_SESSION' })),
    'SYSTEM_INFO',
  );
});

test('computes honest totals from full list and flags partial backend pages', () => {
  const events: SecurityEvent[] = Array.from({ length: 120 }, (_, i) =>
    makeEvent({
      event_id: `evt-${i}`,
      agent_id: `AGT-${String((i % 6) + 1).padStart(3, '0')}`,
      enforcement_result: i % 3 === 0 ? 'BLOCKED' : i % 3 === 1 ? 'FAILED' : '',
      action: i % 3 === 2 ? '' : 'BLOCKED',
    }),
  );

  const fullSummary = summarizeSecurityEvents(events);
  assert.equal(fullSummary.loaded_count, 120);
  assert.equal(fullSummary.total_count, 120);
  assert.equal(fullSummary.is_partial, false);
  assert.equal(fullSummary.affected_workstation_count, 6);
  assert.equal(fullSummary.blocked_count, 40);
  assert.equal(fullSummary.failed_count, 40);
  assert.equal(fullSummary.unknown_result_count, 40);

  const partialSummary = summarizeSecurityEvents(events, 540);
  assert.equal(partialSummary.loaded_count, 120);
  assert.equal(partialSummary.total_count, 540);
  assert.equal(partialSummary.is_partial, true);
});

test('handles 1000 events cleanly and counts per agent accurately', () => {
  const events: SecurityEvent[] = Array.from({ length: 1000 }, (_, i) =>
    makeEvent({
      event_id: `bulk-${i}`,
      agent_id: `AGT-${String((i % 10) + 1).padStart(3, '0')}`,
      severity: i % 10 === 0 ? 'CRITICAL' : 'WARNING',
      occurred_at: new Date(Date.UTC(2026, 11, 20, 9, 0, i)).toISOString(),
    }),
  );

  const groups = groupSecurityEvents(events);
  assert.equal(groups.length, 10);
  const sumCounts = groups.reduce((acc, g) => acc + g.count, 0);
  assert.equal(sumCounts, 1000);

  const perAgent = countEventsByAgent(events);
  assert.equal(perAgent['AGT-001'].total, 100);
  assert.equal(perAgent['AGT-001'].critical, 100);
  assert.equal(perAgent['AGT-002'].warning, 100);
});

test('normalizes event results contextually in natural Vietnamese', () => {
  assert.equal(
    normalizeEventResult(makeEvent({ category: 'FORBIDDEN_PROCESS', enforcement_result: 'FAILED' })).label,
    'Không chặn được ứng dụng',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ category: 'FORBIDDEN_PROCESS', enforcement_result: 'BLOCKED' })).label,
    'Đã đóng ứng dụng',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'NETWORK_ATTEMPT', category: 'DOMAIN', enforcement_result: 'FAILED' })).label,
    'Không chặn được truy cập',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'NETWORK_ATTEMPT', category: 'DOMAIN', enforcement_result: 'BLOCKED' })).label,
    'Đã chặn truy cập',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'FIREWALL_INTEGRITY', recovery_status: 'RECOVERY_FAILED' })).label,
    'Không khôi phục được cấu hình',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'FIREWALL_INTEGRITY', recovery_status: 'RECOVERY_SUCCEEDED' })).label,
    'Đã khôi phục cấu hình',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'USB_INTEGRITY', action: 'CONFIG_CHANGED' })).label,
    'Cấu hình bị thay đổi',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'USER_SESSION_CHANGED', category: 'WINDOWS_SESSION', action: 'UNLOCK' })).label,
    'Mở khóa màn hình',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'SERVICE_HEALTH', category: 'SERVICE_HEALTH', action: 'UNAVAILABLE' })).label,
    'Dịch vụ bảo vệ không phản hồi',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'POLICY_INTEGRITY', category: 'POLICY_INTEGRITY', action: 'MISMATCH' })).label,
    'Mã chính sách không khớp',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ event_type: 'POLICY_VIOLATION', category: 'PROHIBITED_WEBSITE', action: 'OBSERVED' })).label,
    'Ghi nhận truy cập (audit DNS)',
  );
  assert.equal(
    normalizeEventResult(makeEvent({ enforcement_result: null, recovery_status: null, action: '' })).label,
    'Chưa xác định',
  );
  assert.equal(
    describeSecurityEventKind(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'FIREWALL_INTEGRITY', action: 'DETECTED' })),
    'Kiểm tra cấu hình tường lửa',
  );
  assert.equal(
    describeSecurityEventKind(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'FIREWALL_INTEGRITY', recovery_status: 'RECOVERY_FAILED' })),
    'Lỗi cấu hình tường lửa',
  );
  assert.equal(
    describeSecurityEventKind(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'USB_INTEGRITY', action: 'CONFIG_CHANGED' })),
    'Cấu hình khóa USB',
  );
  assert.equal(
    describeSecurityEventKind(makeEvent({ event_type: 'ENFORCEMENT_TAMPER', category: 'HOSTS_INTEGRITY', enforcement_result: 'FAILED' })),
    'Lỗi tệp hosts',
  );
});

test('mergeSecurityEvents deduplicates overlaps, preserves older loaded events, and detects gaps', () => {
  const older = [
    makeEvent({ event_id: 'e3', occurred_at: '2026-12-20T09:03:00Z' }),
    makeEvent({ event_id: 'e2', occurred_at: '2026-12-20T09:02:00Z' }),
    makeEvent({ event_id: 'e1', occurred_at: '2026-12-20T09:01:00Z' }),
  ];
  const newerOverlap = [
    makeEvent({ event_id: 'e4', occurred_at: '2026-12-20T09:04:00Z' }),
    makeEvent({ event_id: 'e3', occurred_at: '2026-12-20T09:03:00Z' }),
  ];

  const merged = mergeSecurityEvents(older, newerOverlap, { mode: 'prepend' });
  assert.equal(merged.has_gap, false);
  assert.deepEqual(merged.items.map((e) => e.event_id), ['e4', 'e3', 'e2', 'e1']);

  // Append older page with overlapping event due to offset shift
  const olderPage = [
    makeEvent({ event_id: 'e2', occurred_at: '2026-12-20T09:02:00Z' }),
    makeEvent({ event_id: 'e0', occurred_at: '2026-12-20T09:00:00Z' }),
  ];
  const appended = mergeSecurityEvents(merged.items, olderPage, { mode: 'append' });
  assert.equal(appended.has_gap, false);
  assert.deepEqual(appended.items.map((e) => e.event_id), ['e4', 'e3', 'e2', 'e1', 'e0']);

  // Non-overlapping burst on prepend detects gap cleanly
  const burst = [
    makeEvent({ event_id: 'e9', occurred_at: '2026-12-20T10:00:00Z' }),
    makeEvent({ event_id: 'e8', occurred_at: '2026-12-20T09:59:00Z' }),
  ];
  const gapped = mergeSecurityEvents(older, burst, { mode: 'prepend' });
  assert.equal(gapped.has_gap, true);
  assert.deepEqual(gapped.items.map((e) => e.event_id), ['e9', 'e8']);
});

test('detects discontinuity when 500 events share identical timestamps and poll window does not overlap', () => {
  const sameTs = '2026-12-21T09:00:00Z';
  const initial200 = Array.from({ length: 200 }, (_, i) =>
    makeEvent({ event_id: `evt-${String(i).padStart(3, '0')}`, occurred_at: sameTs }),
  );
  const newest200 = Array.from({ length: 200 }, (_, i) =>
    makeEvent({ event_id: `evt-${String(300 + i).padStart(3, '0')}`, occurred_at: sameTs }),
  );

  // Zero event_id overlap MUST trigger has_gap even though timestamps are equal!
  const result = mergeSecurityEvents(initial200, newest200, { mode: 'prepend' });
  assert.equal(result.has_gap, true);
  assert.equal(result.items.length, 200);
  assert.equal(result.items[0].event_id, 'evt-499');

  // Overlapping late-arriving event merges cleanly without flagging a gap
  const lateOverlap = [
    makeEvent({ event_id: 'evt-499', occurred_at: sameTs }),
    makeEvent({ event_id: 'evt-late', occurred_at: '2026-12-21T08:59:00Z' }),
  ];
  const mergedLate = mergeSecurityEvents(result.items, lateOverlap, { mode: 'prepend' });
  assert.equal(mergedLate.has_gap, false);
  assert.equal(mergedLate.items.length, 201);
});
