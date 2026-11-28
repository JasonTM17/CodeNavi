function readStoredLocale() {
    try {
        return localStorage.getItem('codenavi.locale') || 'vi';
    } catch {
        return 'vi';
    }
}

let currentLocale = readStoredLocale();

export function getLocale() {
    return currentLocale;
}

export function setLocale(next) {
    currentLocale = next === 'en' ? 'en' : 'vi';
    try {
        localStorage.setItem('codenavi.locale', currentLocale);
    } catch {}
}

export const t = (vi, en) => (currentLocale === 'en' ? en : vi);

export const RUNTIME_LABELS = Object.freeze({
    cpp: 'C++',
    python: 'Python',
    java: 'Java',
    javascript: 'JavaScript',
    postgresql: 'PostgreSQL',
    mysql: 'MySQL',
    sysdesign_sim: 'SysDesign Sim',
});

export const MODE_LABELS = Object.freeze({
    stdin_stdout: 'Standard I/O',
    function: 'Function',
    class_sequence: 'Class sequence',
    sql_query: 'SQL',
    system_design: 'System Design',
    design_pattern: 'Design Pattern',
});

export function errorMessage(e) {
    const map = {
        CAPABILITY_UNAVAILABLE: t(
            'Máy chấm cho lựa chọn này chưa sẵn sàng.',
            'This judge capability is unavailable.',
        ),
        EXECUTOR_NOT_CERTIFIED: t(
            'Máy chấm chưa được kiểm chứng.',
            'The executor has not been verified.',
        ),
        REVISION_CHANGED: t(
            'Đề đã có phiên bản mới. Hãy tải lại đề; bản nháp cũ vẫn được lưu.',
            'A newer revision is available. Reload the problem; your previous draft is preserved.',
        ),
        IDEMPOTENCY_CONFLICT: t(
            'Thao tác trùng nhưng nội dung khác. Hãy tải lại lịch sử trước khi nộp lại.',
            'Operation conflict. Check submission history before retrying.',
        ),
        PROBLEM_NOT_PUBLISHED: t('Đề chưa được xuất bản.', 'This problem has not been published.'),
        SESSION_CHANGED: t(
            'Tài khoản đã thay đổi. Hãy tải lại trang để tiếp tục.',
            'The account changed. Reload this page to continue.',
        ),
        CSRF: t(
            'Phiên làm việc đã thay đổi. Hãy tải lại trang.',
            'Your session changed. Reload this page.',
        ),
        CUSTOM_INPUT_NOT_CERTIFIED: t(
            'Máy chấm chưa sẵn sàng cho dữ liệu tùy chọn. Bạn vẫn có thể lưu bản nháp.',
            'Custom execution is not available yet. You can still save your draft.',
        ),
        INVALID_CUSTOM_INPUT_JSON: t(
            'Dữ liệu tùy chọn chưa đúng cú pháp JSON.',
            'Custom input is not valid JSON.',
        ),
        INVALID_CUSTOM_INPUT: t(
            'Dữ liệu tùy chọn không khớp định dạng đầu vào của bài.',
            'Custom input does not match this problem’s input format.',
        ),
        INPUT_TOO_LARGE: t(
            'Dữ liệu tùy chọn vượt quá giới hạn 64 KiB.',
            'Custom input exceeds the 64 KiB limit.',
        ),
        INVALID_TOPOLOGY_JSON: t(
            'Sơ đồ kiến trúc JSON chưa hợp lệ.',
            'Architecture topology JSON is invalid.',
        ),
        CONTEST_NOT_FOUND: t('Contest không tồn tại hoặc đã lưu trữ.', 'Contest not found or archived.'),
        CONTEST_ENDED: t('Contest đã kết thúc, không thể đăng ký.', 'The contest has ended; registration is closed.'),
        CONTEST_NOT_RUNNING: t('Clarification chỉ mở khi contest đang diễn ra.', 'Clarifications open only while the contest is running.'),
        CLARIFICATION_NOT_FOUND: t('Clarification không tồn tại.', 'Clarification not found.'),
        INVALID_CLARIFICATION_BODY: t('Nội dung clarification không hợp lệ.', 'The clarification body is invalid.'),
        INVALID_CLARIFICATION_ANSWER: t('Câu trả lời clarification không hợp lệ.', 'The clarification answer is invalid.'),
        CLARIFICATION_ALREADY_ANSWERED: t('Clarification này đã được trả lời.', 'This clarification has already been answered.'),
        CONTEST_PROBLEM_UNAVAILABLE: t(
            'Một hoặc nhiều bài trong contest chưa public hoặc không khả dụng.',
            'One or more contest problems are not publicly available.',
        ),
        INVALID_CONTEST_WINDOW: t(
            'Khoảng thời gian contest chưa hợp lệ.',
            'The contest time window is invalid.',
        ),
        INVALID_CONTEST_FREEZE: t(
            'Thời điểm đóng bảng điểm phải nằm trong contest.',
            'The scoreboard freeze time must be inside the contest window.',
        ),
    };
    return (
        map[e?.code] ||
        `${t('Không thể hoàn tất thao tác', 'The operation could not be completed')}${/^[A-Z0-9_]+$/.test(e?.code || '') ? ` (${e.code})` : ''}.`
    );
}
