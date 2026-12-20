import React from 'react';
import { Shield, Network, Activity, Usb } from 'lucide-react';
import { SessionStatus, Workstation } from '@/src/domain';
import { cn } from '@/src/shared/lib/cn';
import {
  CONNECTION_STATUS_LABELS,
  PREFLIGHT_STATUS_LABELS,
  WORKSTATION_STATUS_LABELS,
} from '@/src/shared/config/labels';
import type { AgentEventStats } from '@/src/features/alerts';

export interface WorkstationCardProps {
  workstation: Workstation;
  sessionStatus?: SessionStatus;
  onInspect: (ws: Workstation) => void;
  eventStats?: AgentEventStats;
}

function getCriterionStyle(
  value: boolean | null | undefined,
  nonCriticalWarning = false,
): { boxClass: string; stateText: string } {
  if (value === true) {
    return {
      boxClass: 'bg-success-soft border-success/30 text-success-dark',
      stateText: 'Đạt',
    };
  }
  if (value === false) {
    return nonCriticalWarning
      ? {
          boxClass: 'bg-warning-soft border-warning/30 text-warning-dark',
          stateText: 'Cảnh báo',
        }
      : {
          boxClass: 'bg-error-soft border-error/30 text-error-dark',
          stateText: 'Không đạt',
        };
  }
  return {
    boxClass: 'bg-surface-subtle border-border text-text-muted',
    stateText: 'Chưa kiểm tra',
  };
}

export const WorkstationCard: React.FC<WorkstationCardProps> = ({
  workstation,
  sessionStatus,
  onInspect,
  eventStats,
}) => {
  const connectionStatus =
    workstation.connection_status ||
    (workstation.status === 'ONLINE' ||
    workstation.status === 'DEGRADED' ||
    workstation.status === 'OFFLINE'
      ? workstation.status
      : 'UNKNOWN');

  const preflightStatus = workstation.preflight_status || 'UNKNOWN';
  const details = workstation.preflight_details;

  // Frame/LED reflects real connection + preflight health — NEVER overridden by security events
  const isFrameError =
    preflightStatus === 'FAILED' ||
    workstation.policy_state === 'FAILED' ||
    connectionStatus === 'OFFLINE';
  const isFrameWarning =
    !isFrameError &&
    (preflightStatus === 'WARNING' || connectionStatus === 'DEGRADED');
  const isFrameHealthy =
    !isFrameError &&
    !isFrameWarning &&
    (preflightStatus === 'PASSED' || connectionStatus === 'ONLINE');

  const connectionLabel = CONNECTION_STATUS_LABELS[connectionStatus] || 'Chưa rõ';
  const preflightLabel = PREFLIGHT_STATUS_LABELS[preflightStatus] || 'Chưa kiểm tra';
  const statusLabel = WORKSTATION_STATUS_LABELS[workstation.status] || workstation.status;

  const osState = getCriterionStyle(details?.os_lockdown);
  const netState = getCriterionStyle(details?.network_firewall);
  const agtState = getCriterionStyle(details?.agent_health);
  const periphState = getCriterionStyle(details?.peripheral_check, true);

  const hasEvents = Boolean(eventStats && eventStats.total > 0);
  const isPrepPhase =
    !sessionStatus ||
    sessionStatus === 'CREATED' ||
    sessionStatus === 'DEPLOYING' ||
    sessionStatus === 'PREFLIGHT' ||
    sessionStatus === 'READY' ||
    sessionStatus === 'DEGRADED';
  const showPreflightLine =
    preflightStatus === 'FAILED' ||
    preflightStatus === 'WARNING' ||
    preflightStatus === 'PASSED' ||
    isPrepPhase;

  return (
    <div
      onClick={() => onInspect(workstation)}
      className="group cursor-pointer select-none flex flex-col items-center h-full transition-transform duration-150 hover:-translate-y-0.5 min-w-0"
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onInspect(workstation);
        }
      }}
      aria-label={`Máy trạm ${workstation.id} — Kết nối: ${connectionLabel}, Tiền kiểm: ${preflightLabel}`}
    >
      {/* 1. Computer Monitor Unit (giữ nguyên hình laptop/màn hình đặc trưng EECP, giảm nhiễu đỏ/vàng toàn khung) */}
      <div
        className={cn(
          'w-full flex-1 bg-slate-100 rounded-t-xl rounded-b-md border-2 p-1.5 sm:p-2 shadow-2xs transition-all duration-200 flex flex-col relative overflow-hidden',
          isFrameHealthy &&
            'border-border group-hover:border-primary group-hover:shadow-[0_4px_16px_rgba(232,117,42,0.15)]',
          isFrameWarning &&
            'border-warning/55 group-hover:border-warning group-hover:shadow-[0_4px_16px_rgba(217,154,34,0.14)]',
          isFrameError &&
            'border-slate-300 group-hover:border-error/70 group-hover:shadow-[0_4px_16px_rgba(201,76,76,0.14)]',
          !isFrameHealthy &&
            !isFrameWarning &&
            !isFrameError &&
            'border-slate-200 group-hover:border-primary/70',
        )}
      >
        {/* Top Bezel with webcam dot */}
        <div className="flex items-center justify-center pb-1 shrink-0">
          <div className="w-1.5 h-1.5 rounded-full bg-slate-400 ring-1 ring-slate-300" />
        </div>

        {/* 2. Inner Screen (flex-1 so all cards align identically) */}
        <div
          className={cn(
            'w-full flex-1 rounded-sm bg-white border border-slate-200 text-text p-2.5 sm:p-3 flex flex-col justify-between gap-2 transition-colors shadow-2xs min-w-0',
            'group-hover:border-border-hover',
          )}
        >
          {/* Row 1: Machine Name + Single Connection Status (IP moved to List view & Inspect modal) */}
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2 min-w-0">
            <div
              className="font-mono font-bold text-sm text-text leading-tight truncate min-w-0 flex-1"
              title={workstation.ip ? `${workstation.id} (${workstation.ip})` : workstation.id}
            >
              {workstation.id}
            </div>

            <span
              className={cn(
                'inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-sans font-semibold border whitespace-nowrap shrink-0',
                connectionStatus === 'ONLINE' && 'bg-success-soft text-success-dark border-success/30',
                connectionStatus === 'DEGRADED' && 'bg-warning-soft text-warning-dark border-warning/30',
                connectionStatus === 'OFFLINE' && 'bg-error-soft text-error-dark border-error/30',
                connectionStatus === 'UNKNOWN' && 'bg-surface-subtle text-text-muted border-border',
              )}
            >
              {connectionLabel}
            </span>
          </div>

          {/* Row 2: Preflight (when meaningful for current phase) + Event Count (only when > 0) */}
          {(showPreflightLine || hasEvents) && (
            <div className="flex items-center justify-between gap-2 min-h-[20px] flex-wrap">
              {showPreflightLine ? (
                preflightStatus === 'PASSED' ||
                preflightStatus === 'WARNING' ||
                preflightStatus === 'FAILED' ? (
                  <span
                    className={cn(
                      'text-xs font-sans font-medium truncate',
                      preflightStatus === 'PASSED' && 'text-success-dark',
                      preflightStatus === 'WARNING' && 'text-warning-dark',
                      preflightStatus === 'FAILED' && 'text-error-dark',
                    )}
                    title={`Kiểm tra trước thi: ${preflightLabel}`}
                  >
                    Kiểm tra: {preflightLabel}
                  </span>
                ) : (
                  <span className="text-xs text-text-muted font-sans truncate">
                    {preflightStatus === 'PENDING'
                      ? 'Đang kiểm tra trước thi'
                      : 'Chưa kiểm tra trước thi'}
                  </span>
                )
              ) : (
                <span />
              )}

              {hasEvents && (
                <span
                  className={cn(
                    'text-xs font-sans font-semibold whitespace-nowrap shrink-0 tabular-nums',
                    eventStats!.critical > 0
                      ? 'text-error-dark'
                      : eventStats!.warning > 0
                        ? 'text-warning-dark'
                        : 'text-text-muted',
                  )}
                  title={`${eventStats!.total} sự kiện trong phạm vi dữ liệu đã tải`}
                >
                  {eventStats!.total} sự kiện
                </span>
              )}
            </div>
          )}

          {/* Row 3: Real preflight check tiles ONLY when Backend actually reported checks (no empty placeholder box!) */}
          {details &&
          (details.os_lockdown !== null ||
            details.network_firewall !== null ||
            details.agent_health !== null ||
            details.peripheral_check !== null) && (
            <div
              className="grid grid-cols-4 gap-1.5"
              title="Trạng thái từng tiêu chí tiền kiểm được báo cáo"
            >
              {details.os_lockdown !== null && (
                <div
                  className={cn(
                    'flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xs text-[11px] font-sans font-medium border',
                    osState.boxClass,
                  )}
                  title={`Khóa môi trường: ${osState.stateText}`}
                >
                  <Shield className="w-3.5 h-3.5 mb-0.5" />
                  <span className="leading-none">Khóa</span>
                </div>
              )}

              {details.network_firewall !== null && (
                <div
                  className={cn(
                    'flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xs text-[11px] font-sans font-medium border',
                    netState.boxClass,
                  )}
                  title={`Tường lửa & mạng: ${netState.stateText}`}
                >
                  <Network className="w-3.5 h-3.5 mb-0.5" />
                  <span className="leading-none">Mạng</span>
                </div>
              )}

              {details.agent_health !== null && (
                <div
                  className={cn(
                    'flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xs text-[11px] font-sans font-medium border',
                    agtState.boxClass,
                  )}
                  title={`Tình trạng Agent: ${agtState.stateText}`}
                >
                  <Activity className="w-3.5 h-3.5 mb-0.5" />
                  <span className="leading-none">Agent</span>
                </div>
              )}

              {details.peripheral_check !== null && (
                <div
                  className={cn(
                    'flex flex-col items-center justify-center py-1.5 px-0.5 rounded-xs text-[11px] font-sans font-medium border',
                    periphState.boxClass,
                  )}
                  title={`Thiết bị USB: ${periphState.stateText}`}
                >
                  <Usb className="w-3.5 h-3.5 mb-0.5" />
                  <span className="leading-none">USB</span>
                </div>
              )}
            </div>
          )}

          {/* Row 3: Inspect Cue (heartbeat moved to List view & Inspect modal) */}
          <div className="pt-2 border-t border-border-subtle flex items-center justify-end text-xs font-sans mt-auto">
            <span className="font-semibold text-primary group-hover:underline whitespace-nowrap shrink-0">
              Chi tiết →
            </span>
          </div>
        </div>

        {/* Monitor Chin LED */}
        <div className="h-2.5 flex items-center justify-center pt-0.5 shrink-0">
          <div
            className={cn(
              'w-2 h-0.5 rounded-full transition-all',
              isFrameHealthy && 'bg-success shadow-[0_0_4px_rgba(79,138,98,0.7)]',
              isFrameWarning && 'bg-warning shadow-[0_0_4px_rgba(217,154,34,0.7)]',
              isFrameError && 'bg-error shadow-[0_0_4px_rgba(201,76,76,0.7)]',
              !isFrameHealthy && !isFrameWarning && !isFrameError && 'bg-slate-400',
            )}
            title={statusLabel}
          />
        </div>
      </div>

      {/* 3. Monitor Stand Neck */}
      <div className="w-6 sm:w-8 h-2 sm:h-2.5 bg-slate-300 border-x border-slate-400/60 shadow-inner shrink-0" />

      {/* 4. Monitor Stand Base */}
      <div className="w-20 sm:w-28 h-1.5 sm:h-2 bg-slate-200 border border-slate-300 rounded-sm shadow-2xs flex items-center justify-center group-hover:bg-slate-300 transition-colors shrink-0">
        <div className="w-8 h-0.5 bg-slate-400 rounded-full" />
      </div>
    </div>
  );
};
