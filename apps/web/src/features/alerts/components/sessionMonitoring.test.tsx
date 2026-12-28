import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { normalizeSession } from '../../exam-sessions/mappers/sessionMapper';
import { SessionEnvironmentCard } from '../../exam-sessions/components/SessionEnvironmentCard';
import { SessionLifecycleStepper } from '../../exam-sessions/components/SessionLifecycleStepper';
import { SessionHeader } from '../../exam-sessions/components/SessionHeader';
import { StaticRouter } from 'react-router-dom';
import { WorkstationCard } from '../../workstations/components/WorkstationCard';
import { WorkstationGrid } from '../../workstations/components/WorkstationGrid';
import { AgentSelector } from '../../workstations/components/AgentSelector';
import { AlertPanel } from './AlertPanel';
import { WorkstationInspectModal } from '../../workstations/components/WorkstationInspectModal';
import { PolicySummaryCard } from '../../security-policy/components/PolicySummaryCard';

test('WorkstationCard renders neutral styling without 4 empty tiles when preflight data is missing', () => {
  const session = normalizeSession({
    id: 'SES-CARD',
    status: 'DEPLOYING',
    agents: [{ id: 'AGT-001', presence_health: 'ONLINE', ip_address: '10.0.0.5' }],
    workstations: { 'AGT-001': { readiness: 'UNKNOWN' } },
  });

  const neutralHtml = renderToStaticMarkup(
    <WorkstationCard workstation={session.workstations[0]} sessionStatus="DEPLOYING" onInspect={() => {}} />,
  );

  assert.match(neutralHtml, /AGT-001/);
  assert.match(neutralHtml, /10\.0\.0\.5/);
  assert.match(neutralHtml, /Trực tuyến/);
  assert.match(neutralHtml, /Chưa kiểm tra trước thi/);
  assert.match(neutralHtml, /Chưa phản hồi/);
  assert.doesNotMatch(neutralHtml, /Chưa có kiểm tra chi tiết/);
  assert.doesNotMatch(neutralHtml, /Sẵn sàng/);
  assert.doesNotMatch(neutralHtml, /bg-error-soft/);
  assert.doesNotMatch(neutralHtml, /sự kiện/);
  // Must NOT render empty Khóa/Mạng/Agent/USB tiles when Agent sent no preflight checks
  assert.doesNotMatch(neutralHtml, />Khóa<\/span>/);
  assert.doesNotMatch(neutralHtml, />Mạng<\/span>/);
  assert.doesNotMatch(neutralHtml, />USB<\/span>/);

  // During RUNNING, neutral unchecked preflight text is omitted to reduce noise
  const runningHtml = renderToStaticMarkup(
    <WorkstationCard workstation={session.workstations[0]} sessionStatus="RUNNING" onInspect={() => {}} />,
  );
  assert.doesNotMatch(runningHtml, /Chưa kiểm tra trước thi/);
  assert.doesNotMatch(runningHtml, /border-error\/45/);
});

test('PolicySummaryCard avoids stray dollar bug and requires valid matching hashes for ACK', () => {
  const workstations = Array.from({ length: 12 }, (_, i) => ({
    id: `AGT-${i + 1}`,
    ip: '',
    status: 'ONLINE' as const,
    preflight_status: 'UNKNOWN' as const,
    last_heartbeat: '',
    agent_version: '',
    desired_policy_hash: 'pol-hash-v1',
    actual_policy_hash: i < 11 ? 'pol-hash-v1' : null,
  }));

  const html = renderToStaticMarkup(
    <PolicySummaryCard
      policy={{
        policy_id: 'pol-hash-v1',
        name: 'INTERNET_NO_AI',
        strict_mode: true,
        network_lockdown: true,
        usb_storage_blocked: true,
        allowed_processes: ['vscode.exe'],
        denied_processes: ['chatgpt.exe'],
      }}
      status="DEPLOYING"
      gatewayId="GW-1"
      gatewayPolicyHash={null}
      workstations={workstations}
    />,
  );

  assert.match(html, /\(11\/12\)/);
  assert.doesNotMatch(html, /\(11\/\$12\)/);
  // Rules are hidden by default (progressive disclosure inside Chi tiết)
  assert.doesNotMatch(html, /Chặn web cấm/);
  assert.doesNotMatch(html, /bg-success-soft[^>]*>[^<]*Chặn web cấm/);

  // DEGRADED session where all workstations actually ACKed policy hash must NOT blame policy failure
  const allAcked = workstations.map((w) => ({ ...w, actual_policy_hash: 'pol-hash-v1' }));
  const degradedAckedHtml = renderToStaticMarkup(
    <PolicySummaryCard
      policy={{
        policy_id: 'pol-hash-v1',
        name: 'INTERNET_NO_AI',
        strict_mode: true,
        network_lockdown: true,
        usb_storage_blocked: true,
        allowed_processes: ['vscode.exe', 'chrome.exe'],
        denied_processes: ['a.exe', 'b.exe', 'c.exe'],
      }}
      status="DEGRADED"
      gatewayId="GW-1"
      gatewayPolicyHash="pol-hash-v1"
      workstations={allAcked}
    />,
  );
  assert.match(degradedAckedHtml, /INTERNET_NO_AI/);
  assert.match(degradedAckedHtml, /Đã xác nhận \(12\/12\) · còn cảnh báo/);
  assert.doesNotMatch(degradedAckedHtml, /Lỗi áp dụng chính sách/);

  const emptyHashHtml = renderToStaticMarkup(
    <PolicySummaryCard
      policy={{
        policy_id: '',
        name: 'EMPTY',
        strict_mode: false,
        network_lockdown: false,
        usb_storage_blocked: false,
        allowed_processes: [],
      }}
      status="READY"
      gatewayId="GW-1"
      gatewayPolicyHash=""
      workstations={[{
        id: 'AGT-1', ip: '', status: 'READY', preflight_status: 'PASSED',
        last_heartbeat: '', agent_version: '', actual_policy_hash: '', desired_policy_hash: '',
        policy_compliant: true,
      }]}
    />,
  );
  assert.doesNotMatch(emptyHashHtml, /Đã áp dụng trên tất cả máy/);
});

test('SessionEnvironmentCard does not fabricate Trực tuyến when gateway health is absent', () => {
  const html = renderToStaticMarkup(
    <SessionEnvironmentCard roomId="LAB-A1" gatewayId="GW-01" workstationCount={10} />,
  );
  assert.match(html, /Chưa có thông tin/);
  assert.doesNotMatch(html, /Trực tuyến/);

  const onlineHtml = renderToStaticMarkup(
    <SessionEnvironmentCard
      roomId="LAB-A1"
      gatewayId="GW-01"
      workstationCount={10}
      gatewayState={{
        gateway_id: 'GW-01',
        room_id: 'LAB-A1',
        status: 'ONLINE',
        version: '2.0',
        last_seen: '2026-12-20T09:00:00Z',
        connected_agent_count: 10,
        backend_uplink_status: 'ONLINE',
        pending_event_count: 0,
        oldest_pending_event_age: null,
        buffer_status: 'ONLINE',
        last_flush_success_at: null,
        last_flush_error: null,
      }}
    />,
  );
  assert.match(onlineHtml, /Trực tuyến/);

  // Contradiction guard: DB says gateway ONLINE while backend_uplink_status is OFFLINE
  const mismatchHtml = renderToStaticMarkup(
    <SessionEnvironmentCard
      roomId="LAB-A1"
      gatewayId="GW-01"
      workstationCount={10}
      gatewayState={{
        gateway_id: 'GW-01',
        room_id: 'LAB-A1',
        status: 'ONLINE',
        version: '2.0',
        last_seen: '2026-12-20T09:00:00Z',
        connected_agent_count: 0,
        backend_uplink_status: 'OFFLINE',
        pending_event_count: 0,
        oldest_pending_event_age: null,
        buffer_status: 'OFFLINE',
        last_flush_success_at: null,
        last_flush_error: null,
      }}
    />,
  );
  assert.match(mismatchHtml, /Mất kết nối máy chủ/);
  assert.doesNotMatch(mismatchHtml, />Trực tuyến<\/span>/);
});

test('SessionLifecycleStepper displays 5 unified stages and flags force-started preparation', () => {
  const html = renderToStaticMarkup(
    <SessionLifecycleStepper
      status="RUNNING"
      hasGateway={true}
      forceStarted={true}
      forceStartReason="Máy AGT-004 đang ngoại tuyến"
    />,
  );
  // Exact 5 stages: Đã tạo -> Chuẩn bị -> Thi -> Khôi phục -> Hoàn tất
  assert.equal((html.match(/<li\b/g) || []).length, 5);
  assert.match(html, /Đã tạo/);
  assert.match(html, /Chuẩn bị/);
  assert.match(html, />Thi</);
  assert.match(html, /Khôi phục/);
  assert.match(html, /Hoàn tất/);
  // "Còn cảnh báo" is a secondary state under Chuẩn bị, not a separate step
  assert.match(html, /Còn cảnh báo/);
  assert.match(html, /bg-warning/);
  assert.match(html, /Máy AGT-004 đang ngoại tuyến/);

  const mapped = normalizeSession({
    id: 'SES-FS',
    status: 'RUNNING',
    force_started: true,
    force_start_reason: 'Cho phép thi tạm',
  });
  assert.equal(mapped.force_started, true);
  assert.equal(mapped.force_start_reason, 'Cho phép thi tạm');
});

test('AlertPanel shows accurate total event count and paginates groups to 4 per page', () => {
  const security_events = Array.from({ length: 60 }, (_, i) => ({
    event_id: `evt-${i}`,
    session_id: 'SES-1',
    agent_id: `AGT-${String((i % 8) + 1).padStart(3, '0')}`,
    event_type: 'ENFORCEMENT_ACTION',
    severity: 'WARNING',
    category: 'FORBIDDEN_PROCESS',
    action: 'BLOCKED',
    enforcement_result: 'BLOCKED',
    occurred_at: new Date(Date.UTC(2026, 11, 20, 9, 0, i)).toISOString(),
    payload: {},
  }));

  const session = normalizeSession({
    id: 'SES-1',
    status: 'RUNNING',
    security_events,
    security_events_total: 240,
  });

  const html = renderToStaticMarkup(
    <AlertPanel
      session={session}
      hasEventGap={true}
      onResyncEvents={() => {}}
      onInspectWorkstation={() => {}}
    />,
  );

  // Uses authoritative backend total (240), flags partial load (60/240) ONCE, shows gap warning + resync button
  assert.match(html, /Sự kiện ca thi/);
  assert.match(html, /240 sự kiện/);
  assert.match(html, /đã tải 60\/240/);
  assert.match(html, /khoảng trống lịch sử/);
  assert.match(html, /Tải lại lịch sử/);
  // FE-derived KPI stats strip MUST be removed
  assert.doesNotMatch(html, /Phạm vi đã tải:/);
  assert.doesNotMatch(html, /đã chặn/);
  assert.doesNotMatch(html, /lỗi xử lý/);
  // 8 groups at 4 per page => 2 pages
  assert.match(html, /1\/2/);
});

test('WorkstationInspectModal renders 4 tabs, avoids fake Kiosk, and does not show event count as evidence image count', () => {
  const security_events = [
    {
      event_id: 'evt-1',
      session_id: 'SES-MODAL',
      agent_id: 'AGT-001',
      event_type: 'ENFORCEMENT_ACTION',
      severity: 'CRITICAL' as const,
      category: 'FORBIDDEN_PROCESS',
      action: 'FAILED',
      enforcement_result: 'FAILED',
      occurred_at: '2026-12-20T09:00:00Z',
      payload: {},
    },
  ];
  const session = normalizeSession({
    id: 'SES-MODAL',
    status: 'RUNNING',
    agents: [{ id: 'AGT-001', presence_health: 'ONLINE' }],
    workstations: { 'AGT-001': { readiness: 'UNKNOWN' } },
    security_events,
  });

  const html = renderToStaticMarkup(
    <WorkstationInspectModal
      isOpen={true}
      onClose={() => {}}
      workstation={session.workstations[0]}
      sessionId="SES-MODAL"
      sessionStatus="RUNNING"
      securityEvents={session.security_events}
    />,
  );

  assert.match(html, /Tổng quan/);
  assert.match(html, /Chẩn đoán/);
  assert.match(html, /Bằng chứng/);
  assert.match(html, /Lệnh/);
  // Restore row must stay hidden while session is RUNNING
  assert.doesNotMatch(html, /Khôi phục cấu hình/);
  assert.match(html, /Phản hồi gần nhất/);
  assert.doesNotMatch(html, /Hoàn nguyên/);
  assert.doesNotMatch(html, /Nhịp tim/);
  assert.doesNotMatch(html, /Unavailable/);
  assert.doesNotMatch(html, /Chặn chuyển ứng dụng, clipboard, phím tắt/);
  // Evidence tab must NOT display event count ("1") as image count before images are fetched
  assert.doesNotMatch(html, /Bằng chứng<\/span><span[^>]*>1<\/span>/);

  // Restore row MUST appear during RESTORING/FINISHED
  const finishedHtml = renderToStaticMarkup(
    <WorkstationInspectModal
      isOpen={true}
      onClose={() => {}}
      workstation={session.workstations[0]}
      sessionId="SES-MODAL"
      sessionStatus="RESTORING"
    />,
  );
  assert.match(finishedHtml, /Khôi phục cấu hình/);
  // Overview tab must NOT render FE-counted event KPI grid
  assert.doesNotMatch(finishedHtml, /Đã chặn \/ Lỗi xử lý/);
  // Modal accessibility and adaptive height (no fixed h-[380px])
  assert.match(finishedHtml, /role="dialog"/);
  assert.match(finishedHtml, /aria-modal="true"/);
  assert.doesNotMatch(finishedHtml, /h-\[380px\]/);
});

test('WorkstationInspectModal does not assert Agent healthy when machine is OFFLINE', () => {
  const session = normalizeSession({
    id: 'SES-OFF',
    status: 'RUNNING',
    agents: [
      {
        id: 'AGT-004',
        status: 'OFFLINE',
        presence_health: 'ONLINE',
        service_health: 'HEALTHY',
        last_seen: '2026-12-20T09:00:00Z',
      },
    ],
    workstations: { 'AGT-004': { readiness: 'UNKNOWN' } },
  });

  const html = renderToStaticMarkup(
    <WorkstationInspectModal
      isOpen={true}
      onClose={() => {}}
      workstation={session.workstations[0]}
      sessionId="SES-OFF"
      sessionStatus="RUNNING"
    />,
  );

  assert.match(html, /Ngoại tuyến/);
  assert.match(html, /Chưa xác định \(máy ngoại tuyến\)/);
  assert.match(html, /Lần cuối báo cáo: Hoạt động tốt/);
});

test('WorkstationGrid uses compact header stats and grouped filter dropdown instead of wrapping pills', () => {
  const session = normalizeSession({
    id: 'SES-GRID',
    status: 'RUNNING',
    agents: [
      { id: 'AGT-001', status: 'ONLINE', presence_health: 'ONLINE' },
      { id: 'AGT-002', status: 'DEGRADED', presence_health: 'DEGRADED' },
      { id: 'AGT-003', status: 'OFFLINE', presence_health: 'OFFLINE' },
    ],
    workstations: {
      'AGT-001': { readiness: 'READY' },
      'AGT-002': { readiness: 'WARNING' },
      'AGT-003': { readiness: 'FAILED' },
    },
  });

  const html = renderToStaticMarkup(
    <WorkstationGrid
      workstations={session.workstations}
      onInspectWorkstation={() => {}}
      eventCountsByAgent={{
        'AGT-001': { total: 4, critical: 0, warning: 4, info: 0, policy_violations: 4, technical_alerts: 0 },
      }}
    />,
  );

  // Header shows title with total once and concise plain-text connection counts
  assert.match(html, /Máy trạm \(3\)/);
  assert.match(html, /1 trực tuyến/);
  assert.match(html, /1 không ổn định/);
  assert.match(html, /1 ngoại tuyến/);

  // Filter dropdown keeps all options grouped into 3 optgroups WITHOUT decorative counts
  assert.match(html, /<select[^>]*aria-label="Lọc máy trạm"/);
  assert.match(html, /<optgroup label="Kết nối">/);
  assert.match(html, /<optgroup label="Kiểm tra trước khi thi">/);
  assert.match(html, /<optgroup label="Sự kiện">/);
  assert.match(html, /<option value="ALL"[^>]*>Tất cả máy<\/option>/);
  assert.match(html, /<option value="ONLINE">Trực tuyến<\/option>/);
  assert.match(html, /<option value="READY">Kiểm tra đạt<\/option>/);
  assert.match(html, /<option value="UNCHECKED">Chưa kiểm tra<\/option>/);
  assert.match(html, /<option value="WARNING">Cảnh báo<\/option>/);
  assert.match(html, /<option value="FAILED">Lỗi \/ Ngoại tuyến<\/option>/);
  assert.match(html, /<option value="HAS_EVENTS">Có sự kiện<\/option>/);

  // Preserves search and Lưới / Danh sách switcher
  assert.match(html, /Lưới/);
  assert.match(html, /Danh sách/);
  assert.match(html, /type="text"/);
});

test('SessionLifecycleStepper distinguishes RESTORING from NORMAL on pipeline sessions', () => {
  const restoringHtml = renderToStaticMarkup(
    <SessionLifecycleStepper status="RESTORING" hasGateway={true} />,
  );
  assert.match(restoringHtml, /Khôi phục/);
  assert.match(restoringHtml, /Đang thực hiện/);
  assert.match(restoringHtml, /Hoàn tất/);
  // Final step must NOT show green completed indicator while RESTORING
  assert.doesNotMatch(restoringHtml, /bg-success[^"]*"><svg[\s\S]*?<\/svg><\/span><\/div><span[^>]*>Hoàn tất/);

  const normalHtml = renderToStaticMarkup(
    <SessionLifecycleStepper status="NORMAL" hasGateway={true} />,
  );
  assert.match(normalHtml, /Khôi phục/);
  assert.match(normalHtml, /Hoàn tất/);
  assert.doesNotMatch(normalHtml, /Đang thực hiện/);
});

test('SessionHeader wraps long titles and avoids duplicate RESTORING status pill', () => {
  const session = normalizeSession({
    id: 'SES-HDR',
    name: 'Ca thi Giữa kỳ Hệ điều hành & Bảo mật thông tin Lớp 22T_DT1 Phòng LAB-A1',
    room: 'LAB-A1',
    gateway_id: 'GW-1',
    status: 'RESTORING',
    agents: [],
    workstations: {},
  });

  const html = renderToStaticMarkup(
    <StaticRouter location="/sessions/SES-HDR">
      <SessionHeader
        session={session}
        onRefresh={() => {}}
        onOpenDeployModal={() => {}}
        onMarkReady={() => {}}
        onForceStart={() => {}}
      />
    </StaticRouter>,
  );

  // Title wraps instead of truncating
  assert.match(html, /break-words/);
  assert.doesNotMatch(html, /<h1[^>]*truncate/);
  // "Đang khôi phục cấu hình" appears only ONCE (in SessionStatusBadge, no duplicate right pill)
  const matches = html.match(/Đang khôi phục cấu hình/g) || [];
  assert.equal(matches.length, 1);
  assert.doesNotMatch(html, /Đang khôi phục cấu hình\.\.\./);
});

test('AgentSelector avoids fake PC batch buttons while keeping manual workstation input', () => {
  const html = renderToStaticMarkup(
    <AgentSelector agents={[]} selectedWorkstationIds={[]} onChange={() => {}} />,
  );
  assert.doesNotMatch(html, /\+12 PC mẫu/);
  assert.doesNotMatch(html, /\+24 PC mẫu/);
  assert.match(html, /Nhập mã máy thủ công/);
  assert.match(html, /Thêm/);
});

test('WorkstationGrid restores HAS_EVENTS filter with explicit partial-data scope and no card event badge', () => {
  const session = normalizeSession({
    id: 'SES-GRID-EVENTS',
    status: 'RUNNING',
    agents: [
      { id: 'AGT-001', status: 'ONLINE', presence_health: 'ONLINE', ip_address: '10.0.0.1' },
      { id: 'AGT-002', status: 'ONLINE', presence_health: 'ONLINE', ip_address: '10.0.0.2' },
    ],
    workstations: {
      'AGT-001': { readiness: 'READY' },
      'AGT-002': { readiness: 'READY' },
    },
  });

  const partialHtml = renderToStaticMarkup(
    <WorkstationGrid
      workstations={session.workstations}
      sessionStatus="RUNNING"
      eventCountsByAgent={{
        'AGT-001': {
          total: 3,
          critical: 0,
          warning: 3,
          info: 0,
          policy_violations: 3,
          technical_alerts: 0,
        },
      }}
      eventsLoadedCount={200}
      eventsTotalCount={350}
      onInspectWorkstation={() => {}}
    />,
  );
  assert.match(partialHtml, /value="HAS_EVENTS"/);
  assert.match(partialHtml, /Có sự kiện \(200\/350 đã tải\)/);
  // Decorative event-count badge must remain absent from WorkstationCard
  assert.doesNotMatch(partialHtml, /3 sự kiện/);

  const fullHtml = renderToStaticMarkup(
    <WorkstationGrid
      workstations={session.workstations}
      sessionStatus="RUNNING"
      eventCountsByAgent={{
        'AGT-001': {
          total: 3,
          critical: 0,
          warning: 3,
          info: 0,
          policy_violations: 3,
          technical_alerts: 0,
        },
      }}
      eventsLoadedCount={3}
      eventsTotalCount={3}
      onInspectWorkstation={() => {}}
    />,
  );
  assert.match(fullHtml, /<option value="HAS_EVENTS">Có sự kiện<\/option>/);
});

test('SessionEnvironmentCard removes outdated ListGateways bug note on ONLINE/OFFLINE mismatch', () => {
  const html = renderToStaticMarkup(
    <SessionEnvironmentCard
      roomId="LAB-A"
      gatewayId="GW-1"
      gatewayState={{
        gateway_id: 'GW-1',
        room_id: 'LAB-A',
        status: 'ONLINE',
        version: '2.0.0',
        last_seen: '2026-12-21T09:00:00Z',
        connected_agent_count: 5,
        backend_uplink_status: 'OFFLINE',
        pending_event_count: 0,
        oldest_pending_event_age: null,
        last_flush_success_at: null,
        last_flush_error: null,
        buffer_status: 'ONLINE',
      }}
    />,
  );
  assert.match(html, /Mất kết nối máy chủ/);
  assert.doesNotMatch(html, /ListGateways hiện chưa tự hết hạn/);
});
