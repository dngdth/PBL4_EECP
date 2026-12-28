import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Clock,
  Terminal,
  Info,
  FileSearch,
  Image as ImageIcon,
  LayoutDashboard,
  ChevronRight,
} from 'lucide-react';
import { Modal } from '@/src/shared/ui/modal';
import { ScreenEvidencePanel } from '@/src/shared/ui/screen-evidence-panel';
import { Button } from '@/src/shared/ui/button';
import { Spinner } from '@/src/shared/ui/spinner';
import {
  ConnectionStatusBadge,
  PreflightStatusBadge,
  PolicyStateBadge,
} from './WorkstationStatusBadge';
import { listTargetCommands, retryWorkstationPreflight } from '../services/workstationApi';
import { listSecurityEvents } from '@/src/features/exam-sessions/services/sessionApi';
import { WorkstationProcessEvents } from './WorkstationProcessEvents';
import { Workstation, ExamSession, SecurityEvent, CommandItem, SessionStatus } from '@/src/domain';
import { formatDateTime, formatRelativeTime } from '@/src/shared/lib/formatters';
import { SERVICE_HEALTH_LABELS, UI_LABELS } from '@/src/shared/config/labels';
import { cn } from '@/src/shared/lib/cn';
import { WorkstationUsbEvents } from './WorkstationUsbEvents';
import {
  classifySecurityEvent,
  describeSecurityEventKind,
  extractEventEvidenceId,
  mergeSecurityEvents,
  normalizeEventResult,
} from '@/src/features/alerts';

export type InspectModalTab = 'overview' | 'diagnostics' | 'evidence' | 'commands';

export interface WorkstationInspectModalProps {
  isOpen: boolean;
  onClose: () => void;
  workstation: Workstation | null;
  sessionId?: string;
  sessionStatus?: SessionStatus;
  allowScreenCapture?: boolean;
  securityEvents?: SecurityEvent[];
  initialTab?: InspectModalTab;
  onWorkstationUpdated?: (updatedSession: ExamSession) => void;
  onViewCommandQueue?: (workstationId: string) => void;
}

const WS_EVENTS_PAGE_SIZE = 5;

const CHECK_LABELS: Record<string, { title: string; description: string }> = {
  os_lockdown: {
    title: 'Kiểm soát tiến trình',
    description: 'Kiểm soát tiến trình theo chính sách ca thi.',
  },
  exam_app: {
    title: 'Ứng dụng thi',
    description: 'Kiểm tra tiến trình ứng dụng thi theo dữ liệu tiền kiểm.',
  },
  network_firewall: {
    title: 'Tường lửa & cô lập mạng',
    description: 'Quy tắc Windows Firewall theo chính sách ca thi.',
  },
  dns_policy: {
    title: 'Chính sách tên miền (hosts)',
    description: 'Quy tắc chặn tên miền qua tệp hosts.',
  },
  policy_compliant: {
    title: 'Khớp mã chính sách',
    description: 'Hash chính sách đang áp dụng trùng với chính sách yêu cầu.',
  },
  agent_health: {
    title: 'Dịch vụ Agent',
    description: 'Hoạt động của Agent Service và phản hồi HEALTH_CHECK.',
  },
  agent_online: {
    title: 'Kết nối Agent',
    description: 'Tín hiệu kết nối Agent tại thời điểm tiền kiểm.',
  },
  peripheral_check: {
    title: 'Khóa lưu trữ USB',
    description: 'Trạng thái khóa lưu trữ USB (USBSTOR).',
  },
};

function getCommandStatusClass(status: string): string {
  switch (status) {
    case 'ACKNOWLEDGED':
      return 'bg-success-soft text-success-dark border-success/30';
    case 'PENDING':
    case 'DELIVERED':
    case 'DISPATCHED':
      return 'bg-warning-soft text-warning-dark border-warning/30';
    case 'FAILED':
    case 'TIMED_OUT':
      return 'bg-error-soft text-error-dark border-error/30';
    default:
      return 'bg-surface-subtle text-text-muted border-border';
  }
}

export const WorkstationInspectModal: React.FC<WorkstationInspectModalProps> = ({
  isOpen,
  onClose,
  workstation,
  sessionId,
  sessionStatus,
  allowScreenCapture = true,
  securityEvents = [],
  initialTab = 'overview',
  onWorkstationUpdated,
  onViewCommandQueue,
}) => {
  const [activeTab, setActiveTab] = useState<InspectModalTab>(initialTab);
  const [isRetrying, setIsRetrying] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [eventsPage, setEventsPage] = useState<number>(1);
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string | undefined>(undefined);
  const [actualEvidenceCount, setActualEvidenceCount] = useState<number | null>(null);

  const [commands, setCommands] = useState<CommandItem[]>([]);
  const [commandsLoading, setCommandsLoading] = useState<boolean>(false);
  const [commandsError, setCommandsError] = useState<string | null>(null);
  const commandsRequestIdRef = useRef(0);

  // Dedicated per-agent security event log (P2-04: never rely only on session-wide newest 200)
  const [agentEvents, setAgentEvents] = useState<SecurityEvent[]>([]);
  const [agentEventsTotal, setAgentEventsTotal] = useState<number | null>(null);
  const [agentEventsOffset, setAgentEventsOffset] = useState<number>(0);
  const [agentEventsLoading, setAgentEventsLoading] = useState<boolean>(false);
  const [agentEventsLoadingMore, setAgentEventsLoadingMore] = useState<boolean>(false);
  const [agentEventsError, setAgentEventsError] = useState<string | null>(null);
  const agentEventsRequestIdRef = useRef(0);

  useEffect(() => {
    if (isOpen && workstation) {
      commandsRequestIdRef.current += 1;
      agentEventsRequestIdRef.current += 1;
      setActiveTab(initialTab);
      setFeedback(null);
      setEventsPage(1);
      setSelectedEvidenceId(undefined);
      setActualEvidenceCount(null);
      setCommands([]);
      setCommandsError(null);
      setAgentEvents([]);
      setAgentEventsTotal(null);
      setAgentEventsOffset(0);
      setAgentEventsError(null);
      setAgentEventsLoading(false);
      setAgentEventsLoadingMore(false);
    }
  }, [isOpen, workstation?.id, sessionId, initialTab]);

  const fetchAgentEvents = useCallback(
    async (offset = 0, append = false) => {
      if (!sessionId || !workstation?.id) return;
      const reqId = ++agentEventsRequestIdRef.current;
      if (append) setAgentEventsLoadingMore(true);
      else setAgentEventsLoading(true);
      setAgentEventsError(null);
      try {
        const page = await listSecurityEvents(sessionId, {
          agent_id: workstation.id,
          limit: 200,
          offset,
        });
        if (reqId !== agentEventsRequestIdRef.current) return;
        const incoming = page.items as SecurityEvent[];
        setAgentEventsOffset(offset + incoming.length);
        setAgentEventsTotal(page.total);
        setAgentEvents((prev) =>
          append
            ? mergeSecurityEvents(prev, incoming, { mode: 'append' }).items
            : incoming,
        );
      } catch (err: any) {
        if (reqId !== agentEventsRequestIdRef.current) return;
        const status = err?.statusCode ?? err?.status;
        if (status === 403) {
          setAgentEventsError('Bạn không có quyền xem nhật ký sự kiện của máy trạm này.');
        } else {
          setAgentEventsError(err.message || 'Không thể tải nhật ký sự kiện của máy trạm.');
        }
        if (!append) {
          setAgentEvents([]);
          setAgentEventsTotal(null);
        }
      } finally {
        if (reqId === agentEventsRequestIdRef.current) {
          setAgentEventsLoading(false);
          setAgentEventsLoadingMore(false);
        }
      }
    },
    [sessionId, workstation?.id],
  );

  useEffect(() => {
    if (isOpen && activeTab === 'evidence' && sessionId && workstation?.id) {
      void fetchAgentEvents(0, false);
    }
  }, [isOpen, activeTab, sessionId, workstation?.id, fetchAgentEvents]);

  const fetchCommands = useCallback(async () => {
    if (!workstation?.id) return;
    const reqId = ++commandsRequestIdRef.current;
    setCommandsLoading(true);
    setCommandsError(null);
    try {
      const data = await listTargetCommands(workstation.id);
      if (reqId !== commandsRequestIdRef.current) return;
      setCommands(data);
    } catch (err: any) {
      if (reqId !== commandsRequestIdRef.current) return;
      setCommandsError(err.message || 'Không thể tải hàng đợi lệnh của máy trạm.');
    } finally {
      if (reqId === commandsRequestIdRef.current) {
        setCommandsLoading(false);
      }
    }
  }, [workstation?.id]);

  useEffect(() => {
    if (isOpen && activeTab === 'commands' && workstation?.id) {
      void fetchCommands();
    }
  }, [isOpen, activeTab, workstation?.id, fetchCommands]);

  const wsEvents = useMemo(() => {
    if (!workstation) return [];
    const source = sessionId ? agentEvents : securityEvents.filter((e) => e && e.agent_id === workstation.id);
    return [...source].sort((a, b) =>
      String(b.occurred_at || '').localeCompare(String(a.occurred_at || '')),
    );
  }, [sessionId, agentEvents, securityEvents, workstation]);

  const eventsTotalPages = Math.max(1, Math.ceil(wsEvents.length / WS_EVENTS_PAGE_SIZE));
  const safeEventsPage = Math.min(eventsPage, eventsTotalPages);
  const visibleWsEvents = wsEvents.slice(
    (safeEventsPage - 1) * WS_EVENTS_PAGE_SIZE,
    safeEventsPage * WS_EVENTS_PAGE_SIZE,
  );
  const hasMoreAgentEvents =
    agentEventsTotal !== null && agentEventsOffset < agentEventsTotal;

  if (!workstation) return null;

  const connectionStatus =
    workstation.connection_status ||
    (workstation.status === 'ONLINE' ||
    workstation.status === 'DEGRADED' ||
    workstation.status === 'OFFLINE'
      ? workstation.status
      : 'UNKNOWN');

  const rawChecks = workstation.preflight_checks || [];

  const handleRetry = async () => {
    if (!sessionId) return;
    setIsRetrying(true);
    setFeedback(null);
    try {
      const res = await retryWorkstationPreflight(sessionId, workstation.id);
      setFeedback({ type: 'success', text: res.message });
      onWorkstationUpdated?.(res.session);
    } catch (err: any) {
      setFeedback({ type: 'error', text: `Kiểm tra lại thất bại: ${err.message}` });
    } finally {
      setIsRetrying(false);
    }
  };

  const tabs: Array<{ key: InspectModalTab; label: string; icon: React.ReactNode; count?: number }> = [
    { key: 'overview', label: 'Tổng quan', icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
    {
      key: 'diagnostics',
      label: 'Chẩn đoán',
      icon: <FileSearch className="w-3.5 h-3.5" />,
      count: rawChecks.length > 0 ? rawChecks.length : undefined,
    },
    {
      key: 'evidence',
      label: 'Bằng chứng',
      icon: <ImageIcon className="w-3.5 h-3.5" />,
      // Only show count from actual stored evidence images — NEVER show event count as image count!
      count: actualEvidenceCount !== null && actualEvidenceCount > 0 ? actualEvidenceCount : undefined,
    },
    {
      key: 'commands',
      label: 'Lệnh',
      icon: <Terminal className="w-3.5 h-3.5" />,
      count: commands.length > 0 ? commands.length : undefined,
    },
  ];

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Máy trạm ${workstation.id}`}
      maxWidth="xl"
    >
      <div className="flex flex-col font-sans text-xs">
        {/* Clean Tab Bar */}
        <div
          role="tablist"
          aria-label="Chi tiết máy trạm"
          className="flex items-center gap-1 border-b border-border mb-4 overflow-x-auto"
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold transition-colors cursor-pointer border-b-2 -mb-px whitespace-nowrap',
                  active
                    ? 'border-primary text-primary'
                    : 'border-transparent text-text-muted hover:text-text',
                )}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={cn(
                      'px-1.5 py-0.2 rounded text-[11px] font-mono',
                      active
                        ? 'bg-primary-soft text-primary-dark'
                        : 'bg-surface-subtle text-text-muted',
                    )}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Action Feedback */}
        {feedback && (
          <div
            className={cn(
              'mb-3 px-3 py-2 rounded-sm text-xs flex items-center gap-2 border',
              feedback.type === 'success'
                ? 'bg-success-soft border-success/25 text-success-dark'
                : 'bg-error-soft border-error/30 text-error-dark',
            )}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <XCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="truncate" title={feedback.text}>{feedback.text}</span>
          </div>
        )}

        {/* Adaptive Tab Content Area (single scroll container inside Modal) */}
        <div className="min-h-[240px]">
          {/* TAB 1: TỔNG QUAN */}
          {activeTab === 'overview' && (
            <div className="space-y-4">
              {/* Primary Status Summary: Connection, Preflight, Policy */}
              <div className="grid grid-cols-1 sm:grid-cols-3 border border-border rounded-sm divide-y sm:divide-y-0 sm:divide-x divide-border bg-surface-subtle/40">
                <div className="p-3 space-y-1">
                  <div className="text-xs font-medium text-text-muted">Kết nối</div>
                  <ConnectionStatusBadge status={connectionStatus} size="sm" />
                </div>
                <div className="p-3 space-y-1">
                  <div className="text-xs font-medium text-text-muted">Kiểm tra trước thi</div>
                  {workstation.preflight_status === 'PASSED' ||
                  workstation.preflight_status === 'WARNING' ||
                  workstation.preflight_status === 'FAILED' ? (
                    <PreflightStatusBadge status={workstation.preflight_status} size="sm" />
                  ) : (
                    <span className="text-xs text-text-muted">
                      {workstation.preflight_status === 'PENDING' ? 'Đang chờ' : 'Chưa kiểm tra'}
                    </span>
                  )}
                </div>
                <div className="p-3 space-y-1">
                  <div className="text-xs font-medium text-text-muted">Chính sách đã xác nhận</div>
                  {workstation.policy_state === 'COMPLIANT' ||
                  workstation.policy_state === 'NON_COMPLIANT' ||
                  workstation.policy_state === 'FAILED' ||
                  workstation.policy_state === 'PENDING' ? (
                    <PolicyStateBadge state={workstation.policy_state} size="sm" />
                  ) : (
                    <span className="text-xs text-text-muted">
                      {workstation.policy_state === 'NOT_APPLICABLE'
                        ? 'Chưa thiết lập'
                        : 'Chưa có thông tin'}
                    </span>
                  )}
                </div>
              </div>

              {/* Machine Info: grouped heading with tight label-over-value pairs, hide empty optional fields */}
              <div className="space-y-2.5 pb-3.5 border-b border-border-subtle">
                <h4 className="text-xs font-semibold text-text-muted">Thông tin máy</h4>
                <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3">
                  <div>
                    <dt className="text-xs text-text-muted">Địa chỉ IP</dt>
                    <dd className="font-mono text-[13px] font-semibold text-text mt-0.5">
                      {workstation.ip || 'Chưa có thông tin'}
                    </dd>
                  </div>
                  {workstation.gateway_id && (
                    <div>
                      <dt className="text-xs text-text-muted">Gateway</dt>
                      <dd className="font-mono text-[13px] text-text mt-0.5">{workstation.gateway_id}</dd>
                    </div>
                  )}
                  {workstation.agent_version && (
                    <div>
                      <dt className="text-xs text-text-muted">Phiên bản Agent</dt>
                      <dd className="font-mono text-[13px] text-text mt-0.5">{workstation.agent_version}</dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-xs text-text-muted">Phản hồi gần nhất</dt>
                    <dd className="text-[13px] text-text mt-0.5">
                      {workstation.last_heartbeat ? (
                        <>
                          <span className="font-medium">{formatRelativeTime(workstation.last_heartbeat)}</span>
                          <span className="text-[11px] font-mono text-text-muted block">
                            {formatDateTime(workstation.last_heartbeat)}
                          </span>
                        </>
                      ) : (
                        <span className="text-text-muted">Chưa phản hồi</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-text-muted">Dịch vụ Agent</dt>
                    <dd className="mt-0.5">
                      {connectionStatus === 'OFFLINE' ? (
                        <div className="space-y-0.5">
                          <span className="text-[13px] text-text-muted">Chưa xác định (máy ngoại tuyến)</span>
                          {workstation.service_health && (
                            <div className="text-[11px] text-text-muted">
                              Lần cuối báo cáo: {SERVICE_HEALTH_LABELS[workstation.service_health] || workstation.service_health}
                            </div>
                          )}
                        </div>
                      ) : workstation.service_health ? (
                        <span
                          className={cn(
                            'text-[13px] font-medium',
                            workstation.service_health === 'HEALTHY' && 'text-success-dark',
                            workstation.service_health === 'DEGRADED' && 'text-warning-dark',
                            workstation.service_health === 'UNAVAILABLE' && 'text-error-dark',
                          )}
                          title="Agent hiện khởi tạo HEALTHY trước lần kiểm tra đầu tiên (sẽ được khắc phục ở PR Backend/Agent)."
                        >
                          {SERVICE_HEALTH_LABELS[workstation.service_health] || workstation.service_health}
                        </span>
                      ) : (
                        <span className="text-[13px] text-text-muted">Chưa có thông tin</span>
                      )}
                    </dd>
                  </div>
                  {(sessionStatus === 'RESTORING' ||
                    sessionStatus === 'FINISHED' ||
                    sessionStatus === 'NORMAL') && (
                    <div>
                      <dt className="text-xs text-text-muted">Khôi phục cấu hình</dt>
                      <dd className="text-[13px] font-semibold text-text mt-0.5">
                        {workstation.restored ? 'Đã xác nhận' : 'Chưa xác nhận'}
                      </dd>
                    </div>
                  )}
                  {workstation.latest_incident && (
                    <div className="col-span-2 sm:col-span-3">
                      <dt className="text-xs text-text-muted">Sự cố gần nhất</dt>
                      <dd className="text-[13px] text-text mt-0.5">
                        {workstation.latest_incident.category} · {workstation.latest_incident.severity}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>

              {/* Expandable Technical Details */}
              <details className="group text-xs text-text-muted">
                <summary className="cursor-pointer hover:text-text font-semibold select-none flex items-center gap-1 list-none">
                  <ChevronRight className="w-3.5 h-3.5 transition-transform group-open:rotate-90" />
                  <span>Chi tiết kỹ thuật</span>
                </summary>
                <div className="mt-2.5 pl-4 border-l-2 border-border font-mono text-[11px] break-all space-y-1 text-text">
                  <div><span className="text-text-muted">id: </span>{workstation.id}</div>
                  <div><span className="text-text-muted">desired_policy_hash: </span>{workstation.desired_policy_hash || '—'}</div>
                  <div><span className="text-text-muted">actual_policy_hash: </span>{workstation.actual_policy_hash || '—'}</div>
                  <div><span className="text-text-muted">active_policy_hash: </span>{workstation.active_policy_hash || '—'}</div>
                  {workstation.agent_policy_status && (
                    <div><span className="text-text-muted">agent_policy_status: </span>{workstation.agent_policy_status}</div>
                  )}
                  {workstation.latest_incident && (
                    <div>
                      <span className="text-text-muted">latest_incident_at: </span>
                      {formatDateTime(workstation.latest_incident.created_at)} ({workstation.latest_incident.status})
                    </div>
                  )}
                </div>
              </details>
            </div>
          )}

          {/* TAB 2: CHẨN ĐOÁN */}
          {activeTab === 'diagnostics' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border-subtle">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-text-muted">Tổng thể:</span>
                  <PreflightStatusBadge status={workstation.preflight_status} size="sm" />
                </div>
                {sessionId && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleRetry}
                    isLoading={isRetrying}
                    leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                  >
                    Chạy lại tiền kiểm
                  </Button>
                )}
              </div>

              {rawChecks.length === 0 ? (
                <div className="py-10 text-center space-y-1.5">
                  <Clock className="w-6 h-6 text-text-subtle mx-auto" />
                  <p className="font-semibold text-text">Chưa có kết quả kiểm tra chi tiết</p>
                  <p className="text-text-muted max-w-md mx-auto leading-relaxed">
                    Thao tác <strong>Chạy lại tiền kiểm</strong> chỉ gửi yêu cầu <span className="font-mono">HEALTH_CHECK</span> xuống máy trạm.
                    Agent Service hiện chưa gửi báo cáo từng tiêu chí kiểm tra lên Backend.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-border-subtle border-b border-border-subtle">
                  {rawChecks.map((check, idx) => {
                    const meta = CHECK_LABELS[check.name];
                    const isCritical = check.critical !== false;
                    return (
                      <details key={`${check.name}-${idx}`} className="group py-2.5">
                        <summary className="flex items-center justify-between gap-3 cursor-pointer list-none select-none">
                          <div className="flex items-center gap-2 min-w-0">
                            <ChevronRight className="w-3.5 h-3.5 text-text-subtle shrink-0 transition-transform group-open:rotate-90" />
                            <span className="font-semibold text-text truncate">
                              {meta?.title || check.name}
                            </span>
                            {!isCritical && (
                              <span className="text-[11px] text-text-subtle shrink-0">(tùy chọn)</span>
                            )}
                          </div>

                          <span className="shrink-0">
                            {check.passed ? (
                              <span className="text-success-dark font-semibold inline-flex items-center gap-1 whitespace-nowrap">
                                <CheckCircle2 className="w-4 h-4" /> Đạt
                              </span>
                            ) : isCritical ? (
                              <span className="text-error-dark font-semibold inline-flex items-center gap-1 whitespace-nowrap">
                                <XCircle className="w-4 h-4" /> Không đạt
                              </span>
                            ) : (
                              <span className="text-warning-dark font-semibold inline-flex items-center gap-1 whitespace-nowrap">
                                <AlertTriangle className="w-4 h-4" /> Cảnh báo
                              </span>
                            )}
                          </span>
                        </summary>

                        <div className="mt-2 ml-5.5 pl-3 border-l-2 border-border space-y-1 text-text-muted">
                          {check.details && (
                            <p className="text-text break-words">{check.details}</p>
                          )}
                          {meta?.description && <p>{meta.description}</p>}
                          <div className="font-mono text-[11px] text-text-subtle">
                            check: {check.name} · critical: {String(isCritical)}
                          </div>
                        </div>
                      </details>
                    );
                  })}
                </div>
              )}

              {/* Collapsible scope disclaimer */}
              <details className="text-[11px] text-text-muted pt-1">
                <summary className="cursor-pointer hover:text-text select-none inline-flex items-center gap-1.5">
                  <Info className="w-3.5 h-3.5" />
                  <span>Phạm vi kiểm tra thực tế của Agent Service</span>
                </summary>
                <p className="mt-1.5 pl-5 leading-relaxed">
                  Agent Service thực thi tệp hosts, Windows Firewall, tắt tiến trình cấm, khóa lưu trữ USB và tính toàn vẹn chính sách.
                  Hệ thống <strong>không</strong> tự bật chế độ Kiosk, khóa clipboard, phím tắt hệ điều hành hay kiểm tra màn hình đơn.
                </p>
              </details>
            </div>
          )}

          {/* TAB 3: BẰNG CHỨNG */}
          {activeTab === 'evidence' && (
            <div className="space-y-4">
              {sessionId ? (
                <>
                  <div key={`${sessionId}:${workstation.id}`}>
                    <WorkstationProcessEvents
                      sessionId={sessionId}
                      agentId={workstation.id}
                      sessionStatus={sessionStatus}
                      active={isOpen && activeTab === 'evidence'}
                    />
                    <WorkstationUsbEvents
                      sessionId={sessionId}
                      agentId={workstation.id}
                      sessionStatus={sessionStatus}
                      active={isOpen && activeTab === 'evidence'}
                      onSelectEvidence={setSelectedEvidenceId}
                    />
                  </div>
                  <ScreenEvidencePanel
                    sessionId={sessionId}
                    agentId={workstation.id}
                    evidenceId={selectedEvidenceId}
                    allowCapture={allowScreenCapture}
                    onCountChange={setActualEvidenceCount}
                  />
                </>
              ) : (
                <p className="text-text-muted">
                  Ảnh bằng chứng chỉ khả dụng trong ngữ cảnh một ca thi.
                </p>
              )}

              {selectedEvidenceId && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setSelectedEvidenceId(undefined)}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Xem tất cả bằng chứng của {workstation.id}
                  </button>
                </div>
              )}

              <div className="space-y-2.5 pt-2 border-t border-border-subtle">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold text-xs text-text">
                    Nhật ký sự kiện riêng của máy
                    {agentEventsTotal !== null ? ` (${agentEventsTotal})` : ''}
                  </h4>
                  {sessionId && (
                    <button
                      type="button"
                      onClick={() => void fetchAgentEvents(0, false)}
                      disabled={agentEventsLoading}
                      className="text-xs font-medium text-primary-dark hover:underline cursor-pointer disabled:opacity-50"
                    >
                      Làm mới
                    </button>
                  )}
                </div>

                {agentEventsError ? (
                  <p role="alert" className="py-3 px-3 bg-error-soft border border-error/30 rounded-md text-xs text-error-dark">
                    {agentEventsError}
                  </p>
                ) : agentEventsLoading && wsEvents.length === 0 ? (
                  <div className="py-6 flex items-center justify-center">
                    <Spinner size="sm" label="Đang tải nhật ký máy trạm..." />
                  </div>
                ) : wsEvents.length === 0 ? (
                  <p className="py-4 text-center text-text-muted">
                    Chưa ghi nhận sự kiện nào cho máy này.
                  </p>
                ) : (
                  <>
                    <div className="divide-y divide-border-subtle border-y border-border-subtle">
                      {visibleWsEvents.map((event) => {
                        const cls = classifySecurityEvent(event);
                        const { code: resCode, label: resLabel } = normalizeEventResult(event);
                        const evidenceId = extractEventEvidenceId(event);
                        return (
                          <div key={event.event_id} className="py-2.5 space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-semibold text-text">
                                  {describeSecurityEventKind(event)}
                                </div>
                                <div className="text-[11px] text-text-muted flex flex-wrap items-center gap-x-2 mt-0.5">
                                  <span className="font-mono">{formatDateTime(event.occurred_at)}</span>
                                  <span>·</span>
                                  <span>
                                    {cls === 'POLICY_VIOLATION'
                                      ? 'Vi phạm'
                                      : cls === 'TECHNICAL_ALERT'
                                        ? 'Lỗi kỹ thuật'
                                        : 'Hệ thống'}
                                  </span>
                                  {event.process_name && (
                                    <>
                                      <span>·</span>
                                      <span className="font-mono text-text">
                                        {event.process_name}
                                        {event.pid ? ` (${event.pid})` : ''}
                                      </span>
                                    </>
                                  )}
                                  {event.destination && (
                                    <>
                                      <span>·</span>
                                      <span className="font-mono text-text">{event.destination}</span>
                                    </>
                                  )}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span
                                  className={cn(
                                    'px-2 py-0.5 rounded text-[11px] font-semibold border whitespace-nowrap',
                                    resCode === 'BLOCKED' || resCode === 'RECOVERED'
                                      ? 'bg-success-soft text-success-dark border-success/30'
                                      : resCode === 'FAILED' || resCode === 'RECOVERY_FAILED'
                                        ? 'bg-error-soft text-error-dark border-error/30'
                                        : resCode === 'DETECTED' || resCode === 'OBSERVED' || resCode === 'CONFIG_CHANGED'
                                          ? 'bg-warning-soft text-warning-dark border-warning/30'
                                          : 'bg-surface-subtle text-text-muted border-border',
                                  )}
                                >
                                  {resLabel}
                                </span>
                                {evidenceId && sessionId && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setSelectedEvidenceId(evidenceId)}
                                  >
                                    Ảnh
                                  </Button>
                                )}
                              </div>
                            </div>

                            <details className="text-[11px] text-text-muted">
                              <summary className="cursor-pointer hover:text-text select-none">
                                Chi tiết kỹ thuật
                              </summary>
                              <div className="mt-1 pl-3 border-l-2 border-border font-mono break-all space-y-0.5">
                                <div>event_id: <span className="text-text">{event.event_id}</span></div>
                                <div>event_type: <span className="text-text">{event.event_type}</span></div>
                                {evidenceId && (
                                  <div>evidence_id: <span className="text-text">{evidenceId}</span></div>
                                )}
                                {event.payload && Object.keys(event.payload).length > 0 && (
                                  <pre className="mt-1 p-2 bg-surface-subtle rounded overflow-x-auto text-[11px] text-text whitespace-pre-wrap">
                                    {JSON.stringify(event.payload, null, 2)}
                                  </pre>
                                )}
                              </div>
                            </details>
                          </div>
                        );
                      })}
                    </div>

                    {hasMoreAgentEvents && (
                      <div className="flex justify-center pt-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          isLoading={agentEventsLoadingMore}
                          onClick={() => void fetchAgentEvents(agentEventsOffset, true)}
                        >
                          Tải thêm lịch sử ({wsEvents.length}/{agentEventsTotal})
                        </Button>
                      </div>
                    )}
                    {eventsTotalPages > 1 && (
                      <div className="flex items-center justify-between text-xs text-text-muted pt-1">
                        <span>Trang <strong className="font-mono text-text">{safeEventsPage}</strong>/{eventsTotalPages}</span>
                        <div className="flex items-center gap-1 font-mono">
                          <button
                            type="button"
                            disabled={safeEventsPage === 1}
                            onClick={() => setEventsPage((p) => Math.max(1, p - 1))}
                            className="px-2 h-7 border border-border bg-surface rounded disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                          >
                            &lt;
                          </button>
                          <button
                            type="button"
                            disabled={safeEventsPage === eventsTotalPages}
                            onClick={() => setEventsPage((p) => Math.min(eventsTotalPages, p + 1))}
                            className="px-2 h-7 border border-border bg-surface rounded disabled:opacity-40 hover:bg-surface-subtle cursor-pointer"
                          >
                            &gt;
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: LỆNH */}
          {activeTab === 'commands' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border-subtle">
                <span className="text-text-muted">
                  <strong className="font-mono text-text">{commands.length}</strong> lệnh
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void fetchCommands()}
                    isLoading={commandsLoading}
                    leftIcon={<RefreshCw className="w-3 h-3" />}
                  >
                    Làm mới
                  </Button>
                  {onViewCommandQueue && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => onViewCommandQueue(workstation.id)}
                      leftIcon={<Terminal className="w-3 h-3" />}
                    >
                      Cửa sổ riêng
                    </Button>
                  )}
                </div>
              </div>

              {commandsError && (
                <div className="p-2.5 bg-error-soft border border-error/30 rounded text-error-dark">
                  {commandsError}
                </div>
              )}

              {commandsLoading && commands.length === 0 ? (
                <div className="py-12 flex items-center justify-center">
                  <Spinner size="md" label="Đang tải..." />
                </div>
              ) : commands.length === 0 ? (
                <div className="py-12 text-center text-text-muted space-y-1">
                  <Terminal className="w-6 h-6 mx-auto text-text-subtle" />
                  <p className="font-semibold text-text">Chưa có lệnh nào</p>
                </div>
              ) : (
                <div className="divide-y divide-border-subtle border-b border-border-subtle">
                  {commands.map((cmd) => (
                    <details key={cmd.id} className="group py-2.5">
                      <summary className="flex items-center justify-between gap-2 cursor-pointer list-none select-none">
                        <div className="flex items-center gap-2 min-w-0">
                          <ChevronRight className="w-3.5 h-3.5 text-text-subtle shrink-0 transition-transform group-open:rotate-90" />
                          <span className="font-mono font-bold text-text">{cmd.type}</span>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded text-[11px] font-semibold border whitespace-nowrap',
                              getCommandStatusClass(cmd.status),
                            )}
                          >
                            {cmd.status}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-text-muted whitespace-nowrap shrink-0">
                          {formatDateTime(cmd.created_at)}
                        </span>
                      </summary>

                      <div className="mt-2 ml-5.5 pl-3 border-l-2 border-border space-y-1 text-[11px] font-mono text-text-muted break-all">
                        <div>command_id: <span className="text-text">{cmd.id}</span></div>
                        <div>attempts: <span className="text-text">{cmd.attempt_count ?? 0}</span></div>
                        {cmd.payload && Object.keys(cmd.payload).length > 0 && (
                          <pre className="mt-1 p-2 bg-surface-subtle rounded overflow-x-auto text-[11px] text-text whitespace-pre-wrap">
                            {JSON.stringify(cmd.payload, null, 2)}
                          </pre>
                        )}
                      </div>
                    </details>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Clean Footer (contextual actions live once inside their respective tabs) */}
        <div className="flex items-center justify-end pt-3 mt-3 border-t border-border-subtle">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            {UI_LABELS.actions.close}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
