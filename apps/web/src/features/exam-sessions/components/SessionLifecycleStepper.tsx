import React from 'react';
import { SessionStatus } from '@/src/domain';
import { getLifecycleSteps, getStepIndex } from '../model/lifecycle';
import { cn } from '@/src/shared/lib/cn';
import { AlertTriangle, Check } from 'lucide-react';

export interface SessionLifecycleStepperProps {
  status: SessionStatus;
  hasGateway?: boolean;
  forceStarted?: boolean;
  forceStartReason?: string | null;
  updatedAt?: string;
}

const COMPLETED_STEP_LABELS: Partial<Record<SessionStatus, string>> = {
  DEPLOYING: 'Triển khai chính sách',
  PREFLIGHT: 'Kiểm tra máy trạm',
};

export const SessionLifecycleStepper: React.FC<SessionLifecycleStepperProps> = ({
  status,
  hasGateway = false,
  forceStarted = false,
  forceStartReason,
}) => {
  const steps = getLifecycleSteps(hasGateway);
  const activeIndex = getStepIndex(status, hasGateway);

  return (
    <nav
      aria-label="Vòng đời ca thi"
      className="bg-surface border border-border rounded-sm px-4 py-2.5 sm:px-5 sm:py-3 w-full shadow-2xs"
    >
      <div className="overflow-x-auto no-scrollbar py-0.5">
        <ol className="flex items-center justify-between min-w-[700px] xl:min-w-0 w-full gap-1.5 list-none m-0 p-0">
          {steps.map((step, idx) => {
            const isPassed = idx < activeIndex;
            const isCurrent = idx === activeIndex;
            const isTerminalCurrent =
              isCurrent && (status === 'NORMAL' || status === 'FINISHED');
            const isDegradedCurrent = isCurrent && status === 'DEGRADED';
            const isForceStartedReadiness =
              isPassed && step.key === 'READY' && forceStarted;
            const isLast = idx === steps.length - 1;

            const displayLabel = isDegradedCurrent
              ? 'Cảnh báo'
              : isForceStartedReadiness
                ? 'Còn cảnh báo'
                : isCurrent && status === 'RESTORING'
                  ? 'Đang khôi phục'
                  : isPassed
                    ? COMPLETED_STEP_LABELS[step.key] || step.label
                    : step.label;

            return (
              <li key={step.key} className="flex-1 flex items-center min-w-0 last:flex-initial">
                <div
                  className="flex items-center gap-2 shrink-0 select-none"
                  title={
                    isForceStartedReadiness
                      ? forceStartReason
                        ? `Bắt đầu thi khi còn cảnh báo: ${forceStartReason}`
                        : 'Ca thi được bắt đầu khi còn cảnh báo (chưa đạt đầy đủ điều kiện sẵn sàng)'
                      : isCurrent && status === 'RESTORING'
                        ? 'Chưa hoàn tất — đang chờ các máy trạm và Gateway xác nhận khôi phục cấu hình'
                        : undefined
                  }
                >
                  {/* Indicator Dot */}
                  {isForceStartedReadiness ? (
                    <span className="w-5.5 h-5.5 rounded-full bg-warning text-surface flex items-center justify-center shrink-0 shadow-2xs ring-2 ring-warning/25">
                      <AlertTriangle className="w-3 h-3 stroke-[2.5]" />
                    </span>
                  ) : isPassed || isTerminalCurrent ? (
                    <span className="w-5.5 h-5.5 rounded-full bg-success text-surface flex items-center justify-center shrink-0 shadow-2xs ring-2 ring-success/20">
                      <Check className="w-3 h-3 stroke-[3]" />
                    </span>
                  ) : isDegradedCurrent ? (
                    <span className="w-5.5 h-5.5 rounded-full bg-warning text-surface flex items-center justify-center shrink-0 ring-3 ring-warning/25 shadow-xs">
                      <span className="w-1.5 h-1.5 rounded-full bg-surface" />
                    </span>
                  ) : isCurrent ? (
                    <span className="w-5.5 h-5.5 rounded-full bg-primary text-surface flex items-center justify-center shrink-0 ring-3 ring-primary/25 shadow-xs animate-pulse">
                      <span className="w-1.5 h-1.5 rounded-full bg-surface" />
                    </span>
                  ) : (
                    <span className="w-5.5 h-5.5 rounded-full border-2 border-border bg-surface-subtle flex items-center justify-center shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-text-subtle/40" />
                    </span>
                  )}

                  {/* Step Label */}
                  <span
                    className={cn(
                      'text-xs sm:text-[13px] tracking-tight whitespace-nowrap',
                      isDegradedCurrent || isForceStartedReadiness
                        ? 'text-warning-dark font-bold'
                        : isCurrent
                          ? 'text-primary font-bold'
                          : isPassed
                            ? 'text-text font-semibold'
                            : 'text-text-muted font-normal',
                    )}
                  >
                    {displayLabel}
                  </span>
                </div>

                {/* Connecting Line */}
                {!isLast && (
                  <div className="flex-1 mx-2 sm:mx-3 h-1 bg-border/60 rounded-full overflow-hidden min-w-[20px]">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-300',
                        isForceStartedReadiness
                          ? 'w-full bg-warning'
                          : idx < activeIndex - 1
                            ? 'w-full bg-success'
                            : idx === activeIndex - 1
                              ? 'w-full bg-gradient-to-r from-success via-primary/80 to-primary'
                              : isCurrent
                                ? 'w-1/4 bg-primary/40'
                                : 'w-0 bg-transparent',
                      )}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </nav>
  );
};
