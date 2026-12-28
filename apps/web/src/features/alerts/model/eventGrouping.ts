import { SecurityEvent } from '@/src/domain';

export type EventClassification = 'POLICY_VIOLATION' | 'TECHNICAL_ALERT' | 'SYSTEM_INFO';

export type EventResultCode =
  | 'BLOCKED'
  | 'FAILED'
  | 'RECOVERY_FAILED'
  | 'QUERY_FAILED'
  | 'ALREADY_EXITED'
  | 'RECOVERED'
  | 'DETECTED'
  | 'OBSERVED'
  | 'CONFIG_CHANGED'
  | 'LOGON'
  | 'LOGOFF'
  | 'REMOVED'
  | 'UNKNOWN';

export interface GroupedSecurityEvent {
  /** Stable deterministic key: agent_id + event kind + normalized result */
  key: string;
  agent_id: string;
  category: string;
  event_type: string;
  label: string;
  classification: EventClassification;
  result_code: EventResultCode;
  result_label: string;
  /** Highest severity observed among events in this group (INFO < WARNING < CRITICAL) */
  max_severity: SecurityEvent['severity'];
  count: number;
  latest_occurred_at: string;
  earliest_occurred_at: string;
  /** True when at least one event in the group links to screen evidence */
  has_evidence: boolean;
  /** All original raw events preserved without loss */
  events: SecurityEvent[];
}

export interface AgentEventStats {
  total: number;
  critical: number;
  warning: number;
  info: number;
  policy_violations: number;
  technical_alerts: number;
}

export interface SecurityEventSummary {
  loaded_count: number;
  /** Authoritative total from Backend pagination metadata when available */
  total_count: number;
  /** True when Backend reported more events than currently loaded in memory */
  is_partial: boolean;
  affected_workstation_count: number;
  group_count: number;
  blocked_count: number;
  failed_count: number;
  unknown_result_count: number;
  other_result_count: number;
  policy_violation_count: number;
  technical_alert_count: number;
  system_info_count: number;
  critical_count: number;
  warning_count: number;
  info_count: number;
}

const SEVERITY_RANK: Record<SecurityEvent['severity'], number> = {
  INFO: 0,
  WARNING: 1,
  CRITICAL: 2,
};

export function normalizeEventResult(event: SecurityEvent): {
  code: EventResultCode;
  label: string;
} {
  const raw = String(
    event.enforcement_result || event.recovery_status || event.action || '',
  )
    .trim()
    .toUpperCase();
  const eventType = String(event.event_type || '').toUpperCase();
  const category = String(event.category || '').toUpperCase();

  const isProcess =
    category.includes('FORBIDDEN_PROCESS') || eventType === 'FORBIDDEN_PROCESS_DETECTED';
  const isNetwork =
    category.includes('PROHIBITED_WEBSITE') ||
    category.includes('DOMAIN') ||
    category.includes('DNS') ||
    category.includes('WEB');
  const isIntegrity =
    eventType === 'ENFORCEMENT_TAMPER' ||
    eventType === 'POLICY_INTEGRITY' ||
    category.includes('INTEGRITY') ||
    category.includes('TAMPER');
  const isUsbIntegrity = category.includes('USB_INTEGRITY');
  const isUsbStorage = eventType === 'DEVICE_EVENT' && category === 'USB_STORAGE';
  const isUsbMonitor = eventType === 'DEVICE_EVENT' && category === 'USB_MONITOR';
  const isServiceHealth = eventType === 'SERVICE_HEALTH';

  switch (raw) {
    case 'BLOCKED':
    case 'TERMINATED':
      if (isProcess) return { code: 'BLOCKED', label: 'Đã đóng ứng dụng' };
      if (isNetwork) return { code: 'BLOCKED', label: 'Đã chặn truy cập' };
      return { code: 'BLOCKED', label: 'Đã chặn' };
    case 'FAILED':
      if (isProcess) return { code: 'FAILED', label: 'Không chặn được ứng dụng' };
      if (isNetwork) return { code: 'FAILED', label: 'Không chặn được truy cập' };
      if (isUsbIntegrity) return { code: 'FAILED', label: 'Không khôi phục được khóa USB' };
      if (isIntegrity) return { code: 'FAILED', label: 'Lỗi khôi phục bảo vệ' };
      if (isServiceHealth) return { code: 'FAILED', label: 'Dịch vụ bảo vệ gặp sự cố' };
      return { code: 'FAILED', label: 'Xử lý không thành công' };
    case 'RECOVERY_FAILED':
      return { code: 'RECOVERY_FAILED', label: 'Không khôi phục được cấu hình' };
    case 'QUERY_FAILED':
      if (isUsbMonitor) return { code: 'QUERY_FAILED', label: 'Không đọc được thiết bị USB' };
      if (isProcess) return { code: 'QUERY_FAILED', label: 'Không kiểm tra được ứng dụng' };
      return { code: 'QUERY_FAILED', label: 'Không xác minh được trạng thái' };
    case 'ALREADY_EXITED':
      return { code: 'ALREADY_EXITED', label: isProcess ? 'Ứng dụng đã tự đóng' : 'Đã ngừng trước khi xử lý' };
    case 'RECOVERED':
    case 'RECOVERY_SUCCEEDED':
      if (isUsbMonitor) return { code: 'RECOVERED', label: 'Đã khôi phục giám sát USB' };
      if (isServiceHealth) return { code: 'RECOVERED', label: 'Dịch vụ đã ổn định' };
      return { code: 'RECOVERED', label: 'Đã khôi phục cấu hình' };
    case 'UNAVAILABLE':
      if (isServiceHealth) return { code: 'FAILED', label: 'Dịch vụ bảo vệ không phản hồi' };
      return { code: 'FAILED', label: 'Không phản hồi' };
    case 'MISMATCH':
      return { code: 'CONFIG_CHANGED', label: 'Mã chính sách không khớp' };
    case 'DETECTED':
      if (isUsbStorage) {
        return {
          code: 'DETECTED',
          label: event.payload?.detection_kind === 'INITIAL_INVENTORY'
            ? 'USB đang kết nối khi bắt đầu giám sát'
            : event.payload?.detection_kind === 'POLICY_CHANGED'
              ? 'USB đang kết nối khi đổi chính sách'
              : 'Phát hiện cắm USB lưu trữ',
        };
      }
      if (isProcess) return { code: 'DETECTED', label: 'Phát hiện ứng dụng bị cấm' };
      if (isNetwork) return { code: 'DETECTED', label: 'Phát hiện truy cập bị cấm' };
      if (isUsbIntegrity) return { code: 'CONFIG_CHANGED', label: 'Khóa USB bị thay đổi' };
      return { code: 'DETECTED', label: 'Đã phát hiện' };
    case 'OBSERVED':
      if (isNetwork) return { code: 'OBSERVED', label: 'Ghi nhận truy cập (audit DNS)' };
      if (isProcess) return { code: 'OBSERVED', label: 'Ghi nhận ứng dụng' };
      return { code: 'OBSERVED', label: 'Chỉ ghi nhận' };
    case 'CONFIG_CHANGED':
      return { code: 'CONFIG_CHANGED', label: 'Cấu hình bị thay đổi' };
    case 'LOGON':
      return { code: 'LOGON', label: 'Đăng nhập máy' };
    case 'LOGOFF':
      return { code: 'LOGOFF', label: 'Đăng xuất máy' };
    case 'REMOVED':
      return { code: 'REMOVED', label: isUsbStorage ? 'Đã rút USB lưu trữ' : 'Đã tháo thiết bị' };
    case 'UNLOCK':
      return { code: 'LOGON', label: 'Mở khóa màn hình' };
    case 'LOCK':
      return { code: 'LOGOFF', label: 'Khóa màn hình' };
    case 'REMOTE_CONNECT':
      return { code: 'LOGON', label: 'Kết nối điều khiển từ xa' };
    case 'REMOTE_DISCONNECT':
      return { code: 'LOGOFF', label: 'Ngắt kết nối từ xa' };
    case '':
      return { code: 'UNKNOWN', label: 'Chưa xác định' };
    default:
      return { code: 'UNKNOWN', label: raw };
  }
}

export function classifySecurityEvent(event: SecurityEvent): EventClassification {
  const eventType = String(event.event_type || '').toUpperCase();
  const category = String(event.category || '').toUpperCase();
  const action = String(event.action || '').toUpperCase();

  if (eventType === 'DEVICE_EVENT' && category === 'USB_STORAGE') {
    if (action === 'REMOVED' || event.payload?.policy_usb_deny === false) return 'SYSTEM_INFO';
    if (action === 'DETECTED' && event.payload?.policy_usb_deny === true) {
      return event.severity === 'INFO' ? 'SYSTEM_INFO' : 'POLICY_VIOLATION';
    }
    return 'TECHNICAL_ALERT';
  }

  if (
    eventType === 'ENFORCEMENT_TAMPER' ||
    eventType === 'SERVICE_HEALTH' ||
    eventType === 'POLICY_INTEGRITY' ||
    category.includes('FIREWALL_INTEGRITY') ||
    category.includes('HOSTS_INTEGRITY') ||
    category.includes('USB_INTEGRITY') ||
    category.includes('INTEGRITY') ||
    category.includes('TAMPER') ||
    category.includes('SERVICE_HEALTH')
  ) {
    return 'TECHNICAL_ALERT';
  }

  // DNS/audit observations are signals to inspect, NOT confirmed policy violations.
  if (action === 'OBSERVED') {
    return 'SYSTEM_INFO';
  }

  if (
    eventType === 'USER_SESSION_CHANGED' ||
    (event.severity === 'INFO' && eventType !== 'POLICY_VIOLATION')
  ) {
    return 'SYSTEM_INFO';
  }

  if (
    eventType === 'POLICY_VIOLATION' ||
    eventType === 'FORBIDDEN_PROCESS_DETECTED' ||
    eventType === 'ENFORCEMENT_ACTION'
  ) {
    return 'POLICY_VIOLATION';
  }

  return event.severity === 'INFO' ? 'SYSTEM_INFO' : 'TECHNICAL_ALERT';
}

export function describeSecurityEventKind(event: SecurityEvent): string {
  const eventType = String(event.event_type || '').toUpperCase();
  const category = String(event.category || '').toUpperCase();

  if (eventType === 'DEVICE_EVENT' && category === 'USB_STORAGE') {
    return event.action === 'DETECTED' && event.payload?.policy_usb_deny === true
      ? 'USB lưu trữ xuất hiện khi chính sách đang cấm'
      : 'Thiết bị lưu trữ USB';
  }
  if (eventType === 'DEVICE_EVENT' && category === 'USB_MONITOR') return 'Giám sát thiết bị USB';

  if (category.includes('FORBIDDEN_PROCESS') || eventType === 'FORBIDDEN_PROCESS_DETECTED') {
    return 'Ứng dụng bị cấm';
  }
  if (
    category.includes('PROHIBITED_WEBSITE') ||
    category.includes('DOMAIN') ||
    category.includes('DNS') ||
    category.includes('WEB')
  ) {
    return event.action === 'OBSERVED'
      ? 'Tên miền cấm (ghi nhận DNS)'
      : 'Truy cập tên miền bị cấm';
  }
  const isFailureResult = (() => {
    const raw = String(
      event.enforcement_result || event.recovery_status || event.action || '',
    )
      .trim()
      .toUpperCase();
    return raw === 'FAILED' || raw === 'RECOVERY_FAILED' || raw === 'UNAVAILABLE';
  })();

  if (category.includes('USB_INTEGRITY')) {
    return isFailureResult ? 'Lỗi cấu hình khóa USB' : 'Cấu hình khóa USB';
  }
  if (category.includes('FIREWALL_INTEGRITY')) {
    return isFailureResult ? 'Lỗi cấu hình tường lửa' : 'Kiểm tra cấu hình tường lửa';
  }
  if (category.includes('HOSTS_INTEGRITY')) {
    return isFailureResult ? 'Lỗi tệp hosts' : 'Kiểm tra tệp hosts';
  }
  if (eventType === 'POLICY_INTEGRITY') {
    return isFailureResult ? 'Lỗi đồng bộ chính sách' : 'Kiểm tra chính sách';
  }
  if (eventType === 'ENFORCEMENT_TAMPER') {
    return 'Thay đổi cấu hình bảo vệ';
  }
  if (eventType === 'SERVICE_HEALTH') {
    return 'Trạng thái dịch vụ Agent';
  }
  if (eventType === 'USER_SESSION_CHANGED') {
    return 'Thay đổi phiên đăng nhập';
  }
  if (eventType === 'POLICY_VIOLATION') {
    return event.category ? `Vi phạm chính sách (${event.category})` : 'Vi phạm chính sách';
  }
  if (event.category) return event.category;
  if (event.event_type) return event.event_type;
  return 'Sự kiện chưa phân loại';
}

export function extractEventEvidenceId(event: SecurityEvent): string | null {
  const value = event.payload?.evidence_id;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function groupSecurityEvents(events: SecurityEvent[]): GroupedSecurityEvent[] {
  const map = new Map<string, GroupedSecurityEvent>();

  for (const event of events) {
    if (!event) continue;
    const agentId = event.agent_id || 'Chưa rõ';
    const label = describeSecurityEventKind(event);
    const classification = classifySecurityEvent(event);
    const { code: resultCode, label: resultLabel } = normalizeEventResult(event);
    const key = `${agentId}::${event.event_type || ''}::${event.category || ''}::${resultCode}::${resultLabel}`;

    const occurredAt = event.occurred_at || '';
    const hasEvidence = Boolean(extractEventEvidenceId(event));
    const severity: SecurityEvent['severity'] =
      event.severity === 'CRITICAL' || event.severity === 'WARNING' || event.severity === 'INFO'
        ? event.severity
        : 'INFO';

    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        agent_id: agentId,
        category: event.category || '',
        event_type: event.event_type || '',
        label,
        classification,
        result_code: resultCode,
        result_label: resultLabel,
        max_severity: severity,
        count: 1,
        latest_occurred_at: occurredAt,
        earliest_occurred_at: occurredAt,
        has_evidence: hasEvidence,
        events: [event],
      });
    } else {
      existing.count += 1;
      existing.events.push(event);
      existing.has_evidence = existing.has_evidence || hasEvidence;
      if (SEVERITY_RANK[severity] > SEVERITY_RANK[existing.max_severity]) {
        existing.max_severity = severity;
      }
      if (occurredAt && (!existing.latest_occurred_at || occurredAt.localeCompare(existing.latest_occurred_at) > 0)) {
        existing.latest_occurred_at = occurredAt;
      }
      if (occurredAt && (!existing.earliest_occurred_at || occurredAt.localeCompare(existing.earliest_occurred_at) < 0)) {
        existing.earliest_occurred_at = occurredAt;
      }
    }
  }

  // Sort each group's internal event list newest first, then sort groups newest first
  const groups = Array.from(map.values()).map((group) => ({
    ...group,
    events: [...group.events].sort((a, b) =>
      String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')),
    ),
  }));

  return groups.sort((a, b) => {
    const timeDiff = String(b.latest_occurred_at || '').localeCompare(String(a.latest_occurred_at || ''));
    if (timeDiff !== 0) return timeDiff;
    const sevDiff = SEVERITY_RANK[b.max_severity] - SEVERITY_RANK[a.max_severity];
    if (sevDiff !== 0) return sevDiff;
    return b.count - a.count;
  });
}

export function summarizeSecurityEvents(
  events: SecurityEvent[],
  backendTotal?: number,
): SecurityEventSummary {
  const validEvents = events.filter(Boolean);
  const loadedCount = validEvents.length;
  const totalCount =
    typeof backendTotal === 'number' && backendTotal >= loadedCount
      ? backendTotal
      : loadedCount;
  const agents = new Set<string>();
  let blocked = 0;
  let failed = 0;
  let unknownResult = 0;
  let otherResult = 0;
  let policyViolations = 0;
  let technicalAlerts = 0;
  let systemInfo = 0;
  let critical = 0;
  let warning = 0;
  let info = 0;

  for (const event of validEvents) {
    if (event.agent_id) agents.add(event.agent_id);
    const { code } = normalizeEventResult(event);
    if (code === 'BLOCKED') blocked += 1;
    else if (code === 'FAILED' || code === 'RECOVERY_FAILED') failed += 1;
    else if (code === 'UNKNOWN' || code === 'QUERY_FAILED') unknownResult += 1;
    else otherResult += 1;

    const classification = classifySecurityEvent(event);
    if (classification === 'POLICY_VIOLATION') policyViolations += 1;
    else if (classification === 'TECHNICAL_ALERT') technicalAlerts += 1;
    else systemInfo += 1;

    if (event.severity === 'CRITICAL') critical += 1;
    else if (event.severity === 'WARNING') warning += 1;
    else info += 1;
  }

  return {
    loaded_count: loadedCount,
    total_count: totalCount,
    is_partial: totalCount > loadedCount,
    affected_workstation_count: agents.size,
    group_count: groupSecurityEvents(validEvents).length,
    blocked_count: blocked,
    failed_count: failed,
    unknown_result_count: unknownResult,
    other_result_count: otherResult,
    policy_violation_count: policyViolations,
    technical_alert_count: technicalAlerts,
    system_info_count: systemInfo,
    critical_count: critical,
    warning_count: warning,
    info_count: info,
  };
}

export function getSecurityEventKey(event: SecurityEvent, fallbackIndex?: number): string {
  if (event.event_id && event.event_id.trim()) return event.event_id;
  return `${event.occurred_at || 'no-ts'}::${event.agent_id || 'agent'}::${event.event_type || ''}::${event.category || ''}::${event.action || ''}::${fallbackIndex ?? 0}`;
}

export interface MergeSecurityEventsResult {
  items: SecurityEvent[];
  /** True when incoming newest page had zero overlap with existing events and a gap may exist. */
  has_gap: boolean;
}

/**
 * Merges incoming security events (from polling, realtime, or load-more) with
 * already-loaded events without losing older loaded history or double-counting.
 */
export function mergeSecurityEvents(
  existing: SecurityEvent[],
  incoming: SecurityEvent[],
  options?: { mode?: 'prepend' | 'append' },
): MergeSecurityEventsResult {
  const mode = options?.mode ?? 'prepend';
  const validExisting = existing.filter(Boolean);
  const validIncoming = incoming.filter(Boolean);

  if (validExisting.length === 0) {
    const deduped = new Map<string, SecurityEvent>();
    validIncoming.forEach((event, idx) => deduped.set(getSecurityEventKey(event, idx), event));
    return {
      items: Array.from(deduped.values()).sort((a, b) => {
        const t = String(b.occurred_at || '').localeCompare(String(a.occurred_at || ''));
        return t !== 0 ? t : String(b.event_id || '').localeCompare(String(a.event_id || ''));
      }),
      has_gap: false,
    };
  }

  if (validIncoming.length === 0) {
    return { items: validExisting, has_gap: false };
  }

  const existingKeys = new Set(validExisting.map((e, i) => getSecurityEventKey(e, i)));
  const hasOverlap = validIncoming.some((e, i) => existingKeys.has(getSecurityEventKey(e, i)));

  // Detect discontinuity strictly by event_id/key overlap (NEVER timestamp alone —
  // 500 events sharing the exact same occurred_at can still have zero overlap!).
  let hasGap = false;
  if (mode === 'prepend' && !hasOverlap) {
    hasGap = true;
  }

  if (hasGap) {
    // Re-anchor cleanly to the newest contiguous window so offset math never
    // silently skips missing events between the two disjoint pages.
    const fresh = new Map<string, SecurityEvent>();
    validIncoming.forEach((event, idx) => fresh.set(getSecurityEventKey(event, idx), event));
    return {
      items: Array.from(fresh.values()).sort((a, b) => {
        const t = String(b.occurred_at || '').localeCompare(String(a.occurred_at || ''));
        return t !== 0 ? t : String(b.event_id || '').localeCompare(String(a.event_id || ''));
      }),
      has_gap: true,
    };
  }

  const merged = new Map<string, SecurityEvent>();
  validExisting.forEach((event, idx) => merged.set(getSecurityEventKey(event, idx), event));
  validIncoming.forEach((event, idx) => merged.set(getSecurityEventKey(event, idx), event));

  const items = Array.from(merged.values()).sort((a, b) => {
    const t = String(b.occurred_at || '').localeCompare(String(a.occurred_at || ''));
    return t !== 0 ? t : String(b.event_id || '').localeCompare(String(a.event_id || ''));
  });

  return { items, has_gap: false };
}

export function countEventsByAgent(events: SecurityEvent[]): Record<string, AgentEventStats> {
  const counts: Record<string, AgentEventStats> = {};
  for (const event of events) {
    if (!event?.agent_id) continue;
    const entry =
      counts[event.agent_id] ||
      (counts[event.agent_id] = {
        total: 0,
        critical: 0,
        warning: 0,
        info: 0,
        policy_violations: 0,
        technical_alerts: 0,
      });
    entry.total += 1;
    if (event.severity === 'CRITICAL') entry.critical += 1;
    else if (event.severity === 'WARNING') entry.warning += 1;
    else entry.info += 1;

    const cls = classifySecurityEvent(event);
    if (cls === 'POLICY_VIOLATION') entry.policy_violations += 1;
    else if (cls === 'TECHNICAL_ALERT') entry.technical_alerts += 1;
  }
  return counts;
}
