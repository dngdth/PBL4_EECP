import React from 'react';
import { Terminal, Router } from 'lucide-react';
import { UI_LABELS, GATEWAY_STATUS_LABELS } from '@/src/shared/config/labels';
import type { GatewayOperationalState } from '@/src/features/gateways/services/gatewayApi';
import { cn } from '@/src/shared/lib/cn';

export interface SessionEnvironmentCardProps {
  roomId?: string;
  gatewayId?: string | null;
  workstationCount?: number;
  gatewayState?: GatewayOperationalState | null;
  unavailableLabel?: string | null;
  onOpenCommandQueue?: (targetId: string) => void;
  onViewGatewayDetails?: () => void;
}

export const SessionEnvironmentCard: React.FC<SessionEnvironmentCardProps> = ({
  roomId,
  gatewayId,
  workstationCount,
  gatewayState,
  unavailableLabel,
  onOpenCommandQueue,
  onViewGatewayDetails,
}) => {
  if (!roomId && !gatewayId && workstationCount === undefined) return null;

  // NEVER fabricate "Trực tuyến" when Backend has not provided live Gateway health
  // or when backend_uplink_status contradicts gateway.status.
  const statusDisplay = (() => {
    if (!gatewayId) {
      return {
        label: 'Không dùng Gateway',
        textClass: 'text-text-muted',
        dotClass: 'bg-text-subtle',
        tooltip: 'Ca thi quản lý trực tiếp, không qua Gateway phòng.',
      };
    }
    if (!gatewayState) {
      return {
        label: unavailableLabel || 'Chưa có thông tin',
        textClass: 'text-text-muted',
        dotClass: 'bg-text-subtle',
        tooltip: 'Trạng thái Gateway chưa được Backend cung cấp hoặc chưa kết nối.',
      };
    }
    const gwStatus = gatewayState.status;
    const uplink = gatewayState.backend_uplink_status;
    if (gwStatus === 'ONLINE' && uplink === 'OFFLINE') {
      return {
        label: 'Mất kết nối máy chủ',
        textClass: 'text-warning-dark',
        dotClass: 'bg-warning',
        tooltip:
          'Dữ liệu Gateway đang ghi ONLINE nhưng kết nối lên máy chủ là OFFLINE. Backend ListGateways hiện chưa tự hết hạn last_seen.',
      };
    }
    if (gwStatus === 'ONLINE' && uplink === 'DEGRADED') {
      return {
        label: 'Kết nối hạn chế',
        textClass: 'text-warning-dark',
        dotClass: 'bg-warning',
        tooltip:
          'Gateway ghi nhận ONLINE nhưng kết nối lên máy chủ đang ở trạng thái Cảnh báo.',
      };
    }
    const label = GATEWAY_STATUS_LABELS[gwStatus] || gwStatus;
    if (gwStatus === 'ONLINE') {
      return {
        label,
        textClass: 'text-success-dark',
        dotClass: 'bg-success',
        tooltip:
          'Trạng thái ghi nhận gần nhất từ Backend (/api/v2/gateways). Hãy kiểm tra thời điểm phản hồi khi cần đối chiếu.',
      };
    }
    if (gwStatus === 'DEGRADED') {
      return {
        label,
        textClass: 'text-warning-dark',
        dotClass: 'bg-warning',
        tooltip: 'Gateway đang hoạt động không ổn định theo dữ liệu Backend gần nhất.',
      };
    }
    return {
      label,
      textClass: 'text-error-dark',
      dotClass: 'bg-error',
      tooltip: 'Gateway đang ngoại tuyến theo dữ liệu Backend gần nhất.',
    };
  })();

  const uplinkClass =
    gatewayState?.backend_uplink_status === 'ONLINE'
      ? 'text-success-dark'
      : gatewayState?.backend_uplink_status === 'DEGRADED'
        ? 'text-warning-dark'
        : gatewayState?.backend_uplink_status === 'OFFLINE'
          ? 'text-error-dark'
          : 'text-text';

  return (
    <div className="bg-surface border border-border rounded-sm shadow-2xs overflow-hidden">
      {/* Header (clean title without repeating status shown in body) */}
      <div className="px-4 py-2.5 bg-surface-subtle border-b border-border-subtle flex items-center justify-between gap-2">
        <h3 className="text-xs uppercase tracking-wider font-bold text-text-muted font-sans">
          {UI_LABELS.environment.title}
        </h3>
        {!gatewayId && (
          <span className="text-xs text-text-muted font-sans">Không dùng Gateway</span>
        )}
      </div>

      {/* Main Content */}
      <div className="p-4 space-y-3 font-sans">
        <div className="flex items-start justify-between gap-4">
          {/* Room Column */}
          <div className="min-w-0 flex-1">
            <div className="text-xs text-text-muted">Phòng máy thi</div>
            <div className="font-mono font-bold text-base text-text truncate mt-0.5" title={roomId || ''}>
              {roomId || '—'}
            </div>
          </div>

          {/* Gateway Column */}
          <div className="min-w-0 flex-1 text-right">
            <div className="text-xs text-text-muted">Gateway phòng</div>
            <div className="font-mono font-semibold text-sm text-text truncate mt-0.5" title={gatewayId || ''}>
              {gatewayId || 'Trực tiếp'}
            </div>
          </div>
        </div>

        {/* Distinct Gateway & Server Connection lines (zero repetition, zero extra badges) */}
        {gatewayId && (
          <dl className="space-y-1.5 pt-2.5 border-t border-border-subtle text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-text-muted">Trạng thái Gateway</dt>
              <dd
                className={cn('inline-flex items-center gap-1.5 font-semibold', statusDisplay.textClass)}
                title={statusDisplay.tooltip}
              >
                <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', statusDisplay.dotClass)} />
                <span>{statusDisplay.label}</span>
              </dd>
            </div>
            {gatewayState && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-text-muted" title="Trạng thái đường truyền từ Gateway lên máy chủ (backend_uplink_status)">
                    Kết nối lên máy chủ
                  </dt>
                  <dd className={cn('font-semibold', uplinkClass)}>
                    {GATEWAY_STATUS_LABELS[gatewayState.backend_uplink_status] ||
                      gatewayState.backend_uplink_status}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-text-muted">Sự kiện chờ gửi</dt>
                  <dd className="font-mono font-semibold text-text">
                    {gatewayState.pending_event_count ?? 'Chưa có'}
                  </dd>
                </div>
              </>
            )}
          </dl>
        )}

        {/* Divider and Actions */}
        <div className="pt-3 border-t border-border-subtle flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-text font-semibold">
            {workstationCount ?? 0} máy trạm
          </span>

          <div className="flex items-center gap-3">
            {gatewayId && onViewGatewayDetails && (
              <button
                type="button"
                onClick={onViewGatewayDetails}
                className="text-xs font-medium text-text-muted hover:text-text flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Router className="w-3.5 h-3.5" />
                <span>Chi tiết GW</span>
              </button>
            )}

            {gatewayId && onOpenCommandQueue && (
              <button
                type="button"
                onClick={() => onOpenCommandQueue(gatewayId)}
                className="text-xs font-medium text-primary hover:text-primary-dark flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Terminal className="w-3.5 h-3.5" />
                <span>Hàng đợi lệnh</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
