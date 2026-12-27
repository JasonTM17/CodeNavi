/**
 * Pure browser-safe curriculum exploration model for Phase 69 (items 2 and 3 domain rules).
 *
 * - Zero module imports, zero node:* builtins, zero DOM / localStorage / fetch access.
 * - Explanation-before-name gate: before a non-trivial, deterministic-rubric justification
 *   passes, neither state nor pre-reveal view model carries patternName / patternId /
 *   correctOptionId / expectedForceTag. View model pre-reveal also omits raw justificationDraft
 *   text (exposes justificationLength only), so even a learner-typed guess string is not
 *   echoed back into the serialized pre-reveal view model.
 * - Justification grading is rule-based and deterministic (rule-based-deterministic-not-llm),
 *   NOT an LLM grader and NOT a human comprehension study (human study is NOT_RUN).
 * - Draft persistence uses the exact scoped gameCodeDraftKey format convention from
 *   level-view.mjs (raw draft text stored under the code key, durable metadata JSON under a
 *   derived meta key). Transient runInFlight state is never persisted nor restored.
 */

const MAX_DRAFT_CHARS = 200000;
const MAX_JUSTIFICATION_CHARS = 4000;

function deepFreeze(value) {
    if (Array.isArray(value)) {
        for (const item of value) deepFreeze(item);
        return Object.freeze(value);
    }
    if (value && typeof value === 'object') {
        for (const v of Object.values(value)) deepFreeze(v);
        return Object.freeze(value);
    }
    return value;
}

export const JUSTIFICATION_RUBRIC = deepFreeze({
    rubricId: 'pattern-force-justification-v1',
    rubricMode: 'rule-based-deterministic-not-llm',
    minSubstanceChars: 40,
    minWords: 8,
    minNonNameLetters: 12,
    checkOrder: [
        'JUSTIFICATION_EMPTY',
        'JUSTIFICATION_WHITESPACE_ONLY',
        'JUSTIFICATION_PATTERN_NAME_ONLY',
        'JUSTIFICATION_TOO_SHORT',
        'JUSTIFICATION_FORCE_TAG_REQUIRED',
        'JUSTIFICATION_FORCE_TAG_MISMATCH',
        'JUSTIFICATION_OPTION_REQUIRED',
        'JUSTIFICATION_OPTION_UNKNOWN',
    ],
    humanLearnerStudyStatus: 'NOT_RUN_HUMAN_STUDY',
    nameOnlyRuleVi: 'Văn bản có nhắc tên mẫu mục tiêu và sau khi bỏ tên mẫu cùng các từ khung chung thì phần chữ còn lại ít hơn minNonNameLetters ký tự chữ/số.',
    noteVi: 'Thước đo chấm tất định theo luật: độ dài, số từ, phần chữ không phải tên mẫu, thẻ lực/đánh đổi được chọn đúng và lựa chọn trách nhiệm hợp lệ. Không phải chấm bằng mô hình ngôn ngữ lớn và không thay thế đánh giá hiểu biết của con người.',
});

export const JUSTIFICATION_CODES = deepFreeze({
    EMPTY: 'JUSTIFICATION_EMPTY',
    WHITESPACE_ONLY: 'JUSTIFICATION_WHITESPACE_ONLY',
    TOO_SHORT: 'JUSTIFICATION_TOO_SHORT',
    PATTERN_NAME_ONLY: 'JUSTIFICATION_PATTERN_NAME_ONLY',
    FORCE_TAG_REQUIRED: 'JUSTIFICATION_FORCE_TAG_REQUIRED',
    FORCE_TAG_MISMATCH: 'JUSTIFICATION_FORCE_TAG_MISMATCH',
    OPTION_REQUIRED: 'JUSTIFICATION_OPTION_REQUIRED',
    OPTION_UNKNOWN: 'JUSTIFICATION_OPTION_UNKNOWN',
    ACCEPTED: 'JUSTIFICATION_ACCEPTED',
    REVEAL_BLOCKED: 'JUSTIFICATION_REQUIRED_BEFORE_NAME_REVEAL',
    REVEALED: 'PATTERN_NAME_REVEALED',
    SCENARIO_UNKNOWN: 'SCENARIO_UNKNOWN',
    OPTION_NOT_IN_SCENARIO: 'CURRICULUM_OPTION_UNKNOWN',
    FORCE_TAG_NOT_IN_SCENARIO: 'CURRICULUM_FORCE_TAG_UNKNOWN',
    STEP_UNKNOWN: 'UNKNOWN_CURRICULUM_STEP',
});

export const PATTERN_CURRICULUM_STEPS = deepFreeze([
    'explain-justification',
    'edit-and-run-code',
    'transfer-cross-domain',
]);

/**
 * Six unfamiliar cross-domain scenarios outside the manifest problem domains and outside
 * pattern-transfer-scenarios-v1.json domainTags.
 * Option labels / responsibility text / prompt describe mechanism & forces without naming
 * the target pattern, so pre-reveal serialization cannot leak any of the 15 pattern names.
 * option position of the correct answer varies deterministically across scenarios.
 */
export const CROSS_DOMAIN_SCENARIOS = deepFreeze([
    {
        scenarioId: 'cross-logistics-route-policy',
        domainTag: 'logistics-parcel-routing',
        domainLabelVi: 'Định tuyến bưu kiện liên tỉnh',
        patternName: 'Strategy',
        basePatternName: 'Strategy',
        revealLabel: 'Strategy',
        revealKind: 'pattern',
        relatedPatternId: 'strategy-dynamic-pricing',
        promptVi: 'Trung tâm phân phối bưu kiện cần tính tuyến giao hàng cho mỗi lô kiện. Ban điều hành chọn giữa cách tính theo quãng đường ngắn nhất, theo chi phí nhiên liệu thấp nhất hoặc theo giờ giao hẹn ưu tiên ngay khi điều kiện giao thông thay đổi. Nhiều màn hình điều phối cùng dùng chung một bộ điều phối tuyến; khi công ty mua thêm thuật toán tối ưu mới từ đối tác, họ muốn bổ sung thuật toán mà không sửa mã nguồn bộ điều phối chung và không thêm nhánh rẽ loại thuật toán trong thân hàm tính tuyến.',
        expectedForceTag: 'fx-swap-at-runtime',
        forceTagOptions: [
            { tag: 'fx-swap-at-runtime', labelVi: 'Cần tráo thuật toán tính lúc chạy và thêm thuật toán mới không sửa bộ điều phối' },
            { tag: 'fx-fixed-formula', labelVi: 'Chỉ có một công thức toán duy nhất cố định cho mọi lô kiện' },
            { tag: 'fx-broadcast-change', labelVi: 'Chỉ cần phát thông báo một chiều tới nhiều điểm cuối độc lập' },
        ],
        correctOptionId: 'log-opt-3',
        options: [
            {
                optionId: 'log-opt-1',
                labelVi: 'Rẽ nhánh if/else theo mã phương pháp ngay trong bộ điều phối tuyến',
                responsibilityVi: 'Bộ điều phối tự chứa toàn bộ công thức của các phương pháp tính tuyến và tự rẽ nhánh khi được gọi.',
                mismatchReasonVi: 'Mỗi lần thêm hoặc sửa thuật toán tính tuyến đều phải mở và sửa bộ điều phối chung, làm các màn hình dùng chung dễ bị ảnh hưởng.',
            },
            {
                optionId: 'log-opt-2',
                labelVi: 'Một hằng số cấu hình duy nhất chọn cứng lúc biên dịch',
                responsibilityVi: 'Biên dịch bộ điều phối với đúng một công thức tuyến duy nhất, không có điểm thay thế khi đang chạy.',
                mismatchReasonVi: 'Không tráo được thuật toán theo điều kiện giao thông lúc chạy trên cùng đối tượng điều phối.',
            },
            {
                optionId: 'log-opt-3',
                labelVi: 'Hợp đồng tính tuyến chung, các lớp thuật toán thay thế lẫn nhau và bộ điều phối chỉ ủy quyền',
                responsibilityVi: 'Đóng gói mỗi thuật toán tính tuyến thành một lớp cài đặt cùng hợp đồng; bộ điều phối giữ tham chiếu hợp đồng, nhận thay đổi qua hàm chọn và chỉ gọi ủy quyền.',
                mismatchReasonVi: null,
            },
            {
                optionId: 'log-opt-4',
                labelVi: 'Sao chép bộ điều phối thành bốn bản sao mã nguồn riêng lẻ',
                responsibilityVi: 'Mỗi thuật toán nằm trong một bản sao độc lập của toàn bộ bộ điều phối do bên gọi tự giữ.',
                mismatchReasonVi: 'Logic điều phối dùng chung bị nhân bản và lệch pha bảo trì thay vì tách riêng phần thay đổi.',
            },
        ],
        forceRationaleVi: 'Strategy tách phần thuật toán biến đổi (tính tuyến) khỏi Context ổn định (bộ điều phối tuyến) qua hợp đồng chung và ủy quyền đa hình, cho phép tráo lúc chạy và mở rộng bằng lớp mới.',
    },
    {
        scenarioId: 'cross-clinic-appointment-notices',
        domainTag: 'clinic-appointment-scheduling',
        domainLabelVi: 'Điều phối lịch hẹn phòng khám đa khoa',
        patternName: 'Observer',
        basePatternName: 'Observer',
        revealLabel: 'Observer',
        revealKind: 'pattern',
        relatedPatternId: 'observer-market-ticker',
        promptVi: 'Phòng khám có một lịch hẹn chung cập nhật trạng thái tiếp nhận bệnh nhân trong ngày. Mỗi lần lịch đổi giờ hoặc đổi bác sĩ phụ trách, bàn tiếp tân, hệ thống nhắc lịch qua tin nhắn và quầy thuốc chuẩn bị đơn thuốc đều cần cập nhật theo nhịp riêng của từng bộ phận. Số bộ phận nhận tin thay đổi theo ngày, bộ phận nhận không được tự ý sửa trạng thái lịch hẹn chung và lớp quản lý lịch không được biết chi tiết từng giao thức gửi tin nhắn hay phần mềm quầy thuốc.',
        expectedForceTag: 'fx-broadcast-change',
        forceTagOptions: [
            { tag: 'fx-fixed-formula', labelVi: 'Chỉ tính một con số tổng hợp tĩnh từ hai đầu vào cố định' },
            { tag: 'fx-broadcast-change', labelVi: 'Một thay đổi ở đối tượng chung cần báo cho nhiều bên nhận độc lập, đăng ký/hủy động' },
            { tag: 'fx-inline-if-branches', labelVi: 'Bộ quản lý lịch tự gọi trực tiếp từng API cụ thể bằng danh sách nhánh cứng' },
        ],
        correctOptionId: 'cln-opt-4',
        options: [
            {
                optionId: 'cln-opt-1',
                labelVi: 'Lớp lịch hẹn trực tiếp gọi SDK của từng bộ phận nhận trong một hàm cập nhật dài',
                responsibilityVi: 'Lịch hẹn giữ danh sách cứng các đối tượng cụ thể của bàn tiếp tân, nhắc lịch và quầy thuốc rồi tự gọi từng hàm riêng.',
                mismatchReasonVi: 'Mỗi khi thêm hoặc bớt một bộ phận nhận phải sửa lớp lịch hẹn, và lịch hẹn bị buộc biết chi tiết kỹ thuật của từng hệ thống ngoài.',
            },
            {
                optionId: 'cln-opt-2',
                labelVi: 'Mỗi bộ phận nhận tự ghi đè lên chính trường trạng thái của lịch hẹn chung',
                responsibilityVi: 'Các bộ phận dùng chung quyền ghi trực tiếp vào đối tượng lịch để tự đồng bộ lẫn nhau.',
                mismatchReasonVi: 'Phá vỡ tính đóng gói của trạng thái lịch hẹn, dễ tạo vòng lặp ghi đè và xung đột ghi đồng thời.',
            },
            {
                optionId: 'cln-opt-3',
                labelVi: 'Bộ phận nhận phải tải toàn bộ lịch sử bệnh viện mỗi giờ để tự dò thay đổi',
                responsibilityVi: 'Không có cơ chế thông báo khi đổi; mỗi bộ phận tự quét định kỳ toàn bộ dữ liệu rồi tự lọc bản ghi mới.',
                mismatchReasonVi: 'Độ trễ lớn, lặp tải dữ liệu ngoài nhu cầu và các bộ phận phải tự cài logic so sánh trạng thái lịch.',
            },
            {
                optionId: 'cln-opt-4',
                labelVi: 'Đối tượng lịch giữ danh sách bộ lắng nghe theo hợp đồng nhận sự kiện và chỉ phát thông báo',
                responsibilityVi: 'Lịch cung cấp điểm đăng ký/hủy theo hợp đồng chung, tự giữ toàn quyền ghi trạng thái và chỉ duyệt danh sách gọi hợp đồng khi trạng thái đổi.',
                mismatchReasonVi: null,
            },
        ],
        forceRationaleVi: 'Observer giữ Subject chủ động phát thông báo khi trạng thái đổi tới các Observer độc lập qua hợp đồng chung, tháo gỡ quan hệ phụ thuộc cụ thể giữa lịch hẹn và từng bộ phận nhận.',
    },
    {
        scenarioId: 'cross-iot-sensor-frame-envelope',
        domainTag: 'iot-sensor-telemetry-packaging',
        domainLabelVi: 'Đóng gói khung đo cảm biến IoT từ xa',
        patternName: 'Decorator',
        basePatternName: 'Decorator',
        revealLabel: 'Decorator',
        revealKind: 'pattern',
        relatedPatternId: 'decorator-telemetry-stream',
        promptVi: 'Mạng cảm biến môi trường gửi khung dữ liệu đo lường về trạm thu. Cùng một bộ mã hóa khung thô, các tuyến mạng khác nhau cần ghép linh hoạt từ không tới ba lớp xử lý bổ sung theo thứ tự tùy chọn trước khi truyền đi: nén dung lượng, mã hóa nội dung và gắn chữ ký kiểm tra toàn vẹn. Đơn hàng triển khai mới liên tục yêu cầu tổ hợp lớp mới (ví dụ mã hóa trước rồi nén, hoặc chỉ ký số) trong khi mã của bộ mã hóa lõi phải giữ nguyên và tránh bùng nổ số lớp cho mọi tổ hợp khả dĩ.',
        expectedForceTag: 'fx-layered-wrappers',
        forceTagOptions: [
            { tag: 'fx-layered-wrappers', labelVi: 'Ghép động nhiều lớp xử lý quanh cùng một hợp đồng, thay đổi thứ tự mà không sửa lõi' },
            { tag: 'fx-fixed-formula', labelVi: 'Luôn chạy một chuỗi xử lý cố định, không bao giờ đổi tổ hợp' },
            { tag: 'fx-notify-listeners', labelVi: 'Một nguồn phát tín hiệu và nhiều bên nhận tự xử lý song song không liên quan thứ tự' },
        ],
        correctOptionId: 'iot-opt-2',
        options: [
            {
                optionId: 'iot-opt-1',
                labelVi: 'Tạo một lớp con kế thừa riêng cho mọi tổ hợp có thể có của ba lớp xử lý',
                responsibilityVi: 'Liệt kê từng lớp con đặc biệt hóa từ bộ mã hóa lõi cho từng phối hợp thứ tự và số lượng tầng xử lý.',
                mismatchReasonVi: 'Số lớp con tăng theo số tổ hợp và hoán vị (nhiều tổ hợp trùng bản chất), rất khó bảo trì khi thêm lớp mới.',
            },
            {
                optionId: 'iot-opt-2',
                labelVi: 'Các lớp bọc cùng cài hợp đồng xử lý khung, giữ tham chiếu tới lớp trong và ủy quyền qua lớp trong',
                responsibilityVi: 'Mỗi lớp xử lý bổ sung bọc một đối tượng cùng hợp đồng, thêm việc của mình rồi ủy quyền tiếp cho thành phần bên trong nó bao bọc.',
                mismatchReasonVi: null,
            },
            {
                optionId: 'iot-opt-3',
                labelVi: 'Thêm các cờ boolean vào bộ mã hóa lõi để bật tắt nén, mã hóa và ký số',
                responsibilityVi: 'Bộ mã hóa lõi tự đọc ba cờ bật/tắt và tự gọi hàm nén, hàm mã hóa, hàm ký bên trong thân hàm chính.',
                mismatchReasonVi: 'Lõi phải sửa mỗi lần thêm lớp xử lý mới và cờ khó thể hiện tự do việc đảo thứ tự hoặc lặp lại một tầng.',
            },
            {
                optionId: 'iot-opt-4',
                labelVi: 'Trộn tất cả dữ liệu thành một chuỗi rồi cắt chuỗi theo độ dài cứng ở nơi nhận',
                responsibilityVi: 'Bỏ qua tách trách nhiệm xử lý, nhồi mọi phép biến đổi vào một hàm duy nhất dựa vào vị trí ký tự.',
                mismatchReasonVi: 'Không tách được trách nhiệm từng tầng và không ủy quyền qua hợp đồng chung.',
            },
        ],
        forceRationaleVi: 'Decorator bọc đối tượng lõi cùng interface, mỗi wrapper cộng thêm một trách nhiệm rồi ủy quyền xuống thành phần được bọc nên các tầng ghép chồng động lúc chạy mà không sửa lõi.',
    },
    {
        scenarioId: 'cross-game-reward-transactions',
        domainTag: 'game-reward-grant-rollback',
        domainLabelVi: 'Phát và thu hồi thưởng sự kiện trong trò chơi',
        patternName: 'Command',
        basePatternName: 'Command',
        revealLabel: 'Command',
        revealKind: 'pattern',
        relatedPatternId: 'command-transactional-editor',
        promptVi: 'Hệ thống thưởng sự kiện trong trò chơi trao xu, trao vật phẩm trang trí hoặc mở quyền truy cập màn chơi cho người chơi. Khi máy chủ gặp lỗi giữa chuỗi phát thưởng, bộ điều phối sự kiện phải hoàn tác chính xác theo thứ tự ngược lại các thao tác đã thành công; ngoài ra ban vận hành còn cần xếp các yêu cầu phát thưởng vào hàng đợi chạy lại và xem nhật ký từng thao tác. Các nút bấm trên giao diện quản trị không được tự ý truy cập kho dữ liệu vật phẩm và phải đi qua cùng một điểm thực thi.',
        expectedForceTag: 'fx-queued-reversible-ops',
        forceTagOptions: [
            { tag: 'fx-queued-reversible-ops', labelVi: 'Đóng gói từng thao tác thành đối tượng có thực thi/hoàn tác, xếp hàng và ghi nhật ký được' },
            { tag: 'fx-fixed-formula', labelVi: 'Chỉ đọc một giá trị cấu hình không đổi, không có thao tác thay đổi trạng thái' },
            { tag: 'fx-broadcast-change', labelVi: 'Chỉ phát tín hiệu cập nhật giao diện mà không cần thực thi hay hoàn tác dữ liệu' },
        ],
        correctOptionId: 'gm-opt-1',
        options: [
            {
                optionId: 'gm-opt-1',
                labelVi: 'Đóng gói mỗi yêu cầu thưởng thành một đối tượng thao tác có phương thức thực thi và hoàn tác cài đặt cùng hợp đồng',
                responsibilityVi: 'Mỗi loại thưởng là một lớp thao tác biết cách thực hiện và đảo ngược tác động của chính nó; bộ lịch sử chỉ giữ các đối tượng thao tác đã thực hiện qua hợp đồng chung để gọi lại hoặc hoàn tác.',
                mismatchReasonVi: null,
            },
            {
                optionId: 'gm-opt-2',
                labelVi: 'Các nút giao diện gọi thẳng hàm trừ/cộng trong kho dữ liệu và lưu chuỗi mô tả text',
                responsibilityVi: 'Nút bấm tự viết mã cộng trừ kho và chỉ lưu một chuỗi ghi chú chung chung để hiển thị lịch sử.',
                mismatchReasonVi: 'Chuỗi mô tả text không đủ thông tin và cấu trúc để tự thực thi lại hoặc hoàn tác chính xác nghịch đảo thao tác đã làm.',
            },
            {
                optionId: 'gm-opt-3',
                labelVi: 'Lưu toàn bộ bản sao kho dữ liệu trước mỗi lần bấm và ghi đè toàn cục khi lỗi',
                responsibilityVi: 'Chụp và giữ nguyên cả kho dữ liệu chung sau mỗi thao tác đơn lẻ, khôi phục bằng cách ghi đè cả kho.',
                mismatchReasonVi: 'Ghi đè toàn kho làm mất thao tác hợp lệ của người chơi khác diễn ra cùng lúc và không mô tả được thao tác trong hàng đợi.',
            },
            {
                optionId: 'gm-opt-4',
                labelVi: 'Chỉ tăng một bộ đếm lỗi rồi tiếp tục chạy các thao tác kế tiếp không hoàn tác',
                responsibilityVi: 'Khi một bước thất bại chỉ ghi nhận số lỗi tăng lên và bỏ qua việc thu hồi các bước đã chạy.',
                mismatchReasonVi: 'Để lại thưởng được phát dở dang không nhất quán và không đáp ứng yêu cầu thu hồi theo thứ tự ngược.',
            },
        ],
        forceRationaleVi: 'Command biến mỗi yêu cầu thao tác thành một đối tượng tự chứa tham số và logic thực thi/hoàn tác, cho phép bộ điều phối xếp hàng, ghi nhật ký và undo/redo mà không biết chi tiết kho vật phẩm.',
    },
    {
        scenarioId: 'cross-library-hold-phase-rules',
        domainTag: 'library-hold-lifecycle-transitions',
        domainLabelVi: 'Quản lý giữ chỗ và lượt mượn sách thư viện',
        patternName: 'State',
        basePatternName: 'State',
        revealLabel: 'State',
        revealKind: 'pattern',
        relatedPatternId: 'state-order-lifecycle',
        promptVi: 'Một lượt giữ chỗ sách trong thư viện số đi qua các giai đoạn chờ sách về, đã sẵn sàng ở quầy, đang được độc giả mượn và hết hạn giữ. Mỗi giai đoạn chỉ cho phép một số hành động nhất định: ví dụ gia hạn thời hạn chỉ hợp lệ khi đang giữ chỗ, hủy giữ chỗ không áp dụng sau khi đã mượn, và gia hạn quá số lần tối đa lại chuyển sang trạng thái phải trả ngay. Ban quản lý muốn thêm quy tắc cho từng giai đoạn mà không nhồi thêm chuỗi rẽ nhánh theo mã giai đoạn vào mọi phương thức của phiếu giữ chỗ.',
        expectedForceTag: 'fx-phase-behavior-table',
        forceTagOptions: [
            { tag: 'fx-phase-behavior-table', labelVi: 'Hành vi và chuyển tiếp hợp lệ phụ thuộc chặt vào giai đoạn hiện tại của đối tượng' },
            { tag: 'fx-fixed-formula', labelVi: 'Mọi hành động có cùng kết quả bất kể phiếu đang ở giai đoạn nào' },
            { tag: 'fx-broadcast-change', labelVi: 'Chỉ cần thông báo ra ngoài mà hành vi bên trong không đổi theo giai đoạn' },
        ],
        correctOptionId: 'lib-opt-2',
        options: [
            {
                optionId: 'lib-opt-1',
                labelVi: 'Phiếu giữ chỗ dùng một biến mã chuỗi và mỗi phương thức tự viết chuỗi if kiểm tra mã đó',
                responsibilityVi: 'Bản thân phiếu lưu chuỗi mã giai đoạn và lặp lại các nhánh so sánh chuỗi trong mọi thao tác nghiệp vụ.',
                mismatchReasonVi: 'Logic của từng giai đoạn bị rải rác và lặp lại ở nhiều phương thức, dễ quên một nhánh khi thêm giai đoạn hoặc đổi quy tắc.',
            },
            {
                optionId: 'lib-opt-2',
                labelVi: 'Đối tượng ứng với từng giai đoạn cài hành vi và điều kiện chuyển tiếp của riêng giai đoạn ấy, phiếu chỉ ủy quyền cho đối tượng giai đoạn đang giữ',
                responsibilityVi: 'Phiếu giữ chỗ giữ tham chiếu tới đối tượng giai đoạn hiện tại cùng hợp đồng chung; các lớp giai đoạn cài chi tiết hành vi và giao dịch chuyển tiếp phù hợp rồi phiếu chỉ gọi ủy quyền.',
                mismatchReasonVi: null,
            },
            {
                optionId: 'lib-opt-3',
                labelVi: 'Dùng một mảng bảng tra tên phương thức dưới dạng chuỗi rồi gọi hàm động theo tên',
                responsibilityVi: 'Thay nhánh rẽ bằng ánh xạ chuỗi giai đoạn sang tên hàm để tra cứu và gọi động từ bên ngoài.',
                mismatchReasonVi: 'Vẫn giữ logic chuyển tiếp phân tán theo tên hàm chuỗi, khó đóng gói trạng thái riêng của từng giai đoạn và dễ gọi nhầm tên.',
            },
            {
                optionId: 'lib-opt-4',
                labelVi: 'Cho phép mọi chuyển tiếp miễn là ghi log cảnh báo sau khi đã đổi xong',
                responsibilityVi: 'Bỏ mọi ràng buộc trạng thái trước khi đổi, chỉ ghi nhận cảnh báo hậu kiểm sau khi thay đổi đã xảy ra.',
                mismatchReasonVi: 'Không ngăn được chuyển tiếp bất hợp lệ ngay từ đầu, trái với yêu cầu bất biến vòng đời giữ chỗ.',
            },
        ],
        forceRationaleVi: 'State tách hành vi và chuyển tiếp của từng giai đoạn vào các lớp trạng thái riêng cùng hợp đồng; Context phiếu giữ chỗ chỉ ủy quyền cho trạng thái đang hoạt động thay vì rẽ nhánh trên chuỗi mã.',
    },
    {
        scenarioId: 'cross-bakery-dough-hydration',
        domainTag: 'bakery-dough-hydration-ratio',
        domainLabelVi: 'Tính tỉ lệ nước bột làm bánh tại quầy',
        patternName: null,
        basePatternName: null,
        revealLabel: 'Hàm thuần đủ dùng (không cần mẫu)',
        revealKind: 'plain-function',
        relatedPatternId: null,
        promptVi: 'Quầy bánh nhỏ cần một tiện ích tính nhanh số gam nước từ số gam bột mì và tỉ lệ hydrat hóa phần trăm do thợ nhập vào. Công thức vật lý luôn là một phép nhân và chia cố định, kết quả chỉ phụ thuộc hai con số đầu vào tại thời điểm gọi và không lưu trạng thái nào bên trong. Cửa hàng không cần thay công thức vật lý theo lịch chạy, không có nhiều bên đăng ký nhận sự kiện và cũng không cần cắm thêm biến thể thuật toán từ bên ngoài. Hãy chọn cách tổ chức vừa đủ cho nhu cầu này, tránh xây dựng cấu trúc lớp thừa thãi chỉ để áp dụng mẫu.',
        expectedForceTag: 'fx-fixed-formula',
        forceTagOptions: [
            { tag: 'fx-swap-at-runtime', labelVi: 'Bắt buộc tráo thuật toán động liên tục trên nhiều bộ xử lý cùng tồn tại' },
            { tag: 'fx-fixed-formula', labelVi: 'Công thức thuần, cố định, không trạng thái, chỉ phụ thuộc tham số đầu vào' },
            { tag: 'fx-queued-reversible-ops', labelVi: 'Cần lưu hàng đợi thao tác và hoàn tác từng bước trên dữ liệu kho' },
        ],
        correctOptionId: 'rcp-opt-4',
        options: [
            {
                optionId: 'rcp-opt-1',
                labelVi: 'Xây hệ thống lớp trừu tượng và ba lớp con cùng quản lý đăng ký thay đổi cấu hình cho một phép nhân',
                responsibilityVi: 'Bọc phép nhân trong bộ khung đa lớp trừu tượng, bộ quản lý vòng đời cấu hình và danh sách lắng nghe cấu hình.',
                mismatchReasonVi: 'Một phép nhân thuần không cần kế thừa hay vòng đời đối tượng; cấu trúc lớp phức tạp chỉ làm tăng chi phí đọc và kiểm thử mã.',
            },
            {
                optionId: 'rcp-opt-2',
                labelVi: 'Lưu số gam nước vào biến toàn cục để các hàm khác tự đọc lại thay vì truyền kết quả',
                responsibilityVi: 'Hàm tính ghi kết quả vào biến chung toàn cục, nơi dùng đọc biến chung đó thay vì nhận giá trị trả về.',
                mismatchReasonVi: 'Phụ thuộc trạng thái toàn cục gây khó kiểm thử và lỗi khi hai đơn bột tính cách nhau vài mili giây.',
            },
            {
                optionId: 'rcp-opt-3',
                labelVi: 'Tạo chuỗi lớp bao bọc tự ghi đè và uỷ quyền vòng quanh phép nhân cho mỗi lần thay đổi đơn vị',
                responsibilityVi: 'Bọc nhiều lớp đối tượng trung gian chỉ để đổi tên hàm nhân chia giữa các lớp lồng nhau.',
                mismatchReasonVi: 'Các lớp trung gian không thêm trách nhiệm nào ngoài ủy quyền vô nghĩa, tăng độ sâu gọi mà không giải quyết lực thay đổi.',
            },
            {
                optionId: 'rcp-opt-4',
                labelVi: 'Viết một hàm thuần nhận (gramBột, phầnTrămNước) trả về số gam nước và kiểm đầu vào biên ngay đầu hàm',
                responsibilityVi: 'Một hàm thuần duy nhất không trạng thái: kiểm số không âm rồi trả về gramBột * phầnTrămNước / 100; bên gọi tự giữ và truyền tham số.',
                mismatchReasonVi: null,
            },
        ],
        forceRationaleVi: 'Khi lực thay đổi chỉ là tham số đầu vào và công thức là thuần cố định, một hàm thuần kèm kiểm biên đủ dùng; áp mẫu đối tượng ở đây là quá thiết kế (không cần tên mẫu thiết kế nào để bao bọc).',
    },
]);

const SCENARIO_BY_ID = new Map(CROSS_DOMAIN_SCENARIOS.map((s) => [s.scenarioId, s]));

export function getCrossDomainScenario(scenarioId) {
    return SCENARIO_BY_ID.get(scenarioId) || null;
}

function cloneSession(state) {
    return { ...state, hintTiers: [...state.hintTiers] };
}

function failure(state, code) {
    return { ok: false, code, state: cloneSession(state) };
}

function scenarioOrThrow(scenarioId) {
    const scenario = SCENARIO_BY_ID.get(scenarioId);
    if (!scenario) throw new RangeError(`Unknown cross-domain scenarioId: ${String(scenarioId)}`);
    return scenario;
}

export function createCurriculumSession(options = {}) {
    const scenario = scenarioOrThrow(options.scenarioId || CROSS_DOMAIN_SCENARIOS[0].scenarioId);
    const levelId = options.levelId !== undefined && options.levelId !== null ? String(options.levelId) : '62';
    const revisionId = options.revisionId !== undefined && options.revisionId !== null ? String(options.revisionId) : 'unknown';
    const runtimeId = typeof options.runtimeId === 'string' && options.runtimeId ? options.runtimeId : 'javascript';
    const draftText = String(options.draftText ?? '').slice(0, MAX_DRAFT_CHARS);
    return {
        schemaVersion: 1,
        scenarioId: scenario.scenarioId,
        levelId,
        revisionId,
        runtimeId,
        stepId: PATTERN_CURRICULUM_STEPS[0],
        draftText,
        hintTiers: [],
        selectedOptionId: null,
        selectedForceTag: null,
        justificationDraft: '',
        justificationAccepted: false,
        patternNameVisible: false,
        patternName: null,
        revealedLabel: null,
        lastRejectionCode: null,
        lastChoiceCorrect: null,
        runInFlight: false,
    };
}

export function selectCurriculumOption(state, optionId) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!scenario.options.some((o) => o.optionId === optionId)) {
        return failure(state, JUSTIFICATION_CODES.OPTION_NOT_IN_SCENARIO);
    }
    const next = cloneSession(state);
    next.selectedOptionId = optionId;
    if (next.justificationAccepted) {
        next.lastChoiceCorrect = optionId === scenario.correctOptionId;
    }
    return { ok: true, code: 'CURRICULUM_OPTION_SELECTED', state: next };
}

export function selectCurriculumForceTag(state, forceTag) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!scenario.forceTagOptions.some((f) => f.tag === forceTag)) {
        return failure(state, JUSTIFICATION_CODES.FORCE_TAG_NOT_IN_SCENARIO);
    }
    const next = cloneSession(state);
    next.selectedForceTag = forceTag;
    return { ok: true, code: 'CURRICULUM_FORCE_TAG_SELECTED', state: next };
}

export function updateCurriculumJustification(state, text) {
    const next = cloneSession(state);
    next.justificationDraft = String(text ?? '').slice(0, MAX_JUSTIFICATION_CHARS);
    return { ok: true, code: 'CURRICULUM_JUSTIFICATION_UPDATED', state: next };
}

export function updateCurriculumDraft(state, draftText) {
    const next = cloneSession(state);
    next.draftText = String(draftText ?? '').slice(0, MAX_DRAFT_CHARS);
    return { ok: true, code: 'CURRICULUM_DRAFT_UPDATED', state: next };
}

export function moveCurriculumStep(state, stepId) {
    if (!PATTERN_CURRICULUM_STEPS.includes(stepId)) {
        return failure(state, JUSTIFICATION_CODES.STEP_UNKNOWN);
    }
    const next = cloneSession(state);
    next.stepId = stepId;
    return { ok: true, code: 'CURRICULUM_STEP_CHANGED', state: next };
}

/**
 * Applies opened hint tiers against the real HINT_TIERS list injected by caller
 * (from hint-panel.mjs HINT_TIERS in tests/DOM). Domain module invents no tier names.
 */
export function applyCurriculumHintTiers(state, openedTiers, knownHintTiers) {
    if (!Array.isArray(knownHintTiers) || knownHintTiers.length === 0) {
        throw new TypeError('knownHintTiers array from real hint domain is required');
    }
    const requested = new Set(Array.isArray(openedTiers) ? openedTiers : []);
    const next = cloneSession(state);
    next.hintTiers = knownHintTiers.filter((t) => requested.has(t));
    return { ok: true, code: 'CURRICULUM_HINT_TIERS_APPLIED', state: next };
}

function normalizeLetters(text) {
    return String(text).normalize('NFC').match(/[\p{L}\p{N}]/gu) || [];
}

function escapeRegExpLocal(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nameOnlyAnalysis(text, scenario) {
    let stripped = String(text);
    const names = [...new Set([scenario.patternName, scenario.basePatternName].filter(Boolean))].sort((a, b) => b.length - a.length);
    const lowerText = String(text).toLowerCase();
    const mentionsPatternName = names.some((n) => lowerText.includes(n.toLowerCase()));
    for (const name of names) {
        stripped = stripped.replace(new RegExp(escapeRegExpLocal(name), 'gi'), ' ');
    }
    stripped = stripped.replace(/(?<![\p{L}\p{N}])(?:pattern|design|mẫu|thiết\s+kế|tôi\s+chọn|tôi|chọn|là|sử\s+dụng|dùng)(?![\p{L}\p{N}])/giu, ' ');
    const residualLetters = normalizeLetters(stripped).length;
    return { mentionsPatternName, residualLetters, isNameOnly: mentionsPatternName && residualLetters < JUSTIFICATION_RUBRIC.minNonNameLetters };
}

function countWords(text) {
    const tokens = String(text).trim().split(/\s+/).filter((tok) => normalizeLetters(tok).length > 0);
    return tokens.length;
}

/**
 * Deterministic rule-based justification rubric. Returns { accepted, code } without mutating input.
 */
export function evaluateJustificationRubric(scenarioOrId, { justification, forceTag, optionId } = {}) {
    const scenario = typeof scenarioOrId === 'string' ? scenarioOrThrow(scenarioOrId) : scenarioOrId;
    if (!scenario) throw new TypeError('evaluateJustificationRubric requires a scenario');

    if (justification === undefined || justification === null || justification === '') {
        return { accepted: false, code: JUSTIFICATION_CODES.EMPTY };
    }
    const trimmed = String(justification).trim();
    if (trimmed.length === 0) {
        return { accepted: false, code: JUSTIFICATION_CODES.WHITESPACE_ONLY };
    }
    if (nameOnlyAnalysis(trimmed, scenario).isNameOnly) {
        return { accepted: false, code: JUSTIFICATION_CODES.PATTERN_NAME_ONLY };
    }
    if (trimmed.length < JUSTIFICATION_RUBRIC.minSubstanceChars || countWords(trimmed) < JUSTIFICATION_RUBRIC.minWords) {
        return { accepted: false, code: JUSTIFICATION_CODES.TOO_SHORT };
    }
    const knownForceTags = scenario.forceTagOptions.map((f) => f.tag);
    if (typeof forceTag !== 'string' || !knownForceTags.includes(forceTag)) {
        return { accepted: false, code: JUSTIFICATION_CODES.FORCE_TAG_REQUIRED };
    }
    if (forceTag !== scenario.expectedForceTag) {
        return { accepted: false, code: JUSTIFICATION_CODES.FORCE_TAG_MISMATCH };
    }
    if (typeof optionId !== 'string' || !optionId) {
        return { accepted: false, code: JUSTIFICATION_CODES.OPTION_REQUIRED };
    }
    if (!scenario.options.some((o) => o.optionId === optionId)) {
        return { accepted: false, code: JUSTIFICATION_CODES.OPTION_UNKNOWN };
    }
    return { accepted: true, code: JUSTIFICATION_CODES.ACCEPTED };
}

export function submitCurriculumJustification(state, overrides = {}) {
    const scenario = scenarioOrThrow(state.scenarioId);
    const justification = overrides.justification !== undefined ? overrides.justification : state.justificationDraft;
    const forceTag = overrides.forceTag !== undefined ? overrides.forceTag : state.selectedForceTag;
    const optionId = overrides.optionId !== undefined ? overrides.optionId : state.selectedOptionId;
    const rubric = evaluateJustificationRubric(scenario, { justification, forceTag, optionId });

    const next = cloneSession(state);
    if (justification !== undefined && justification !== null) {
        next.justificationDraft = String(justification).slice(0, MAX_JUSTIFICATION_CHARS);
    }
    if (forceTag !== undefined && forceTag !== null) next.selectedForceTag = forceTag;
    if (optionId !== undefined && optionId !== null) next.selectedOptionId = optionId;

    if (!rubric.accepted) {
        next.lastRejectionCode = rubric.code;
        // A failed attempt can never reveal a name before acceptance.
        if (!next.justificationAccepted) {
            next.patternNameVisible = false;
            next.patternName = null;
            next.revealedLabel = null;
        }
        return { ok: false, code: rubric.code, state: next };
    }

    const choiceCorrect = optionId === scenario.correctOptionId;
    const chosenOption = scenario.options.find((o) => o.optionId === optionId);
    next.justificationAccepted = true;
    next.patternNameVisible = true;
    next.patternName = scenario.patternName;
    next.revealedLabel = scenario.revealLabel;
    next.lastRejectionCode = null;
    next.lastChoiceCorrect = choiceCorrect;
    return {
        ok: true,
        code: JUSTIFICATION_CODES.ACCEPTED,
        patternName: next.patternName,
        revealedLabel: next.revealedLabel,
        choiceCorrect,
        mismatchReasonVi: choiceCorrect ? null : chosenOption?.mismatchReasonVi ?? null,
        state: next,
    };
}

/** Explicit attempt to reveal the answer label before justification passes. */
export function revealCurriculumPatternName(state) {
    const scenario = scenarioOrThrow(state.scenarioId);
    if (!state.justificationAccepted) {
        return {
            ok: false,
            code: JUSTIFICATION_CODES.REVEAL_BLOCKED,
            patternName: null,
            state: {
                ...cloneSession(state),
                patternNameVisible: false,
                patternName: null,
                revealedLabel: null,
                lastRejectionCode: JUSTIFICATION_CODES.REVEAL_BLOCKED,
            },
        };
    }
    const next = cloneSession(state);
    next.patternNameVisible = true;
    next.patternName = scenario.patternName;
    next.revealedLabel = scenario.revealLabel;
    next.lastRejectionCode = null;
    return {
        ok: true,
        code: JUSTIFICATION_CODES.REVEALED,
        patternName: next.patternName,
        revealedLabel: next.revealedLabel,
        state: next,
    };
}

/**
 * View model serialized for UI rendering.
 * Pre-reveal: patternNameVisible=false, patternName=null, revealedLabel=null, and NO answer
 * metadata (correctOptionId / expectedForceTag / isCorrect / forceRationaleVi) and NO raw
 * justificationDraft string. Post-reveal includes answer and choice feedback.
 */
export function buildCurriculumViewModel(state) {
    const scenario = scenarioOrThrow(state.scenarioId);
    const revealed = Boolean(state.justificationAccepted && state.patternNameVisible);
    const base = {
        scenarioId: scenario.scenarioId,
        domainTag: scenario.domainTag,
        domainLabelVi: scenario.domainLabelVi,
        revealKind: scenario.revealKind,
        promptVi: scenario.promptVi,
        patternNameVisible: revealed,
        patternName: revealed ? scenario.patternName : null,
        revealedLabel: revealed ? scenario.revealLabel : null,
        justificationAccepted: revealed,
        stepId: state.stepId,
        selectedOptionId: state.selectedOptionId,
        selectedForceTag: state.selectedForceTag,
        hintTiers: [...state.hintTiers],
        draftLength: state.draftText.length,
        justificationLength: state.justificationDraft.length,
        lastRejectionCode: state.lastRejectionCode,
    };
    if (!revealed) {
        return {
            ...base,
            justificationAccepted: false,
            options: scenario.options.map((o) => ({
                optionId: o.optionId,
                labelVi: o.labelVi,
                responsibilityVi: o.responsibilityVi,
            })),
            forceTagOptions: scenario.forceTagOptions.map((f) => ({ tag: f.tag, labelVi: f.labelVi })),
        };
    }
    const chosen = scenario.options.find((o) => o.optionId === state.selectedOptionId) || null;
    const choiceCorrect = state.selectedOptionId === scenario.correctOptionId;
    return {
        ...base,
        justificationAccepted: true,
        correctOptionId: scenario.correctOptionId,
        expectedForceTag: scenario.expectedForceTag,
        choiceCorrect,
        mismatchReasonVi: choiceCorrect ? null : chosen?.mismatchReasonVi ?? null,
        forceRationaleVi: scenario.forceRationaleVi,
        options: scenario.options.map((o) => ({
            optionId: o.optionId,
            labelVi: o.labelVi,
            responsibilityVi: o.responsibilityVi,
            isCorrect: o.optionId === scenario.correctOptionId,
            isSelected: o.optionId === state.selectedOptionId,
            mismatchReasonVi: o.mismatchReasonVi,
        })),
        forceTagOptions: scenario.forceTagOptions.map((f) => ({ tag: f.tag, labelVi: f.labelVi })),
    };
}

export function checkResponsibilityMapping(scenarioId, optionId) {
    const scenario = scenarioOrThrow(scenarioId);
    const chosen = scenario.options.find((o) => o.optionId === optionId) || null;
    if (!chosen) return { ok: false, code: JUSTIFICATION_CODES.OPTION_UNKNOWN, choiceCorrect: false };
    const choiceCorrect = optionId === scenario.correctOptionId;
    return {
        ok: true,
        code: 'RESPONSIBILITY_MAPPING_EVALUATED',
        choiceCorrect,
        correctOptionId: scenario.correctOptionId,
        selectedLabelVi: chosen.labelVi,
        correctLabelVi: scenario.options.find((o) => o.optionId === scenario.correctOptionId)?.labelVi || null,
        mismatchReasonVi: choiceCorrect ? null : chosen.mismatchReasonVi,
    };
}

// --- Scoped draft persistence keys and pure hydrate/serialize (zero DOM/storage I/O) ---

function draftPart(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim();
}

function encodedDraftPart(value, fallback) {
    return encodeURIComponent(draftPart(value) || fallback);
}

/** Exact key format of gameCodeDraftKey in features/game/level-view.mjs (v2 prefix). */
export function patternCodeDraftKey(scope = {}) {
    if (!scope || typeof scope !== 'object') return null;
    const level = draftPart(scope.levelId);
    const runtime = draftPart(scope.runtimeId);
    if (!level || !runtime) return null;
    const domainId = encodedDraftPart(scope.domainId, 'default');
    const uid = draftPart(scope.userId);
    const revision = encodedDraftPart(scope.revisionId, 'unknown');
    return `codenavi:game:code:draft:v2:domain:${domainId}:uid:${uid ? encodeURIComponent(uid) : 'guest'}:level:${encodeURIComponent(level)}:revision:${revision}:runtime:${encodeURIComponent(runtime)}`;
}

export function patternCurriculumMetaKey(scope = {}) {
    const base = patternCodeDraftKey(scope);
    return base ? `${base}:curriculum-exploration-meta` : null;
}

/**
 * Durable metadata JSON stored alongside the raw draft text key.
 * Never contains draftText (raw draft lives at patternCodeDraftKey), patternName string,
 * revealedLabel, last run result or runInFlight transient flag.
 */
export function serializeCurriculumMeta(state) {
    const durable = {
        schemaVersion: 1,
        scope: {
            levelId: state.levelId,
            revisionId: state.revisionId,
            runtimeId: state.runtimeId,
        },
        scenarioId: state.scenarioId,
        stepId: state.stepId,
        hintTiers: [...state.hintTiers],
        selectedOptionId: state.selectedOptionId,
        selectedForceTag: state.selectedForceTag,
        justificationDraft: state.justificationDraft,
        justificationAccepted: Boolean(state.justificationAccepted),
        patternNameVisible: Boolean(state.justificationAccepted && state.patternNameVisible),
    };
    return JSON.stringify(durable);
}

function normalizeHintTiers(tiers, knownHintTiers) {
    const set = new Set(Array.isArray(tiers) ? tiers : []);
    return knownHintTiers.filter((t) => set.has(t));
}

/**
 * Pure hydration from persisted strings (caller supplies localStorage strings).
 * Scope (levelId/revisionId/runtimeId) is verified against meta.scope so a draft from another
 * problem revision or runtime never merges its explanation/step state into this problem.
 */
export function hydrateCurriculumSession({
    rawDraft = null,
    metaJson = null,
    scope = {},
    starterSource = '',
    knownHintTiers,
    defaultScenarioId = CROSS_DOMAIN_SCENARIOS[0].scenarioId,
} = {}) {
    if (!Array.isArray(knownHintTiers) || knownHintTiers.length === 0) {
        throw new TypeError('knownHintTiers array from real hint domain is required');
    }
    const defaultScenario = scenarioOrThrow(defaultScenarioId);
    const levelId = scope.levelId !== undefined ? String(scope.levelId) : '62';
    const revisionId = scope.revisionId !== undefined && scope.revisionId !== null ? String(scope.revisionId) : 'unknown';
    const runtimeId = typeof scope.runtimeId === 'string' && scope.runtimeId ? scope.runtimeId : 'javascript';

    const draftRestored = typeof rawDraft === 'string';
    const baseDraft = draftRestored ? rawDraft : String(starterSource ?? '');
    let state = createCurriculumSession({
        scenarioId: defaultScenario.scenarioId,
        levelId,
        revisionId,
        runtimeId,
        draftText: baseDraft,
    });

    const summaryBase = {
        draftRestored,
        metaRestored: false,
        usedStarterFallback: !draftRestored,
        rejectionCode: null,
        scopeMatched: true,
        transientRunInFlightRestored: false,
    };

    if (metaJson === null || metaJson === undefined || metaJson === '') {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_ABSENT' } };
    }
    let meta;
    try {
        meta = JSON.parse(String(metaJson));
    } catch {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_JSON_INVALID' } };
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || meta.schemaVersion !== 1) {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_META_SCHEMA_MISMATCH' } };
    }
    const ms = meta.scope || {};
    if (String(ms.levelId) !== levelId || String(ms.revisionId) !== revisionId || String(ms.runtimeId) !== runtimeId) {
        return { state, restored: { ...summaryBase, rejectionCode: 'DRAFT_SCOPE_MISMATCH', scopeMatched: false } };
    }

    const scenario = SCENARIO_BY_ID.get(meta.scenarioId) || defaultScenario;
    state.scenarioId = scenario.scenarioId;
    if (PATTERN_CURRICULUM_STEPS.includes(meta.stepId)) state.stepId = meta.stepId;
    state.hintTiers = normalizeHintTiers(meta.hintTiers, knownHintTiers);
    if (scenario.options.some((o) => o.optionId === meta.selectedOptionId)) state.selectedOptionId = meta.selectedOptionId;
    if (scenario.forceTagOptions.some((f) => f.tag === meta.selectedForceTag)) state.selectedForceTag = meta.selectedForceTag;
    state.justificationDraft = typeof meta.justificationDraft === 'string' ? meta.justificationDraft.slice(0, MAX_JUSTIFICATION_CHARS) : '';

    const accepted = meta.justificationAccepted === true;
    const visible = accepted && meta.patternNameVisible === true;
    state.justificationAccepted = accepted;
    state.patternNameVisible = visible;
    state.patternName = visible ? scenario.patternName : null;
    state.revealedLabel = visible ? scenario.revealLabel : null;
    state.lastChoiceCorrect = accepted ? state.selectedOptionId === scenario.correctOptionId : null;
    state.runInFlight = false;

    return {
        state,
        restored: {
            ...summaryBase,
            metaRestored: true,
        },
    };
}

export const CURRICULUM_DRAFT_PERSISTENCE_CONTRACT = deepFreeze({
    rawDraftStorageKey: 'patternCodeDraftKey(scope) — exact gameCodeDraftKey format (codenavi:game:code:draft:v2:...:runtime:...), value is raw source string (same convention as writeGameDraft)',
    metaStorageKey: 'patternCurriculumMetaKey(scope) — patternCodeDraftKey(scope) + ":curriculum-exploration-meta"',
    persistedFields: [
        'draftText (raw code key)',
        'scope {levelId, revisionId, runtimeId}',
        'scenarioId',
        'stepId',
        'hintTiers (opened hint tiers from real hint panel)',
        'selectedOptionId',
        'selectedForceTag',
        'justificationDraft',
        'justificationAccepted',
        'patternNameVisible (only true when justificationAccepted === true)',
    ],
    notPersistedFields: [
        'runInFlight (transient in-flight flag — always reset to false on hydrate; reload never auto-reruns)',
        'last execution preview / last verdict record (re-fetched only when learner presses Run or Submit after reload)',
        'patternName and revealedLabel strings (never written to localStorage meta; derived from scenario bank on hydrate only when justificationAccepted && patternNameVisible)',
    ],
    clientLocalStorageTrustNoteVi: 'localStorage là kho phía trình duyệt do người dùng kiểm soát; model đảm bảo tính nhất quán nội tại (patternNameVisible chỉ bật khi justificationAccepted đã được chấm đạt) chứ không phải cơ chế bảo mật chống học viên sửa tay storage của chính mình.',
});
