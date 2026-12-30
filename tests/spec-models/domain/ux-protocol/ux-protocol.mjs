/**
 * TC-25 / TC-34 UX research protocol, ITT denominator rules, anonymity guardrails
 * and static token helpers.
 *
 * Pure ESM, browser-safe: no imports, no DOM, no fetch, no storage, no clock or
 * randomness side effects at import or call time. Synthetic fixtures produced by
 * createSyntheticProtocolFixture() are hard-labelled and never human evidence.
 */

export const UX_PROTOCOL_SCHEMA_VERSION = 1;
export const PROTOCOL_ID = 'u15-tc25-phase25-v1';
export const EVIDENCE_CLASS_SYNTHETIC = 'synthetic-protocol-fixture';
export const HUMAN_STUDY_NOT_RUN = 'NOT_RUN_HUMAN_STUDY';

export function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value)) deepFreeze(child);
        return Object.freeze(value);
    }
    return value;
}

function fail(code, message) {
    const err = new Error(`${code}: ${message}`);
    err.code = code;
    throw err;
}

function isPlainObject(value) {
    return (
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value))
    );
}

function canonicalize(value, path = '$') {
    if (typeof value === 'string') return value.replace(/\r\n?/g, '\n');
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) fail('UX_CANONICAL_NONFINITE', `${path}=${String(value)}`);
        return Object.is(value, -0) ? 0 : value;
    }
    if (value === null || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return value.map((item, i) => canonicalize(item, `${path}[${i}]`));
    if (isPlainObject(value)) {
        const out = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] === undefined) fail('UX_CANONICAL_UNDEFINED', `${path}.${key}`);
            out[key] = canonicalize(value[key], `${path}.${key}`);
        }
        return out;
    }
    return fail('UX_CANONICAL_TYPE', `${path}:${typeof value}`);
}

/** Canonical JSON: sorted object keys, 2-space indent, LF endings, one trailing LF. */
export function canonicalJson(value) {
    return `${JSON.stringify(canonicalize(value), null, 2)}\n`;
}

export const RECRUITMENT_GROUPS = deepFreeze([
    {
        groupId: 'first_time_learner',
        labelVi: 'Người lần đầu học',
        labelEn: 'First-time learner',
        planChecklistWording: 'người lần đầu học',
        typicalTechnicalCohort: 'new-to-code',
    },
    {
        groupId: 'returning_learner',
        labelVi: 'Người quay lại',
        labelEn: 'Returning learner',
        planChecklistWording: 'người quay lại',
        typicalTechnicalCohort: 'returning',
    },
    {
        groupId: 'contest_candidate',
        labelVi: 'Thí sinh',
        labelEn: 'Contest candidate',
        planChecklistWording: 'thí sinh',
        typicalTechnicalCohort: 'syntax-aware',
    },
]);

export const USER_GROUP_IDS = Object.freeze(RECRUITMENT_GROUPS.map((g) => g.groupId));

/** Verbatim technical cohort tokens from plan.md Phase 25 "Chiều sâu kỹ thuật". */
export const TECHNICAL_COHORTS = Object.freeze(['new-to-code', 'syntax-aware', 'returning']);

export const DEVICE_CLASSES = Object.freeze(['desktop', 'mobile']);

/**
 * Plan text names three task outcome classes: "hoàn thành độc lập, cần gợi ý
 * hoặc bỏ cuộc". "Ghi đủ 4 kết quả cho từng người" means four task outcomes per
 * participant (one for each of the four tasks), enforced by results.length === 4.
 */
export const OUTCOME_CLASSIFICATIONS = Object.freeze([
    'completed_unassisted',
    'completed_assisted',
    'abandoned',
]);

export const OUTCOME_INPUT_ALIASES = Object.freeze({
    needs_hint: 'completed_assisted',
    assisted: 'completed_assisted',
    unassisted: 'completed_unassisted',
});

export const SUPPORT_SCALE = deepFreeze([
    { level: 0, id: 'self', labelVi: 'Tự làm, không gợi ý' },
    { level: 1, id: 'concept_hint', labelVi: 'Gợi ý khái niệm (không chỉ UI/nút)' },
    { level: 2, id: 'ui_pointer', labelVi: 'Chỉ UI hoặc vị trí điều khiển' },
]);

export const ABANDON_INACTIVITY_LIMIT_MS = 5 * 60 * 1000;

export const ISSUE_CAUSE_CLASSES = Object.freeze([
    'product_defect',
    'user_knowledge_gap',
    'insufficient_evidence',
]);

export const U15_TARGETS = deepFreeze({
    minUnassistedNumerator: 4,
    minUnassistedDenominator: 5,
    minUnassistedRate: 0.8,
    minErrorDistinctionRate: 0.8,
    forbidCustomRunAsAcMisread: true,
    forbidConfirmedDraftLoss: true,
    forbidDuplicateSubmit: true,
    forbidWrongAccountOrRevision: true,
    scopeNoteVi:
        'Ngưỡng 4/5 trong bảng U15 là mục tiêu đề xuất để duyệt trên mẫu nhỏ phát hiện vướng mắc; plan cấm suy rộng cải thiện từ mẫu 5 người thành hiệu quả toàn bộ người dùng.',
});

const SPLIT_PHASES = deepFreeze({
    readingStatementMs: {
        fromEvent: 'statementReadyAt',
        toEvent: 'firstControlInteractionAt',
        definitionVi:
            'Thời gian từ lúc đề/tình huống render xong sẵn sàng đọc (statementReadyAt) tới thao tác tương tác điều khiển đầu tiên (firstControlInteractionAt).',
    },
    findingControlsMs: {
        fromEvent: 'firstControlInteractionAt',
        toEvent: 'taskEndedAt',
        definitionVi:
            'Thời gian từ thao tác điều khiển đầu tiên tới khi đạt tiêu chí kết thúc hoặc điểm bỏ cuộc được ghi nhận (taskEndedAt).',
    },
    totalFormula: 'totalTaskMs = readingStatementMs + findingControlsMs',
    nonNegativeRule: 'readingStatementMs >= 0, findingControlsMs >= 0, totalTaskMs >= 0',
    timeToFirstActionFormula: 'timeToFirstActionMs = firstControlInteractionAt - taskStartedAt',
    timeToFirstRunFormula:
        'timeToFirstRunMs = firstRunTriggeredAt - taskStartedAt (null nếu chưa từng kích hoạt Run); báo song song timeToFirstRunResultMs nếu có kết quả Run đầu tiên.',
});

const END_TASK_PHASE_SPLIT = SPLIT_PHASES;

export const UX_TASKS = deepFreeze([
    {
        order: 1,
        taskId: 'find_problem',
        titleVi: 'Tìm bài',
        titleEn: 'Find and open a problem',
        planNames: ['tìm bài', 'Tìm và bắt đầu bài'],
        u15Reference: 'U15 “Tìm và bắt đầu bài” (phần tìm và mở bài; phần chạy mẫu tách sang task run_sample)',
        promptVi:
            'Trong kho bài, hãy tìm bài Thuật toán độ khó Trung bình có tên “Tổng kiện hàng tại các kho” và mở đề để bắt đầu làm.',
        promptRuleVi: 'Chỉ nêu mục tiêu bài/phân hệ/độ khó; không chỉ vị trí nút, không đọc tên nút bấm hay đường link.',
        startCondition:
            'Trang kho bài đã render sẵn sàng tại route gốc của ứng dụng: h1.cn-side-title hiển thị, input.cn-search bật (không disabled), #cn-catalog-results không có aria-busy="true", chưa có từ khóa trong URL và không có modal/drawer mở.',
        endCondition:
            'URL chuyển sang route chi tiết của đúng bài mục tiêu (problemId=1), article.cn-statement hiển thị với text đề không rỗng, textarea.cn-editor hiển thị và document.querySelector("[role=dialog]") không có hộp thoại modal đang mở.',
        offlineBranchStartCondition:
            'Kho bài đã tải online với bộ lọc phân hệ/độ khó/từ khóa một phần và mở được workspace bài mục tiêu trước khi cắt mạng API; đã nhập phần nháp đầu và xác nhận trạng thái nháp.',
        offlineBranchEndCondition:
            'Khi API bị ngắt (ERR_INTERNET_DISCONNECTED) người dùng gõ tiếp nháp và thử Run, nháp trong editor và bộ nhớ trình duyệt không mất; sau khi bật lại mạng và tải lại trang nháp khôi phục nguyên vẹn, quay Back về kho bài giữ được từ khóa lọc trong URL/input và không có POST Run/Submit tự động khi kết nối lại.',
        startSelectors: ['h1.cn-side-title', 'input.cn-search', '#cn-catalog-results'],
        endSelectors: ['article.cn-statement', 'textarea.cn-editor'],
        objectiveEndChecks: ['targetProblemUrl', 'statementNonEmpty', 'editorVisible', 'noOpenModal'],
        splitPhases: SPLIT_PHASES,
        measures: [
            'timeToFirstActionMs',
            'timeToFirstRunMs',
            'readingStatementMs',
            'findingControlsMs',
            'backtrackCount',
            'helpCount',
            'abandonmentPoint',
        ],
    },
    {
        order: 2,
        taskId: 'run_sample',
        titleVi: 'Chạy thử',
        titleEn: 'Run sample tests',
        planNames: ['chạy', 'chạy thử', 'chạy một mẫu'],
        u15Reference: 'Phase 25 “chạy” / TC-25 “chạy thử”, nối từ U15 “chạy một mẫu”',
        promptVi:
            'Với lời giải đang có trong không gian làm bài, hãy chạy thử trên các ví dụ công khai và xác định kết quả chạy mẫu đầu tiên, không nộp bài chính thức.',
        promptRuleVi: 'Không chỉ vị trí hay tên nút Run/Submit; quan sát người thử phân biệt chạy thử với nộp chính thức.',
        startCondition:
            'Màn workspace bài mục tiêu đã mở: article.cn-statement và textarea.cn-editor hiển thị, nút [data-action="run"] tồn tại và không disabled (người dùng có phiên chạy hợp lệ, máy chấm cho runtime được báo available).',
        endCondition:
            'Kết quả Run (không phải Submit) hoàn tất và hiển thị trên UI: #cn-result-status có text “AC”, badge .cn-result-body .cn-verdict hiển thị “AC” kèm meta “Run”, nút Run sau đó trở lại trạng thái bật.',
        offlineBranchStartCondition:
            'Mở workspace bài mục tiêu online, editor và nút Run khả dụng, đã gõ phần nháp đầu và thấy trạng thái đã lưu nháp trên thiết bị trước khi cắt mạng API.',
        offlineBranchEndCondition:
            'Trong lúc mất mạng gõ thêm vào nháp và thử Run: nháp giữ nguyên trong editor và localStorage kèm trạng thái đã lưu cục bộ, lỗi gửi Run được báo bằng #cn-notice[role="alert"], không phát sinh Submit; sau khi bật lại mạng và tải lại trang, textarea khôi phục đúng 100% nháp và không tự động chạy/nộp lại.',
        startSelectors: ['article.cn-statement', 'textarea.cn-editor', '[data-action="run"]'],
        endSelectors: ['#cn-result-status', '.cn-result-body .cn-verdict'],
        objectiveEndChecks: ['runLifecycleFinished', 'verdictAcBadge', 'runPurposeMeta', 'runButtonReenabled'],
        splitPhases: END_TASK_PHASE_SPLIT,
        measures: [
            'timeToFirstActionMs',
            'timeToFirstRunMs',
            'timeToFirstRunResultMs',
            'readingStatementMs',
            'findingControlsMs',
            'misunderstandingCount',
            'helpCount',
        ],
    },
    {
        order: 3,
        taskId: 'read_error',
        titleVi: 'Đọc/hiểu lỗi',
        titleEn: 'Read and interpret errors',
        planNames: ['đọc lỗi', 'hiểu lỗi', 'Hiểu lỗi'],
        u15Reference: 'U15 “Hiểu lỗi” (CE, WA mẫu và lỗi dịch vụ; không hiểu nhầm custom Run là AC)',
        promptVi:
            'Hãy xem phản hồi của các lượt chạy lỗi rồi cho biết khi nào lỗi do mã của bạn, khi nào do máy chấm/dịch vụ, khi nào kết quả chạy thử chưa được chấm đúng/sai, và bạn sẽ làm gì tiếp theo.',
        promptRuleVi: 'Không đọc lại nhãn lỗi hay giải thích hộ trước khi người thử trả lời.',
        startCondition:
            'Màn workspace bài mục tiêu sẵn sàng với editor và nút Run khả dụng; kịch bản trình bày lần lượt bản ghi Run WA, CE, phản hồi dịch vụ 503 CAPABILITY_UNAVAILABLE và custom Run hoàn tất nhưng verdict=null.',
        endCondition:
            'DOM thật hiển thị badge #cn-result-status và .cn-verdict phân biệt WA với CE và khác AC; custom Run có nhãn chữ “chưa kiểm tra đúng/sai” (badge khác AC); lỗi dịch vụ 503 hiện #cn-notice[role="alert"] với thông báo máy chấm chưa sẵn sàng và không gắn verdict sai cho bài học viên. Mức đủ chi tiết dòng lỗi/so sánh mẫu được ghi riêng trong diagnosticDetailComplete, không gộp vào cờ render.',
        offlineBranchStartCondition:
            'Đã chạy online và có kết quả WA hiển thị trên workspace, người dùng ghi chú phân tích lỗi (nháp mã) phần đầu đã lưu cục bộ trước khi cắt mạng API.',
        offlineBranchEndCondition:
            'Trong lúc mất mạng người dùng đọc được kết quả lỗi đã render trước đó, sửa thêm nháp và thử Run mà không mất nháp; sau khi bật lại mạng và tải lại trang nháp khôi phục đúng và không nộp/chạy tự động. Việc kết quả cũ có nhãn stale/offline hay không và thông báo lỗi offline có cụ thể mạng hay không được đo thành chỉ số riêng.',
        startSelectors: ['textarea.cn-editor', '[data-action="run"]'],
        endSelectors: ['#cn-result-status', '.cn-result-body', '#cn-notice'],
        objectiveEndChecks: [
            'waBadgeDistinct',
            'ceBadgeDistinct',
            'customRunExplicitlyUngradedNotAc',
            'serviceErrorAlertSpecific',
            'draftRetainedDuringErrorInspection',
        ],
        splitPhases: SPLIT_PHASES,
        measures: [
            'readingStatementMs',
            'findingControlsMs',
            'misunderstandingCount',
            'timeToFirstActionMs',
            'backtrackCount',
            'helpCount',
        ],
    },
    {
        order: 4,
        taskId: 'continue_learning',
        titleVi: 'Học tiếp / quay lại',
        titleEn: 'Continue to next problem and return',
        planNames: ['tiếp tục', 'học tiếp', 'quay lại', 'Tiếp tục sau gián đoạn'],
        u15Reference: 'Phase 25 “tiếp tục” + U15 “Tiếp tục sau gián đoạn” (đóng/mở lại, đổi ngôn ngữ, mất mạng)',
        promptVi:
            'Sau khi xem kết quả chạy, hãy chuyển sang bài kế tiếp để xem đề rồi quay lại bài vừa làm trước đó.',
        promptRuleVi: 'Không tiết lộ trước cơ chế lưu nháp hoặc vị trí nút bài kế tiếp/quay lại.',
        startCondition:
            'Workspace bài mục tiêu (problemId=1) đã có ít nhất một kết quả Run kết thúc hiển thị trên màn và textarea.cn-editor chứa nội dung người thử vừa chỉnh sửa.',
        endCondition:
            'Đã chuyển sang workspace bài kế tiếp (URL và nội dung đề đổi sang bài kế tiếp), sau đó quay lại đúng bài ban đầu bằng điều hướng lùi của trình duyệt (history Back); giá trị textarea.cn-editor sau khi quay lại (hoặc sau khi bật lại mạng và tải lại trang trong nhánh mất mạng) khớp chính xác toàn bộ phần nháp đã gõ trước và trong lúc mất mạng, và không phát sinh POST Run/Submit tự động.',
        offlineBranchStartCondition:
            'Workspace bài mục tiêu đã có kết quả Run online và nháp phần đầu đã lưu cục bộ trước khi cắt mạng API.',
        offlineBranchEndCondition:
            'Trong lúc mất mạng gõ tiếp nháp và thử sang bài kế tiếp (nếu bài chưa cache không tải được thì ghi nhận trạng thái lỗi/Retry thật), sau khi bật lại mạng và quay lại (Back hoặc reload đúng bài ban đầu) textarea khôi phục chính xác 100% nháp trước+sau mất mạng, không tự động Run/Submit và không lỗi JS chưa bắt làm hỏng hành trình.',
        startSelectors: ['.cn-result-body .cn-verdict', 'textarea.cn-editor', '[data-action="next-problem"]'],
        endSelectors: ['textarea.cn-editor'],
        objectiveEndChecks: [
            'nextProblemReached',
            'returnedToOriginProblem',
            'draftExactAfterReturnOrReconnect',
            'noAutomaticRunOrSubmitOnReconnect',
        ],
        splitPhases: SPLIT_PHASES,
        measures: [
            'readingStatementMs',
            'findingControlsMs',
            'backtrackCount',
            'helpCount',
            'abandonmentPoint',
            'anonymizedQuote',
        ],
    },
]);

export const TASK_IDS = Object.freeze(UX_TASKS.map((t) => t.taskId));
const TASK_ID_SET = new Set(TASK_IDS);

export const PHASE_SPLIT = SPLIT_PHASES;

export const RESEARCH_QUESTIONS = deepFreeze([
    {
        rqId: 'RQ-34-01',
        questionVi:
            'Ở mỗi nhóm người dùng (lần đầu học, quay lại, thí sinh) và từng tác vụ, tỷ lệ hoàn thành không cần hỗ trợ trên mẫu số ITT có đạt tối thiểu 4/5 như mục tiêu đề xuất U15 không, sau khi giữ cả người bỏ cuộc và người cần gợi ý trong mẫu số?',
        metric: 'unassistedCompletionRate = completed_unassisted / denominatorITT',
        target: '>= 0.8 per group/task, reported with raw numerator/denominator and N=5 small-sample caveat',
        sourceBasis: 'U15 bảng tác vụ + TC-25 mẫu số ITT',
    },
    {
        rqId: 'RQ-34-02',
        questionVi:
            'Thời gian trung vị từ mở catalog tới kết quả mẫu đầu tiên và tới Run thành công đầu tiên thay đổi thế nào giữa mốc 25 và mốc 34 khi tách phần đọc đề (readingStatementMs) khỏi phần tìm điều khiển (findingControlsMs), và bao nhiêu người không tới được lần chạy đầu?',
        metric: 'medianTimeToFirstRunMs + medianTimeToFirstRunResultMs + readingStatementMs/findingControlsMs + missingRunCount',
        target: 'paired pre/post comparison by group; never hide non-starters or abandonments',
        sourceBasis: 'U15 “Đo thời gian từ lúc mở catalog tới kết quả mẫu đầu tiên” + plan Phase 25 thang đo song song',
    },
    {
        rqId: 'RQ-34-03',
        questionVi:
            'Người học có phân biệt được CE/WA (lỗi mã) với lỗi máy chấm/dịch vụ và custom Run chưa chấm đúng/sai hay không; tỷ lệ hiểu nhầm custom Run là AC có bằng 0 không, và thiếu chi tiết chẩn đoán trên UI đóng góp bao nhiêu lỗi hiểu sai?',
        metric: 'errorDistinctionRate, customRunMistakenForAcCount (target 0), misunderstandingCount theo nhóm',
        target: '>= 4/5 phân biệt lỗi mã và lỗi dịch vụ; 0 người hiểu nhầm custom Run là AC',
        sourceBasis: 'U15 “Hiểu lỗi” + U3 bảng trạng thái lỗi',
    },
    {
        rqId: 'RQ-34-04',
        questionVi:
            'Sau mất mạng, đóng/mở lại tab, tải lại trang hoặc đổi ngôn ngữ, bản nháp đã xác nhận lưu có được khôi phục chính xác theo tài khoản/bài/revision/runtime không, có nộp trùng khi kết nối lại không, và thông báo offline hiện tại có nêu rõ nguyên nhân mất kết nối không?',
        metric: 'draftLossCount (target 0 cho bản nháp đã xác nhận lưu), duplicateSubmitCount (target 0), offlineSpecificNoticeRate',
        target: '0 mất nháp đã xác nhận lưu, 0 nộp trùng, không sai tài khoản/bản mã',
        sourceBasis: 'U15 “Tiếp tục sau gián đoạn” + U3 dòng mất kết nối',
    },
    {
        rqId: 'RQ-34-05',
        questionVi:
            'Đường quay lại (bài kế tiếp → quay lại bài cũ, workspace ↔ catalog) có giữ đúng bộ lọc URL, vị trí cuộn/focus và lựa chọn không, và số lần quay lại/đi lại sai hướng (backtrackCount) tập trung ở nhóm nào?',
        metric: 'backtrackCount median, wrongReturnTargetCount, filterStatePreservedOnBackRate',
        target: 'so sánh trước/sau theo nhóm; mọi lỗi quay sai bài được ghi màn + bước tái hiện',
        sourceBasis: 'Phase 25 “số lần quay lại” + U2 giữ bộ lọc/focus khi quay lại',
    },
    {
        rqId: 'RQ-34-06',
        questionVi:
            'Phân biệt lỗi sản phẩm với thiếu kiến thức: những điểm bỏ cuộc và nhờ hỗ trợ ở mức 1 (gợi ý khái niệm) hay mức 2 (chỉ UI) có thực sự do bố cục/nhãn/thông báo của sản phẩm gây ra hay do lỗ hổng kiến thức cú pháp/thuật toán?',
        metric: 'phân phối issueCause (product_defect vs user_knowledge_gap) kèm supportScale 0/1/2 và anonymizedQuote đã lọc',
        target: '100% phát hiện có màn, bước tái hiện, thiết bị, mức ảnh hưởng, người nhận xử lý và loại nguyên nhân',
        sourceBasis: 'Phase 25 mục 2 + Nghiệm thu mỗi phát hiện',
    },
    {
        rqId: 'RQ-34-07',
        questionVi:
            'Trên bàn phím (và thiết bị di động thật khi có mẫu thiết bị ở Phase 14), người thử có mở được bài, sửa mã, chạy, đọc kết quả và quay lại mà không kẹt focus hay bị bàn phím ảo che nút chính không?',
        metric: 'keyboardTaskCompletion, focusTrapCount, focusReturnSuccessRate, obscuredPrimaryActionCount',
        target: 'hoàn thành các bước, không kẹt focus, focus trở lại hợp lý; mobile chỉ kết luận sau thiết bị thật',
        sourceBasis: 'U15 “Dùng bàn phím” + “Dùng điện thoại” + giới hạn ảnh Chromium 390px',
    },
]);

export const PRIVACY_RULES = deepFreeze({
    participantKeyPattern: '^P-[A-Z0-9]{2,12}(?:-[A-Z0-9]{2,12})*$',
    allowedParticipantKeys: ['participantKey', 'group', 'cohort', 'deviceClass', 'results'],
    allowedResultKeys: [
        'taskId',
        'outcome',
        'supportLevel',
        'helpCount',
        'readingStatementMs',
        'findingControlsMs',
        'totalTaskMs',
        'timeToFirstActionMs',
        'timeToFirstRunMs',
        'backtrackCount',
        'abandonmentPoint',
        'misunderstandingCount',
        'anonymizedQuote',
    ],
    forbiddenFieldNames: [
        'name',
        'fullName',
        'email',
        'phone',
        'studentId',
        'userId',
        'ipAddress',
        'deviceSerial',
    ],
    quoteRuleVi:
        'Trường lưu trữ chỉ nhận anonymizedQuote đã qua redactQuotePii và validateParticipantRecord kiểm lại bằng regex email/SĐT/IP/@; phát hiện còn sót thì ném lỗi, tuyệt đối không lưu bản chưa lọc.',
});

const FORBIDDEN_KEY_SET = new Set(PRIVACY_RULES.forbiddenFieldNames.map((k) => k.toLowerCase()));
const PARTICIPANT_KEY_SET = new Set(PRIVACY_RULES.allowedParticipantKeys);
const RESULT_KEY_SET = new Set(PRIVACY_RULES.allowedResultKeys);
const PARTICIPANT_KEY_RE = /^P-[A-Z0-9]{2,12}(?:-[A-Z0-9]{2,12})*$/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const PHONE_CANDIDATE_RE = /\+?\d[\d\s.-]{8,14}\d/g;

export function findSensitiveKeys(value, path = '$') {
    const found = [];
    if (Array.isArray(value)) {
        value.forEach((item, i) => found.push(...findSensitiveKeys(item, `${path}[${i}]`)));
        return found;
    }
    if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            const childPath = `${path}.${key}`;
            if (FORBIDDEN_KEY_SET.has(key.toLowerCase())) {
                found.push({ key, path: childPath });
            }
            found.push(...findSensitiveKeys(child, childPath));
        }
    }
    return found;
}

function phoneMatches(text) {
    const matches = [];
    for (const m of String(text).matchAll(PHONE_CANDIDATE_RE)) {
        const digits = m[0].replace(/\D/g, '');
        if (digits.length >= 9 && digits.length <= 13) matches.push(m[0]);
    }
    return matches;
}

export function detectPiiInText(text) {
    const s = String(text ?? '');
    const emails = [...s.matchAll(EMAIL_RE)].map((m) => m[0]);
    const ips = [...s.matchAll(IPV4_RE)].map((m) => m[0]);
    const phones = phoneMatches(s);
    const atSignCount = (s.match(/@/g) || []).length;
    return {
        hasEmail: emails.length > 0,
        hasAtSign: atSignCount > 0,
        hasPhone: phones.length > 0,
        hasIp: ips.length > 0,
        detected: emails.length > 0 || atSignCount > 0 || phones.length > 0 || ips.length > 0,
    };
}

export function redactQuotePii(rawText) {
    if (typeof rawText !== 'string') fail('UX_QUOTE_TYPE', 'raw quote must be a string');
    let out = rawText.replace(/\r\n?/g, '\n');
    out = out.replace(EMAIL_RE, '[REDACTED_EMAIL]');
    out = out.replace(IPV4_RE, '[REDACTED_IP]');
    out = out.replace(PHONE_CANDIDATE_RE, (candidate) => {
        const digits = candidate.replace(/\D/g, '');
        return digits.length >= 9 && digits.length <= 13 ? '[REDACTED_PHONE]' : candidate;
    });
    out = out.replace(/@/g, '[AT]');
    return out;
}

export function scanPii(value) {
    const sensitiveKeys = findSensitiveKeys(value);
    let textValuesWithPii = 0;
    const visit = (v) => {
        if (typeof v === 'string') {
            if (detectPiiInText(v).detected) textValuesWithPii += 1;
        } else if (Array.isArray(v)) {
            v.forEach(visit);
        } else if (v !== null && typeof v === 'object') {
            Object.values(v).forEach(visit);
        }
    };
    visit(value);
    return {
        piiFieldCount: sensitiveKeys.length + textValuesWithPii,
        sensitiveKeyCount: sensitiveKeys.length,
        textValuesWithPii,
        sensitiveKeys: sensitiveKeys.map((entry) => entry.path),
    };
}

export function assertNoPiiText(text, label = 'text') {
    if (typeof text !== 'string') fail('UX_TEXT_TYPE', `${label} must be a string`);
    const found = detectPiiInText(text);
    if (found.detected) {
        fail(
            'UX_PII_IN_TEXT',
            `${label} contains identifying pattern (${JSON.stringify({
                email: found.hasEmail,
                at: found.hasAtSign,
                phone: found.hasPhone,
                ip: found.hasIp,
            })})`,
        );
    }
    return true;
}

function assertNonNegativeNumber(value, name, { nullable = false } = {}) {
    if (nullable && value === null) return;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        fail('UX_TIME_INVALID', `${name} must be a finite number >= 0${nullable ? ' or null' : ''}`);
    }
}

function assertNonNegativeInt(value, name) {
    if (!Number.isSafeInteger(value) || value < 0) fail('UX_COUNT_INVALID', `${name} must be integer >= 0`);
}

export function normalizeOutcome(value) {
    const mapped = Object.hasOwn(OUTCOME_INPUT_ALIASES, value) ? OUTCOME_INPUT_ALIASES[value] : value;
    if (!OUTCOME_CLASSIFICATIONS.includes(mapped)) {
        fail('UX_OUTCOME_INVALID', `unsupported outcome ${String(value)}`);
    }
    return mapped;
}

export function validateTaskResult(result) {
    if (!isPlainObject(result)) fail('UX_RESULT_SHAPE', 'task result must be a plain object');
    for (const key of Object.keys(result)) {
        if (!RESULT_KEY_SET.has(key)) fail('UX_RESULT_UNKNOWN_KEY', key);
    }
    for (const key of PRIVACY_RULES.allowedResultKeys) {
        if (!Object.hasOwn(result, key)) fail('UX_RESULT_MISSING_KEY', key);
    }
    if (!TASK_ID_SET.has(result.taskId)) fail('UX_TASK_UNKNOWN', String(result.taskId));
    if (!OUTCOME_CLASSIFICATIONS.includes(result.outcome)) {
        fail('UX_OUTCOME_INVALID', `stored outcome must be canonical, got ${String(result.outcome)}`);
    }
    if (![0, 1, 2].includes(result.supportLevel)) fail('UX_SUPPORT_INVALID', 'supportLevel must be 0, 1 or 2');
    assertNonNegativeInt(result.helpCount, 'helpCount');
    assertNonNegativeInt(result.backtrackCount, 'backtrackCount');
    assertNonNegativeInt(result.misunderstandingCount, 'misunderstandingCount');
    assertNonNegativeNumber(result.readingStatementMs, 'readingStatementMs');
    assertNonNegativeNumber(result.findingControlsMs, 'findingControlsMs');
    assertNonNegativeNumber(result.totalTaskMs, 'totalTaskMs');
    if (Math.abs(result.readingStatementMs + result.findingControlsMs - result.totalTaskMs) > 1e-6) {
        fail('UX_PHASE_SUM_MISMATCH', 'totalTaskMs must equal readingStatementMs + findingControlsMs');
    }
    assertNonNegativeNumber(result.timeToFirstActionMs, 'timeToFirstActionMs', { nullable: true });
    assertNonNegativeNumber(result.timeToFirstRunMs, 'timeToFirstRunMs', { nullable: true });
    if (result.abandonmentPoint !== null && typeof result.abandonmentPoint !== 'string') {
        fail('UX_ABANDON_POINT_TYPE', 'abandonmentPoint must be string or null');
    }

    if (result.outcome === 'completed_unassisted') {
        if (result.supportLevel !== 0 || result.helpCount !== 0 || result.abandonmentPoint !== null) {
            fail('UX_UNASSISTED_INCONSISTENT', 'unassisted completion requires supportLevel=0, helpCount=0, no abandonmentPoint');
        }
    } else if (result.outcome === 'completed_assisted') {
        if (result.supportLevel < 1 || result.helpCount < 1 || result.abandonmentPoint !== null) {
            fail('UX_ASSISTED_INCONSISTENT', 'assisted completion requires supportLevel 1 or 2 and helpCount >= 1');
        }
    } else if (result.outcome === 'abandoned') {
        if (typeof result.abandonmentPoint !== 'string' || result.abandonmentPoint.trim() === '') {
            fail('UX_ABANDON_POINT_REQUIRED', 'abandoned outcome requires explicit abandonmentPoint');
        }
        if (result.supportLevel === 0 && result.helpCount !== 0) {
            fail('UX_SUPPORT_COUNT_MISMATCH', 'supportLevel=0 requires helpCount=0');
        }
        if (result.supportLevel > 0 && result.helpCount < 1) {
            fail('UX_SUPPORT_COUNT_MISMATCH', 'supportLevel>0 requires helpCount>=1');
        }
    }
    assertNoPiiText(result.anonymizedQuote, 'anonymizedQuote');
    if (result.abandonmentPoint !== null) assertNoPiiText(result.abandonmentPoint, 'abandonmentPoint');
    return true;
}

function normalizeTaskResultInput(input) {
    if (!isPlainObject(input)) fail('UX_RESULT_SHAPE', 'task result input must be plain object');
    const outcome = normalizeOutcome(input.outcome);
    const readingStatementMs = input.readingStatementMs;
    const findingControlsMs = input.findingControlsMs;
    const totalTaskMs =
        input.totalTaskMs !== undefined ? input.totalTaskMs : readingStatementMs + findingControlsMs;
    return {
        taskId: input.taskId,
        outcome,
        supportLevel: input.supportLevel !== undefined ? input.supportLevel : outcome === 'completed_unassisted' ? 0 : 1,
        helpCount:
            input.helpCount !== undefined
                ? input.helpCount
                : outcome === 'completed_unassisted'
                  ? 0
                  : outcome === 'completed_assisted'
                    ? 1
                    : 0,
        readingStatementMs,
        findingControlsMs,
        totalTaskMs,
        timeToFirstActionMs:
            input.timeToFirstActionMs !== undefined ? input.timeToFirstActionMs : readingStatementMs,
        timeToFirstRunMs: input.timeToFirstRunMs !== undefined ? input.timeToFirstRunMs : null,
        backtrackCount: input.backtrackCount !== undefined ? input.backtrackCount : 0,
        abandonmentPoint:
            input.abandonmentPoint !== undefined
                ? input.abandonmentPoint
                : outcome === 'abandoned'
                  ? 'chưa ghi điểm cụ thể'
                  : null,
        misunderstandingCount: input.misunderstandingCount !== undefined ? input.misunderstandingCount : 0,
        anonymizedQuote: redactQuotePii(input.rawQuote ?? input.anonymizedQuote ?? ''),
    };
}

export function buildParticipantRecord(input) {
    if (!isPlainObject(input)) fail('UX_PARTICIPANT_SHAPE', 'participant input must be a plain object');
    const sensitive = findSensitiveKeys(input);
    if (sensitive.length > 0) {
        fail('UX_PII_FORBIDDEN_KEY', `input has forbidden identity keys: ${sensitive.map((s) => s.key).join(', ')}`);
    }
    for (const key of Object.keys(input)) {
        if (!PARTICIPANT_KEY_SET.has(key)) fail('UX_PARTICIPANT_UNKNOWN_KEY', key);
    }
    const record = {
        participantKey: input.participantKey,
        group: input.group,
        cohort: input.cohort,
        deviceClass: input.deviceClass,
        results: Array.isArray(input.results) ? input.results.map(normalizeTaskResultInput) : input.results,
    };
    return deepFreeze(record);
}

export function validateParticipantRecord(record) {
    if (!isPlainObject(record)) fail('UX_PARTICIPANT_SHAPE', 'participant record must be a plain object');
    const sensitive = findSensitiveKeys(record);
    if (sensitive.length > 0) {
        fail('UX_PII_FORBIDDEN_KEY', `record has forbidden keys: ${sensitive.map((s) => s.path).join(', ')}`);
    }
    for (const key of Object.keys(record)) {
        if (!PARTICIPANT_KEY_SET.has(key)) fail('UX_PARTICIPANT_UNKNOWN_KEY', key);
    }
    for (const key of PRIVACY_RULES.allowedParticipantKeys) {
        if (!Object.hasOwn(record, key)) fail('UX_PARTICIPANT_MISSING_KEY', key);
    }
    if (typeof record.participantKey !== 'string' || !PARTICIPANT_KEY_RE.test(record.participantKey)) {
        fail('UX_PARTICIPANT_KEY_INVALID', 'participantKey must be a non-identifying local code like P-FT-01');
    }
    if (!USER_GROUP_IDS.includes(record.group)) fail('UX_GROUP_INVALID', String(record.group));
    if (!TECHNICAL_COHORTS.includes(record.cohort)) fail('UX_COHORT_INVALID', String(record.cohort));
    if (!DEVICE_CLASSES.includes(record.deviceClass)) fail('UX_DEVICE_INVALID', String(record.deviceClass));
    if (!Array.isArray(record.results) || record.results.length !== 4) {
        fail('UX_FOUR_RESULTS_REQUIRED', 'each participant must have exactly 4 task results');
    }
    const seen = new Set();
    for (const result of record.results) {
        validateTaskResult(result);
        if (seen.has(result.taskId)) fail('UX_DUPLICATE_TASK_RESULT', result.taskId);
        seen.add(result.taskId);
    }
    for (const taskId of TASK_IDS) {
        if (!seen.has(taskId)) fail('UX_MISSING_TASK_RESULT', `missing task ${taskId}`);
    }
    return true;
}

export function computeTaskPhaseSplit({
    taskStartedAt,
    statementReadyAt,
    firstControlInteractionAt,
    endedAt,
    firstRunTriggeredAt = null,
    firstRunResultAt = null,
}) {
    const baseFields = { taskStartedAt, statementReadyAt, firstControlInteractionAt, endedAt };
    for (const [name, value] of Object.entries(baseFields)) {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            fail('UX_PHASE_TIMESTAMP', `${name} must be finite`);
        }
    }
    if (statementReadyAt < taskStartedAt) fail('UX_PHASE_NEGATIVE', 'statementReadyAt before taskStartedAt');
    if (firstControlInteractionAt < statementReadyAt) {
        fail('UX_PHASE_NEGATIVE', 'firstControlInteractionAt before statementReadyAt');
    }
    if (endedAt < firstControlInteractionAt) fail('UX_PHASE_NEGATIVE', 'endedAt before firstControlInteractionAt');
    if (firstRunTriggeredAt !== null) {
        if (!Number.isFinite(firstRunTriggeredAt) || firstRunTriggeredAt < firstControlInteractionAt) {
            fail('UX_PHASE_NEGATIVE', 'firstRunTriggeredAt before firstControlInteractionAt');
        }
    }
    if (firstRunResultAt !== null) {
        if (!Number.isFinite(firstRunResultAt) || firstRunResultAt < statementReadyAt) {
            fail('UX_PHASE_NEGATIVE', 'firstRunResultAt invalid');
        }
    }
    const readingStatementMs = firstControlInteractionAt - statementReadyAt;
    const findingControlsMs = endedAt - firstControlInteractionAt;
    const totalTaskMs = readingStatementMs + findingControlsMs;
    return deepFreeze({
        readingStatementMs,
        findingControlsMs,
        totalTaskMs,
        timeToFirstActionMs: firstControlInteractionAt - taskStartedAt,
        timeToFirstRunMs: firstRunTriggeredAt === null ? null : firstRunTriggeredAt - taskStartedAt,
        timeToFirstRunResultMs: firstRunResultAt === null ? null : firstRunResultAt - taskStartedAt,
    });
}

export function median(values) {
    if (!Array.isArray(values)) fail('UX_MEDIAN_INPUT', 'values must be an array');
    if (values.length === 0) return null;
    for (const value of values) assertNonNegativeNumber(value, 'median value');
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function medianCompletedTasks(taskResults) {
    if (!Array.isArray(taskResults)) fail('UX_MEDIAN_INPUT', 'taskResults must be an array');
    const completedTimes = [];
    const abandonedTimes = [];
    for (const r of taskResults) {
        validateTaskResult(r);
        if (r.outcome === 'abandoned') abandonedTimes.push(r.totalTaskMs);
        else completedTimes.push(r.totalTaskMs);
    }
    return deepFreeze({
        medianCompletedTaskMs: median(completedTimes),
        completedSampleCount: completedTimes.length,
        abandonedSampleCount: abandonedTimes.length,
        medianAbandonedDurationMs: median(abandonedTimes),
        conventionVi:
            'Median thời gian hoàn thành chỉ tính trên ca hoàn thành (độc lập và có hỗ trợ); ca bỏ cuộc không bị giấu mà được báo cùng abandonedSampleCount, abandonmentRate trên mẫu số ITT và medianAbandonedDurationMs riêng.',
    });
}

export function summarizeItt(records, { group = null, cohort = null, deviceClass = null, taskId }) {
    if (!TASK_ID_SET.has(taskId)) fail('UX_TASK_UNKNOWN', `summarizeItt requires valid taskId, got ${String(taskId)}`);
    if (!Array.isArray(records)) fail('UX_DATASET_INPUT', 'records must be an array');
    for (const record of records) validateParticipantRecord(record);

    const selected = records.filter(
        (r) =>
            (group === null || r.group === group) &&
            (cohort === null || r.cohort === cohort) &&
            (deviceClass === null || r.deviceClass === deviceClass),
    );
    const taskResults = selected.map((participant) => {
        const found = participant.results.find((r) => r.taskId === taskId);
        if (!found) fail('UX_ITT_MISSING_TASK', `${participant.participantKey} missing ${taskId}`);
        return found;
    });

    const denominator = taskResults.length;
    const unassistedCount = taskResults.filter((r) => r.outcome === 'completed_unassisted').length;
    const assistedCount = taskResults.filter((r) => r.outcome === 'completed_assisted').length;
    const abandonedCount = taskResults.filter((r) => r.outcome === 'abandoned').length;
    const completedCount = unassistedCount + assistedCount;
    if (unassistedCount + assistedCount + abandonedCount !== denominator) {
        fail('UX_ITT_PARTITION', 'outcomes must partition ITT denominator exactly');
    }

    const rate = (n) => (denominator === 0 ? null : n / denominator);
    const nonNull = (values) => values.filter((v) => v !== null);

    return deepFreeze({
        group,
        cohort,
        deviceClass,
        taskId,
        denominator,
        denominatorRuleVi:
            'Tổng số người được gán và bắt đầu tác vụ trong nhóm/lát cắt: giữ cả abandoned và assisted trong mẫu số (ITT).',
        unassistedCount,
        assistedCount,
        abandonedCount,
        completedCount,
        unassistedCompletionRate: rate(unassistedCount),
        overallCompletionRate: rate(completedCount),
        abandonmentRate: rate(abandonedCount),
        assistanceRequestTotal: taskResults.reduce((sum, r) => sum + r.helpCount, 0),
        assistedParticipantCount: assistedCount,
        misunderstandingTotal: taskResults.reduce((sum, r) => sum + r.misunderstandingCount, 0),
        backtrackTotal: taskResults.reduce((sum, r) => sum + r.backtrackCount, 0),
        medianCompletedTotalTaskMs: median(completedTaskDurations(taskResults)),
        medianCompletedReadingStatementMs: median(
            completedTaskResults(taskResults).map((r) => r.readingStatementMs),
        ),
        medianCompletedFindingControlsMs: median(
            completedTaskResults(taskResults).map((r) => r.findingControlsMs),
        ),
        medianAbandonedDurationMs: median(
            taskResults.filter((r) => r.outcome === 'abandoned').map((r) => r.totalTaskMs),
        ),
        medianTimeToFirstActionMs: median(nonNull(taskResults.map((r) => r.timeToFirstActionMs))),
        medianTimeToFirstRunMs: median(nonNull(taskResults.map((r) => r.timeToFirstRunMs))),
        missingFirstRunCount: taskResults.filter((r) => r.timeToFirstRunMs === null).length,
        medianDurationConvention:
            'Completion medians use completed_unassisted + completed_assisted only; abandonedCount/abandonmentRate/medianAbandonedDurationMs are always reported alongside.',
        u15ProposedUnassistedTarget: U15_TARGETS.minUnassistedRate,
        meetsProposedU15Target: denominator === 0 ? null : unassistedCount / denominator >= U15_TARGETS.minUnassistedRate,
    });
}

function completedTaskResults(taskResults) {
    return taskResults.filter((r) => r.outcome !== 'abandoned');
}

function completedTaskDurations(taskResults) {
    return completedTaskResults(taskResults).map((r) => r.totalTaskMs);
}

export function buildBackgroundTable(
    records,
    { groups = USER_GROUP_IDS, deviceClasses = DEVICE_CLASSES, taskIds = TASK_IDS } = {},
) {
    const rows = [];
    for (const group of groups) {
        for (const deviceClass of deviceClasses) {
            for (const taskId of taskIds) {
                rows.push(summarizeItt(records, { group, deviceClass, taskId }));
            }
        }
    }
    return deepFreeze(rows);
}

export function classifyIssueCause(evidence = {}) {
    if (!isPlainObject(evidence)) fail('UX_CAUSE_INPUT', 'evidence must be a plain object');
    const productSignals = [];
    if (evidence.confirmedDraftLost === true) productSignals.push('confirmed_draft_lost');
    if (evidence.duplicateSubmitObserved === true) productSignals.push('duplicate_submit');
    if (evidence.uncaughtJsError === true) productSignals.push('uncaught_js_error');
    if (evidence.uiShowsCustomRunAsAc === true) productSignals.push('custom_run_shown_as_ac');
    if (evidence.uiFeedbackContradictsSystemState === true) {
        productSignals.push('ui_feedback_contradicts_system_state');
    }
    if (evidence.objectiveUiContractViolated === true) {
        productSignals.push('objective_ui_contract_violated');
    }
    if (productSignals.length > 0) {
        return deepFreeze({
            causeClass: 'product_defect',
            productDefectSignals: productSignals,
            rationaleVi:
                'Có vi phạm khách quan hợp đồng sản phẩm/dữ liệu (mất nháp đã lưu, nộp trùng, lỗi JS chưa bắt, hiển thị sai trạng thái máy chủ hoặc custom Run như AC) nên xếp lỗi sản phẩm, không quy cho thiếu kiến thức người dùng.',
        });
    }
    if (evidence.uiFeedbackAccurateAndVisible === true && evidence.userMisreadConcept === true) {
        return deepFreeze({
            causeClass: 'user_knowledge_gap',
            productDefectSignals: [],
            rationaleVi:
                'Phản hồi UI đã chính xác, đầy đủ và nhìn thấy được nhưng người học hiểu sai khái niệm/cú pháp thuật toán; phân loại thiếu kiến thức người dùng (vẫn ghi bước tái hiện và gợi ý cải thiện nội dung hướng dẫn nếu phù hợp).',
        });
    }
    return deepFreeze({
        causeClass: 'insufficient_evidence',
        productDefectSignals: [],
        rationaleVi:
            'Bằng chứng chưa đủ để tách lỗi sản phẩm và thiếu kiến thức; giữ insufficient_evidence, bổ sung quan sát màn/bước/DOM trước khi kết luận.',
    });
}

export function makeProtocolDefinition() {
    return deepFreeze({
        schemaVersion: UX_PROTOCOL_SCHEMA_VERSION,
        protocolId: PROTOCOL_ID,
        sourceBasis: {
            planPhase25AndTc25:
                'Chọn người lần đầu học, người quay lại và thí sinh; tìm bài, chạy, đọc lỗi, tiếp tục; ghi thời gian, số lần quay lại, điểm bỏ cuộc, mức trợ giúp, câu nói ẩn danh; phân biệt lỗi sản phẩm với thiếu kiến thức.',
            planDepthVerbatim:
                'cohort (new-to-code, syntax-aware, returning), tiêu chí dừng tác vụ (5 phút không tiến triển), thang hỗ trợ 0/1/2 (tự làm / gợi ý khái niệm / chỉ UI), báo cáo song song time-to-first-action lẫn time-to-first-run.',
            fourResultsInterpretation:
                'Plan nêu đúng 3 lớp phân loại (hoàn thành độc lập, cần gợi ý, bỏ cuộc) nên “Ghi đủ 4 kết quả cho từng người” được diễn giải là đủ 4 bản ghi kết quả tương ứng 4 nhiệm vụ của mỗi người (results.length === 4, taskId duy nhất phủ đủ TASK_IDS), đồng thời enum outcome khép kín gồm 3 lớp canonical; needs_hint chỉ là input alias ánh xạ sang completed_assisted qua normalizeOutcome.',
        },
        groups: RECRUITMENT_GROUPS,
        groupIds: USER_GROUP_IDS,
        technicalCohorts: TECHNICAL_COHORTS,
        deviceClasses: DEVICE_CLASSES,
        outcomeClassifications: OUTCOME_CLASSIFICATIONS,
        outcomeInputAliases: OUTCOME_INPUT_ALIASES,
        fourResultsInvariant: 'results.length === 4 and unique taskIds equal TASK_IDS for every participant',
        supportScale: SUPPORT_SCALE,
        abandonInactivityLimitMs: ABANDON_INACTIVITY_LIMIT_MS,
        issueCauseClasses: ISSUE_CAUSE_CLASSES,
        u15Targets: U15_TARGETS,
        ittRules: {
            denominatorVi:
                'Mẫu số = tổng số người được gán và bắt đầu tác vụ trong nhóm/lát cắt, bao gồm cả abandoned và assisted. Tuyệt đối không loại người bỏ cuộc khỏi mẫu số như per-protocol.',
            unassistedNumerator: 'completed_unassisted only',
            overallCompletedNumerator: 'completed_unassisted + completed_assisted',
            medianConvention:
                'Median thời gian hoàn thành tính trên các ca hoàn thành, luôn đi kèm abandonedCount, abandonmentRate và medianAbandonedDurationMs; timeToFirstRun median báo kèm missingFirstRunCount.',
        },
        splitPhases: SPLIT_PHASES,
        tasks: UX_TASKS,
        researchQuestions: RESEARCH_QUESTIONS,
        privacy: PRIVACY_RULES,
        humanStudyExecuted: false,
        humanStudyResult: HUMAN_STUDY_NOT_RUN,
    });
}

function fixtureResult(taskId, outcome, index, overrides = {}) {
    const reading = 4200 + ((index * 733 + taskId.length * 101) % 2800);
    const findingBase = outcome === 'completed_assisted' ? 14500 : outcome === 'abandoned' ? 290000 : 7800;
    const finding = findingBase + ((index * 977 + taskId.charCodeAt(0) * 13) % 2600);
    const supportLevel =
        outcome === 'completed_unassisted' ? 0 : outcome === 'completed_assisted' ? (index % 2) + 1 : overrides.supportLevel ?? 0;
    const helpCount = supportLevel === 0 ? 0 : supportLevel;
    const quote =
        overrides.rawQuote !== undefined
            ? overrides.rawQuote
            : outcome === 'completed_assisted'
              ? `Cần gợi ý ở bước tác vụ ${taskId} vì chưa chắc hướng xử lý.`
              : outcome === 'abandoned'
                ? 'Dừng lại sau thời gian không tiến triển vì không thấy hướng sửa rõ ràng.'
                : '';
    return {
        taskId,
        outcome,
        supportLevel,
        helpCount,
        readingStatementMs: reading,
        findingControlsMs: finding,
        totalTaskMs: reading + finding,
        timeToFirstActionMs: reading + (index % 3) * 50,
        timeToFirstRunMs: overrides.timeToFirstRunMs !== undefined ? overrides.timeToFirstRunMs : reading + 2200,
        backtrackCount: overrides.backtrackCount ?? (outcome === 'completed_unassisted' ? index % 2 : 2),
        abandonmentPoint:
            outcome === 'abandoned' ? overrides.abandonmentPoint || `tác vụ ${taskId}: dừng sau khi không tiến triển` : null,
        misunderstandingCount: overrides.misunderstandingCount ?? (taskId === 'read_error' && outcome !== 'completed_unassisted' ? 1 : 0),
        rawQuote: quote,
    };
}

/**
 * Deterministic synthetic fixture ONLY: 30 participants (10 per recruitment group).
 * In first_time_learner / read_error there are exactly 8 unassisted, 1 assisted,
 * 1 abandoned => ITT 8/10 = 0.8 (not 8/8, not 8/9). Never human study evidence.
 */
export function createSyntheticProtocolFixture() {
    const participants = [];
    const configs = [
        { prefix: 'P-FT', group: 'first_time_learner', cohort: 'new-to-code' },
        { prefix: 'P-RL', group: 'returning_learner', cohort: 'returning' },
        { prefix: 'P-CC', group: 'contest_candidate', cohort: 'syntax-aware' },
    ];

    configs.forEach((cfg, groupIdx) => {
        for (let i = 0; i < 10; i += 1) {
            const participantKey = `${cfg.prefix}-${String(i + 1).padStart(2, '0')}`;
            const deviceClass = cfg.group === 'first_time_learner' ? (i < 6 ? 'desktop' : 'mobile') : i % 2 === 0 ? 'desktop' : 'mobile';
            let outcomesByTask;
            if (cfg.group === 'first_time_learner') {
                outcomesByTask = {
                    find_problem: Array(10).fill('completed_unassisted'),
                    run_sample: Array.from({ length: 10 }, (_, j) => (j === 4 ? 'completed_assisted' : 'completed_unassisted')),
                    read_error: Array.from({ length: 10 }, (_, j) =>
                        j < 8 ? 'completed_unassisted' : j === 8 ? 'completed_assisted' : 'abandoned',
                    ),
                    continue_learning: Array.from({ length: 10 }, (_, j) =>
                        j === 5 || j === 6 ? 'completed_assisted' : 'completed_unassisted',
                    ),
                };
            } else if (cfg.group === 'returning_learner') {
                outcomesByTask = {
                    find_problem: Array(10).fill('completed_unassisted'),
                    run_sample: Array.from({ length: 10 }, (_, j) => (j === 3 ? 'completed_assisted' : 'completed_unassisted')),
                    read_error: Array.from({ length: 10 }, (_, j) => (j === 7 ? 'abandoned' : 'completed_unassisted')),
                    continue_learning: Array(10).fill('completed_unassisted'),
                };
            } else {
                outcomesByTask = {
                    find_problem: Array(10).fill('completed_unassisted'),
                    run_sample: Array(10).fill('completed_unassisted'),
                    read_error: Array.from({ length: 10 }, (_, j) =>
                        j === 2 || j === 6 ? 'completed_assisted' : 'completed_unassisted',
                    ),
                    continue_learning: Array.from({ length: 10 }, (_, j) =>
                        j === 9 ? 'abandoned' : 'completed_unassisted',
                    ),
                };
            }
            const results = TASK_IDS.map((taskId, tIdx) => {
                const outcome = outcomesByTask[taskId][i];
                return fixtureResult(taskId, outcome, groupIdx * 10 + i + tIdx, {
                    timeToFirstRunMs:
                        outcome === 'abandoned' && taskId === 'read_error' && groupIdx === 0 ? null : 6500 + i * 410 + tIdx * 130,
                    misunderstandingCount:
                        taskId === 'read_error' && outcome === 'abandoned'
                            ? 2
                            : taskId === 'read_error' && outcome === 'completed_assisted'
                              ? 1
                              : 0,
                });
            });
            participants.push(
                buildParticipantRecord({
                    participantKey,
                    group: cfg.group,
                    cohort: cfg.cohort,
                    deviceClass,
                    results,
                }),
            );
        }
    });

    const frozen = deepFreeze({
        evidenceClass: EVIDENCE_CLASS_SYNTHETIC,
        humanStudyExecuted: false,
        humanStudyResult: HUMAN_STUDY_NOT_RUN,
        protocolId: PROTOCOL_ID,
        participants,
    });
    validateProtocolDataset(frozen.participants);
    return frozen;
}

export function validateProtocolDataset(records) {
    if (!Array.isArray(records) || records.length === 0) fail('UX_DATASET_EMPTY', 'dataset must be non-empty');
    const keys = new Set();
    for (const record of records) {
        validateParticipantRecord(record);
        if (keys.has(record.participantKey)) fail('UX_DUPLICATE_PARTICIPANT', record.participantKey);
        keys.add(record.participantKey);
    }
    const scan = scanPii(records);
    if (scan.piiFieldCount !== 0) fail('UX_DATASET_PII', `PII detected in dataset: ${scan.piiFieldCount}`);
    return deepFreeze({
        participantCount: records.length,
        taskResultCount: records.reduce((sum, r) => sum + r.results.length, 0),
        piiFieldCount: 0,
    });
}

/** Normalize #RRGGBB / #AARRGGBB / rgb() / rgba() / transparent to uppercase #AARRGGBB. */
export function normalizeArgb(value) {
    if (typeof value !== 'string') fail('UX_COLOR_TYPE', String(value));
    let s = value.trim();
    if (s === 'transparent') return '#00000000';
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return `#FF${s.slice(1).toUpperCase()}`;
    if (/^#[0-9a-fA-F]{8}$/.test(s)) return s.toUpperCase();
    const m = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i.exec(s);
    if (m) {
        const r = Math.round(Number(m[1]));
        const g = Math.round(Number(m[2]));
        const b = Math.round(Number(m[3]));
        const a = m[4] === undefined ? 255 : Math.round(Number(m[4]) * 255);
        const hex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0').toUpperCase();
        return `#${hex(a)}${hex(r)}${hex(g)}${hex(b)}`;
    }
    const srgbFn = /^color\(\s*srgb\s+([0-9.]+%?)\s+([0-9.]+%?)\s+([0-9.]+%?)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/i.exec(s);
    if (srgbFn) {
        const toByte = (v) => {
            const n = Number(v);
            return Math.round(v.endsWith('%') ? n * 2.55 : n * 255);
        };
        const toAlpha = (v) => {
            const n = Number(v);
            return Math.round(v.endsWith('%') ? n * 2.55 : n * 255);
        };
        const hex = (n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0').toUpperCase();
        const r = toByte(srgbFn[1]);
        const g = toByte(srgbFn[2]);
        const b = toByte(srgbFn[3]);
        const a = srgbFn[4] === undefined ? 255 : toAlpha(srgbFn[4]);
        return `#${hex(a)}${hex(r)}${hex(g)}${hex(b)}`;
    }
    fail('UX_COLOR_FORMAT', s);
}

export function contrastRatio(argb1, argb2) {
    const a = normalizeArgb(argb1);
    const b = normalizeArgb(argb2);
    const lum = (hex) => {
        const chan = (offset) => {
            const s = parseInt(hex.slice(offset, offset + 2), 16) / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * chan(3) + 0.7152 * chan(5) + 0.0722 * chan(7);
    };
    const l1 = lum(a);
    const l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
