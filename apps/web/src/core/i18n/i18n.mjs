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

/**
 * Bind localized text/attribute updaters to a view-owned registry array so
 * switching locales updates only live views (zero global listener list).
 */
export function createLocaleBinder(registry = []) {
    const tx = (node, vi, en) => {
        const apply = () => {
            node.textContent = t(vi, en);
        };
        apply();
        registry.push(apply);
        return node;
    };
    const attrTx = (node, name, vi, en) => {
        const apply = () => {
            node.setAttribute(name, t(vi, en));
        };
        apply();
        registry.push(apply);
        return node;
    };
    return { tx, attrTx };
}

/** Static shell strings rendered by index.html (consumed via data-i18n / data-i18n-aria). */
export const SHELL_STRINGS = Object.freeze({
    'shell.skip': ['Bỏ qua nội dung chính', 'Skip to main content'],
    'nav.practice': ['Luyện tập', 'Practice'],
    'nav.game': ['Game', 'Game'],
    'nav.contests': ['Contest', 'Contests'],
    'nav.leaderboard': ['Xếp hạng', 'Leaderboard'],
    'nav.history': ['Bài nộp', 'Submissions'],
    'nav.author': ['Biên soạn đề', 'Authoring'],
    'shell.locale': ['Ngôn ngữ', 'Language'],
    'shell.skin': ['Kiểu giao diện', 'Interface skin'],
    'shell.theme': ['Đổi giao diện sáng tối', 'Toggle light/dark theme'],
    'shell.searchHint': ['Tìm kiếm...', 'Search...'],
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
        CSRF_INVALID: t(
            'Phiên làm việc đã thay đổi. Hãy tải lại trang.',
            'Your session changed. Reload this page.',
        ),
        TOKEN_INVALID: t(
            'Mã xác thực không hợp lệ hoặc đã hết hạn.',
            'Authentication token is invalid or expired.',
        ),
        INVALID_INPUT: t('Dữ liệu đầu vào không hợp lệ.', 'Invalid input.'),
        NOT_FOUND: t('Không tìm thấy tài nguyên yêu cầu.', 'Requested resource was not found.'),
        METHOD_NOT_ALLOWED: t('Phương thức yêu cầu không được hỗ trợ.', 'HTTP method is not allowed.'),
        UNSUPPORTED_MEDIA_TYPE: t('Định dạng dữ liệu gửi lên không được hỗ trợ.', 'Unsupported content type.'),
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
        SESSION_REQUIRED: t(
            'Phiên làm việc đã hết. Hãy đăng nhập lại để tiếp tục.',
            'Your session has expired. Sign in again to continue.',
        ),
        EMAIL_VERIFICATION_REQUIRED: t(
            'Bạn cần xác minh email để thực hiện thao tác này.',
            'Verify your email address to continue.',
        ),
        JSON_LIMIT: t(
            'Dữ liệu quá lớn hoặc lồng quá sâu để xử lý.',
            'The data is too large or nested too deeply to process.',
        ),
        CUSTOM_INPUT_UNSUPPORTED: t(
            'Bài này không hỗ trợ dữ liệu tùy chọn.',
            'Custom input is not supported for this problem.',
        ),
        SQL_CUSTOM_INPUT_UNSUPPORTED: t(
            'Bài SQL không hỗ trợ dữ liệu tùy chọn.',
            'Custom input is not supported for SQL problems.',
        ),
        INVALID_MANIFEST_JSON: t(
            'Manifest của bài không đúng định dạng JSON.',
            'The problem manifest is not valid JSON.',
        ),
        RUN_TIMEOUT: t(
            'Mô phỏng quá lâu. Vui lòng thử lại.',
            'The simulation took too long. Please try again.',
        ),
        GAME_DAILY_RUN_QUOTA: t(
            'Hết lượt chạy hôm nay. Thử lại thiết kế đã chạy trước đó thì miễn phí.',
            'Out of runs today. Re-running a design you already ran today stays free.',
        ),
        TIMEOUT: t('Yêu cầu quá chậm, hãy thử lại.', 'The request timed out. Please try again.'),
        INVALID_PROBLEM_ID: t('Mã bài tập không hợp lệ.', 'The problem ID is invalid.'),
        PROBLEM_NOT_FOUND: t('Không tìm thấy bài tập.', 'Problem not found.'),
        INVALID_TOPOLOGY: t('Sơ đồ kiến trúc chưa hợp lệ.', 'The architecture topology is invalid.'),
        INVALID_HINT_TIER: t('Bậc gợi ý không hợp lệ.', 'The hint tier is invalid.'),
        RECORD_NOT_FOUND: t('Không tìm thấy bản ghi.', 'Record not found.'),
        RUNTIME_NOT_ALLOWED: t(
            'Bài này không hỗ trợ môi trường chạy đã chọn.',
            'This problem does not allow the selected runtime.',
        ),
        SOURCE_TOO_LARGE: t('Mã nguồn quá lớn.', 'The source code is too large.'),
        USER_QUEUE_QUOTA_EXCEEDED: t(
            'Bạn đã có quá nhiều lượt chờ chấm.',
            'You have too many submissions waiting to be judged.',
        ),
        QUEUE_OVERLOADED: t(
            'Hệ thống chấm đang quá tải. Hãy thử lại sau.',
            'The judging queue is overloaded. Please try again later.',
        ),
        INPUT_ONLY_FOR_RUN: t(
            'Dữ liệu tùy chọn chỉ dùng khi chạy thử, không dùng khi nộp bài.',
            'Custom input is only available for runs, not submissions.',
        ),
        RATE_LIMITED: t(
            'Bạn thao tác quá nhanh. Hãy thử lại sau.',
            'Too many requests. Please try again later.',
        ),
        CUSTOM_INPUT_DIGEST_MISMATCH: t(
            'Dữ liệu tùy chọn đã thay đổi trong lúc chấm. Hãy chạy lại.',
            'Custom input changed while judging. Run it again.',
        ),
        REVISION_NOT_FOUND: t('Không tìm thấy phiên bản đề.', 'Problem revision not found.'),
        REVISION_UNAVAILABLE: t('Phiên bản đề không khả dụng.', 'The problem revision is unavailable.'),
        REVISION_CONFLICT: t(
            'Bản nháp đã thay đổi ở nơi khác. Hãy tải lại và thử lại.',
            'The draft changed elsewhere. Reload and try again.',
        ),
        DRAFT_NOT_FOUND: t('Không tìm thấy bản nháp.', 'Draft not found.'),
        VALIDATED_REVISION_REQUIRED: t(
            'Cần xác thực phiên bản trước khi xuất bản.',
            'Validate the revision before publishing.',
        ),
        VALIDATION_STILL_ACTIVE: t('Quá trình xác thực vẫn đang chạy.', 'Validation is still running.'),
        PUBLICATION_BUSY: t(
            'Đang có thao tác xuất bản khác. Hãy thử lại.',
            'Another publication is in progress. Try again.',
        ),
        PUBLICATION_LEASE_EXPIRED: t(
            'Lượt xuất bản đã hết hạn. Hãy thử lại.',
            'The publication lease expired. Try again.',
        ),
        CERTIFICATE_INVALID: t('Chứng chỉ máy chấm không hợp lệ.', 'The executor certificate is invalid.'),
        INVALID_ARCHIVE_SIZE: t('Kích thước gói bài không hợp lệ.', 'The archive size is invalid.'),
        INVALID_IMPORT: t('Gói nhập bài không hợp lệ.', 'The imported archive is invalid.'),
        INVALID_ARCHIVE: t('Gói bài không hợp lệ.', 'The archive is invalid.'),
        UNSUPPORTED_ARCHIVE: t('Định dạng gói bài không được hỗ trợ.', 'Unsupported archive format.'),
        INVALID_LOCAL_HEADER: t('Cấu trúc gói bài không hợp lệ.', 'The archive header is invalid.'),
        UNSAFE_ARCHIVE_PATH: t('Gói bài chứa đường dẫn không an toàn.', 'The archive contains an unsafe path.'),
        ARCHIVE_SYMLINK: t('Gói bài không được chứa liên kết tượng trưng.', 'The archive must not contain symlinks.'),
        ARCHIVE_BUDGET_EXCEEDED: t('Gói bài vượt quá giới hạn cho phép.', 'The archive exceeds the allowed limit.'),
        ARCHIVE_CHECKSUM_MISMATCH: t('Gói bài bị hỏng hoặc sai checksum.', 'The archive checksum does not match.'),
        ARCHIVE_DECOMPRESSION_FAILED: t('Không giải nén được gói bài.', 'The archive could not be decompressed.'),
        MANIFEST_ONLY_ARCHIVE_REQUIRED: t(
            'Gói bài cần có manifest hợp lệ.',
            'An archive with a valid manifest is required.',
        ),
        UNSUPPORTED_CONTRACT: t('Hợp đồng bài tập không được hỗ trợ.', 'Unsupported contract.'),
        INVALID_BOOKMARK: t('Trạng thái lưu bài không hợp lệ.', 'Invalid bookmark state.'),
        INVALID_USER_ID: t('Mã người dùng không hợp lệ.', 'Invalid user ID.'),
        INVALID_USER_STATUS: t('Trạng thái tài khoản không hợp lệ.', 'Invalid account status.'),
        INVALID_ROLE: t('Vai trò không hợp lệ.', 'Invalid role.'),
        ALREADY_AUTHENTICATED: t('Bạn đã đăng nhập.', 'You are already signed in.'),
        OIDC_CODE_INVALID: t('Mã xác thực SSO không hợp lệ.', 'The single sign-on code is invalid.'),
        OIDC_PROVIDER_UNKNOWN: t('Nhà cung cấp SSO không tồn tại.', 'The single sign-on provider is unknown.'),
        ADMISSION_LOCK_TIMEOUT: t(
            'Không giành được lượt chấm. Hãy thử lại.',
            'Could not reserve a judging slot. Please try again.',
        ),
        ADMISSION_LOCK_LOST: t('Mất lượt chấm. Hãy thử lại.', 'The judging slot was lost. Please try again.'),
        ATTEMPT_CONFLICT: t('Lần chấm bị trùng. Hãy thử lại.', 'Conflicting judging attempt. Please try again.'),
        ATTEMPT_STILL_ACTIVE: t('Lần chấm trước vẫn đang chạy.', 'The previous judging attempt is still active.'),
        SUBMISSION_RECOVERY_PENDING: t(
            'Bài nộp đang được khôi phục. Hãy thử lại sau.',
            'The submission is still being recovered. Please try again later.',
        ),
        CAPABILITY_NOT_LOCAL: t(
            'Máy chấm cho lựa chọn này không chạy cục bộ.',
            'This judge capability is not available locally.',
        ),
        CAPABILITIES_EMPTY: t('Chưa có máy chấm nào sẵn sàng.', 'No judge capabilities are available.'),
        DISALLOWED_COMPONENT: t(
            'Có linh kiện không được phép trong bài này.',
            'The topology uses a component that is not allowed in this problem.',
        ),
        UNKNOWN_COMPONENT: t('Có linh kiện không tồn tại.', 'The topology contains an unknown component.'),
        INVALID_NODE_ID: t('Mã nút không hợp lệ.', 'A node ID is invalid.'),
        DUPLICATE_NODE_ID: t('Có nút trùng mã.', 'Two nodes share the same ID.'),
        NODE_LIMIT_EXCEEDED: t('Quá nhiều nút trong sơ đồ.', 'Too many nodes in the topology.'),
        EDGE_LIMIT_EXCEEDED: t('Quá nhiều kết nối trong sơ đồ.', 'Too many edges in the topology.'),
        INVALID_EDGE: t('Có kết nối không hợp lệ.', 'The topology contains an invalid edge.'),
        INVALID_TOPOLOGY_SCHEMA: t('Cấu trúc topology không hợp lệ.', 'The topology schema is invalid.'),
        ROUTE_NOT_FOUND: t('Không tìm thấy đường dẫn.', 'Page not found.'),
        UNAUTHORIZED: t('Bạn chưa đăng nhập.', 'You are not signed in.'),
        INTERNAL_ERROR: t('Máy chủ gặp lỗi. Hãy thử lại sau.', 'The server had a problem. Please try again.'),
        SHUTTING_DOWN: t('Máy chủ đang khởi động lại. Hãy thử lại sau.', 'The server is restarting. Please try again.'),
        STORE_NOT_READY: t('Kho dữ liệu chưa sẵn sàng. Hãy thử lại sau.', 'The data store is not ready. Please try again.'),
        ALGORITHM_MODE_MISMATCH: t(
            'Cấu hình thuật toán không khớp chế độ chấm đã chọn.',
            'The algorithm contract does not match the selected judging mode.',
        ),
        API_RESPONSE_LIMIT: t(
            'Phản hồi máy chủ vượt quá giới hạn kích thước cho phép.',
            'The server response exceeded the allowed size limit.',
        ),
        API_SERIALIZATION_LIMIT: t(
            'Dữ liệu phản hồi không thể tuần tự hóa trong giới hạn cho phép.',
            'The response payload could not be serialized within the allowed limit.',
        ),
        DUPLICATE_CAPABILITY: t(
            'Năng lực máy chấm này đã được đăng ký trước đó.',
            'This judge capability is already registered.',
        ),
        DUPLICATE_TESTCASE_ID: t(
            'Mã bộ kiểm thử bị trùng trong manifest.',
            'Duplicate testcase ID found in the manifest.',
        ),
        GAME_RUN_BUSY: t(
            'Lượt chạy trước cho màn này đang xử lý. Hãy chờ hoàn tất rồi thử lại.',
            'A run for this level is already in flight. Wait for it to finish and try again.',
        ),
        HIDDEN_TEST_REQUIRED: t(
            'Đề bài cần có ít nhất một bộ kiểm thử ẩn.',
            'The problem must include at least one hidden testcase.',
        ),
        HINT_UNSUPPORTED: t(
            'Màn chơi này không hỗ trợ bậc gợi ý đó.',
            'That hint tier is not supported for this level.',
        ),
        INVALID_ALGORITHM_CONTRACT: t(
            'Cấu hình hợp đồng thuật toán chưa hợp lệ.',
            'The algorithm contract specification is invalid.',
        ),
        INVALID_API_DATE: t(
            'Giá trị thời gian gửi lên hoặc trả về không hợp lệ.',
            'The API timestamp value is invalid.',
        ),
        INVALID_API_DTO: t(
            'Cấu trúc dữ liệu API không hợp lệ.',
            'The API payload structure is invalid.',
        ),
        INVALID_AUDIT_ACTION: t(
            'Loại thao tác nhật ký kiểm toán không hợp lệ.',
            'The audit action filter is invalid.',
        ),
        INVALID_DESIGN_PATTERN_ANTI_PATTERN: t(
            'Mô tả anti-pattern trong manifest chưa hợp lệ.',
            'The design pattern anti-pattern specification is invalid.',
        ),
        INVALID_DESIGN_PATTERN_CONTRACT: t(
            'Hợp đồng Design Pattern trong manifest chưa hợp lệ.',
            'The design pattern contract specification is invalid.',
        ),
        INVALID_DESIGN_PATTERN_PHASES: t(
            'Cấu hình các pha chấm Design Pattern chưa hợp lệ.',
            'The design pattern judging phases are invalid.',
        ),
        INVALID_DESIGN_PATTERN_RULES: t(
            'Danh sách quy tắc cấu trúc Design Pattern chưa hợp lệ.',
            'The design pattern structural rules are invalid.',
        ),
        INVALID_DESIGN_PATTERN_SEQUENCE: t(
            'Danh sách bước tuần tự Design Pattern chưa hợp lệ.',
            'The design pattern sequence steps are invalid.',
        ),
        INVALID_DESIGN_PATTERN_TRADEOFFS: t(
            'Danh sách đánh đổi thiết kế (trade-offs) chưa hợp lệ.',
            'The design pattern tradeoffs specification is invalid.',
        ),
        INVALID_DESIGN_PATTERN_UML: t(
            'Biểu đồ UML trong manifest Design Pattern chưa hợp lệ.',
            'The design pattern UML graph specification is invalid.',
        ),
        INVALID_DESIGN_PATTERN_VERSION: t(
            'Phiên bản hợp đồng Design Pattern không được hỗ trợ.',
            'The design pattern contract version is unsupported.',
        ),
        INVALID_DIFFICULTY: t(
            'Độ khó bài tập phải là cơ bản, trung bình hoặc nâng cao.',
            'Difficulty must be easy, medium or hard.',
        ),
        INVALID_LIMITS: t(
            'Giới hạn tài nguyên thực thi trong manifest chưa hợp lệ.',
            'The execution resource limits in the manifest are invalid.',
        ),
        INVALID_LOCALE: t(
            'Ngôn ngữ nội dung đề bài không được hỗ trợ.',
            'The problem statement locale is not supported.',
        ),
        INVALID_MODE: t(
            'Chế độ chấm bài trong manifest không hợp lệ.',
            'The judging mode in the manifest is invalid.',
        ),
        INVALID_PAGE_SIZE: t(
            'Số mục mỗi trang không hợp lệ.',
            'The page size is invalid.',
        ),
        INVALID_REVISION_CURSOR: t(
            'Con trỏ phân trang phiên bản đề không hợp lệ.',
            'The revision pagination cursor is invalid.',
        ),
        INVALID_REVISION_ID: t(
            'Mã phiên bản đề không đúng định dạng.',
            'The revision ID format is invalid.',
        ),
        INVALID_REVISION_METADATA: t(
            'Thông tin siêu dữ liệu của phiên bản đề không hợp lệ.',
            'The revision metadata is invalid.',
        ),
        INVALID_REVISION_PAGE: t(
            'Tham số trang phiên bản đề không hợp lệ.',
            'The revision page parameter is invalid.',
        ),
        INVALID_RUNTIMES: t(
            'Danh sách môi trường chạy trong manifest chưa hợp lệ hoặc bị trùng.',
            'The runtimes list in the manifest is invalid or contains duplicates.',
        ),
        INVALID_SAMPLE: t(
            'Ví dụ mẫu trong manifest chưa hợp lệ.',
            'A sample entry in the manifest is invalid.',
        ),
        INVALID_SQL_DATASET: t(
            'Dữ liệu bảng/kết quả SQL trong manifest chưa hợp lệ.',
            'A SQL dataset entry in the manifest is invalid.',
        ),
        INVALID_SQL_SPEC: t(
            'Đặc tả phương ngữ SQL trong manifest chưa hợp lệ.',
            'The SQL dialect specification in the manifest is invalid.',
        ),
        INVALID_STDIO_CASE: t(
            'Bộ kiểm thử Standard I/O phải có đầu vào và đầu ra dạng văn bản.',
            'Standard I/O testcases must use string input and expected output.',
        ),
        INVALID_SYSTEM_DESIGN_COMPONENTS: t(
            'Danh sách thành phần System Design được phép chưa hợp lệ.',
            'The allowed System Design components list is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_CONTRACT: t(
            'Hợp đồng System Design trong manifest chưa hợp lệ.',
            'The System Design contract specification is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_HIDDEN_WAVES: t(
            'Danh sách wave tải ẩn System Design chưa hợp lệ.',
            'The System Design hidden waves specification is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_PUBLIC_WAVES: t(
            'Danh sách wave tải công khai System Design chưa hợp lệ.',
            'The System Design public waves specification is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_SLA: t(
            'Ngưỡng SLA System Design trong manifest chưa hợp lệ.',
            'The System Design SLA specification is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_TOPOLOGY: t(
            'Sơ đồ khởi đầu System Design trong manifest chưa hợp lệ.',
            'The System Design starter topology is invalid.',
        ),
        INVALID_SYSTEM_DESIGN_VERSION: t(
            'Phiên bản hợp đồng System Design không được hỗ trợ.',
            'The System Design contract version is unsupported.',
        ),
        INVALID_TAGS: t(
            'Danh sách thẻ (tags) của bài tập chưa hợp lệ.',
            'The problem tags list is invalid.',
        ),
        INVALID_TESTCASE: t(
            'Một bộ kiểm thử trong manifest thiếu trường hoặc sai kiểu dữ liệu.',
            'A testcase in the manifest is missing required fields or has invalid types.',
        ),
        INVALID_WALL_LIMIT: t(
            'Giới hạn thời gian thực tế phải lớn hơn hoặc bằng giới hạn CPU.',
            'Wall time limit must be greater than or equal to the CPU time limit.',
        ),
        INVALID_WORKER_RESULT: t(
            'Kết quả từ máy chấm không khớp hợp đồng nên đã bị từ chối.',
            'The worker result did not match the contract and was rejected.',
        ),
        JSON_REQUIRED: t(
            'Yêu cầu phải sử dụng Content-Type application/json.',
            'This request requires Content-Type: application/json.',
        ),
        LEVEL_NOT_FOUND: t(
            'Không tìm thấy màn chơi này.',
            'Game level not found.',
        ),
        MUTANT_NOT_REJECTED: t(
            'Lời giải sai mẫu (mutant) chưa bị bộ kiểm thử phát hiện.',
            'A mutant solution was not rejected by the testcases.',
        ),
        MUTANT_REQUIRED: t(
            'Mỗi môi trường chạy cần có ít nhất một lời giải sai mẫu (mutant).',
            'Each runtime must provide at least one mutant solution.',
        ),
        ORIGIN_MISMATCH: t(
            'Nguồn gửi yêu cầu không khớp máy chủ. Hãy tải lại trang và thử lại.',
            'Request origin mismatch. Reload the page and try again.',
        ),
        ORIGIN_REQUIRED: t(
            'Thiếu thông tin nguồn gửi yêu cầu (Origin). Hãy tải lại trang.',
            'Request origin header is required. Reload the page and try again.',
        ),
        PROVENANCE_REQUIRED: t(
            'Manifest cần khai báo đầy đủ giấy phép, tác giả và nguồn gốc.',
            'The manifest must include license, author and origin provenance.',
        ),
        REFERENCE_NOT_STABLE: t(
            'Lời giải chuẩn không cho kết quả ổn định qua hai lần chạy kiểm chứng.',
            'The reference solution did not produce stable results across repeated runs.',
        ),
        REFERENCE_VALIDATION_FAILED: t(
            'Lời giải chuẩn không vượt qua toàn bộ bộ kiểm thử.',
            'The reference solution failed validation against the testcases.',
        ),
        REVISION_CONTEXT_MISMATCH: t(
            'Ngữ cảnh phiên bản đề không khớp chế độ hoặc môi trường chạy đã chọn.',
            'The revision context does not match the selected mode or runtime.',
        ),
        REVISION_DIGEST_MISMATCH: t(
            'Mã kiểm tra toàn vẹn của phiên bản đề không khớp.',
            'The problem revision digest did not match.',
        ),
        RUNTIME_MODE_MISMATCH: t(
            'Môi trường chạy không tương thích với chế độ chấm bài.',
            'The selected runtime is incompatible with this judging mode.',
        ),
        SAMPLES_REQUIRED: t(
            'Đề bài cần có từ 1 đến 20 ví dụ mẫu.',
            'The problem must include between 1 and 20 sample cases.',
        ),
        SQL_CONTRACT_REQUIRED: t(
            'Đề bài SQL cần có đầy đủ đặc tả schema và phương ngữ.',
            'SQL problems require a complete schema and dialect specification.',
        ),
        TESTCASES_REQUIRED: t(
            'Đề bài cần có từ 1 đến 500 bộ kiểm thử.',
            'The problem must include between 1 and 500 testcases.',
        ),
        THREE_HIDDEN_SQL_DATASETS_REQUIRED: t(
            'Đề bài SQL cần có ít nhất 3 bộ dữ liệu kiểm thử ẩn.',
            'SQL problems require at least 3 hidden test datasets.',
        ),
        UNDECLARED_SQL_DIALECT: t(
            'Đặc tả SQL chứa phương ngữ chưa khai báo trong danh sách runtimes.',
            'The SQL specification includes a dialect not listed in runtimes.',
        ),
    };
    if (/^HTTP_\d+$/.test(e?.code || '')) {
        const status = String(e.code).slice(5);
        return t(`Máy chủ đang gặp sự cố (HTTP ${status}).`, `The server had a problem (HTTP ${status}).`);
    }
    return map[e?.code] || t('Không thể hoàn tất thao tác.', 'The operation could not be completed.');
}
