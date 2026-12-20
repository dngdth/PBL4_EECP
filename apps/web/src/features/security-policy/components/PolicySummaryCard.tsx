import React, { useState } from 'react';
import { 
  Check, 
  ArrowRight, 
  Pencil,
  Send,
  AlertTriangle
} from 'lucide-react';
import { PolicyConfig, SessionStatus, Workstation } from '@/src/domain';
import { Button } from '@/src/shared/ui/button';
import { formatDateTime } from '@/src/shared/lib/formatters';
import { UI_LABELS } from '@/src/shared/config/labels';
import { cn } from '@/src/shared/lib/cn';

export interface PolicySummaryCardProps {
  policy?: PolicyConfig;
  status: SessionStatus;
  gatewayId?: string | null;
  gatewayPolicyHash?: string | null;
  workstations?: Workstation[];
  onDeployClick?: () => void;
  canDeploy?: boolean;
}

export const PolicySummaryCard: React.FC<PolicySummaryCardProps> = ({
  policy,
  status,
  gatewayId,
  gatewayPolicyHash,
  workstations,
  onDeployClick,
  canDeploy = true,
}) => {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(false);

  const totalWorkstations = workstations?.length ?? 0;
  const desiredPolicyHash = (policy?.policy_id || '').trim();

  const hashesMatch = (actual?: string | null, desired?: string | null) => {
    const a = (actual || '').trim();
    const d = (desired || '').trim();
    return Boolean(a && d && a === d);
  };

  // STRICT: Count only workstations whose Backend-recorded actual_policy_hash
  // is non-empty and matches the current session's desired policy hash.
  const ackedWorkstations =
    totalWorkstations > 0 && desiredPolicyHash
      ? workstations!.filter((ws) => {
          const wsDesired = (ws.desired_policy_hash || '').trim();
          const expected = wsDesired || desiredPolicyHash;
          return hashesMatch(ws.actual_policy_hash, expected) && expected === desiredPolicyHash;
        }).length
      : 0;

  const isGatewayRequired = Boolean(gatewayId);
  const isGatewayAcked =
    !isGatewayRequired || hashesMatch(gatewayPolicyHash, desiredPolicyHash);

  const isAllWorkstationsAcked = totalWorkstations > 0 && ackedWorkstations === totalWorkstations;
  const isFullyEnforced = isAllWorkstationsAcked && isGatewayAcked;

  return (
    <div className="bg-surface border border-border rounded-sm shadow-2xs overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-4 py-2.5 bg-surface-subtle border-b border-border-subtle flex items-center justify-between">
        <h3 className="text-xs uppercase tracking-wider font-bold text-text-muted">
          {UI_LABELS.policy.title}
        </h3>

        {canDeploy && onDeployClick && policy && (
          <button
            type="button"
            onClick={onDeployClick}
            title="Chỉnh sửa chính sách"
            className="flex items-center gap-1 text-[11px] font-sans font-medium text-text-muted hover:text-text cursor-pointer transition-colors"
          >
            <Pencil className="w-3 h-3" />
            <span>Chỉnh sửa</span>
          </button>
        )}
      </div>

      {/* Main Content */}
      <div className="p-4 space-y-3 font-sans">
        {policy ? (
          <>
            {/* Primary Policy Name */}
            <div className="flex items-start justify-between gap-2">
              <div className="font-sans font-bold text-sm text-text truncate">
                {policy.name || 'Chính sách bảo mật phòng'}
              </div>
              <span className="text-xs text-text-muted shrink-0 whitespace-nowrap">
                Cho phép {policy.allowed_processes.length} ứng dụng
              </span>
            </div>

            {/* Deployed At Metadata */}
            {policy.deployed_at && (
              <div className="text-xs text-text-muted flex items-center gap-1">
                <span>Áp dụng lúc {formatDateTime(policy.deployed_at)}</span>
              </div>
            )}

            {/* Concise plain-text summary of desired policy rules (no decorative pills!) */}
            <p className="text-xs text-text-muted leading-relaxed">
              {[
                policy.network_lockdown ? 'Chặn web cấm' : 'Không chặn web',
                policy.usb_storage_blocked ? 'Khóa lưu trữ USB' : 'Mở USB',
                policy.strict_mode && (policy.denied_processes?.length ?? 0) > 0
                  ? `Chặn ${policy.denied_processes!.length} ứng dụng`
                  : 'Không chặn ứng dụng',
              ].join(' · ')}
            </p>

            {/* Confirmation Status & Action Chi tiết */}
            <div className="pt-3 border-t border-border-subtle flex items-center justify-between text-xs">
              <div>
                {!policy ? (
                  <span className="text-text-muted font-medium">
                    {UI_LABELS.policy.notDeployed}
                  </span>
                ) : status === 'FINISHED' ? (
                  <span className="font-semibold text-text-muted">
                    Ca thi đã kết thúc
                  </span>
                ) : status === 'RESTORING' ? (
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold text-warning"
                    title="Hệ thống đang khôi phục cấu hình ban đầu trên máy trạm"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-warning animate-pulse" />
                    <span>Đang khôi phục cấu hình</span>
                  </span>
                ) : status === 'NORMAL' ? (
                  <span className="font-semibold text-text-muted">
                    Đã kết thúc bình thường
                  </span>
                ) : status === 'DEGRADED' ? (
                  isFullyEnforced ? (
                    <span
                      className="inline-flex items-center gap-1 font-semibold text-warning-dark"
                      title="Toàn bộ máy trạm đã xác nhận mã chính sách nhưng ca thi vẫn còn cảnh báo (ví dụ tiền kiểm hoặc kết nối)."
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-warning-dark stroke-[2]" />
                      <span>Đã xác nhận ({ackedWorkstations}/{totalWorkstations}) · còn cảnh báo</span>
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 font-semibold text-error"
                      title={`Còn ${totalWorkstations - ackedWorkstations}/${totalWorkstations} máy trạm chưa xác nhận mã chính sách hiện tại`}
                    >
                      <AlertTriangle className="w-3.5 h-3.5 text-error stroke-[2]" />
                      <span>
                        Chưa đủ xác nhận
                        {totalWorkstations > 0 ? ` (${ackedWorkstations}/${totalWorkstations})` : ''}
                      </span>
                    </span>
                  )
                ) : totalWorkstations > 0 && isFullyEnforced ? (
                  <span
                    className="inline-flex items-center gap-1 font-semibold text-success"
                    title={`Toàn bộ ${totalWorkstations} máy trạm${isGatewayRequired ? ' và Gateway' : ''} đã xác nhận áp dụng chính sách [${policy.policy_id.slice(0, 8)}...]`}
                  >
                    <Check className="w-3.5 h-3.5 text-success stroke-[2.5]" />
                    <span>{UI_LABELS.policy.ackSucceeded} ({ackedWorkstations}/{totalWorkstations})</span>
                  </span>
                ) : totalWorkstations > 0 && isAllWorkstationsAcked && !isGatewayAcked ? (
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold text-primary"
                    title={`Tất cả máy trạm đã xác nhận, đang chờ xác nhận từ Gateway`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                    <span>Chờ Gateway xác nhận ({ackedWorkstations}/{totalWorkstations})</span>
                  </span>
                ) : totalWorkstations > 0 && ackedWorkstations > 0 ? (
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold text-primary"
                    title={`Đang chờ các máy trạm còn lại xác nhận chính sách (${ackedWorkstations}/${totalWorkstations} máy đã xác nhận)`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                    <span>{UI_LABELS.policy.awaitingAck} ({ackedWorkstations}/{totalWorkstations})</span>
                  </span>
                ) : status === 'DEPLOYING' || (totalWorkstations > 0 && ackedWorkstations === 0 && status !== 'CREATED') ? (
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold text-primary"
                    title={`Lệnh đang phát đến Gateway & máy trạm, đang chờ xác nhận (0/${totalWorkstations} máy trạm)`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                    <span>{UI_LABELS.policy.awaitingAck} (0/{totalWorkstations})</span>
                  </span>
                ) : status === 'CREATED' ? (
                  <span
                    className="inline-flex items-center gap-1.5 font-semibold text-warning"
                    title="Chính sách đã được lưu vào hàng đợi, chờ chuyển phát"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-warning animate-pulse" />
                    <span>{UI_LABELS.policy.queued}</span>
                  </span>
                ) : (
                  <span
                    className="inline-flex items-center gap-1 font-semibold text-text-muted"
                    title="Chưa gán máy trạm cho ca thi"
                  >
                    <span>Chưa gán máy trạm</span>
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowTechnicalDetails(!showTechnicalDetails)}
                className="inline-flex items-center gap-1 text-text-muted hover:text-text font-medium cursor-pointer transition-colors"
              >
                <span>{showTechnicalDetails ? 'Thu gọn' : 'Chi tiết'}</span>
                <ArrowRight className={cn('w-3.5 h-3.5 transition-transform', showTechnicalDetails && 'rotate-90')} />
              </button>
            </div>

            {/* Collapsible Technical Details */}
            {showTechnicalDetails && (
              <div className="pt-2.5 border-t border-border-subtle space-y-2 text-xs">
                <div>
                  <span className="text-[11px] font-bold text-text-muted block mb-1">
                    {UI_LABELS.policy.allowedProcesses} ({policy.allowed_processes.length}):
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {policy.allowed_processes.map((proc) => (
                      <span
                        key={proc}
                        className="px-1.5 py-0.5 bg-surface-subtle border border-border-subtle text-[11px] font-sans font-medium text-text rounded"
                      >
                        {proc}
                      </span>
                    ))}
                  </div>
                </div>

                {policy.denied_processes && policy.denied_processes.length > 0 && (
                  <div className="pt-1">
                    <span className="text-[11px] font-bold text-text-muted block mb-1">
                      {UI_LABELS.policy.deniedProcesses} ({policy.denied_processes.length}):
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {policy.denied_processes.map((proc) => (
                        <span
                          key={proc}
                          className="px-1.5 py-0.5 bg-error-soft border border-error/20 text-[11px] font-sans font-medium text-error-dark rounded"
                        >
                          {proc}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

              </div>
            )}
          </>
        ) : (
          /* Unconfigured Policy State */
          <div className="py-2 space-y-2">
            <div className="text-text-muted text-xs">
              {UI_LABELS.policy.noPolicyDesc}
            </div>

            {canDeploy && onDeployClick && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={onDeployClick}
                leftIcon={<Send className="w-3 h-3" />}
                className="w-full justify-center"
              >
                {UI_LABELS.session.deployPolicy}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};


