import React from 'react';
import { SessionStatus } from '@/src/domain';
import { cn } from '@/src/shared/lib/cn';
import { AlertTriangle, Check } from 'lucide-react';

export interface SessionLifecycleStepperProps {
  status: SessionStatus;
  hasGateway?: boolean;
  forceStarted?: boolean;
  forceStartReason?: string | null;
  updatedAt?: string;
}

const DISPLAY_STAGES = [
  { key: 'CREATED', label: 'Đã tạo' },
  { key: 'PREPARE', label: 'Chuẩn bị' },
  { key: 'EXAM', label: 'Thi' },
  { key: 'RESTORE', label: 'Khôi phục' },
  { key: 'DONE', label: 'Hoàn tất' },
] as const;

function getDisplayStageIndex(status: SessionStatus): number {
  switch (status) {
    case 'CREATED':
      return 0;
    case 'DEPLOYING':
    case 'PREFLIGHT':
    case 'READY':
    case 'DEGRADED':
      return 1;
    case 'RUNNING':
      return 2;
    case 'RESTORING':
      return 3;
    case 'NORMAL':
    case 'FINISHED':
      return 4;
    default:
      return 0;
  }
}

export const SessionLifecycleStepper: React.FC<SessionLifecycleStepperProps> = ({
  status,
  hasGateway = false,
  forceStarted = false,
  forceStartReason,
}) => {
  const activeIndex = getDisplayStageIndex(status);

  const getSubLabel = (key: (typeof DISPLAY_STAGES)[number]['key']): string | null => {
    if (key === 'PREPARE') {
      if (status === 'DEGRADED') return 'Còn cảnh báo';
      if (forceStarted && activeIndex > 1) return 'Còn cảnh báo';
      if (status === 'DEPLOYING') return 'Đang triển khai';
      if (status === 'PREFLIGHT') return 'Đang kiểm tra';
      if (status === 'READY') return 'Sẵn sàng';
    }
    if (key === 'RESTORE' && status === 'RESTORING') {
      return 'Đang thực hiện';
    }
    return null;
  };

  return (
    <nav
      aria-label="Vòng đời ca thi"
      className="bg-surface border border-border rounded-sm px-3 py-3 sm:px-6 sm:py-3.5 w-full shadow-2xs"
    >
      <ol className="grid grid-cols-5 items-start w-full list-none m-0 p-0">
        {DISPLAY_STAGES.map((stage, idx) => {
          const isPassed = idx < activeIndex;
          const isCurrent = idx === activeIndex;
          const isSkippedRestore = !hasGateway && stage.key === 'RESTORE' && status === 'FINISHED';
          const isWarningState =
            stage.key === 'PREPARE' &&
            (status === 'DEGRADED' || (forceStarted && activeIndex > 1));
          const isTerminalComplete =
            isCurrent && stage.key === 'DONE' && (status === 'NORMAL' || status === 'FINISHED');
          const subLabel = getSubLabel(stage.key);

          const leftLineActive = idx > 0 && idx <= activeIndex && !isSkippedRestore && !(!hasGateway && stage.key === 'DONE' && status === 'FINISHED');
          const rightLineActive = idx < DISPLAY_STAGES.length - 1 && idx < activeIndex && !isSkippedRestore;
          const rightLineWarning =
            stage.key === 'PREPARE' && forceStarted && activeIndex > 1;

          return (
            <li
              key={stage.key}
              className="relative flex flex-col items-center text-center min-w-0 px-1"
              title={
                isWarningState
                  ? forceStartReason
                    ? `Còn cảnh báo: ${forceStartReason}`
                    : 'Ca thi có cảnh báo ở giai đoạn chuẩn bị (chưa đạt đầy đủ điều kiện sẵn sàng)'
                  : stage.key === 'RESTORE' && status === 'RESTORING'
                    ? 'Chưa hoàn tất — đang chờ máy trạm và Gateway xác nhận khôi phục cấu hình'
                    : isSkippedRestore
                      ? 'Ca thi trực tiếp không qua bước khôi phục Gateway'
                      : undefined
              }
            >
              {/* Equal-width connector lines aligned with icon vertical center */}
              {idx > 0 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    'absolute top-[11px] left-0 right-1/2 h-[2px]',
                    isWarningState && idx === activeIndex
                      ? 'bg-warning'
                      : leftLineActive
                        ? 'bg-success'
                        : 'bg-border',
                  )}
                />
              )}
              {idx < DISPLAY_STAGES.length - 1 && (
                <div
                  aria-hidden="true"
                  className={cn(
                    'absolute top-[11px] left-1/2 right-0 h-[2px]',
                    rightLineWarning
                      ? 'bg-warning'
                      : rightLineActive
                        ? 'bg-success'
                        : isCurrent
                          ? 'bg-primary/40'
                          : 'bg-border',
                  )}
                />
              )}

              {/* Icon circle */}
              <div className="relative z-10 flex items-center justify-center">
                {isWarningState ? (
                  <span className="w-6 h-6 rounded-full bg-warning text-surface flex items-center justify-center shrink-0 ring-2 ring-warning/25 shadow-2xs">
                    <AlertTriangle className="w-3.5 h-3.5 stroke-[2.5]" />
                  </span>
                ) : isSkippedRestore ? (
                  <span className="w-6 h-6 rounded-full border-2 border-border bg-surface-subtle text-text-subtle flex items-center justify-center shrink-0 text-[10px] font-bold">
                    —
                  </span>
                ) : isPassed || isTerminalComplete ? (
                  <span className="w-6 h-6 rounded-full bg-success text-surface flex items-center justify-center shrink-0 ring-2 ring-success/20 shadow-2xs">
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  </span>
                ) : isCurrent ? (
                  <span className="w-6 h-6 rounded-full bg-primary text-surface flex items-center justify-center shrink-0 ring-3 ring-primary/20 shadow-xs">
                    <span className="w-2 h-2 rounded-full bg-surface" />
                  </span>
                ) : (
                  <span className="w-6 h-6 rounded-full border-2 border-border bg-surface flex items-center justify-center shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-text-subtle/50" />
                  </span>
                )}
              </div>

              {/* Label below icon */}
              <span
                className={cn(
                  'mt-2 text-xs sm:text-[13px] leading-tight break-words max-w-full',
                  isWarningState
                    ? 'text-warning-dark font-bold'
                    : isCurrent
                      ? 'text-primary font-bold'
                      : isPassed || isTerminalComplete
                        ? 'text-text font-semibold'
                        : 'text-text-muted font-normal',
                )}
              >
                {stage.label}
              </span>

              {/* Optional secondary state sub-label (not a separate step) */}
              {subLabel && (
                <span
                  className={cn(
                    'mt-0.5 text-[11px] leading-tight font-medium break-words max-w-full',
                    isWarningState ? 'text-warning-dark' : 'text-text-muted',
                  )}
                >
                  {subLabel}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
};
