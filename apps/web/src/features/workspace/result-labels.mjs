import { t } from '../../core/i18n/i18n.mjs';
import { verdictBadge } from '../../core/ui/dom.mjs';

/** L2: lifecycle codes mapped through t() (verdict codes stay universal, e.g. AC/WA). */
const LIFECYCLE_LABELS = {
    queued: ['Đang chờ', 'Queued'],
    leased: ['Đang chuẩn bị', 'Leased'],
    preparing: ['Đang chuẩn bị', 'Preparing'],
    compiling: ['Đang biên dịch', 'Compiling'],
    running: ['Đang chạy', 'Running'],
    checking: ['Đang kiểm tra', 'Checking'],
    finished: ['Hoàn tất', 'Finished'],
    canceled: ['Đã hủy', 'Canceled'],
    cancelled: ['Đã hủy', 'Canceled'],
    failed_infra: ['Lỗi hạ tầng', 'Infrastructure error'],
};

export function lifecycleLabel(lifecycle) {
    const pair = LIFECYCLE_LABELS[lifecycle];
    return pair ? t(pair[0], pair[1]) : String(lifecycle || '');
}

// Friendly localized text for raw judge reason codes surfaced in result meta.
const REASON_LABELS = {
    ALL_PATTERN_CHECKS_PASSED: ['Đạt mọi kiểm tra mẫu thiết kế', 'All pattern checks passed'],
    ANTI_PATTERN_TYPE_SWITCH_DETECTED: [
        'Phát hiện rẽ nhánh theo kiểu hoặc chuỗi',
        'Conditional type/string branching detected',
    ],
    TIGHT_CONCRETE_COUPLING: [
        'Phụ thuộc trực tiếp vào lớp cụ thể',
        'Direct coupling to concrete classes',
    ],
    MISSING_COMPOSITION_DELEGATION: [
        'Thiếu ủy quyền gọi collaborator abstraction',
        'Missing delegation to collaborator abstraction',
    ],
    MISSING_REQUIRED_DECLARATION: [
        'Thiếu lớp, interface hoặc phương thức bắt buộc',
        'Missing required declaration',
    ],
    BROKEN_ENCAPSULATION: ['Thuộc tính nội bộ chưa được đóng gói', 'Internal state is not encapsulated'],
    OCP_EXTENSION_PROBE_FAILED: [
        'Kiểm thử mở rộng OCP thất bại',
        'OCP extension probe failed',
    ],
    STRUCTURAL_RULE_FAILED: ['Chưa đạt kiểm tra cấu trúc', 'Structural rule failed'],
    FUNCTIONAL_PARITY_FAILED: ['Chưa đạt kiểm tra hành vi chức năng', 'Functional parity failed'],
    PATTERN_INVARIANT_FAILED: ['Chưa đạt bất biến mẫu thiết kế', 'Pattern invariant failed'],
    SKIPPED_STRUCTURAL_FAIL: [
        'Bỏ qua vì chưa đạt kiểm tra cấu trúc',
        'Skipped after structural failure',
    ],
    HARNESS_PROTOCOL_VIOLATION: ['Lỗi giao thức bộ chấm mẫu', 'Pattern harness protocol violation'],
    COMPILE_ERROR: ['Lỗi biên dịch', 'Compile error'],
    PATTERN_EXECUTION_ERROR: ['Lỗi thực thi bộ chấm mẫu', 'Pattern execution error'],
    SOURCE_LIMIT: ['Mã nguồn vượt quá giới hạn', 'Source limit exceeded'],
    CANCELED: ['Đã hủy', 'Canceled'],
    CUSTOM_RUN_COMPLETED: ['Đã chạy xong', 'Run completed'],
    CUSTOM_RUN_EXECUTED: ['Đã chạy xong', 'Run completed'],
    INFRA_ERROR: ['Sự cố hạ tầng chấm bài', 'Judging infrastructure error'],
    LOCAL_ENGINE_ERROR: ['Sự cố bộ chấm cục bộ', 'Local judge engine error'],
    SANDBOX_TIMEOUT: ['Quá thời gian hộp cát', 'Sandbox timed out'],
};

export function judgeReasonLabel(code) {
    const pair = REASON_LABELS[code];
    return pair ? t(pair[0], pair[1]) : String(code || '');
}

export function recordBadge(record) {
    const badge = verdictBadge(record);
    const ungraded =
        record.purpose === 'run' &&
        record.runKind === 'custom' &&
        record.verdict == null &&
        record.executionStatus === 'completed';
    if (!record.verdict && !ungraded) badge.textContent = lifecycleLabel(record.lifecycle);
    return badge;
}
