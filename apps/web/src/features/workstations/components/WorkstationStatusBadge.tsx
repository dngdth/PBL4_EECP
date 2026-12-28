import React from 'react';
import {
  WorkstationStatus,
  WorkstationConnectionStatus,
  PreflightStatus,
  PolicyComplianceState,
} from '@/src/domain';
import { cn } from '@/src/shared/lib/cn';
import {
  WORKSTATION_STATUS_LABELS,
  CONNECTION_STATUS_LABELS,
  PREFLIGHT_STATUS_LABELS,
  SERVICE_HEALTH_LABELS,
  POLICY_STATE_LABELS,
} from '@/src/shared/config/labels';

const BADGE_SIZES = {
  sm: 'text-[11px] px-2 py-0.5 gap-1.5',
  md: 'text-xs px-2.5 py-1 gap-2',
} as const;

export interface WorkstationStatusBadgeProps {
  status: WorkstationStatus;
  className?: string;
  size?: 'sm' | 'md';
}

export const WorkstationStatusBadge: React.FC<WorkstationStatusBadgeProps> = ({
  status,
  className,
  size = 'sm',
}) => {
  const config = {
    READY: {
      label: WORKSTATION_STATUS_LABELS.READY,
      badgeClass: 'bg-success-soft text-success-dark border-success/30',
      dotClass: 'bg-success',
    },
    WARNING: {
      label: WORKSTATION_STATUS_LABELS.WARNING,
      badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
      dotClass: 'bg-warning',
    },
    FAILED: {
      label: WORKSTATION_STATUS_LABELS.FAILED,
      badgeClass: 'bg-error-soft text-error-dark border-error/30',
      dotClass: 'bg-error',
    },
    PENDING: {
      label: WORKSTATION_STATUS_LABELS.PENDING,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
    ONLINE: {
      label: WORKSTATION_STATUS_LABELS.ONLINE,
      badgeClass: 'bg-success-soft text-success-dark border-success/30',
      dotClass: 'bg-success',
    },
    DEGRADED: {
      label: WORKSTATION_STATUS_LABELS.DEGRADED,
      badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
      dotClass: 'bg-warning',
    },
    OFFLINE: {
      label: WORKSTATION_STATUS_LABELS.OFFLINE,
      badgeClass: 'bg-error-soft text-error-dark border-error/30',
      dotClass: 'bg-error',
    },
    UNKNOWN: {
      label: WORKSTATION_STATUS_LABELS.UNKNOWN,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
  }[status] || {
    label: status,
    badgeClass: 'bg-surface-subtle text-text-muted border-border',
    dotClass: 'bg-text-subtle',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center font-sans font-semibold rounded border select-none whitespace-nowrap',
        BADGE_SIZES[size],
        config.badgeClass,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', config.dotClass)} />
      <span>{config.label}</span>
    </span>
  );
};

export interface ConnectionStatusBadgeProps {
  status?: WorkstationConnectionStatus | null;
  className?: string;
  size?: 'sm' | 'md';
}

export const ConnectionStatusBadge: React.FC<ConnectionStatusBadgeProps> = ({
  status,
  className,
  size = 'sm',
}) => {
  const safeStatus: WorkstationConnectionStatus = status ?? 'UNKNOWN';
  const config = {
    ONLINE: {
      label: CONNECTION_STATUS_LABELS.ONLINE,
      badgeClass: 'bg-success-soft text-success-dark border-success/30',
      dotClass: 'bg-success',
    },
    DEGRADED: {
      label: CONNECTION_STATUS_LABELS.DEGRADED,
      badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
      dotClass: 'bg-warning',
    },
    OFFLINE: {
      label: CONNECTION_STATUS_LABELS.OFFLINE,
      badgeClass: 'bg-error-soft text-error-dark border-error/30',
      dotClass: 'bg-error',
    },
    UNKNOWN: {
      label: CONNECTION_STATUS_LABELS.UNKNOWN,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
  }[safeStatus];

  return (
    <span
      className={cn(
        'inline-flex items-center font-sans font-semibold rounded border select-none whitespace-nowrap',
        BADGE_SIZES[size],
        config.badgeClass,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', config.dotClass)} />
      <span>{config.label}</span>
    </span>
  );
};

export interface PreflightStatusBadgeProps {
  status: PreflightStatus;
  className?: string;
  size?: 'sm' | 'md';
}

export const PreflightStatusBadge: React.FC<PreflightStatusBadgeProps> = ({
  status,
  className,
  size = 'sm',
}) => {
  const config = {
    PASSED: {
      label: PREFLIGHT_STATUS_LABELS.PASSED,
      badgeClass: 'bg-success-soft text-success-dark border-success/30',
      dotClass: 'bg-success',
    },
    WARNING: {
      label: PREFLIGHT_STATUS_LABELS.WARNING,
      badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
      dotClass: 'bg-warning',
    },
    FAILED: {
      label: PREFLIGHT_STATUS_LABELS.FAILED,
      badgeClass: 'bg-error-soft text-error-dark border-error/30',
      dotClass: 'bg-error',
    },
    PENDING: {
      label: PREFLIGHT_STATUS_LABELS.PENDING,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
    UNKNOWN: {
      label: PREFLIGHT_STATUS_LABELS.UNKNOWN,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
  }[status] || {
    label: status,
    badgeClass: 'bg-surface-subtle text-text-muted border-border',
    dotClass: 'bg-text-subtle',
  };

  return (
    <span
      className={cn(
        'inline-flex items-center font-sans font-semibold rounded border select-none whitespace-nowrap',
        BADGE_SIZES[size],
        config.badgeClass,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', config.dotClass)} />
      <span>{config.label}</span>
    </span>
  );
};

export interface ServiceHealthBadgeProps {
  health?: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | null;
  className?: string;
  size?: 'sm' | 'md';
}

export const ServiceHealthBadge: React.FC<ServiceHealthBadgeProps> = ({
  health,
  className,
  size = 'sm',
}) => {
  const config = health
    ? {
        HEALTHY: {
          label: SERVICE_HEALTH_LABELS.HEALTHY,
          badgeClass: 'bg-success-soft text-success-dark border-success/30',
          dotClass: 'bg-success',
        },
        DEGRADED: {
          label: SERVICE_HEALTH_LABELS.DEGRADED,
          badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
          dotClass: 'bg-warning',
        },
        UNAVAILABLE: {
          label: SERVICE_HEALTH_LABELS.UNAVAILABLE,
          badgeClass: 'bg-error-soft text-error-dark border-error/30',
          dotClass: 'bg-error',
        },
      }[health]
    : {
        label: 'Chưa có thông tin',
        badgeClass: 'bg-surface-subtle text-text-muted border-border',
        dotClass: 'bg-text-subtle',
      };

  return (
    <span
      className={cn(
        'inline-flex items-center font-sans font-semibold rounded border select-none whitespace-nowrap',
        BADGE_SIZES[size],
        config.badgeClass,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', config.dotClass)} />
      <span>{config.label}</span>
    </span>
  );
};

export interface PolicyStateBadgeProps {
  state?: PolicyComplianceState | null;
  className?: string;
  size?: 'sm' | 'md';
}

export const PolicyStateBadge: React.FC<PolicyStateBadgeProps> = ({
  state,
  className,
  size = 'sm',
}) => {
  const safeState: PolicyComplianceState = state ?? 'UNKNOWN';
  const config = {
    COMPLIANT: {
      label: POLICY_STATE_LABELS.COMPLIANT,
      badgeClass: 'bg-success-soft text-success-dark border-success/30',
      dotClass: 'bg-success',
    },
    NON_COMPLIANT: {
      label: POLICY_STATE_LABELS.NON_COMPLIANT,
      badgeClass: 'bg-warning-soft text-warning-dark border-warning/30',
      dotClass: 'bg-warning',
    },
    PENDING: {
      label: POLICY_STATE_LABELS.PENDING,
      badgeClass: 'bg-primary-soft text-primary-dark border-primary/30',
      dotClass: 'bg-primary',
    },
    FAILED: {
      label: POLICY_STATE_LABELS.FAILED,
      badgeClass: 'bg-error-soft text-error-dark border-error/30',
      dotClass: 'bg-error',
    },
    NOT_APPLICABLE: {
      label: POLICY_STATE_LABELS.NOT_APPLICABLE,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
    UNKNOWN: {
      label: POLICY_STATE_LABELS.UNKNOWN,
      badgeClass: 'bg-surface-subtle text-text-muted border-border',
      dotClass: 'bg-text-subtle',
    },
  }[safeState];

  return (
    <span
      className={cn(
        'inline-flex items-center font-sans font-semibold rounded border select-none whitespace-nowrap',
        BADGE_SIZES[size],
        config.badgeClass,
        className,
      )}
    >
      <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', config.dotClass)} />
      <span>{config.label}</span>
    </span>
  );
};
