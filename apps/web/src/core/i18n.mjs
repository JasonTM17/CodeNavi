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

export const LOCALE_EVENT = 'codenavi:locale';

export function setLocale(next) {
    currentLocale = next === 'en' ? 'en' : 'vi';
    try {
        localStorage.setItem('codenavi.locale', currentLocale);
    } catch {}
    // R4/A8: switch in place — update <html lang> and notify the shell instead of reloading.
    if (typeof document !== 'undefined') {
        document.documentElement.lang = currentLocale;
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(LOCALE_EVENT, { detail: { locale: currentLocale } }));
    }
}

export const t = (vi, en) => (currentLocale === 'en' ? en : vi);

/** Static shell strings rendered by index.html (consumed via data-i18n / data-i18n-aria). */
export const SHELL_STRINGS = Object.freeze({
    'shell.skip': ['Bỏ qua nội dung chính', 'Skip to main content'],
    'nav.practice': ['Luyện tập', 'Practice'],
    'nav.contests': ['Contest', 'Contests'],
    'nav.leaderboard': ['Xếp hạng', 'Leaderboard'],
    'nav.history': ['Bài nộp', 'Submissions'],
    'nav.author': ['Biên soạn đề', 'Authoring'],
    'shell.locale': ['Ngôn ngữ', 'Language'],
    'shell.skin': ['Kiểu giao diện', 'Interface skin'],
    'shell.theme': ['Đổi giao diện sáng tối', 'Toggle light/dark theme'],
    'shell.account': ['Đăng nhập', 'Sign in'],
    'shell.loading': ['Đang tải CodeNavi…', 'Loading CodeNavi…'],
    'shell.footerTagline': [
        'CodeNavi · Thuật toán, SQL, System Design & Design Patterns',
        'CodeNavi · Algorithms, SQL, System Design & Design Patterns',
    ],
    'shell.footerSource': ['Mã nguồn và giấy phép', 'Source code and license'],
});

/** Translate every [data-i18n] (text) and [data-i18n-aria] (aria-label) node under root. */
export function applyShellStrings(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope || typeof scope.querySelectorAll !== 'function') return;
    for (const node of scope.querySelectorAll('[data-i18n]')) {
        const pair = SHELL_STRINGS[node.getAttribute('data-i18n')];
        if (pair) node.textContent = t(pair[0], pair[1]);
    }
    for (const node of scope.querySelectorAll('[data-i18n-aria]')) {
        const pair = SHELL_STRINGS[node.getAttribute('data-i18n-aria')];
        if (pair) node.setAttribute('aria-label', t(pair[0], pair[1]));
    }
}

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
        INVALID_CREDENTIALS: t(
            'Tên đăng nhập hoặc mật khẩu không đúng.',
            'Incorrect username or password.',
        ),
        INVALID_USERNAME: t(
            'Tên đăng nhập không hợp lệ (3–32 ký tự chữ, số, dấu chấm, gạch dưới hoặc gạch ngang).',
            'Invalid username (3–32 characters: letters, digits, dot, underscore or hyphen).',
        ),
        USERNAME_UNAVAILABLE: t(
            'Tên đăng nhập này đã được sử dụng.',
            'That username is already taken.',
        ),
        INVALID_PASSWORD_POLICY: t(
            'Mật khẩu phải có ít nhất 12 ký tự.',
            'Password must be at least 12 characters long.',
        ),
        INVALID_EMAIL: t('Địa chỉ email không hợp lệ.', 'The email address is invalid.'),
        INVALID_BODY: t('Dữ liệu gửi lên chưa hợp lệ.', 'The submitted data is invalid.'),
        USER_NOT_FOUND: t('Không tìm thấy tài khoản.', 'Account not found.'),
        CANNOT_SUSPEND_SELF: t(
            'Bạn không thể tự khóa tài khoản của mình.',
            'You cannot suspend your own account.',
        ),
        ADMIN_STATUS_IMMUTABLE: t(
            'Không thể thay đổi trạng thái tài khoản quản trị.',
            'The administrator account status cannot be changed.',
        ),
        USER_STATUS_CONFLICT: t(
            'Trạng thái tài khoản đã thay đổi. Hãy tải lại và thử lại.',
            'The account status changed. Reload and try again.',
        ),
        OIDC_LINK_FAILED: t(
            'Không liên kết được tài khoản SSO. Hãy thử lại.',
            'Could not link the single sign-on account. Please try again.',
        ),
        INVALID_JSON: t('Nội dung JSON không hợp lệ.', 'The JSON content is invalid.'),
        INVALID_TITLE: t(
            'Tên bài không được để trống hoặc quá dài.',
            'The problem title is empty or too long.',
        ),
        INVALID_STATEMENT: t(
            'Mô tả đề bài không được để trống hoặc quá dài.',
            'The problem statement is empty or too long.',
        ),
        VIETNAMESE_STATEMENT_REQUIRED: t(
            'Cần có mô tả tiếng Việt cho đề bài.',
            'A Vietnamese statement is required.',
        ),
        UNEXPECTED_FIELD: t('Dữ liệu gửi lên chưa hợp lệ.', 'The submitted data is invalid.'),
        PAYLOAD_TOO_LARGE: t('Dữ liệu gửi lên quá lớn.', 'The submitted data is too large.'),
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
        CONTEST_REGISTRATION_UNAVAILABLE: t(
            'Không xác nhận được đăng ký contest.',
            'The contest registration could not be confirmed.',
        ),
        CONTEST_NOT_RUNNING: t('Clarification chỉ mở khi contest đang diễn ra.', 'Clarifications open only while the contest is running.'),
        CLARIFICATION_NOT_FOUND: t('Clarification không tồn tại.', 'Clarification not found.'),
        INVALID_VERIFICATION_TOKEN: t(
            'Liên kết xác nhận email không hợp lệ hoặc đã hết hạn.',
            'The email verification link is invalid or has expired.',
        ),
        INVALID_RESET_TOKEN: t(
            'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.',
            'The password reset link is invalid or has expired.',
        ),
        OIDC_STATE_INVALID: t(
            'Phiên đăng nhập SSO không hợp lệ hoặc đã hết hạn. Hãy thử lại.',
            'The single sign-on session is invalid or has expired. Please try again.',
        ),
        OIDC_EXCHANGE_FAILED: t(
            'Không hoàn tất được đăng nhập SSO với nhà cung cấp.',
            'The single sign-on exchange with the provider could not be completed.',
        ),
        OIDC_TOKEN_INVALID: t(
            'Thông tin xác thực SSO không hợp lệ.',
            'The single sign-on credentials are invalid.',
        ),
        OIDC_FAILED: t(
            'Đăng nhập SSO không thành công. Hãy thử lại.',
            'Single sign-on failed. Please try again.',
        ),
        OIDC_PROVIDER_UNREACHABLE: t(
            'Không kết nối được nhà cung cấp SSO.',
            'The single sign-on provider is unreachable.',
        ),
        INVALID_CLARIFICATION_BODY: t('Nội dung clarification không hợp lệ.', 'The clarification body is invalid.'),
        INVALID_CLARIFICATION_ANSWER: t('Câu trả lời clarification không hợp lệ.', 'The clarification answer is invalid.'),
        CLARIFICATION_ALREADY_ANSWERED: t('Clarification này đã được trả lời.', 'This clarification has already been answered.'),
        INVALID_CLARIFICATION: t(
            'Dữ liệu clarification không phải đối tượng JSON hợp lệ.',
            'The clarification data is not a valid JSON object.',
        ),
        INVALID_CLARIFICATION_KIND: t(
            'Loại clarification phải là câu hỏi hoặc thông báo.',
            'The clarification type must be a question or an announcement.',
        ),
        CONTEST_PROBLEM_UNAVAILABLE: t(
            'Một hoặc nhiều bài trong contest chưa public hoặc không khả dụng.',
            'One or more contest problems are not publicly available.',
        ),
        INVALID_CONTEST: t('Thông tin contest chưa hợp lệ.', 'Contest details are invalid.'),
        INVALID_CONTEST_WINDOW: t(
            'Khoảng thời gian contest chưa hợp lệ.',
            'The contest time window is invalid.',
        ),
        INVALID_CONTEST_FREEZE: t(
            'Thời điểm đóng bảng điểm phải nằm trong contest.',
            'The scoreboard freeze time must be inside the contest window.',
        ),
        INVALID_CONTEST_PROBLEMS: t(
            'Danh sách bài của contest chưa hợp lệ.',
            'The contest problem list is invalid.',
        ),
        INVALID_CONTEST_VIEW: t('Chế độ bảng điểm không hợp lệ.', 'That standings view is invalid.'),
        INVALID_CONTEST_TITLE: t(
            'Tên contest còn trống hoặc quá dài.',
            'The contest title is empty or too long.',
        ),
        INVALID_CONTEST_DESCRIPTION: t(
            'Mô tả contest không phải chuỗi hoặc dài quá 8192 byte.',
            'The contest description is not a string or is longer than 8192 bytes.',
        ),
        INVALID_CONTEST_START_AT: t(
            'Thời điểm bắt đầu contest không phải thời gian UTC hợp lệ.',
            'The contest start time is not a valid UTC timestamp.',
        ),
        INVALID_CONTEST_END_AT: t(
            'Thời điểm kết thúc contest không phải thời gian UTC hợp lệ.',
            'The contest end time is not a valid UTC timestamp.',
        ),
        INVALID_CONTEST_FREEZE_AT: t(
            'Thời điểm đóng bảng điểm không phải thời gian UTC hợp lệ.',
            'The scoreboard freeze time is not a valid UTC timestamp.',
        ),
        INVALID_CONTEST_PENALTY: t(
            'Phạt mỗi lượt sai phải là số nguyên từ 0 đến 120 phút.',
            'The penalty per wrong try must be an integer from 0 to 120 minutes.',
        ),
        INVALID_CONTEST_ID: t(
            'Mã contest không đúng định dạng UUID chữ thường.',
            'The contest ID is not a lowercase UUID.',
        ),
        DUPLICATE_CONTEST_PROBLEM: t(
            'Danh sách bài của contest có bài trùng.',
            'The contest problem list contains a duplicate.',
        ),
        CONTEST_SLUG_TAKEN: t('Slug contest đã được dùng.', 'That contest slug is already used.'),
        CONTEST_CLOSED: t('Contest đã đóng đăng ký.', 'Registration for this contest is closed.'),
        CONTEST_IMMUTABLE: t(
            'Contest không còn ở trạng thái cho phép thao tác này.',
            'This contest can no longer accept that change.',
        ),
        PERMISSION_DENIED: t('Bạn không có quyền thực hiện thao tác này.', 'You do not have permission.'),
        AUTHENTICATION_REQUIRED: t('Hãy đăng nhập để tiếp tục.', 'Sign in to continue.'),
        TIMEOUT: t('Yêu cầu quá chậm, hãy thử lại.', 'The request timed out. Please try again.'),
    };
    if (/^HTTP_\d+$/.test(e?.code || '')) {
        const status = String(e.code).slice(5);
        return t(`Máy chủ đang gặp sự cố (HTTP ${status}).`, `The server had a problem (HTTP ${status}).`);
    }
    return (
        map[e?.code] ||
        `${t('Không thể hoàn tất thao tác', 'The operation could not be completed')}${/^[A-Z0-9_]+$/.test(e?.code || '') ? ` (${e.code})` : ''}.`
    );
}
