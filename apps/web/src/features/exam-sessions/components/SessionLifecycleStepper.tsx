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
      className="bg-surface border border-border rounded-lg px-4 py-3.5 sm:px-6 sm:py-4 w-full shadow-2xs"
    >
      <ol className="grid grid-cols-5 items-start w-full list-none m-0 p-0">
        {DISPLAY_STAGES.map((stage, idx) => {
          const isPassed = idx < activeIndex;
          const isCurrent = idx === activeIndex;
          // Do NOT assume a session without Gateway skips recovery — keep Khôi phục neutral
          // until Backend explicitly confirms restoration (NORMAL) or RESTORING completes.
          const isUnconfirmedRestore =
            stage.key === 'RESTORE' && status === 'FINISHED';
          const isWarningState =
            stage.key === 'PREPARE' &&
            (status === 'DEGRADED' || (forceStarted && activeIndex > 1));
          const isTerminalComplete =
            isCurrent && stage.key === 'DONE' && status === 'NORMAL';
          const subLabel = getSubLabel(stage.key);

          const leftLineActive =
            idx > 0 && idx <= activeIndex && !isUnconfirmedRestore && !(stage.key === 'DONE' && status === 'FINISHED');
          const rightLineActive =
            idx < DISPLAY_STAGES.length - 1 && idx < activeIndex && !isUnconfirmedRestore;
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
                    : isUnconfirmedRestore
                      ? 'Backend chưa xác nhận hoàn tất khôi phục cấu hình'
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

              {/* Icon circle (static — no decorative pulse animations) */}
              <div className="relative z-10 flex items-center justify-center">
                {isWarningState ? (
                  <span className="w-6 h-6 rounded-full bg-warning text-surface flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-3.5 h-3.5 stroke-[2.5]" />
                  </span>
                ) : isUnconfirmedRestore ? (
                  <span className="w-6 h-6 rounded-full border-2 border-border bg-surface text-text-muted flex items-center justify-center shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-text-subtle" />
                  </span>
                ) : isPassed || isTerminalComplete ? (
                  <span className="w-6 h-6 rounded-full bg-success text-surface flex items-center justify-center shrink-0">
                    <Check className="w-3.5 h-3.5 stroke-[3]" />
                  </span>
                ) : isCurrent ? (
                  <span className="w-6 h-6 rounded-full bg-primary text-surface flex items-center justify-center shrink-0">
                    <span className="w-2 h-2 rounded-full bg-surface" />
                  </span>
                ) : (
                  <span className="w-6 h-6 rounded-full border-2 border-border bg-surface flex items-center justify-center shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-text-subtle/60" />
                  </span>
                )}
              </div>

              {/* Label below icon */}
              <span
                className={cn(
                  'mt-2 text-[13px] sm:text-sm leading-tight break-words max-w-full',
                  isWarningState
                    ? 'text-warning-dark font-semibold'
                    : isCurrent
                      ? 'text-primary-dark font-semibold'
                      : isPassed || isTerminalComplete
                        ? 'text-text font-medium'
                        : 'text-text-muted font-normal',
                )}
              >
                {stage.label}
              </span>

              {/* Optional secondary state sub-label (not a separate step) */}
              {subLabel && (
                <span
                  className={cn(
                    'mt-0.5 text-xs leading-tight font-medium break-words max-w-full',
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
