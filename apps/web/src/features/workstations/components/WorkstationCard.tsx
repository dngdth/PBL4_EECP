import React from 'react';
import { SessionStatus, Workstation } from '@/src/domain';
import { cn } from '@/src/shared/lib/cn';
import { formatRelativeTime } from '@/src/shared/lib/formatters';
import {
  CONNECTION_STATUS_LABELS,
  PREFLIGHT_STATUS_LABELS,
  WORKSTATION_STATUS_LABELS,
} from '@/src/shared/config/labels';

export interface WorkstationCardProps {
  workstation: Workstation;
  sessionStatus?: SessionStatus;
  onInspect: (ws: Workstation) => void;
}

export const WorkstationCard: React.FC<WorkstationCardProps> = ({
  workstation,
  sessionStatus,
  onInspect,
}) => {
  const connectionStatus =
    workstation.connection_status ||
    (workstation.status === 'ONLINE' ||
    workstation.status === 'DEGRADED' ||
    workstation.status === 'OFFLINE'
      ? workstation.status
      : 'UNKNOWN');

  const preflightStatus = workstation.preflight_status || 'UNKNOWN';
  const connectionLabel = CONNECTION_STATUS_LABELS[connectionStatus] || 'Chưa rõ';
  const preflightLabel = PREFLIGHT_STATUS_LABELS[preflightStatus] || 'Chưa kiểm tra';
  const statusLabel = WORKSTATION_STATUS_LABELS[workstation.status] || workstation.status;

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

  const dotClass =
    connectionStatus === 'ONLINE'
      ? 'bg-success'
      : connectionStatus === 'DEGRADED'
        ? 'bg-warning'
        : connectionStatus === 'OFFLINE'
          ? 'bg-error'
          : 'bg-text-subtle';

  const connectionTextClass =
    connectionStatus === 'ONLINE'
      ? 'text-success-dark'
      : connectionStatus === 'DEGRADED'
        ? 'text-warning-dark'
        : connectionStatus === 'OFFLINE'
          ? 'text-error-dark'
          : 'text-text-muted';

  return (
    <div
      onClick={() => onInspect(workstation)}
      className="group cursor-pointer select-none flex flex-col items-center h-full transition-transform duration-150 hover:-translate-y-0.5 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded-lg"
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onInspect(workstation);
        }
      }}
      aria-label={`Máy trạm ${workstation.id} — Kết nối: ${connectionLabel}, Kiểm tra trước thi: ${preflightLabel}`}
    >
      {/* 1. Computer Monitor Unit (signature EECP monitor/laptop silhouette, neutral frame) */}
      <div className="w-full flex-1 bg-slate-100 rounded-t-xl rounded-b-md border border-slate-300 p-1.5 sm:p-2 shadow-2xs transition-colors duration-200 flex flex-col relative overflow-hidden group-hover:border-primary/70">
        {/* Top Bezel with webcam dot */}
        <div className="flex items-center justify-center pb-1 shrink-0">
          <div className="w-1.5 h-1.5 rounded-full bg-slate-400" />
        </div>

        {/* 2. Inner Screen (flex-1 keeps all cards uniform height) */}
        <div className="w-full flex-1 rounded-md bg-white border border-slate-200 text-text p-3 flex flex-col justify-between gap-2.5 shadow-2xs min-w-0">
          {/* Row 1: Machine ID + real IP */}
          <div className="space-y-0.5 min-w-0">
            <div
              className="font-mono font-semibold text-[15px] text-text leading-snug truncate"
              title={workstation.id}
            >
              {workstation.id}
            </div>
            {workstation.ip && (
              <div
                className="font-mono text-xs text-text-muted truncate"
                title={workstation.ip}
              >
                {workstation.ip}
              </div>
            )}
          </div>

          {/* Row 2: Single connection status (dot + label) & meaningful preflight result */}
          <div className="space-y-1 text-[13px]">
            <div className={cn('inline-flex items-center gap-1.5 font-medium', connectionTextClass)}>
              <span className={cn('w-2 h-2 rounded-full shrink-0', dotClass)} aria-hidden="true" />
              <span>{connectionLabel}</span>
            </div>

            {showPreflightLine && (
              <div
                className={cn(
                  'text-xs font-medium truncate',
                  preflightStatus === 'PASSED' && 'text-success-dark',
                  preflightStatus === 'WARNING' && 'text-warning-dark',
                  preflightStatus === 'FAILED' && 'text-error-dark',
                  preflightStatus !== 'PASSED' &&
                    preflightStatus !== 'WARNING' &&
                    preflightStatus !== 'FAILED' &&
                    'text-text-muted',
                )}
                title={`Kiểm tra trước thi: ${preflightLabel}`}
              >
                {preflightStatus === 'PASSED' ||
                preflightStatus === 'WARNING' ||
                preflightStatus === 'FAILED'
                  ? `Kiểm tra: ${preflightLabel}`
                  : preflightStatus === 'PENDING'
                    ? 'Đang kiểm tra trước thi'
                    : 'Chưa kiểm tra trước thi'}
              </div>
            )}
          </div>

          {/* Row 3: Heartbeat & Inspect Cue */}
          <div className="pt-2 border-t border-border-subtle flex items-center justify-between gap-2 text-xs text-text-muted mt-auto">
            <span className="truncate min-w-0">
              {workstation.last_heartbeat
                ? formatRelativeTime(workstation.last_heartbeat)
                : 'Chưa phản hồi'}
            </span>
            <span className="font-semibold text-primary-dark group-hover:underline whitespace-nowrap shrink-0">
              Chi tiết →
            </span>
          </div>
        </div>

        {/* Subtle Monitor Chin Indicator */}
        <div className="h-2.5 flex items-center justify-center pt-0.5 shrink-0">
          <div className="w-6 h-0.5 rounded-full bg-slate-300" title={statusLabel} />
        </div>
      </div>

      {/* 3. Monitor Stand Neck */}
      <div className="w-6 sm:w-8 h-2 sm:h-2.5 bg-slate-300 border-x border-slate-400/50 shrink-0" />

      {/* 4. Monitor Stand Base */}
      <div className="w-20 sm:w-28 h-1.5 sm:h-2 bg-slate-200 border border-slate-300 rounded-sm shadow-2xs flex items-center justify-center group-hover:bg-slate-300 transition-colors shrink-0">
        <div className="w-8 h-0.5 bg-slate-400 rounded-full" />
      </div>
    </div>
  );
};
