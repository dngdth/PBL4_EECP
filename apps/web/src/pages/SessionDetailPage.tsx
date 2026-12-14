import React, { useEffect, useState, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { AlertCircle, ArrowLeft, Users, X } from 'lucide-react';
import { ExamSession, Workstation, ActivityItem } from '@/src/domain';
import {
  assignSessionExaminers,
  listUsers,
  useAuth,
  UserAccount,
} from '@/src/features/auth';
import {
  finishSession,
  getSession,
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
import { PolicySummaryCard } from '@/src/features/security-policy';
import { ActivityFeed, ActivityDetailModal } from '@/src/features/recent-activity';
import { AlertPanel } from '@/src/features/alerts';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';
import { Spinner } from '@/src/shared/ui/spinner';
import { ScreenEvidencePanel } from '@/src/shared/ui/screen-evidence-panel';
import { Button } from '@/src/shared/ui/button';

export const SessionDetailPage: React.FC = () => {
  const { sessionId } = useParams<{ sessionId: string }>();
  return <React.Fragment key={sessionId}><SessionDetails sessionId={sessionId} /></React.Fragment>;
};

const SessionDetails: React.FC<{ sessionId?: string }> = ({ sessionId }) => {
  const { isAdmin } = useAuth();

  const [session, setSession] = useState<ExamSession | null>(null);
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

  const inspectingWorkstation = React.useMemo(() => {
    if (!inspectingWorkstationId || !session) return null;
    return session.workstations.find((w) => w.id === inspectingWorkstationId) || null;
  }, [session, inspectingWorkstationId]);

  // Auto-polling toggle for active phases
  const [autoPoll] = useState<boolean>(true);

  const fetchSessionData = useCallback(async (isBackground = false) => {
    if (!sessionId) return;
    if (!isBackground) setIsRefreshing(true);
    setErrorMsg(null);

    try {
      const data = await getSession(sessionId);
      setSession(data);
    } catch (err: any) {
      if (!isBackground) {
        setErrorMsg(err.message || 'Không thể tải thông tin ca thi.');
      }
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [sessionId]);

  // Initial load
  useEffect(() => {
    fetchSessionData(false);
  }, [fetchSessionData]);

  useRealtimeRefresh(() => {
    fetchSessionData(true);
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
      const result = await finishSession(session);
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
  const isRestoring = session.status === 'RESTORING';
  const canFinish = session.gateway_id ? session.status === 'RUNNING' : !isCompleted && !isRestoring;
  const canDeploy = session.gateway_id
    ? session.status === 'CREATED' || session.status === 'DEGRADED'
    : session.status === 'CREATED' || session.status === 'READY';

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
        onFinishExam={canFinish ? () => setIsFinishModalOpen(true) : undefined}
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
        {/* Session Lifecycle Progress */}
        <section className="bg-surface border border-border rounded p-4 sm:p-5 shadow-2xs">
          <SessionLifecycleStepper 
            status={session.status} 
            hasGateway={Boolean(session.gateway_id)} 
          />
        </section>

        {/* Completed Summary Banner */}
        {(isCompleted || isRestoring) && (
          <CompletedSummaryCard
            session={session}
            onRetryRestore={isRestoring || (!session.gateway_id && session.status === 'FINISHED') ? handleRetryRestore : undefined}
            isRetrying={isTransitioning}
          />
        )}

        {/* Alerts & Critical Diagnostics Panel */}
        <AlertPanel
          session={session}
          onInspectWorkstation={(wsOrId) =>
            typeof wsOrId === 'string'
              ? handleInspectWorkstationById(wsOrId)
              : setInspectingWorkstationId(wsOrId.id)
          }
        />

        {/* 2-Column Responsive Dashboard Layout (>= lg) */}
        <div className="hidden lg:grid lg:grid-cols-12 gap-5 items-start">
          {/* Left Column (25%): Context, Policy & Activity Feed */}
          <div className="lg:col-span-3 xl:col-span-3 flex flex-col gap-4 min-w-0">
            {/* 1. Môi trường */}
            <SessionEnvironmentCard
              roomId={session.room_id}
              gatewayId={session.gateway_id}
              workstationCount={session.workstations.length}
              onOpenCommandQueue={(gwId) => setCommandQueueTarget({ id: gwId, type: 'GATEWAY' })}
            />

            {/* Giám thị phụ trách */}
            <div className="bg-surface border border-border rounded shadow-2xs p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs uppercase tracking-wider font-bold text-text-muted flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-primary" />
                  <span>Giám thị phụ trách</span>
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
                <ul className="space-y-1.5">
                  {session.examiners.map((examiner) => (
                    <li
                      key={examiner.id}
                      className="flex items-center justify-between text-xs bg-surface-subtle px-2.5 py-1.5 rounded border border-border-subtle"
                    >
                      <span className="font-semibold text-text truncate">{examiner.full_name}</span>
                      <span className="font-mono text-[11px] text-text-muted">@{examiner.username}</span>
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
              canDeploy={canDeploy}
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
              workstationCount={session.workstations.length}
              onOpenCommandQueue={(gwId) => setCommandQueueTarget({ id: gwId, type: 'GATEWAY' })}
            />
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
              canDeploy={canDeploy}
            />
          </section>

          {/* Workstations Grid */}
          <section className="min-w-0">
            <WorkstationGrid
              workstations={session.workstations}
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
          allowScreenCapture={session.status === 'RUNNING'}
          onWorkstationUpdated={handleSessionUpdated}
          onViewCommandQueue={(wsId) => setCommandQueueTarget({ id: wsId, type: 'WORKSTATION' })}
        />
      )}

      {/* Activity Event Detail Pop-up Modal */}
      <ScreenEvidencePanel sessionId={session.id}
        agentIds={session.workstations.map(workstation => workstation.id)}
        allowCapture={session.status === 'RUNNING'} />
      <ActivityDetailModal
        sessionId={session.id}
        allowScreenCapture={session.status === 'RUNNING'}
        activity={selectedActivity}
        isOpen={Boolean(selectedActivity)}
        onClose={() => setSelectedActivity(null)}
        onInspectWorkstation={handleInspectWorkstationById}
      />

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
