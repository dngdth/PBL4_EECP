import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Monitor, 
  RefreshCw, 
  AlertCircle, 
  CheckCircle2, 
  XCircle, 
  Search, 
  Shield, 
  Clock 
} from 'lucide-react';
import { 
  Workstation, 
  Agent 
} from '@/src/domain';
import { 
  listAgents, 
  WorkstationGrid, 
  WorkstationInspectModal, 
  CommandQueueModal 
} from '@/src/features/workstations';
import { Button } from '@/src/shared/ui/button';
import { Spinner } from '@/src/shared/ui/spinner';
import { cn } from '@/src/shared/lib/cn';
import { UI_LABELS } from '@/src/shared/config/labels';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';
import { formatRelativeTime } from '@/src/shared/lib/formatters';

export const WorkstationsPage: React.FC = () => {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Inspection & Modals
  const [inspectingWorkstationId, setInspectingWorkstationId] = useState<string | null>(null);
  const [commandQueueTargetId, setCommandQueueTargetId] = useState<string | null>(null);

  const fetchAgentData = useCallback(async (silent = false) => {
    if (!silent) setIsRefreshing(true);
    setErrorMsg(null);
    try {
      const data = await listAgents();
      setAgents(data);
    } catch (err: any) {
      setErrorMsg(err.message || 'Không thể tải danh sách máy trạm từ hệ thống.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchAgentData(false);
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchAgentData(true);
      }
    }, 10_000);
    return () => clearInterval(interval);
  }, [fetchAgentData]);

  useRealtimeRefresh(() => {
    fetchAgentData(true);
  }, ['agents', 'api']);

  // Convert Agent to Workstation ViewModel for Grid
  const workstations: Workstation[] = useMemo(() => {
    return agents.map((agent) => {
      const conn = agent.presence_health || agent.status || 'UNKNOWN';
      return {
        id: agent.id,
        ip: agent.ip_address || '',
        status: conn,
        connection_status: conn,
        preflight_status: 'UNKNOWN',
        last_heartbeat: agent.last_seen || '',
        agent_version: agent.agent_version || '',
        gateway_id: agent.gateway_id,
        service_health: agent.service_health,
        active_policy_hash: agent.active_policy_hash,
        latest_incident: agent.latest_incident,
      };
    });
  }, [agents]);

  const inspectingWorkstation = useMemo(() => {
    if (!inspectingWorkstationId) return null;
    return workstations.find((w) => w.id === inspectingWorkstationId) || null;
  }, [workstations, inspectingWorkstationId]);

  const onlineCount = useMemo(
    () =>
      workstations.filter(
        (w) =>
          w.connection_status === 'ONLINE' ||
          w.connection_status === 'DEGRADED',
      ).length,
    [workstations],
  );
  const offlineCount = useMemo(
    () => workstations.filter((w) => w.connection_status === 'OFFLINE').length,
    [workstations],
  );

  return (
    <div className="flex flex-col min-h-full w-full overflow-x-hidden">
      {/* 1. Standardized Global Page Header */}
      <header className="bg-surface border-b border-border shadow-2xs shrink-0">
        <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-3.5 sm:py-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <div>
              <h1 className="text-lg sm:text-xl font-bold font-sans tracking-tight text-text flex items-center gap-2.5">
                <Monitor className="w-5 h-5 text-primary" />
                <span>{UI_LABELS.nav.workstations}</span>
              </h1>
              <p className="text-xs text-text-muted mt-0.5 font-sans">
                Quản lý và giám sát trạng thái kết nối thời gian thực của các máy trạm trong phòng máy.
              </p>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fetchAgentData(false)}
                isLoading={isRefreshing}
                leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
              >
                Làm mới
              </Button>
            </div>
          </div>
        </div>
      </header>

      {/* 2. Main Content Area */}
      <div className="w-full max-w-[1600px] mx-auto p-4 sm:p-6 lg:p-8 space-y-6 flex-1 min-w-0">
        {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-surface border border-border rounded-sm p-4 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-text-muted uppercase tracking-wider">Tổng máy trạm</div>
            <div className="text-2xl font-bold font-mono text-text mt-1">{agents.length}</div>
          </div>
          <div className="w-10 h-10 rounded-full bg-surface-subtle border border-border flex items-center justify-center text-text-muted">
            <Monitor className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-surface border border-border rounded-sm p-4 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-text-muted uppercase tracking-wider">Trực tuyến</div>
            <div className="text-2xl font-bold font-mono text-success mt-1">{onlineCount}</div>
          </div>
          <div className="w-10 h-10 rounded-full bg-success-soft border border-success/30 flex items-center justify-center text-success-dark">
            <CheckCircle2 className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-surface border border-border rounded-sm p-4 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-text-muted uppercase tracking-wider">Ngoại tuyến</div>
            <div className="text-2xl font-bold font-mono text-error mt-1">{offlineCount}</div>
          </div>
          <div className="w-10 h-10 rounded-full bg-error-soft border border-error/30 flex items-center justify-center text-error-dark">
            <XCircle className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* 3. Error Banner */}
      {errorMsg && (
        <div className="p-4 bg-error-soft border border-error/30 rounded-sm text-xs text-error-dark flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => fetchAgentData(false)}
          >
            Thử lại
          </Button>
        </div>
      )}

      {/* 4. Content Area */}
      {isLoading ? (
        <div className="flex flex-col items-center justify-center p-16 bg-surface border border-border rounded-sm">
          <Spinner size="lg" className="text-primary" />
          <p className="text-xs text-text-muted mt-3 font-sans">Đang truy vấn danh sách máy trạm từ hệ thống...</p>
        </div>
      ) : workstations.length === 0 ? (
        <div className="text-center p-12 bg-surface border border-border rounded-sm space-y-3">
          <Monitor className="w-12 h-12 text-text-muted mx-auto opacity-40" />
          <h3 className="font-bold text-text text-sm">Chưa phát hiện máy trạm nào</h3>
          <p className="text-xs text-text-muted max-w-md mx-auto">
            Không tìm thấy bản ghi Agent nào trong cơ sở dữ liệu. Hãy khởi động dịch vụ Agent trên các máy trạm sinh viên để bắt đầu kết nối.
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => fetchAgentData(false)}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Kiểm tra lại
          </Button>
        </div>
      ) : (
        <div className="h-[640px]">
          <WorkstationGrid
            workstations={workstations}
            onInspectWorkstation={(ws) => setInspectingWorkstationId(ws.id)}
            onRefresh={() => fetchAgentData(false)}
          />
        </div>
      )}

      {/* 5. Modals */}
      {inspectingWorkstation && (
        <WorkstationInspectModal
          isOpen={Boolean(inspectingWorkstation)}
          onClose={() => setInspectingWorkstationId(null)}
          workstation={inspectingWorkstation}
          onViewCommandQueue={(wsId) => {
            setCommandQueueTargetId(wsId);
          }}
        />
      )}

      {commandQueueTargetId && (
        <CommandQueueModal
          isOpen={Boolean(commandQueueTargetId)}
          onClose={() => setCommandQueueTargetId(null)}
          targetId={commandQueueTargetId}
          targetType="WORKSTATION"
        />
      )}
      </div>
    </div>
  );
};
