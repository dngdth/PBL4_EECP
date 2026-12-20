import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, X, ChevronDown, ChevronUp, Image as ImageIcon, Network } from 'lucide-react';
import { ExamSession, ActivityItem, SecurityEvent } from '@/src/domain';
import { ApiError } from '@/src/shared/api/errors';
import {
  assignSessionExaminers,
  listUsers,
  useAuth,
  UserAccount,
} from '@/src/features/auth';
import {
  getSession,
  listSecurityEvents,
  updateSessionStatus,
  SessionHeader,
  SessionLifecycleStepper,
  SessionEnvironmentCard,
  CompletedSummaryCard,
  DeployPolicyModal,
  ForceStartDialog,
  FinishSessionModal,
  InterveneStatusModal,
} from '@/src/features/exam-sessions';
import {
  WorkstationGrid,
  WorkstationInspectModal,
  CommandQueueModal,
} from '@/src/features/workstations';
import { listGateways, GatewayOperationalState } from '@/src/features/gateways/services/gatewayApi';
import { PolicySummaryCard } from '@/src/features/security-policy';
import { ActivityFeed, ActivityDetailModal } from '@/src/features/recent-activity';
import { AlertPanel, countEventsByAgent, mergeSecurityEvents } from '@/src/features/alerts';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';
import { Spinner } from '@/src/shared/ui/spinner';
import { Modal } from '@/src/shared/ui/modal';
import { Badge } from '@/src/shared/ui/badge';
import { ScreenEvidencePanel } from '@/src/shared/ui/screen-evidence-panel';
import { Button } from '@/src/shared/ui/button';
import { GATEWAY_STATUS_LABELS } from '@/src/shared/config/labels';
import { formatDateTime } from '@/src/shared/lib/formatters';

export const SessionDetailPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { isAdmin } = useAuth();

  const [session, setSession] = useState<ExamSession | null>(null);
  const [gatewayState, setGatewayState] = useState<GatewayOperationalState | null>(null);
  const [hasEventGap, setHasEventGap] = useState<boolean>(false);
  const [isGatewayModalOpen, setIsGatewayModalOpen] = useState<boolean>(false);
  const [isEvidenceSectionOpen, setIsEvidenceSectionOpen] = useState<boolean>(false);
  const [isLoadingMoreEvents, setIsLoadingMoreEvents] = useState<boolean>(false);
  const [isAssignExaminersOpen, setIsAssignExaminersOpen] = useState(false);
  const [availableExaminers, setAvailableExaminers] = useState<UserAccount[]>([]);
  const [draftExaminerIds, setDraftExaminerIds] = useState<string[]>([]);
  const [isSavingExaminers, setIsSavingExaminers] = useState(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);

  // Modals & Inspection
  const [isDeployModalOpen, setIsDeployModalOpen] = useState<boolean>(false);
  const [isForceStartOpen, setIsForceStartOpen] = useState<boolean>(false);
  const [isFinishModalOpen, setIsFinishModalOpen] = useState<boolean>(false);
  const [isInterveneModalOpen, setIsInterveneModalOpen] = useState<boolean>(false);
  const [inspectingWorkstationId, setInspectingWorkstationId] = useState<string | null>(null);
  const [selectedActivity, setSelectedActivity] = useState<ActivityItem | null>(null);
  const [commandQueueTarget, setCommandQueueTarget] = useState<{
    id: string;
    type: 'GATEWAY' | 'WORKSTATION';
  } | null>(null);

  const inspectingWorkstation = useMemo(() => {
    if (!inspectingWorkstationId || !session) return null;
    return session.workstations.find((w) => w.id === inspectingWorkstationId) || null;
  }, [session, inspectingWorkstationId]);

  const eventCountsByAgent = useMemo(
    () => countEventsByAgent(session?.security_events || []),
    [session?.security_events],
  );

  // Auto-polling toggle for active phases
  const [autoPoll] = useState<boolean>(true);

  const gatewayForbiddenForRef = React.useRef<string | null>(null);
  const sessionRequestIdRef = React.useRef(0);
  const gatewayRequestIdRef = React.useRef(0);
  const [gatewayStateNote, setGatewayStateNote] = useState<string | null>(null);

  const fetchSessionData = useCallback(async (isBackground = false) => {
    if (!sessionId) return;
    const reqId = ++sessionRequestIdRef.current;
    if (!isBackground) setIsRefreshing(true);
    setErrorMsg(null);

    try {
      const data = await getSession(sessionId);
      if (reqId !== sessionRequestIdRef.current) return;
      setSession((prev) => {
        // Preserve already-loaded older security events across polls/refreshes for the same session
        if (prev && prev.id === data.id && prev.security_events.length > 0) {
          const { items, has_gap } = mergeSecurityEvents(
            prev.security_events,
            data.security_events,
            { mode: 'prepend' },
          );
          if (has_gap) setHasEventGap(true);
          const serverTotal = data.security_events_total ?? items.length;
          return {
            ...data,
            security_events: items,
            security_events_total: has_gap ? serverTotal : Math.max(serverTotal, items.length),
          };
        }
        setHasEventGap(false);
        return data;
      });
    } catch (err: any) {
      if (reqId !== sessionRequestIdRef.current) return;
      if (!isBackground) {
        setErrorMsg(err.message || 'Không thể tải thông tin ca thi.');
      }
    } finally {
      if (reqId === sessionRequestIdRef.current) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [sessionId]);

  // Fetch authoritative Gateway operational health from /api/v2/gateways (never mock)
  const gatewayId = session?.gateway_id || null;
  const fetchGatewayState = useCallback(async () => {
    const reqId = ++gatewayRequestIdRef.current;
    if (!gatewayId) {
      setGatewayState(null);
      setGatewayStateNote(null);
      gatewayForbiddenForRef.current = null;
      return;
    }
    if (gatewayForbiddenForRef.current === gatewayId) {
      return;
    }
    try {
      const list = await listGateways();
      if (reqId !== gatewayRequestIdRef.current) return;
      setGatewayState(list.find((gw) => gw.gateway_id === gatewayId) || null);
      setGatewayStateNote(null);
    } catch (err: unknown) {
      if (reqId !== gatewayRequestIdRef.current) return;
      setGatewayState(null);
      if (err instanceof ApiError && err.statusCode === 403) {
        gatewayForbiddenForRef.current = gatewayId;
        setGatewayStateNote('Không có quyền xem trạng thái Gateway');
      } else {
        setGatewayStateNote(null);
      }
    }
  }, [gatewayId]);

  const handleLoadMoreEvents = useCallback(async () => {
    if (!session || isLoadingMoreEvents) return;
    const loadedCount = session.security_events.length;
    setIsLoadingMoreEvents(true);
    try {
      const page = await listSecurityEvents(session.id, {
        offset: loadedCount,
        limit: 200,
      });
      setSession((prev) => {
        if (!prev || prev.id !== session.id) return prev;
        const { items } = mergeSecurityEvents(
          prev.security_events,
          page.items as SecurityEvent[],
          { mode: 'append' },
        );
        return {
          ...prev,
          security_events: items,
          security_events_total: Math.max(page.total, items.length),
        };
      });
    } catch (err: any) {
      setActionError(err.message || 'Không thể tải thêm lịch sử sự kiện.');
    } finally {
      setIsLoadingMoreEvents(false);
    }
  }, [session, isLoadingMoreEvents]);

  // Initial load
  useEffect(() => {
    fetchSessionData(false);
  }, [fetchSessionData]);

  useEffect(() => {
    void fetchGatewayState();
  }, [fetchGatewayState]);

  useRealtimeRefresh(() => {
    fetchSessionData(true);
    void fetchGatewayState();
  }, ['sessions', 'agents', 'commands', 'api']);

  // Auto-polling when deploying, preflight, running, or readiness phases
  const sessionStatus = session?.status;
  useEffect(() => {
    if (!autoPoll || !sessionStatus) return;
    const isFastPolling =
      sessionStatus === 'CREATED' ||
      sessionStatus === 'DEPLOYING' ||
      sessionStatus === 'PREFLIGHT' ||
      sessionStatus === 'RUNNING';

    const intervalMs = isFastPolling ? 2000 : 10000;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchSessionData(true);
      }
    }, intervalMs);

    return () => clearInterval(timer);
  }, [autoPoll, sessionStatus, fetchSessionData]);

  const handleSessionUpdated = (updated: ExamSession) => {
    setSession(updated);
  };

  const handleMarkReady = async () => {
    if (!session) return;
    setIsTransitioning(true);
    setActionError(null);
    try {
      const result = await updateSessionStatus(session.id, 'READY');
      handleSessionUpdated(result.session);
    } catch (err: any) {
      setActionError(err.message || 'Không thể chuyển ca thi sang trạng thái READY.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const handleInspectWorkstationById = (wsId: string) => {
    setInspectingWorkstationId(wsId);
  };

  const handleRetryRestore = async () => {
    if (!session) return;
    setIsTransitioning(true);
    setActionError(null);
    try {
      const result = await updateSessionStatus(session.id, 'FINISHED');
      handleSessionUpdated(result.session);
    } catch (err: any) {
      setActionError(err.message || 'Không thể gửi lại lệnh khôi phục.');
    } finally {
      setIsTransitioning(false);
    }
  };

  const openAssignExaminers = async () => {
    if (!session) return;
    setDraftExaminerIds((session.examiners || []).map((ex) => ex.id));
    setIsAssignExaminersOpen(true);
    try {
      const users = await listUsers({ role: 'EXAMINER', active_only: true });
      setAvailableExaminers(users);
    } catch {
      setAvailableExaminers([]);
    }
  };

  const handleSaveExaminers = async () => {
    if (!session) return;
    setIsSavingExaminers(true);
    setActionError(null);
    try {
      await assignSessionExaminers(session.id, draftExaminerIds);
      await fetchSessionData(true);
      setIsAssignExaminersOpen(false);
    } catch (err: any) {
      setActionError(err.message || 'Không thể cập nhật danh sách giám thị.');
    } finally {
      setIsSavingExaminers(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 min-h-[400px]">
        <Spinner size="lg" label="Đang tải dữ liệu ca thi..." />
      </div>
    );
  }

  if (errorMsg || !session) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
        <div className="w-12 h-12 rounded-full bg-error-soft text-error-dark flex items-center justify-center mb-3">
          <AlertCircle className="w-6 h-6" />
        </div>
        <h2 className="text-base font-bold text-text mb-1">Lỗi tải dữ liệu</h2>
        <p className="text-xs text-text-muted mb-4 max-w-sm">{errorMsg || 'Không tìm thấy ca thi.'}</p>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => fetchSessionData(false)}>
            Thử lại
          </Button>
          <Link to="/sessions">
            <Button variant="outline" size="sm">
              <ArrowLeft className="w-3.5 h-3.5 mr-1" />
              Về danh sách
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const isCompleted =
    session.status === 'FINISHED' ||
    session.status === 'NORMAL';

  return (
    <div className="flex flex-col min-h-full w-full overflow-x-hidden">
      {/* 1. Session Header */}
      <SessionHeader
        session={session}
        onRefresh={() => fetchSessionData(false)}
        isRefreshing={isRefreshing}
        onOpenDeployModal={() => setIsDeployModalOpen(true)}
        onMarkReady={handleMarkReady}
        onForceStart={() => setIsForceStartOpen(true)}
        onFinishExam={() => setIsFinishModalOpen(true)}
        onOpenInterveneModal={() => setIsInterveneModalOpen(true)}
        isStarting={isTransitioning}
      />

      {/* 2. Main Content Canvas */}
      <div className="w-full max-w-[1600px] mx-auto p-4 sm:p-6 lg:p-8 space-y-5 flex-1 min-w-0">
        {actionError && (
          <div className="p-3 bg-error-soft border border-error/30 rounded text-xs text-error-dark">
            {actionError}
          </div>
        )}
        {/* Session Lifecycle Progress (single border, compact vertical height) */}
        <SessionLifecycleStepper
          status={session.status}
          hasGateway={Boolean(session.gateway_id)}
          forceStarted={session.force_started}
          forceStartReason={session.force_start_reason}
        />

        {/* Completed Summary Banner */}
        {isCompleted && (
          <CompletedSummaryCard
            session={session}
            onRetryRestore={handleRetryRestore}
            isRetrying={isTransitioning}
          />
        )}

        {/* Alerts & Critical Diagnostics Panel */}
        <AlertPanel
          session={session}
          hasEventGap={hasEventGap}
          onInspectWorkstation={(wsOrId) =>
            typeof wsOrId === 'string'
              ? handleInspectWorkstationById(wsOrId)
              : setInspectingWorkstationId(wsOrId.id)
          }
          onLoadMoreEvents={handleLoadMoreEvents}
          isLoadingMoreEvents={isLoadingMoreEvents}
        />

        {/* 2-Column Responsive Dashboard Layout (>= lg) */}
        <div className="hidden lg:grid lg:grid-cols-12 gap-5 items-start">
          {/* Left Column (25%): Context, Policy & Activity Feed */}
          <div className="lg:col-span-3 xl:col-span-3 flex flex-col gap-4 min-w-0">
            {/* 1. Môi trường */}
            <SessionEnvironmentCard
              roomId={session.room_id}
              gatewayId={session.gateway_id}
              gatewayState={gatewayState}
              unavailableLabel={gatewayStateNote}
              workstationCount={session.workstations.length}
              onOpenCommandQueue={(gwId) => setCommandQueueTarget({ id: gwId, type: 'GATEWAY' })}
              onViewGatewayDetails={gatewayState ? () => setIsGatewayModalOpen(true) : undefined}
            />

            {/* Giám thị phụ trách */}
            <div className="bg-surface border border-border rounded-sm shadow-2xs p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs uppercase tracking-wider font-bold text-text-muted">
                  Giám thị phụ trách
                </h3>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={openAssignExaminers}
                    className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                  >
                    Phân công
                  </button>
                )}
              </div>
              {session.examiners && session.examiners.length > 0 ? (
                <ul className="divide-y divide-border-subtle">
                  {session.examiners.map((examiner) => (
                    <li
                      key={examiner.id}
                      className="flex items-center justify-between gap-2 py-1.5 text-xs"
                    >
                      <span className="font-medium text-text truncate">{examiner.full_name}</span>
                      <span className="font-mono text-[11px] text-text-muted shrink-0">@{examiner.username}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-text-muted">Chưa phân công giám thị riêng.</p>
              )}
            </div>

            {/* 2. Chính sách bảo mật */}
            <PolicySummaryCard
              policy={session.policy}
              status={session.status}
              gatewayId={session.gateway_id}
              gatewayPolicyHash={session.gateway_policy_hash}
              workstations={session.workstations}
              onDeployClick={() => setIsDeployModalOpen(true)}
              canDeploy={session.status !== 'RUNNING' && !isCompleted}
            />

            {/* 3. Hoạt động gần đây */}
            <ActivityFeed
              activities={session.activity_log}
              onSelectActivity={(act) => setSelectedActivity(act)}
              onInspectWorkstation={handleInspectWorkstationById}
            />
          </div>

          {/* Right Column (75%): Workstation Health & Monitor Grid */}
          <div className="lg:col-span-9 xl:col-span-9 flex flex-col min-w-0">
            <WorkstationGrid
              workstations={session.workstations}
              eventCountsByAgent={eventCountsByAgent}
              onInspectWorkstation={(ws) => setInspectingWorkstationId(ws.id)}
              onRefresh={() => fetchSessionData(false)}
            />
          </div>
        </div>

        {/* Mobile & Tablet Stacked Layout (< lg) */}
        <div className="flex flex-col gap-4 lg:hidden min-w-0">
          {/* 1. Môi trường */}
          <section className="min-w-0">
            <SessionEnvironmentCard
              roomId={session.room_id}
              gatewayId={session.gateway_id}
              gatewayState={gatewayState}
              unavailableLabel={gatewayStateNote}
              workstationCount={session.workstations.length}
              onOpenCommandQueue={(gwId) => setCommandQueueTarget({ id: gwId, type: 'GATEWAY' })}
              onViewGatewayDetails={gatewayState ? () => setIsGatewayModalOpen(true) : undefined}
            />
          </section>

          {/* Giám thị phụ trách (parity with desktop) */}
          <section className="bg-surface border border-border rounded-sm shadow-2xs p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs uppercase tracking-wider font-bold text-text-muted">
                Giám thị phụ trách
              </h3>
              {isAdmin && (
                <button
                  type="button"
                  onClick={openAssignExaminers}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                >
                  Phân công
                </button>
              )}
            </div>
            {session.examiners && session.examiners.length > 0 ? (
              <ul className="divide-y divide-border-subtle">
                {session.examiners.map((examiner) => (
                  <li
                    key={examiner.id}
                    className="flex items-center justify-between gap-2 py-1.5 text-xs"
                  >
                    <span className="font-medium text-text truncate">{examiner.full_name}</span>
                    <span className="font-mono text-[11px] text-text-muted shrink-0">@{examiner.username}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-text-muted">Chưa phân công giám thị riêng.</p>
            )}
          </section>

          {/* 2. Chính sách bảo mật */}
          <section className="min-w-0">
            <PolicySummaryCard
              policy={session.policy}
              status={session.status}
              gatewayId={session.gateway_id}
              gatewayPolicyHash={session.gateway_policy_hash}
              workstations={session.workstations}
              onDeployClick={() => setIsDeployModalOpen(true)}
              canDeploy={session.status !== 'RUNNING' && !isCompleted}
            />
          </section>

          {/* Workstations Grid */}
          <section className="min-w-0">
            <WorkstationGrid
              workstations={session.workstations}
              eventCountsByAgent={eventCountsByAgent}
              onInspectWorkstation={(ws) => setInspectingWorkstationId(ws.id)}
              onRefresh={() => fetchSessionData(false)}
            />
          </section>

          {/* 3. Hoạt động gần đây */}
          <section className="min-w-0 w-full">
            <ActivityFeed
              activities={session.activity_log}
              onSelectActivity={(act) => setSelectedActivity(act)}
              onInspectWorkstation={handleInspectWorkstationById}
            />
          </section>
        </div>

        {/* Session-wide Screen Evidence (collapsible card to keep monitoring view clean) */}
        <section className="bg-surface border border-border rounded-sm shadow-2xs overflow-hidden">
          <button
            type="button"
            onClick={() => setIsEvidenceSectionOpen((prev) => !prev)}
            className="w-full px-4 py-3 bg-surface-subtle hover:bg-surface-muted/40 transition-colors flex items-center justify-between gap-2 text-left cursor-pointer"
            aria-expanded={isEvidenceSectionOpen}
          >
            <div className="flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-primary shrink-0" />
              <span className="text-xs uppercase tracking-wider font-bold text-text">
                Kho ảnh bằng chứng toàn ca thi
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-text-muted">
              <span>{isEvidenceSectionOpen ? 'Thu gọn' : 'Mở rộng'}</span>
              {isEvidenceSectionOpen ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </span>
          </button>
          {isEvidenceSectionOpen && (
            <div className="p-4 border-t border-border-subtle">
              <ScreenEvidencePanel
                sessionId={session.id}
                agentIds={session.workstations.map((workstation) => workstation.id)}
                allowCapture={session.status === 'RUNNING'}
              />
            </div>
          )}
        </section>
      </div>

      {/* Modals */}
      {isDeployModalOpen && (
        <DeployPolicyModal
          isOpen={isDeployModalOpen}
          onClose={() => setIsDeployModalOpen(false)}
          session={session}
          onSuccess={handleSessionUpdated}
        />
      )}

      {isForceStartOpen && (
        <ForceStartDialog
          isOpen={isForceStartOpen}
          onClose={() => setIsForceStartOpen(false)}
          session={session}
          onSuccess={handleSessionUpdated}
        />
      )}

      {isFinishModalOpen && (
        <FinishSessionModal
          isOpen={isFinishModalOpen}
          onClose={() => setIsFinishModalOpen(false)}
          session={session}
          onSuccess={handleSessionUpdated}
        />
      )}

      {inspectingWorkstation && (
        <WorkstationInspectModal
          isOpen={Boolean(inspectingWorkstation)}
          onClose={() => setInspectingWorkstationId(null)}
          workstation={inspectingWorkstation}
          sessionId={session.id}
          sessionStatus={session.status}
          securityEvents={session.security_events}
          allowScreenCapture={session.status === 'RUNNING'}
          onWorkstationUpdated={handleSessionUpdated}
          onViewCommandQueue={(wsId) => setCommandQueueTarget({ id: wsId, type: 'WORKSTATION' })}
        />
      )}

      {/* Activity Event Detail Pop-up Modal */}
      <ActivityDetailModal
        sessionId={session.id}
        allowScreenCapture={session.status === 'RUNNING'}
        activity={selectedActivity}
        isOpen={Boolean(selectedActivity)}
        onClose={() => setSelectedActivity(null)}
        onInspectWorkstation={handleInspectWorkstationById}
      />

      {/* Gateway Operational Detail Modal */}
      <Modal
        isOpen={isGatewayModalOpen && Boolean(gatewayState)}
        onClose={() => setIsGatewayModalOpen(false)}
        title={`Chi tiết Gateway: ${gatewayState?.gateway_id || ''}`}
        description={gatewayState ? `Phòng ${gatewayState.room_id} · Phiên bản ${gatewayState.version}` : undefined}
        maxWidth="md"
      >
        {gatewayState && (
          <div className="space-y-3 text-xs font-sans">
            <div className="flex items-center justify-between p-3 bg-surface-subtle border border-border rounded-sm">
              <div className="flex items-center gap-2 font-mono font-bold text-text">
                <Network className="w-4 h-4 text-primary" />
                <span>{gatewayState.gateway_id}</span>
              </div>
              <Badge
                variant={
                  gatewayState.status === 'ONLINE'
                    ? 'success'
                    : gatewayState.status === 'DEGRADED'
                      ? 'warning'
                      : 'error'
                }
                dot
                size="sm"
              >
                {GATEWAY_STATUS_LABELS[gatewayState.status] || gatewayState.status}
              </Badge>
            </div>
            <dl className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 bg-surface border border-border rounded-sm">
                <dt className="text-text-muted">Kết nối máy chủ</dt>
                <dd className="font-semibold text-text mt-0.5">
                  {GATEWAY_STATUS_LABELS[gatewayState.backend_uplink_status] ||
                    gatewayState.backend_uplink_status}
                </dd>
              </div>
              <div className="p-2.5 bg-surface border border-border rounded-sm">
                <dt className="text-text-muted">Máy trạm kết nối</dt>
                <dd className="font-mono font-semibold text-text mt-0.5">
                  {gatewayState.connected_agent_count}
                </dd>
              </div>
              <div className="p-2.5 bg-surface border border-border rounded-sm">
                <dt className="text-text-muted">Sự kiện chờ gửi</dt>
                <dd className="font-mono font-semibold text-text mt-0.5">
                  {gatewayState.pending_event_count ?? 'Chưa có'}
                </dd>
              </div>
              <div className="p-2.5 bg-surface border border-border rounded-sm">
                <dt className="text-text-muted">Phản hồi gần nhất</dt>
                <dd className="font-mono font-semibold text-text mt-0.5">
                  {gatewayState.last_seen ? formatDateTime(gatewayState.last_seen) : 'Chưa có'}
                </dd>
              </div>
              {gatewayState.last_flush_error && (
                <div className="col-span-2 p-2.5 bg-error-soft border border-error/30 rounded-sm">
                  <dt className="text-error-dark font-semibold">Lỗi đồng bộ gần nhất</dt>
                  <dd className="font-mono text-error-dark mt-0.5 break-words">
                    {gatewayState.last_flush_error}
                  </dd>
                </div>
              )}
            </dl>
            <div className="flex justify-end pt-2 border-t border-border-subtle">
              <Button variant="secondary" size="sm" onClick={() => setIsGatewayModalOpen(false)}>
                Đóng
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Command Queue Modal (Gateway / Agent Commands) */}
      <CommandQueueModal
        isOpen={Boolean(commandQueueTarget)}
        targetId={commandQueueTarget?.id || ''}
        targetType={commandQueueTarget?.type}
        onClose={() => setCommandQueueTarget(null)}
      />

      {/* Intervene Status Modal (Admin Status Override) */}
      <InterveneStatusModal
        isOpen={isInterveneModalOpen}
        session={session}
        onClose={() => setIsInterveneModalOpen(false)}
        onSuccess={handleSessionUpdated}
      />

      {isAssignExaminersOpen && (
        <div className="fixed inset-0 z-50 bg-text/40 backdrop-blur-xs grid place-items-center p-4">
          <div className="w-full max-w-md bg-surface border border-border rounded shadow-lg p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-border-subtle pb-3">
              <h2 className="text-base font-bold text-text">Phân công Giám thị ca thi</h2>
              <button
                type="button"
                onClick={() => setIsAssignExaminersOpen(false)}
                className="p-1 text-text-muted hover:text-text"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-2">
              {availableExaminers.length === 0 ? (
                <p className="text-xs text-text-muted">Chưa có tài khoản giám thị nào đang hoạt động.</p>
              ) : (
                availableExaminers.map((examiner) => {
                  const checked = draftExaminerIds.includes(examiner.id);
                  return (
                    <label
                      key={examiner.id}
                      className="flex items-center gap-2.5 p-2.5 rounded border border-border hover:bg-surface-subtle cursor-pointer text-xs"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraftExaminerIds((prev) =>
                            prev.includes(examiner.id)
                              ? prev.filter((id) => id !== examiner.id)
                              : [...prev, examiner.id],
                          )
                        }
                      />
                      <div>
                        <div className="font-semibold text-text">{examiner.full_name}</div>
                        <div className="font-mono text-[11px] text-text-muted">
                          @{examiner.username}
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setIsAssignExaminersOpen(false)}>
                Hủy
              </Button>
              <Button onClick={handleSaveExaminers} isLoading={isSavingExaminers}>
                Lưu phân công
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
