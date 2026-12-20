import React, { useState, useMemo } from 'react';
import {
  Search,
  Monitor,
  LayoutGrid,
  List,
  Clock,
  ChevronRight,
  ShieldAlert,
} from 'lucide-react';
import { SessionStatus, Workstation } from '@/src/domain';
import { WorkstationCard } from './WorkstationCard';
import { ConnectionStatusBadge, PreflightStatusBadge } from './WorkstationStatusBadge';
import { cn } from '@/src/shared/lib/cn';
import { UI_LABELS } from '@/src/shared/config/labels';
import { formatRelativeTime } from '@/src/shared/lib/formatters';
import type { AgentEventStats } from '@/src/features/alerts';

export interface WorkstationGridProps {
  workstations: Workstation[];
  sessionStatus?: SessionStatus;
  onInspectWorkstation: (ws: Workstation) => void;
  onRefresh?: () => void;
  eventCountsByAgent?: Record<string, AgentEventStats>;
}

type FilterKey =
  | 'ALL'
  | 'READY'
  | 'ONLINE'
  | 'UNCHECKED'
  | 'WARNING'
  | 'FAILED'
  | 'HAS_EVENTS';

const PAGE_SIZE = 12;

function getMicroBadgeClass(value: boolean | null | undefined, nonCriticalWarning = false): string {
  if (value === true) return 'bg-success-soft border-success/30 text-success-dark';
  if (value === false) {
    return nonCriticalWarning
      ? 'bg-warning-soft border-warning/30 text-warning-dark'
      : 'bg-error-soft border-error/30 text-error-dark';
  }
  return 'bg-surface-subtle border-border text-text-muted';
}

function getMicroBadgeTitle(label: string, value: boolean | null | undefined, nonCriticalWarning = false): string {
  if (value === true) return `${label}: Đạt`;
  if (value === false) return nonCriticalWarning ? `${label}: Cảnh báo` : `${label}: Không đạt`;
  return `${label}: Chưa kiểm tra`;
}

function getConnectionStatus(ws: Workstation) {
  if (ws.connection_status) return ws.connection_status;
  if (ws.status === 'ONLINE' || ws.status === 'DEGRADED' || ws.status === 'OFFLINE') {
    return ws.status;
  }
  return 'UNKNOWN';
}

export const WorkstationGrid: React.FC<WorkstationGridProps> = ({
  workstations = [],
  sessionStatus,
  onInspectWorkstation,
  eventCountsByAgent = {},
}) => {
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<FilterKey>('ALL');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [currentPage, setCurrentPage] = useState<number>(1);

  const totalCount = workstations.length;
  const readyCount = useMemo(
    () => workstations.filter((ws) => ws.preflight_status === 'PASSED').length,
    [workstations],
  );
  const onlineCount = useMemo(
    () => workstations.filter((ws) => getConnectionStatus(ws) === 'ONLINE').length,
    [workstations],
  );
  const degradedCount = useMemo(
    () => workstations.filter((ws) => getConnectionStatus(ws) === 'DEGRADED').length,
    [workstations],
  );
  const offlineCount = useMemo(
    () => workstations.filter((ws) => getConnectionStatus(ws) === 'OFFLINE').length,
    [workstations],
  );
  const uncheckedCount = useMemo(
    () =>
      workstations.filter(
        (ws) => ws.preflight_status === 'UNKNOWN' || ws.preflight_status === 'PENDING',
      ).length,
    [workstations],
  );
  const warningCount = useMemo(
    () =>
      workstations.filter(
        (ws) => ws.preflight_status === 'WARNING' || getConnectionStatus(ws) === 'DEGRADED',
      ).length,
    [workstations],
  );
  const failedCount = useMemo(
    () =>
      workstations.filter(
        (ws) =>
          ws.preflight_status === 'FAILED' ||
          ws.policy_state === 'FAILED' ||
          getConnectionStatus(ws) === 'OFFLINE',
      ).length,
    [workstations],
  );
  const withEventsCount = useMemo(
    () => workstations.filter((ws) => (eventCountsByAgent[ws.id]?.total || 0) > 0).length,
    [workstations, eventCountsByAgent],
  );
  const hasAnyEvents = withEventsCount > 0;
  const hasAnyPreflightChecks = useMemo(
    () =>
      workstations.some((ws) => {
        const d = ws.preflight_details;
        return Boolean(
          d &&
            (d.os_lockdown !== null ||
              d.network_firewall !== null ||
              d.agent_health !== null ||
              d.peripheral_check !== null),
        );
      }),
    [workstations],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workstations.filter((ws) => {
      const matchSearch =
        !q ||
        ws.id.toLowerCase().includes(q) ||
        (ws.ip || '').toLowerCase().includes(q);
      if (!matchSearch) return false;

      const conn = getConnectionStatus(ws);
      switch (statusFilter) {
        case 'READY':
          return ws.preflight_status === 'PASSED';
        case 'ONLINE':
          return conn === 'ONLINE';
        case 'UNCHECKED':
          return ws.preflight_status === 'UNKNOWN' || ws.preflight_status === 'PENDING';
        case 'WARNING':
          return ws.preflight_status === 'WARNING' || conn === 'DEGRADED';
        case 'FAILED':
          return (
            ws.preflight_status === 'FAILED' ||
            ws.policy_state === 'FAILED' ||
            conn === 'OFFLINE'
          );
        case 'HAS_EVENTS':
          return (eventCountsByAgent[ws.id]?.total || 0) > 0;
        default:
          return true;
      }
    });
  }, [workstations, search, statusFilter, eventCountsByAgent]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const activePage = Math.min(currentPage, totalPages);
  const paginatedStations = filtered.slice((activePage - 1) * PAGE_SIZE, activePage * PAGE_SIZE);

  return (
    <div className="bg-surface border border-border rounded-sm flex flex-col h-full shadow-2xs min-w-0">
      {/* Header: Title with count + Concise plain-text connection breakdown */}
      <div className="px-4 sm:px-5 py-3 border-b border-border bg-surface flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-2 shrink-0">
          <h2 className="font-sans font-semibold text-sm text-text">
            {UI_LABELS.workstations.title} ({totalCount})
          </h2>
        </div>

        {totalCount > 0 && (
          <p className="text-xs font-sans text-text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={onlineCount > 0 ? 'text-success-dark font-medium' : 'text-text-muted'}>
              {onlineCount} trực tuyến
            </span>
            {degradedCount > 0 && (
              <>
                <span aria-hidden="true" className="text-border-dark">·</span>
                <span className="text-warning-dark font-medium">
                  {degradedCount} không ổn định
                </span>
              </>
            )}
            {offlineCount > 0 && (
              <>
                <span aria-hidden="true" className="text-border-dark">·</span>
                <span className="text-error-dark font-medium">
                  {offlineCount} ngoại tuyến
                </span>
              </>
            )}
          </p>
        )}
      </div>

      {/* Compact Toolbar: Search + Grouped Filter Dropdown + Clear + View Switcher */}
      <div className="px-4 sm:px-5 py-2.5 border-b border-border-subtle bg-surface-subtle flex flex-col sm:flex-row sm:items-center gap-2.5">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder={UI_LABELS.workstations.searchPlaceholder}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full h-9 pl-9 pr-3 text-xs sm:text-sm bg-surface text-text border border-border rounded focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-text-muted font-sans"
          />
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 flex-wrap">
          <select
            aria-label="Lọc máy trạm"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as FilterKey);
              setCurrentPage(1);
            }}
            className={cn(
              'h-9 px-2.5 text-xs sm:text-sm bg-surface border rounded focus:outline-none focus:ring-1 focus:ring-primary font-sans cursor-pointer max-w-full',
              statusFilter !== 'ALL'
                ? 'border-primary/60 text-primary-dark font-semibold'
                : 'border-border text-text',
            )}
          >
            <option value="ALL">Tất cả máy</option>
            <optgroup label="Kết nối">
              <option value="ONLINE">Trực tuyến ({onlineCount})</option>
            </optgroup>
            <optgroup label="Kiểm tra trước khi thi">
              <option value="READY">Sẵn sàng ({readyCount})</option>
              <option value="UNCHECKED">Chưa kiểm tra ({uncheckedCount})</option>
              <option value="WARNING">Cảnh báo ({warningCount})</option>
              <option value="FAILED">Lỗi / Ngoại tuyến ({failedCount})</option>
            </optgroup>
            <optgroup label="Sự kiện">
              <option value="HAS_EVENTS">Có sự kiện ({withEventsCount})</option>
            </optgroup>
          </select>

          {(statusFilter !== 'ALL' || search.trim() !== '') && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('ALL');
                setSearch('');
                setCurrentPage(1);
              }}
              className="text-xs font-sans font-bold text-primary hover:underline whitespace-nowrap cursor-pointer px-1"
            >
              {UI_LABELS.workstations.clearFilter}
            </button>
          )}

          {/* View Mode Switcher (Lưới / Danh sách) */}
          <div className="flex items-center border border-border rounded bg-surface p-0.5 shadow-2xs shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              title="Chế độ lưới (Grid)"
              className={cn(
                'p-1.5 rounded text-xs font-medium transition-colors cursor-pointer flex items-center gap-1',
                viewMode === 'grid'
                  ? 'bg-text text-surface font-semibold shadow-2xs'
                  : 'text-text-muted hover:text-text',
              )}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="hidden md:inline text-[11px]">Lưới</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              title="Chế độ danh sách (List)"
              className={cn(
                'p-1.5 rounded text-xs font-medium transition-colors cursor-pointer flex items-center gap-1',
                viewMode === 'list'
                  ? 'bg-text text-surface font-semibold shadow-2xs'
                  : 'text-text-muted hover:text-text',
              )}
            >
              <List className="w-3.5 h-3.5" />
              <span className="hidden md:inline text-[11px]">Danh sách</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Area: Grid Mode vs List Mode */}
      <div className="p-3.5 sm:p-5 flex-1 bg-surface min-w-0">
        {paginatedStations.length === 0 ? (
          <div className="py-12 text-center text-sm font-sans text-text-muted bg-surface-subtle border border-dashed border-border rounded">
            {UI_LABELS.workstations.noMatch}
          </div>
        ) : viewMode === 'grid' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
            {paginatedStations.map((ws) => (
              <WorkstationCard
                key={ws.id}
                workstation={ws}
                sessionStatus={sessionStatus}
                onInspect={onInspectWorkstation}
                eventStats={eventCountsByAgent[ws.id]}
              />
            ))}
          </div>
        ) : (
          <div className="border border-border rounded-sm overflow-hidden bg-surface">
            <div className="overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-xs font-sans">
                <thead className="bg-surface-subtle border-b border-border text-[11px] uppercase font-bold text-text-muted tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3.5 whitespace-nowrap min-w-[180px]">Máy trạm</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Kết nối</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Kiểm tra</th>
                    {hasAnyPreflightChecks && (
                      <th className="py-2.5 px-3 whitespace-nowrap">Tiêu chí</th>
                    )}
                    {hasAnyEvents && (
                      <th className="py-2.5 px-3 whitespace-nowrap">Sự kiện</th>
                    )}
                    <th className="py-2.5 px-3 whitespace-nowrap">Phản hồi</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap w-[88px]">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {paginatedStations.map((ws) => {
                    const details = ws.preflight_details;
                    const conn = getConnectionStatus(ws);
                    const stats = eventCountsByAgent[ws.id];

                    return (
                      <tr
                        key={ws.id}
                        onClick={() => onInspectWorkstation(ws)}
                        className="hover:bg-surface-subtle/80 cursor-pointer transition-colors group"
                      >
                        <td className="py-3 px-3.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={cn(
                                'w-6 h-6 rounded flex items-center justify-center shrink-0 border text-xs',
                                conn === 'ONLINE' && 'bg-success-soft border-success/30 text-success-dark',
                                conn === 'DEGRADED' && 'bg-warning-soft border-warning/30 text-warning-dark',
                                conn === 'OFFLINE' && 'bg-error-soft border-error/30 text-error-dark',
                                conn === 'UNKNOWN' && 'bg-surface-subtle border-border text-text-muted',
                              )}
                            >
                              <Monitor className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <div className="font-mono font-bold text-text text-xs break-all" title={ws.id}>
                                {ws.id}
                              </div>
                              <div className="font-mono text-[11px] text-text-muted">
                                {ws.ip || 'Chưa có IP'}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <ConnectionStatusBadge status={conn} size="sm" />
                        </td>

                        <td className="py-3 px-3">
                          {ws.preflight_status === 'PASSED' ||
                          ws.preflight_status === 'WARNING' ||
                          ws.preflight_status === 'FAILED' ? (
                            <PreflightStatusBadge status={ws.preflight_status} size="sm" />
                          ) : (
                            <span className="text-text-muted text-xs">
                              {ws.preflight_status === 'PENDING' ? 'Đang chờ' : 'Chưa kiểm tra'}
                            </span>
                          )}
                        </td>

                        {hasAnyPreflightChecks && (
                          <td className="py-3 px-3">
                            {details &&
                            (details.os_lockdown !== null ||
                              details.network_firewall !== null ||
                              details.agent_health !== null ||
                              details.peripheral_check !== null) ? (
                              <div className="flex items-center gap-1 flex-wrap">
                                {details.os_lockdown !== null && (
                                  <span
                                    className={cn(
                                      'px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold border whitespace-nowrap',
                                      getMicroBadgeClass(details.os_lockdown),
                                    )}
                                    title={getMicroBadgeTitle('Khóa môi trường / tiến trình', details.os_lockdown)}
                                  >
                                    Khóa
                                  </span>
                                )}
                                {details.network_firewall !== null && (
                                  <span
                                    className={cn(
                                      'px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold border whitespace-nowrap',
                                      getMicroBadgeClass(details.network_firewall),
                                    )}
                                    title={getMicroBadgeTitle('Tường lửa & mạng', details.network_firewall)}
                                  >
                                    Mạng
                                  </span>
                                )}
                                {details.agent_health !== null && (
                                  <span
                                    className={cn(
                                      'px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold border whitespace-nowrap',
                                      getMicroBadgeClass(details.agent_health),
                                    )}
                                    title={getMicroBadgeTitle('Tình trạng Agent', details.agent_health)}
                                  >
                                    Agent
                                  </span>
                                )}
                                {details.peripheral_check !== null && (
                                  <span
                                    className={cn(
                                      'px-1.5 py-0.5 rounded text-[10px] font-sans font-semibold border whitespace-nowrap',
                                      getMicroBadgeClass(details.peripheral_check, true),
                                    )}
                                    title={getMicroBadgeTitle('Thiết bị ngoại vi (USB)', details.peripheral_check, true)}
                                  >
                                    USB
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-text-subtle">—</span>
                            )}
                          </td>
                        )}

                        {hasAnyEvents && (
                          <td className="py-3 px-3 whitespace-nowrap">
                            {stats && stats.total > 0 ? (
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border',
                                  stats.critical > 0
                                    ? 'bg-error-soft text-error-dark border-error/30'
                                    : stats.warning > 0
                                      ? 'bg-warning-soft text-warning-dark border-warning/30'
                                      : 'bg-surface-subtle text-text-muted border-border',
                                )}
                              >
                                <ShieldAlert className="w-3 h-3" />
                                {stats.total}
                              </span>
                            ) : (
                              <span className="text-text-subtle">—</span>
                            )}
                          </td>
                        )}

                        <td className="py-3 px-3 text-text-muted text-xs whitespace-nowrap">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3 text-text-subtle" />
                            <span>{formatRelativeTime(ws.last_heartbeat)}</span>
                          </span>
                        </td>

                        <td className="py-3 px-3 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-0.5 text-xs font-medium text-primary group-hover:underline">
                            <span>Chi tiết</span>
                            <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Pagination Footer */}
      <div className="mt-auto px-4 sm:px-5 py-3 bg-surface-subtle border-t border-border">
        <div className="flex flex-col sm:flex-row justify-between items-center gap-2 text-xs">
          <span className="text-text-muted font-sans text-xs text-center sm:text-left">
            {UI_LABELS.workstations.page} <strong className="text-text font-mono">{activePage}</strong> /{' '}
            <strong className="text-text font-mono">{totalPages}</strong> ({filtered.length} {UI_LABELS.environment.workstations})
          </span>

          {totalPages > 1 && (
            <div className="flex items-center gap-1.5 flex-wrap justify-center font-mono">
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={activePage === 1}
                className="w-7 h-7 flex items-center justify-center border border-border bg-surface rounded text-xs font-bold disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                aria-label="Trang trước"
              >
                &lt;
              </button>
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => (
                <button
                  key={pg}
                  type="button"
                  onClick={() => setCurrentPage(pg)}
                  className={cn(
                    'w-7 h-7 flex items-center justify-center border rounded text-xs font-bold transition-colors cursor-pointer',
                    activePage === pg
                      ? 'bg-surface text-text border-text shadow-xs'
                      : 'bg-surface text-text-muted border-border hover:bg-surface-subtle',
                  )}
                >
                  {pg}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={activePage === totalPages}
                className="w-7 h-7 flex items-center justify-center border border-border bg-surface rounded text-xs font-bold disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                aria-label="Trang sau"
              >
                &gt;
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
