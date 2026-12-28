import {
  SessionStatus,
  WorkstationStatus,
  WorkstationConnectionStatus,
  PreflightStatus,
  PolicyComplianceState,
} from '@/src/domain';

export const SESSION_STATUS_LABELS: Record<SessionStatus, string> = {
  CREATED: 'Đã tạo',
  DEPLOYING: 'Đang triển khai',
  PREFLIGHT: 'Đang kiểm tra',
  READY: 'Sẵn sàng',
  DEGRADED: 'Cảnh báo',
  RUNNING: 'Đang thi',
  FINISHED: 'Đã kết thúc',
  RESTORING: 'Đang khôi phục cấu hình',
  NORMAL: 'Hoàn tất',
};

export const WORKSTATION_STATUS_LABELS: Record<WorkstationStatus, string> = {
  READY: 'Sẵn sàng',
  WARNING: 'Cảnh báo',
  FAILED: 'Lỗi',
  PENDING: 'Đang chờ',
  ONLINE: 'Trực tuyến',
  DEGRADED: 'Hoạt động không ổn định',
  OFFLINE: 'Ngoại tuyến',
  UNKNOWN: 'Chưa có thông tin',
};

export const CONNECTION_STATUS_LABELS: Record<WorkstationConnectionStatus, string> = {
  ONLINE: 'Trực tuyến',
  DEGRADED: 'Không ổn định',
  OFFLINE: 'Ngoại tuyến',
  UNKNOWN: 'Chưa có thông tin',
};

export const SERVICE_HEALTH_LABELS: Record<'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE', string> = {
  HEALTHY: 'Hoạt động tốt',
  DEGRADED: 'Không ổn định',
  UNAVAILABLE: 'Không phản hồi',
};

export const POLICY_STATE_LABELS: Record<PolicyComplianceState, string> = {
  COMPLIANT: 'Đã áp dụng',
  NON_COMPLIANT: 'Chưa đúng cấu hình',
  PENDING: 'Đang chờ máy xác nhận',
  FAILED: 'Chưa áp dụng được',
  NOT_APPLICABLE: 'Chưa thiết lập',
  UNKNOWN: 'Chưa có thông tin',
};

export const GATEWAY_STATUS_LABELS: Record<'ONLINE' | 'DEGRADED' | 'OFFLINE', string> = {
  ONLINE: 'Trực tuyến',
  DEGRADED: 'Cảnh báo',
  OFFLINE: 'Ngoại tuyến',
};

export const PREFLIGHT_STATUS_LABELS: Record<PreflightStatus, string> = {
  PASSED: 'Đạt',
  WARNING: 'Cảnh báo',
  FAILED: 'Không đạt',
  PENDING: 'Đang chờ',
  UNKNOWN: 'Chưa kiểm tra',
};

export const UI_LABELS = {
  actions: {
    cancel: 'Hủy',
    close: 'Đóng',
    retry: 'Thử lại',
    confirm: 'Xác nhận',
    save: 'Lưu',
    view: 'Xem',
    hide: 'Ẩn',
    filter: 'Lọc',
    inspect: 'Kiểm tra',
  },
  status: {
    ready: 'Sẵn sàng',
    warning: 'Cảnh báo',
    failed: 'Lỗi',
    pending: 'Đang chờ',
    passed: 'Đạt',
    created: 'Đã tạo',
    deploying: 'Đang triển khai',
    preflight: 'Kiểm tra',
    running: 'Đang thi',
  },
  session: {
    label: 'CA THI',
    sessions: 'Danh sách ca thi',
    detail: 'Chi tiết ca thi',
    refresh: 'Làm mới',
    deployPolicy: 'Triển khai chính sách',
    modifyPolicy: 'Sửa chính sách',
    startExam: 'Bắt đầu thi',
    forceStart: 'Bắt đầu ngay',
    activeExam: 'Đang thi',
    actions: 'Thao tác',
  },
  lifecycle: {
    title: 'VÒNG ĐỜI CA THI',
  },
  environment: {
    title: 'Môi trường',
    room: 'Phòng',
    gateway: 'Gateway',
    workstations: 'máy trạm',
    totalWorkstations: 'máy trạm',
  },
  policy: {
    title: 'Chính sách bảo mật',
    network: 'Mạng',
    usb: 'USB',
    blockedWeb: 'Chặn web cấm',
    blockedApps: 'Chặn ứng dụng cấm',
    blockUsb: 'Chặn USB lưu trữ',
    queued: 'Chờ gửi xuống máy trạm',
    awaitingAck: 'Đang chờ máy xác nhận',
    ackSucceeded: 'Đã áp dụng trên tất cả máy',
    degraded: 'Có máy chưa áp dụng được',
    acknowledged: 'Đã áp dụng',
    dispatching: 'Đang gửi lệnh',
    notDeployed: 'Chưa triển khai',
    details: 'Chi tiết →',
    hideDetails: 'Ẩn chi tiết',
    noPolicy: 'Chưa có chính sách',
    noPolicyDesc: 'Cần triển khai chính sách trước khi kiểm tra máy trạm.',
    deploy: 'Triển khai',
    targetGateway: 'Gateway phòng',
    policyHash: 'Mã kiểm tra chính sách',
    allowedProcesses: 'Tiến trình cho phép',
    deniedProcesses: 'Tiến trình cấm tự động tắt',
    lastAck: 'Xác nhận lần cuối',
  },
  workstations: {
    title: 'Máy trạm',
    total: 'TỔNG',
    ready: 'SẴN SÀNG',
    warning: 'CẢNH BÁO',
    failed: 'LỖI',
    searchPlaceholder: 'Tìm mã (VD: PC01) hoặc IP...',
    clearFilter: 'Xóa bộ lọc',
    noMatch: 'Không tìm thấy máy trạm phù hợp.',
    page: 'Trang',
    of: 'trên',
    inspect: 'Kiểm tra',
  },
  activity: {
    title: 'Hoạt động gần đây',
    events: 'sự kiện',
    view: 'Xem',
    hide: 'Ẩn',
    empty: 'Chưa có hoạt động nào được ghi nhận.',
    listening: 'Chưa có hoạt động nào được ghi nhận.',
  },
  nav: {
    dashboard: 'Tổng quan',
    liveSessions: 'Danh sách ca thi',
    newSession: 'Tạo ca thi',
    gateways: 'Gateways',
    workstations: 'Máy trạm',
    policies: 'Chính sách bảo mật',
    users: 'Tài khoản & Giám thị',
    monitoring: 'Giám sát',
    operations: 'Vận hành',
  },
} as const;
