import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Search,
  Image as ImageIcon,
  Monitor,
  Clock,
  Info,
  AlertTriangle,
  CheckCircle2,
  SlidersHorizontal,
} from 'lucide-react';
import { Workstation, ExamSession, SecurityEvent } from '@/src/domain';
import { cn } from '@/src/shared/lib/cn';
import { formatDateTime, formatRelativeTime } from '@/src/shared/lib/formatters';
import { Modal } from '@/src/shared/ui/modal';
import { Button } from '@/src/shared/ui/button';
import { ScreenEvidencePanel } from '@/src/shared/ui/screen-evidence-panel';
import {
  EventClassification,
  GroupedSecurityEvent,
  extractEventEvidenceId,
  groupSecurityEvents,
  normalizeEventResult,
  summarizeSecurityEvents,
} from '../model/eventGrouping';

export interface AlertPanelProps {
  workstations?: Workstation[];
  session?: ExamSession | null;
  gatewayId?: string;
  onInspectWorkstation: (wsOrId: Workstation | string) => void;
  onLoadMoreEvents?: () => void;
  isLoadingMoreEvents?: boolean;
  /** True when a >200-event burst caused a gap between newest poll window and previously loaded history. */
  hasEventGap?: boolean;
}

const GROUPS_PER_PAGE = 4;
const DETAIL_EVENTS_PER_PAGE = 10;

const CLASSIFICATION_META: Record<
  EventClassification,
  { label: string; shortLabel: string; badgeClass: string }
> = {
  POLICY_VIOLATION: {
    label: 'Sự kiện vi phạm chính sách',
    shortLabel: 'Vi phạm',
    badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
  },
  TECHNICAL_ALERT: {
    label: 'Lỗi kỹ thuật',
    shortLabel: 'Lỗi kỹ thuật',
    badgeClass: 'bg-primary-soft text-primary-dark border-primary/30',
  },
  SYSTEM_INFO: {
    label: 'Hoạt động hệ thống',
    shortLabel: 'Hệ thống',
    badgeClass: 'bg-surface-subtle text-text-muted border-border',
  },
};

function getResultTextClass(code: GroupedSecurityEvent['result_code']): string {
  switch (code) {
    case 'BLOCKED':
    case 'RECOVERED':
      return 'text-success-dark';
    case 'FAILED':
    case 'RECOVERY_FAILED':
      return 'text-error-dark';
    case 'CONFIG_CHANGED':
    case 'DETECTED':
    case 'OBSERVED':
      return 'text-warning-dark';
    default:
      return 'text-text-muted';
  }
}

function getResultBadgeClass(code: GroupedSecurityEvent['result_code']): string {
  switch (code) {
    case 'BLOCKED':
    case 'RECOVERED':
      return 'bg-success-soft text-success-dark border-success/30';
    case 'FAILED':
    case 'RECOVERY_FAILED':
      return 'bg-error-soft text-error-dark border-error/30';
    case 'CONFIG_CHANGED':
    case 'DETECTED':
    case 'OBSERVED':
      return 'bg-warning-soft text-warning-dark border-warning/30';
    default:
      return 'bg-surface-subtle text-text-muted border-border';
  }
}

function getSeverityDotClass(severity: SecurityEvent['severity']): string {
  if (severity === 'CRITICAL') return 'bg-error';
  if (severity === 'WARNING') return 'bg-warning';
  return 'bg-text-subtle';
}

function getSeverityLabel(severity: SecurityEvent['severity']): string {
  if (severity === 'CRITICAL') return 'Nghiêm trọng';
  if (severity === 'WARNING') return 'Cảnh báo';
  return 'Thông tin';
}

function formatEventTarget(event: SecurityEvent): string {
  const parts: string[] = [];
  if (event.process_name) {
    parts.push(`${event.process_name}${event.pid ? ` (PID ${event.pid})` : ''}`);
  }
  if (event.destination) {
    parts.push(event.destination);
  }
  if (event.target) {
    parts.push(event.target);
  }
  if (event.username) {
    parts.push(event.username);
  }
  return parts.join(' · ') || 'Không có chi tiết đối tượng';
}

export const AlertPanel: React.FC<AlertPanelProps> = ({
  workstations,
  session,
  onInspectWorkstation,
  onLoadMoreEvents,
  isLoadingMoreEvents = false,
  hasEventGap = false,
}) => {
  const wsList = workstations || session?.workstations || [];
  const rawEvents = useMemo(
    () => (session?.security_events || []).filter(Boolean),
    [session?.security_events],
  );

  const failedWorkstations = useMemo(
    () =>
      wsList.filter(
        (w) => w.preflight_status === 'FAILED' || w.policy_state === 'FAILED',
      ),
    [wsList],
  );
  const warningWorkstations = useMemo(
    () =>
      wsList.filter(
        (w) => w.preflight_status === 'WARNING' && w.policy_state !== 'FAILED',
      ),
    [wsList],
  );
  const totalAnomalies = failedWorkstations.length + warningWorkstations.length;

  // Compact UI toggles
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [showAnomalies, setShowAnomalies] = useState<boolean>(false);
  const [showFilters, setShowFilters] = useState<boolean>(false);
  const [showInfoTip, setShowInfoTip] = useState<boolean>(false);

  // Filters & pagination
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [classificationFilter, setClassificationFilter] = useState<'ALL' | EventClassification>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | SecurityEvent['severity']>('ALL');
  const [resultFilter, setResultFilter] = useState<'ALL' | 'BLOCKED' | 'FAILED' | 'DETECTED' | 'UNKNOWN'>('ALL');
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Detail modal
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [detailPage, setDetailPage] = useState<number>(1);
  const [activeEvidenceId, setActiveEvidenceId] = useState<string | null>(null);

  const summary = useMemo(
    () => summarizeSecurityEvents(rawEvents, session?.security_events_total),
    [rawEvents, session?.security_events_total],
  );

  const allGroups = useMemo(() => groupSecurityEvents(rawEvents), [rawEvents]);

  const filteredGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return allGroups.filter((group) => {
      if (classificationFilter !== 'ALL' && group.classification !== classificationFilter) {
        return false;
      }
      if (severityFilter !== 'ALL' && group.max_severity !== severityFilter) {
        return false;
      }
      if (resultFilter === 'BLOCKED' && group.result_code !== 'BLOCKED') return false;
      if (
        resultFilter === 'FAILED' &&
        group.result_code !== 'FAILED' &&
        group.result_code !== 'RECOVERY_FAILED'
      ) {
        return false;
      }
      if (
        resultFilter === 'DETECTED' &&
        group.result_code !== 'DETECTED' &&
        group.result_code !== 'OBSERVED' &&
        group.result_code !== 'CONFIG_CHANGED'
      ) {
        return false;
      }
      if (
        resultFilter === 'UNKNOWN' &&
        group.result_code !== 'UNKNOWN' &&
        group.result_code !== 'QUERY_FAILED'
      ) {
        return false;
      }
      if (query) {
        const hay = `${group.agent_id} ${group.label} ${group.category} ${group.event_type} ${group.result_label}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [allGroups, classificationFilter, severityFilter, resultFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / GROUPS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const visibleGroups = filteredGroups.slice(
    (safePage - 1) * GROUPS_PER_PAGE,
    safePage * GROUPS_PER_PAGE,
  );

  const selectedGroup = useMemo(
    () => (selectedGroupKey ? allGroups.find((g) => g.key === selectedGroupKey) || null : null),
    [allGroups, selectedGroupKey],
  );

  const detailTotalPages = selectedGroup
    ? Math.max(1, Math.ceil(selectedGroup.events.length / DETAIL_EVENTS_PER_PAGE))
    : 1;
  const safeDetailPage = Math.min(detailPage, detailTotalPages);
  const visibleDetailEvents = selectedGroup
    ? selectedGroup.events.slice(
        (safeDetailPage - 1) * DETAIL_EVENTS_PER_PAGE,
        safeDetailPage * DETAIL_EVENTS_PER_PAGE,
      )
    : [];

  const advancedFilterCount =
    (classificationFilter !== 'ALL' ? 1 : 0) +
    (severityFilter !== 'ALL' ? 1 : 0) +
    (resultFilter !== 'ALL' ? 1 : 0);
  const hasAnyFilter = searchQuery.trim() !== '' || advancedFilterCount > 0;

  const resetFilters = () => {
    setSearchQuery('');
    setClassificationFilter('ALL');
    setSeverityFilter('ALL');
    setResultFilter('ALL');
    setCurrentPage(1);
  };

  if (totalAnomalies === 0 && summary.total_count === 0) {
    return (
      <div className="px-3.5 py-2.5 bg-surface border border-border rounded-sm shadow-2xs flex items-center gap-2 text-xs text-text-muted">
        <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
        <span>Chưa ghi nhận sự kiện trong dữ liệu đã tải.</span>
      </div>
    );
  }

  return (
    <section
      aria-label="Sự kiện ca thi"
      className={cn(
        'bg-surface border rounded-sm shadow-2xs overflow-hidden',
        failedWorkstations.length > 0 || summary.failed_count > 0 || summary.critical_count > 0
          ? 'border-warning/70'
          : 'border-border',
      )}
    >
      {/* Compact Overview Bar (collapsed shows ONLY title, total, loaded scope, subtle alert if any, and actions) */}
      <div className="px-3.5 py-2.5 bg-surface-subtle/70 border-b border-border flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
          <h3 className="font-sans font-bold text-xs uppercase tracking-wider text-text shrink-0">
            Sự kiện ca thi
          </h3>
          <button
            type="button"
            onClick={() => setShowInfoTip((v) => !v)}
            title="Sự kiện được gom nhóm theo máy, loại và kết quả; dữ liệu gốc luôn được giữ nguyên. Không phải mọi cảnh báo đều là gian lận đã xác nhận."
            aria-label="Giải thích cách gom nhóm sự kiện"
            className="text-text-subtle hover:text-text cursor-pointer transition-colors shrink-0"
          >
            <Info className="w-3.5 h-3.5" />
          </button>

          <span className="text-xs text-text font-semibold tabular-nums">
            {summary.total_count} sự kiện
          </span>

          {summary.is_partial && (
            <span className="text-xs text-text-muted tabular-nums">
              (đã tải {summary.loaded_count}/{summary.total_count})
            </span>
          )}

          {!isExpanded && summary.failed_count > 0 && (
            <span
              className="text-xs font-medium text-error-dark"
              title="Số sự kiện trong lịch sử đã tải ghi nhận xử lý không thành công"
            >
              · {summary.failed_count} lỗi xử lý (đã tải)
            </span>
          )}
          {!isExpanded && totalAnomalies > 0 && (
            <span className="text-xs font-medium text-warning-dark">
              · {totalAnomalies} máy cần kiểm tra
            </span>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          {summary.is_partial && onLoadMoreEvents && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onLoadMoreEvents}
              isLoading={isLoadingMoreEvents}
              className="h-7 px-2.5 text-xs"
            >
              Tải thêm
            </Button>
          )}
          <button
            type="button"
            onClick={() => setIsExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded border border-border bg-surface hover:bg-surface-subtle text-xs font-semibold text-text cursor-pointer transition-colors"
            aria-expanded={isExpanded}
          >
            <span>{isExpanded ? 'Thu gọn' : 'Mở rộng'}</span>
            {isExpanded ? (
              <ChevronUp className="w-3.5 h-3.5 text-text-muted" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-text-muted" />
            )}
          </button>
        </div>
      </div>

      {/* On-demand info callout (hidden by default to save height) */}
      {hasEventGap && (
        <div className="px-3.5 py-2 bg-warning-soft/50 border-b border-warning/30 text-xs text-warning-dark flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Có thể tồn tại khoảng trống lịch sử do nhiều sự kiện mới đến cùng lúc — đang hiển thị {summary.loaded_count} sự kiện gần nhất.
          </span>
        </div>
      )}
      {showInfoTip && (
        <div className="px-3.5 py-2 bg-surface-subtle border-b border-border-subtle text-xs text-text-muted flex items-start justify-between gap-3">
          <span>
            Nhóm theo <strong>máy trạm · loại · kết quả xử lý</strong> để gọn giao diện; dữ liệu gốc luôn giữ nguyên trong chi tiết. Không phải mọi cảnh báo đều là gian lận đã xác nhận.
            {summary.is_partial && (
              <> Thống kê nhóm và kết quả đang tính trên <strong>{summary.loaded_count}</strong> sự kiện mới nhất đã tải trên tổng <strong>{summary.total_count}</strong>.</>
            )}
          </span>
          <button
            type="button"
            onClick={() => setShowInfoTip(false)}
            className="text-primary font-semibold hover:underline shrink-0 cursor-pointer"
          >
            Ẩn
          </button>
        </div>
      )}

      {isExpanded && (
        <div className="divide-y divide-border-subtle">
          {/* Calm grouped statistics strip (separated from collapsed header, plain text — no badges/icons) */}
          {summary.loaded_count > 0 && (
            <div className="px-3.5 py-2 bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-text-muted">
                <span>
                  Phạm vi đã tải:{' '}
                  <strong className="font-semibold text-text tabular-nums">
                    {summary.loaded_count}
                  </strong>
                  {summary.is_partial ? `/${summary.total_count}` : ''} sự kiện ·{' '}
                  <strong className="font-semibold text-text tabular-nums">
                    {summary.affected_workstation_count}
                  </strong>{' '}
                  máy
                </span>
                <span className="text-border-dark hidden sm:inline" aria-hidden="true">|</span>
                <span>
                  Phân loại:{' '}
                  <span className="text-text font-medium">{summary.policy_violation_count} vi phạm</span>
                  {summary.technical_alert_count > 0 && (
                    <> · <span className="text-text font-medium">{summary.technical_alert_count} lỗi kỹ thuật</span></>
                  )}
                  {summary.system_info_count > 0 && (
                    <> · <span className="text-text-muted">{summary.system_info_count} hệ thống</span></>
                  )}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 shrink-0">
                <span className="text-text-muted">
                  Kết quả:{' '}
                  <span className="text-success-dark font-medium">{summary.blocked_count} đã chặn</span>
                  {summary.failed_count > 0 && (
                    <>
                      {' · '}
                      <span
                        className="text-error-dark font-medium"
                        title="Số sự kiện trong lịch sử đã tải ghi nhận xử lý không thành công"
                      >
                        {summary.failed_count} lỗi xử lý
                      </span>
                    </>
                  )}
                  {summary.unknown_result_count > 0 && (
                    <> · <span className="text-text-muted">{summary.unknown_result_count} chưa rõ</span></>
                  )}
                </span>
              </div>
            </div>
          )}

          {/* Collapsible Workstation Anomalies Row */}
          {totalAnomalies > 0 && (
            <div className="bg-surface">
              <button
                type="button"
                onClick={() => setShowAnomalies((prev) => !prev)}
                className="w-full px-3.5 py-2 flex items-center justify-between gap-2 text-xs hover:bg-surface-subtle transition-colors cursor-pointer"
                aria-expanded={showAnomalies}
              >
                <span className="inline-flex items-center gap-2 font-semibold text-warning-dark">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{totalAnomalies} máy cần kiểm tra</span>
                </span>
                <span className="inline-flex items-center gap-1 text-text-muted font-medium">
                  <span>{showAnomalies ? 'Ẩn' : 'Xem danh sách'}</span>
                  {showAnomalies ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </span>
              </button>

              {showAnomalies && (
                <div className="px-3.5 pb-2.5 flex flex-wrap gap-1.5">
                  {failedWorkstations.map((ws) => (
                    <button
                      key={`fail-${ws.id}`}
                      type="button"
                      onClick={() => onInspectWorkstation(ws)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-error-soft/60 hover:bg-error-soft border border-error/40 text-xs text-error-dark cursor-pointer transition-colors"
                    >
                      <span className="font-mono font-bold">{ws.id}</span>
                      <span className="text-text max-w-[200px] truncate">
                        {ws.policy_state === 'FAILED'
                          ? 'Lỗi chính sách'
                          : ws.preflight_details?.notes || 'Tiền kiểm không đạt'}
                      </span>
                      <ArrowRight className="w-3 h-3 shrink-0" />
                    </button>
                  ))}
                  {warningWorkstations.map((ws) => (
                    <button
                      key={`warn-${ws.id}`}
                      type="button"
                      onClick={() => onInspectWorkstation(ws)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-warning-soft/60 hover:bg-warning-soft border border-warning/40 text-xs text-warning-dark cursor-pointer transition-colors"
                    >
                      <span className="font-mono font-bold">{ws.id}</span>
                      <span className="text-text max-w-[200px] truncate">
                        {ws.preflight_details?.notes || 'Cảnh báo tiền kiểm'}
                      </span>
                      <ArrowRight className="w-3 h-3 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Event Groups Section */}
          {summary.loaded_count > 0 && (
            <div className="p-3 space-y-2">
              {/* Single compact Toolbar: Search + "Bộ lọc" popover toggle */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setCurrentPage(1);
                    }}
                    placeholder="Tìm máy trạm, loại sự kiện..."
                    className="w-full h-8 pl-8 pr-3 text-xs bg-surface-subtle focus:bg-surface border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary text-text placeholder:text-text-subtle"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setShowFilters((v) => !v)}
                  aria-expanded={showFilters}
                  className={cn(
                    'inline-flex items-center gap-1.5 h-8 px-2.5 rounded border text-xs font-semibold cursor-pointer transition-colors shrink-0',
                    showFilters || advancedFilterCount > 0
                      ? 'bg-primary-soft border-primary/40 text-primary-dark'
                      : 'bg-surface border-border text-text hover:bg-surface-subtle',
                  )}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Bộ lọc</span>
                  {advancedFilterCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded bg-primary text-surface text-[11px] font-mono leading-tight">
                      {advancedFilterCount}
                    </span>
                  )}
                </button>

                {hasAnyFilter && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="text-xs font-semibold text-primary hover:underline shrink-0 cursor-pointer"
                  >
                    Xóa
                  </button>
                )}
              </div>

              {/* Expandable Advanced Filters */}
              {showFilters && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5 pb-1">
                  <select
                    aria-label="Lọc theo phân loại"
                    value={classificationFilter}
                    onChange={(e) => {
                      setClassificationFilter(e.target.value as 'ALL' | EventClassification);
                      setCurrentPage(1);
                    }}
                    className="h-8 px-2.5 text-xs bg-surface border border-border rounded text-text"
                  >
                    <option value="ALL">Mọi phân loại</option>
                    <option value="POLICY_VIOLATION">Sự kiện vi phạm</option>
                    <option value="TECHNICAL_ALERT">Lỗi kỹ thuật</option>
                    <option value="SYSTEM_INFO">Hoạt động hệ thống</option>
                  </select>
                  <select
                    aria-label="Lọc theo kết quả xử lý"
                    value={resultFilter}
                    onChange={(e) => {
                      setResultFilter(
                        e.target.value as 'ALL' | 'BLOCKED' | 'FAILED' | 'DETECTED' | 'UNKNOWN',
                      );
                      setCurrentPage(1);
                    }}
                    className="h-8 px-2.5 text-xs bg-surface border border-border rounded text-text"
                  >
                    <option value="ALL">Mọi kết quả</option>
                    <option value="BLOCKED">Đã chặn</option>
                    <option value="FAILED">Lỗi xử lý</option>
                    <option value="DETECTED">Phát hiện / Ghi nhận</option>
                    <option value="UNKNOWN">Chưa rõ kết quả</option>
                  </select>
                  <select
                    aria-label="Lọc theo mức độ"
                    value={severityFilter}
                    onChange={(e) => {
                      setSeverityFilter(e.target.value as 'ALL' | SecurityEvent['severity']);
                      setCurrentPage(1);
                    }}
                    className="h-8 px-2.5 text-xs bg-surface border border-border rounded text-text"
                  >
                    <option value="ALL">Mọi mức độ</option>
                    <option value="CRITICAL">Nghiêm trọng</option>
                    <option value="WARNING">Cảnh báo</option>
                    <option value="INFO">Thông tin</option>
                  </select>
                </div>
              )}

              {/* Grouped List (max 4 compact rows per page) */}
              {visibleGroups.length === 0 ? (
                <div className="py-5 text-center text-xs text-text-muted border border-dashed border-border rounded">
                  Không có nhóm sự kiện khớp bộ lọc.
                </div>
              ) : (
                <div className="border border-border rounded-sm divide-y divide-border-subtle overflow-hidden">
                  {visibleGroups.map((group) => {
                    return (
                      <div
                        key={group.key}
                        onClick={() => {
                          setSelectedGroupKey(group.key);
                          setDetailPage(1);
                          setActiveEvidenceId(null);
                        }}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedGroupKey(group.key);
                            setDetailPage(1);
                            setActiveEvidenceId(null);
                          }
                        }}
                        className="px-3.5 py-2.5 bg-surface hover:bg-surface-subtle transition-colors cursor-pointer flex items-center justify-between gap-3"
                      >
                        {/* 2-line concise summary for proctors */}
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={cn('w-2 h-2 rounded-full shrink-0', getSeverityDotClass(group.max_severity))}
                              title={`Mức độ: ${getSeverityLabel(group.max_severity)}`}
                            />
                            <span
                              className="font-mono font-bold text-[13px] text-text shrink-0 max-w-[190px] truncate"
                              title={group.agent_id}
                            >
                              {group.agent_id}
                            </span>
                            <span className="text-text-subtle shrink-0" aria-hidden="true">·</span>
                            <span
                              className="font-sans font-medium text-[13px] text-text truncate min-w-0"
                              title={group.label}
                            >
                              {group.label}
                            </span>
                            {group.has_evidence && (
                              <span
                                className="inline-flex items-center text-primary shrink-0"
                                title="Có ảnh bằng chứng"
                                aria-label="Có ảnh bằng chứng"
                              >
                                <ImageIcon className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </div>
                          <div
                            className={cn(
                              'pl-3.5 text-xs font-medium truncate',
                              getResultTextClass(group.result_code),
                            )}
                            title={group.result_label}
                          >
                            {group.result_label}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 text-xs">
                          <span className="font-mono font-bold text-text tabular-nums whitespace-nowrap">
                            {group.count} lần
                          </span>
                          <span
                            className="text-text-muted whitespace-nowrap hidden md:inline-flex items-center gap-1"
                            title={formatDateTime(group.latest_occurred_at)}
                          >
                            <Clock className="w-3 h-3 text-text-subtle" />
                            {formatRelativeTime(group.latest_occurred_at)}
                          </span>
                          <ArrowRight className="w-3.5 h-3.5 text-primary shrink-0" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Compact Pagination Footer */}
              <div className="flex items-center justify-between gap-2 text-xs text-text-muted pt-0.5">
                <span className="truncate">
                  <strong className="font-mono text-text">{filteredGroups.length}</strong> nhóm
                  {summary.is_partial && (
                    <span> · từ {summary.loaded_count}/{summary.total_count} sự kiện gần nhất</span>
                  )}
                </span>
                {totalPages > 1 && (
                  <div className="flex items-center gap-1.5 font-mono shrink-0">
                    <button
                      type="button"
                      disabled={safePage === 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      className="px-2 h-7 border border-border bg-surface rounded text-xs font-bold disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                    >
                      &lt;
                    </button>
                    <span className="text-text font-semibold px-1">
                      {safePage}/{totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage === totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      className="px-2 h-7 border border-border bg-surface rounded text-xs font-bold disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                    >
                      &gt;
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Group Detail Modal */}
      <Modal
        isOpen={Boolean(selectedGroup)}
        onClose={() => {
          setSelectedGroupKey(null);
          setActiveEvidenceId(null);
        }}
        title={
          selectedGroup
            ? `${selectedGroup.agent_id} — ${selectedGroup.label}`
            : 'Chi tiết nhóm sự kiện'
        }
        description={
          selectedGroup
            ? `${selectedGroup.result_label} · ${selectedGroup.count} lần`
            : undefined
        }
        maxWidth="xl"
      >
        {selectedGroup && (
          <div className="space-y-3 text-xs font-sans">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-border-subtle">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn('px-2 py-0.5 rounded font-semibold border', CLASSIFICATION_META[selectedGroup.classification].badgeClass)}>
                  {CLASSIFICATION_META[selectedGroup.classification].label}
                </span>
                <span className={cn('px-2 py-0.5 rounded font-semibold border', getResultBadgeClass(selectedGroup.result_code))}>
                  {selectedGroup.result_label}
                </span>
                <span className="text-text-muted">
                  Mới nhất: <strong className="font-mono text-text">{formatDateTime(selectedGroup.latest_occurred_at)}</strong>
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                leftIcon={<Monitor className="w-3.5 h-3.5" />}
                onClick={() => {
                  const target = selectedGroup.agent_id;
                  setSelectedGroupKey(null);
                  setActiveEvidenceId(null);
                  onInspectWorkstation(target);
                }}
              >
                Mở {selectedGroup.agent_id}
              </Button>
            </div>

            {session?.id && activeEvidenceId && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-text">Ảnh bằng chứng</span>
                  <button
                    type="button"
                    onClick={() => setActiveEvidenceId(null)}
                    className="text-xs text-text-muted hover:text-text underline cursor-pointer"
                  >
                    Ẩn ảnh
                  </button>
                </div>
                <ScreenEvidencePanel
                  sessionId={session.id}
                  agentId={selectedGroup.agent_id}
                  evidenceId={activeEvidenceId}
                  allowCapture={session.status === 'RUNNING'}
                />
              </div>
            )}

            <div className="divide-y divide-border-subtle border-y border-border">
              {visibleDetailEvents.map((event) => {
                const { label: resLabel, code: resCode } = normalizeEventResult(event);
                const evidenceId = extractEventEvidenceId(event);
                return (
                  <div key={event.event_id} className="py-2.5 space-y-1.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-text break-words">
                          {formatEventTarget(event)}
                        </div>
                        <div className="text-xs text-text-muted flex flex-wrap items-center gap-x-2 mt-0.5">
                          <span className="font-mono">{formatDateTime(event.occurred_at)}</span>
                          <span>·</span>
                          <span>{getSeverityLabel(event.severity)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={cn('px-2 py-0.5 rounded text-[11px] font-semibold border', getResultBadgeClass(resCode))}>
                          {resLabel}
                        </span>
                        {evidenceId && session?.id && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setActiveEvidenceId(evidenceId)}
                          >
                            Xem ảnh
                          </Button>
                        )}
                      </div>
                    </div>

                    <details className="text-[11px] text-text-muted">
                      <summary className="cursor-pointer hover:text-text select-none">
                        Chi tiết kỹ thuật
                      </summary>
                      <div className="mt-1.5 p-2 bg-surface-subtle rounded font-mono break-all space-y-0.5">
                        <div>event_id: <span className="text-text">{event.event_id}</span></div>
                        <div>event_type: <span className="text-text">{event.event_type}</span></div>
                        <div>category: <span className="text-text">{event.category}</span></div>
                        {event.correlation_id && (
                          <div>correlation_id: <span className="text-text">{event.correlation_id}</span></div>
                        )}
                        {evidenceId && (
                          <div>evidence_id: <span className="text-text">{evidenceId}</span></div>
                        )}
                        {event.payload && Object.keys(event.payload).length > 0 && (
                          <pre className="mt-1 p-2 bg-surface border border-border-subtle rounded overflow-x-auto text-[11px] text-text whitespace-pre-wrap">
                            {JSON.stringify(event.payload, null, 2)}
                          </pre>
                        )}
                      </div>
                    </details>
                  </div>
                );
              })}
            </div>

            {detailTotalPages > 1 && (
              <div className="flex items-center justify-between text-xs text-text-muted">
                <span>
                  Trang <strong className="font-mono text-text">{safeDetailPage}</strong>/{detailTotalPages} ({selectedGroup.events.length} sự kiện)
                </span>
                <div className="flex items-center gap-1 font-mono">
                  <button
                    type="button"
                    disabled={safeDetailPage === 1}
                    onClick={() => setDetailPage((p) => Math.max(1, p - 1))}
                    className="px-2 h-7 border border-border bg-surface rounded disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                  >
                    &lt;
                  </button>
                  <button
                    type="button"
                    disabled={safeDetailPage === detailTotalPages}
                    onClick={() => setDetailPage((p) => Math.min(detailTotalPages, p + 1))}
                    className="px-2 h-7 border border-border bg-surface rounded disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                  >
                    &gt;
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2 border-t border-border-subtle">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedGroupKey(null);
                  setActiveEvidenceId(null);
                }}
              >
                Đóng
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
};
