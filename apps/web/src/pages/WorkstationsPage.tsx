import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  Monitor, 
  RefreshCw, 
  AlertCircle,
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
import { UI_LABELS } from '@/src/shared/config/labels';
import { useRealtimeRefresh } from '@/src/shared/api/realtime';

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

  // Convert Agent to Workstation ViewModel for Grid (DB OFFLINE overrides stale 30s presence ONLINE)
  const workstations: Workstation[] = useMemo(() => {
    return agents.map((agent) => {
      const conn =
        agent.status === 'OFFLINE'
          ? 'OFFLINE'
          : agent.presence_health || agent.status || 'UNKNOWN';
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

      {/* 2. Main Content Area (connection breakdown lives once in WorkstationGrid header) */}
      <div className="w-full max-w-[1600px] mx-auto p-4 sm:p-6 lg:p-8 space-y-6 flex-1 min-w-0">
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
        <div className="min-h-[420px]">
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
