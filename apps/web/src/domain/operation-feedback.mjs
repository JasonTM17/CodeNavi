// --- Phase 31 operation feedback transition table (pure, deterministic) ---

/** The support code is the technical token the server emitted; null when it emitted none. */
export function provenSupportCode(result) {
    if (!result || typeof result !== 'object') return null;
    const candidates = [result.supportCode, result.reasonCode, result.errorCode, result.code];
    for (const candidate of candidates) {
        if (typeof candidate !== 'string') continue;
        const token = candidate.trim();
        if (/^[A-Z][A-Z0-9_]*$/.test(token)) return token;
    }
    return null;
}

export const OPERATION_FEEDBACK_CORE_STATES = Object.freeze([
    'loading',
    'empty',
    'session-error',
    'offline',
    'stale',
    'rate-limited',
    'unknown-outcome',
]);

export const OPERATION_FEEDBACK_EXTRA_STATES = Object.freeze(['forbidden', 'conflict', 'service-error']);
export const OPERATION_FEEDBACK_OPERATIONS = Object.freeze(['catalog-read', 'problem-read', 'run', 'submit', 'bookmark-write']);

const FB_SPEC = Object.freeze({
    idle: {
        titleVi: 'Sẵn sàng', titleEn: 'Idle',
        messageVi: 'Chưa có thao tác nào đang chạy.', messageEn: 'No operation is running.',
        safeAction: 'none', actionLabelVi: 'Không có', actionLabelEn: 'None', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    ready: {
        titleVi: 'Đã nhận phản hồi máy chủ', titleEn: 'Server response received',
        messageVi: 'Hiển thị dữ liệu hoặc kết quả do máy chủ xác nhận.', messageEn: 'Showing data or results confirmed by the server.',
        safeAction: 'none', actionLabelVi: 'Không có', actionLabelEn: 'None', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    loading: {
        titleVi: 'Đang tải', titleEn: 'Loading',
        messageVi: 'Đang chờ máy chủ phản hồi; mã nháp vẫn giữ nguyên.', messageEn: 'Waiting for the server; your draft stays unchanged.',
        safeAction: 'wait', actionLabelVi: 'Đang chờ', actionLabelEn: 'Waiting', hasPrimaryButton: false,
        supportCode: null, retryEnabled: false, error: false,
    },
    empty: {
        titleVi: 'Trống hợp lệ', titleEn: 'Valid empty state',
        messageVi: 'Không có bản ghi nào khớp — không phải lỗi mất quyền hay lỗi mạng.', messageEn: 'No matching records — not a permission or network error.',
        safeAction: 'adjust-filter', actionLabelVi: 'Đặt lại bộ lọc', actionLabelEn: 'Reset filters', hasPrimaryButton: true,
        supportCode: null, retryEnabled: false, error: false,
    },
    'session-error': {
        titleVi: 'Lỗi phiên (401)', titleEn: 'Session error (401)',
        messageVi: 'Phiên đăng nhập hết hạn hoặc bị thu hồi; chưa lưu bất kỳ thay đổi mới nào.', messageEn: 'Session expired or revoked; no new change was saved.',
        safeAction: 'reauthenticate', actionLabelVi: 'Đăng nhập lại', actionLabelEn: 'Sign in again', hasPrimaryButton: true,
        supportCode: 'SESSION_REQUIRED', retryEnabled: false, error: true,
    },
    offline: {
        titleVi: 'Ngoại tuyến hoặc mất kết nối', titleEn: 'Offline or disconnected',
        messageVi: 'Không kết nối được máy chủ; mã nháp và lượt đang theo dõi được giữ nguyên.', messageEn: 'Cannot reach the server; your draft and tracked attempt stay intact.',
        safeAction: 'retry', actionLabelVi: 'Thử lại khi có mạng', actionLabelEn: 'Retry when online', hasPrimaryButton: true,
        supportCode: 'NETWORK_OFFLINE', retryEnabled: true, error: true,
    },
    stale: {
        titleVi: 'Dữ liệu cũ (chưa làm mới được)', titleEn: 'Stale data (refresh failed)',
        messageVi: 'Đang xem bản đã lưu trước đó và có nhãn cũ; chưa phải số liệu mới nhất.', messageEn: 'Viewing previously saved data with a stale label; not the latest data.',
        safeAction: 'refresh-stale', actionLabelVi: 'Làm mới dữ liệu', actionLabelEn: 'Refresh data', hasPrimaryButton: true,
        supportCode: 'STALE_DATA', retryEnabled: true, error: true,
    },
    'rate-limited': {
        titleVi: 'Bị giới hạn tần suất (429)', titleEn: 'Rate limited (429)',
        messageVi: 'Gửi quá nhanh; hệ thống không tự thử lại liên tục và tôn trọng thời gian chờ.', messageEn: 'Too many requests; no automatic retry loop and cooldown is respected.',
        safeAction: 'retry-after-cooldown', actionLabelVi: 'Thử lại sau khi hết hạn chờ', actionLabelEn: 'Retry after cooldown', hasPrimaryButton: true,
        supportCode: 'RATE_LIMITED', retryEnabled: true, error: true,
    },
    'unknown-outcome': {
        titleVi: 'Chưa rõ kết quả lệnh ghi', titleEn: 'Unknown write outcome',
        messageVi: 'Mất phản hồi sau khi gửi; lệnh có thể đã tới máy chủ. Khóa nút thử lại mù cho tới khi kiểm tra lịch sử.', messageEn: 'Response lost after sending; the write may have reached the server. Blind retry stays locked until history is checked.',
        safeAction: 'check-history', actionLabelVi: 'Kiểm tra lịch sử trước', actionLabelEn: 'Check history first', hasPrimaryButton: true,
        supportCode: 'OUTCOME_UNKNOWN', retryEnabled: false, error: true,
    },
    forbidden: {
        titleVi: 'Mất quyền truy cập (403)', titleEn: 'Permission denied (403)',
        messageVi: 'Không đủ quyền; không hiển thị lại dữ liệu trước đó đã bị mất quyền.', messageEn: 'Insufficient permission; previously visible data is not shown again.',
        safeAction: 'back-to-catalog', actionLabelVi: 'Quay về bài công khai', actionLabelEn: 'Back to public problems', hasPrimaryButton: true,
        supportCode: 'FORBIDDEN', retryEnabled: false, error: true,
    },
    conflict: {
        titleVi: 'Xung đột phiên bản hoặc idempotency (409)', titleEn: 'Version or idempotency conflict (409)',
        messageVi: 'Dữ liệu hoặc khóa gửi trên máy chủ đã thay đổi; chưa ghi đè bằng bản cũ.', messageEn: 'Server data or idempotency key state changed; older payload is not written over it.',
        safeAction: 'reload-and-review', actionLabelVi: 'Tải bản mới nhất để đối chiếu', actionLabelEn: 'Reload latest to compare', hasPrimaryButton: true,
        supportCode: 'CONFLICT', retryEnabled: false, error: true,
    },
    'service-error': {
        titleVi: 'Dịch vụ tạm thời chưa sẵn sàng (503/5xx)', titleEn: 'Service temporarily unavailable (503/5xx)',
        messageVi: 'Máy chủ báo lỗi hạ tầng; không ghi nhận thành công giả và giữ nguyên mã nháp.', messageEn: 'Infrastructure error reported; no fake success and your draft is preserved.',
        safeAction: 'retry', actionLabelVi: 'Thử lại sau', actionLabelEn: 'Try again later', hasPrimaryButton: true,
        supportCode: 'SERVICE_UNAVAILABLE', retryEnabled: true, error: true,
    },
});

const FB_RECONCILED_MISSING_ROW = Object.freeze({
    titleVi: 'Đã đối soát: máy chủ chưa nhận lệnh',
    titleEn: 'Reconciled: server has no prior command',
    state: 'reconciled-missing',
    safeAction: 'retry',
    actionLabelVi: 'Thử lại bằng tay',
    actionLabelEn: 'Manual retry',
    supportCode: 'RECONCILED_NOT_FOUND',
    messageVi: 'Đã kiểm lịch sử không thấy lệnh ghi; có thể thử lại bằng tay với cùng khóa idempotency.',
    messageEn: 'History check found no write; manual retry with the same idempotency key is now safe.',
    showRetryButton: true,
    retryDisabled: false,
    autoRetry: false,
    isSuccess: false,
    fakeSuccess: false,
    error: true,
    isCoreState: false,
    hasSafeActionButton: true,
    preservesDraft: true,
    controls: Object.freeze([
        Object.freeze({ action: 'retry', labelVi: 'Thử lại bằng tay', labelEn: 'Manual retry', disabled: false, primary: true }),
    ]),
});

function fbOperationIsWrite(operation) {
    return operation === 'run' || operation === 'submit' || operation === 'bookmark-write';
}

function fbDescribeState(operation, state) {
    const spec = FB_SPEC[state];
    if (!spec) throw new Error('Unknown feedback state: ' + state);
    const retryDisabled = Boolean(spec.error && !spec.retryEnabled);
    const controls = [];
    if (spec.hasPrimaryButton) {
        controls.push(Object.freeze({ action: spec.safeAction, labelVi: spec.actionLabelVi, labelEn: spec.actionLabelEn, disabled: false, primary: true }));
    }
    if (spec.error && spec.safeAction !== 'retry') {
        controls.push(Object.freeze({ action: 'retry', labelVi: 'Thử lại', labelEn: 'Retry', disabled: retryDisabled, primary: false }));
    }
    return Object.freeze({
        operation,
        state,
        isCoreState: OPERATION_FEEDBACK_CORE_STATES.includes(state),
        titleVi: spec.titleVi,
        titleEn: spec.titleEn,
        messageVi: spec.messageVi,
        messageEn: spec.messageEn,
        safeAction: spec.safeAction,
        actionLabelVi: spec.actionLabelVi,
        actionLabelEn: spec.actionLabelEn,
        supportCode: spec.supportCode,
        error: spec.error,
        isSuccess: state === 'ready',
        fakeSuccess: false,
        autoRetry: false,
        preservesDraft: true,
        hasSafeActionButton: spec.hasPrimaryButton,
        showRetryButton: Boolean(spec.error),
        retryDisabled,
        controls: Object.freeze(controls),
    });
}

export function buildOperationFeedbackTransitionTable() {
    const states = ['loading', 'empty', 'session-error', 'offline', 'stale', 'rate-limited', 'unknown-outcome', 'forbidden', 'conflict', 'service-error'];
    const rows = [];
    for (const operation of OPERATION_FEEDBACK_OPERATIONS) {
        for (const state of states) rows.push(fbDescribeState(operation, state));
    }
    const events = ['START_LOAD', 'LOAD_OK', 'LOAD_EMPTY', 'STALE_REFRESH_FAIL', 'SESSION_401', 'FORBIDDEN_403', 'OFFLINE', 'RATE_429', 'CONFLICT_409', 'SERVICE_503', 'TIMEOUT', 'RECONCILED_FOUND', 'RECONCILED_MISSING'];
    const fromStates = [...new Set(['idle', 'ready', 'reconciled-missing', ...states])];
    const edges = [];
    for (const operation of OPERATION_FEEDBACK_OPERATIONS) {
        for (const from of fromStates) {
            for (const event of events) {
                const next = nextOperationFeedback(operation, from, event);
                if (next) edges.push(Object.freeze({ operation, from, event, to: next.to }));
            }
        }
    }
    return Object.freeze({
        operations: OPERATION_FEEDBACK_OPERATIONS,
        coreStates: OPERATION_FEEDBACK_CORE_STATES,
        extraStates: OPERATION_FEEDBACK_EXTRA_STATES,
        rows: Object.freeze(rows),
        edges: Object.freeze(edges),
    });
}

export function nextOperationFeedback(operation, from, event) {
    if (!OPERATION_FEEDBACK_OPERATIONS.includes(operation)) return null;
    const knownFrom = from === 'reconciled-missing' || Object.prototype.hasOwnProperty.call(FB_SPEC, from);
    if (!knownFrom) return null;
    const nonLoadingFrom = from !== 'loading' && from !== 'unknown-outcome';
    let to = null;
    switch (event) {
        case 'START_LOAD':
            if (nonLoadingFrom) to = 'loading';
            break;
        case 'LOAD_OK':
            if (from === 'loading' || from === 'stale' || from === 'reconciled-missing') to = 'ready';
            break;
        case 'LOAD_EMPTY':
            if (from === 'loading') to = 'empty';
            break;
        case 'STALE_REFRESH_FAIL':
            if (from === 'loading' || from === 'stale') to = 'stale';
            break;
        case 'SESSION_401':
            if (from === 'loading' || from === 'ready' || from === 'stale') to = 'session-error';
            break;
        case 'FORBIDDEN_403':
            if (from === 'loading' || from === 'ready' || from === 'stale') to = 'forbidden';
            break;
        case 'OFFLINE':
            if (from === 'loading') to = 'offline';
            else if (from === 'stale') to = 'stale';
            break;
        case 'RATE_429':
            if (from === 'loading') to = 'rate-limited';
            break;
        case 'CONFLICT_409':
            if (fbOperationIsWrite(operation) && from === 'loading') to = 'conflict';
            break;
        case 'SERVICE_503':
            if (from === 'loading') to = 'service-error';
            break;
        case 'TIMEOUT':
            if (from === 'loading') to = fbOperationIsWrite(operation) ? 'unknown-outcome' : 'offline';
            break;
        case 'RECONCILED_FOUND':
            if (from === 'unknown-outcome') to = 'ready';
            break;
        case 'RECONCILED_MISSING':
            if (from === 'unknown-outcome') {
                return Object.freeze({ ...FB_RECONCILED_MISSING_ROW, operation, from, to: 'reconciled-missing' });
            }
            break;
        default:
            return null;
    }
    if (!to) return null;
    const base = fbDescribeState(operation, to);
    return Object.freeze({
        ...base,
        from,
        to,
        requiresServerVerdict: event === 'RECONCILED_FOUND' && fbOperationIsWrite(operation),
    });
}

export function classifyOperationFailure({ operation = 'catalog-read', code = null, httpStatus = null, isOffline = false, timeoutAfterWrite = false } = {}) {
    const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
    let state = 'service-error';
    if (c === 'SESSION_REQUIRED' || c === 'UNAUTHORIZED' || c === 'HTTP_401' || c === 'HTTP_419' || httpStatus === 401) state = 'session-error';
    else if (c === 'FORBIDDEN' || c === 'PERMISSION_DENIED' || c === 'HTTP_403' || httpStatus === 403) state = 'forbidden';
    else if (c === 'CONFLICT' || c === 'VERSION_CONFLICT' || c === 'IDEMPOTENCY_CONFLICT' || c === 'HTTP_409' || httpStatus === 409) state = 'conflict';
    else if (c === 'RATE_LIMITED' || c === 'TOO_MANY_REQUESTS' || c === 'HTTP_429' || httpStatus === 429) state = 'rate-limited';
    else if (c === 'TIMEOUT' || timeoutAfterWrite) state = fbOperationIsWrite(operation) ? 'unknown-outcome' : 'offline';
    else if (isOffline || c === 'NETWORK_OFFLINE' || c === 'TYPEERROR') state = 'offline';
    const supportCode =
        provenSupportCode({ supportCode: c }) || (Number.isInteger(httpStatus) ? `HTTP_${httpStatus}` : null) || FB_SPEC[state].supportCode || 'SERVICE_ERROR';
    return Object.freeze({
        ...fbDescribeState(operation, state),
        supportCode,
    });
}

export function planPostWriteTimeoutRecovery({ operation = 'submit' } = {}) {
    const isWrite = fbOperationIsWrite(operation);
    const base = fbDescribeState(operation, isWrite ? 'unknown-outcome' : 'offline');
    return Object.freeze({
        ...base,
        fakeSuccessAllowed: false,
        blindRetryAllowed: false,
        nextEvent: isWrite ? 'CHECK_HISTORY_FIRST' : 'RETRY_READ',
        requireSameIdempotencyKeyOnConfirmedRetry: isWrite,
        retryLockedUntilReconciled: isWrite,
    });
}
