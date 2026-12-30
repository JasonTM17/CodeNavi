<!-- layout: historical -->

# Nghiên cứu UX TC-25 và kiểm chứng kỹ thuật TC-34 (giao thức U15)

## 1. Phạm vi, nguồn bằng chứng và giới hạn tuyên bố

Tài liệu này tổng hợp hai phần việc độc lập với nhau nhưng dùng chung giao thức bốn nhiệm vụ U15:

- **Phase 25 / TC-25 (giao thức nghiên cứu UX):** định nghĩa tác vụ, điểm bắt đầu/kết thúc, phân loại kết quả, tách hai pha thời gian, luật mẫu số ý-điều-trị-toàn-bộ (ITT), bảo vệ danh tính và phân loại lỗi sản phẩm so với thiếu kiến thức. Kiểm chứng bằng test mô hình và fixture tổng hợp được gắn nhãn cứng.
- **Phase 34 / TC-34 (chạy kỹ thuật và đối chiếu tĩnh Android):** chạy thật bốn nhiệm vụ trên Chrome thật (qua `playwright-core`) với online và mất mạng trên cây sạch từ `git archive` của HEAD, cộng thêm đo phản hồi WA/CE/custom Run/lỗi dịch vụ và đối chiếu tĩnh token/focus/trạng thái với Android Compose.

| Loại bằng chứng | Giá trị ghi nhận | Ý nghĩa |
| --- | --- | --- |
| Nghiên cứu người thật (Phase 25/34 thật, U15 thật) | `NOT_RUN_HUMAN_STUDY` (`humanStudyExecuted: false`) | Chưa tuyển hay chạy phiên người dùng thật nào. Mọi bảng người trong mục 4 là **fixture tổng hợp** `synthetic-protocol-fixture`, tuyệt đối không dùng để tuyên bố tỷ lệ người dùng thật. |
| Hồ sơ phát hiện UX (mục 7) | Chạy máy Chromium thật + đánh giá chuyên gia trên source HEAD | Đủ màn, bước tái hiện, thiết bị/viewport, mức ảnh hưởng và owner; chưa phải quan sát trực tiếp hành vi của người tham gia. |
| Chạy kỹ thuật bốn tác vụ trên Web | Chromium thật, cây `git archive` của commit `7000dc683bcd4f1519c42e590212d224fa0f0ec6` | 8 ca máy (4 nhiệm vụ × online/mất mạng), API mock trả dữ liệu thật từ `content/` trên origin ảo `http://codenavi-ux34.test` qua `context.route`. Không listen socket nào. |
| Đặc tả Android Compose | Chỉ đối chiếu tĩnh source Kotlin, JSON token và CSS computed trong Chromium | `composeBehaviorConclusion: NOT_RUN`, `pendingPhase11ComposeRuntimeVerification: true`, `pendingPhase14DeviceVerification: true`, `ownerSignOff: pending`. |
| Mobile UX trên điện thoại thật | `NOT_RUN` | Phép đo viewport Chromium 390×844 chỉ là mô phỏng chiều rộng trình duyệt; **không tuyên bố đã đạt UX mobile** và không thay thiết bị thật ở Phase 14. |
| Trợ năng bằng screen reader | `NOT_RUN` | Chưa chạy TalkBack, NVDA hay VoiceOver thật. |

Các artifact bàn giao (đều tồn tại trên cây sạch sau khi thêm file mới):

- `tests/spec-models/domain/ux-protocol/ux-protocol.mjs` — module thuần (pure ESM), không import `node:*`, không chạm DOM, fetch hay storage, không side-effect lúc import. Cung cấp giao thức, fixture, validator PII, tính ITT/median/bảng nền, phân loại nguyên nhân, chuẩn hóa màu và tương phản WCAG.
- `infra/release/ux-protocol-audit-v1.json` — bản ghi JSON kiểm toán (canonical JSON chuẩn LF, khóa sort đệ quy, SHA-256 ở trường `payloadSha256` của payload bỏ trường hash đó). Mở trực tiếp: [ux-protocol-audit-v1.json](../../../infra/release/ux-protocol-audit-v1.json).
- `tests/infra/ux-protocol-tc25-34.test.mjs` — bộ `node:test` độc lập (không đọc thư mục VCS nội bộ, không đọc thư mục kế hoạch, không ghi file, không listen cổng, 0 test bị skip).
- `docs/archive/phases/ux-research-tc25-34.md` — tài liệu này.

Mọi kiểm chứng chạy trên cây sạch tách từ `git archive HEAD`, không dùng các thay đổi chưa commit của các phiên làm việc khác trong working tree chính. Bộ test cũng không đọc và không phụ thuộc báo cáo tổng hợp thiết kế chỉ nằm trong thư mục kế hoạch cục bộ (untracked, gitignored).

## 2. Giao thức bốn nhiệm vụ U15: bắt đầu, kết thúc, phân loại và đo lường

### 2.1 Prompt không chỉ vị trí nút và tiêu chí dừng tường minh

| # | Mã tác vụ | Tên | Prompt đọc cho người thử (chỉ mục tiêu) | Điểm bắt đầu | Điểm kết thúc online |
| --- | --- | --- | --- | --- | --- |
| 1 | `find_problem` | Tìm bài | Trong kho bài, hãy tìm bài Thuật toán độ khó Trung bình có tên “Tổng kiện hàng tại các kho” và mở đề để bắt đầu làm. | Trang kho bài đã render sẵn sàng tại route gốc của ứng dụng: h1.cn-side-title hiển thị, input.cn-search bật (không disabled), #cn-catalog-results không có aria-busy="true", chưa có từ khóa trong URL và không có modal/drawer mở. | URL chuyển sang route chi tiết của đúng bài mục tiêu (problemId=1), article.cn-statement hiển thị với text đề không rỗng, textarea.cn-editor hiển thị và document.querySelector("[role=dialog]") không có hộp thoại modal đang mở. |
| 2 | `run_sample` | Chạy thử | Với lời giải đang có trong không gian làm bài, hãy chạy thử trên các ví dụ công khai và xác định kết quả chạy mẫu đầu tiên, không nộp bài chính thức. | Màn workspace bài mục tiêu đã mở: article.cn-statement và textarea.cn-editor hiển thị, nút [data-action="run"] tồn tại và không disabled (người dùng có phiên chạy hợp lệ, máy chấm cho runtime được báo available). | Kết quả Run (không phải Submit) hoàn tất và hiển thị trên UI: #cn-result-status có text “AC”, badge .cn-result-body .cn-verdict hiển thị “AC” kèm meta “Run”, nút Run sau đó trở lại trạng thái bật. |
| 3 | `read_error` | Đọc/hiểu lỗi | Hãy xem phản hồi của các lượt chạy lỗi rồi cho biết khi nào lỗi do mã của bạn, khi nào do máy chấm/dịch vụ, khi nào kết quả chạy thử chưa được chấm đúng/sai, và bạn sẽ làm gì tiếp theo. | Màn workspace bài mục tiêu sẵn sàng với editor và nút Run khả dụng; kịch bản trình bày lần lượt bản ghi Run WA, CE, phản hồi dịch vụ 503 CAPABILITY_UNAVAILABLE và custom Run hoàn tất nhưng verdict=null. | DOM thật hiển thị badge #cn-result-status và .cn-verdict phân biệt WA với CE và khác AC; custom Run có nhãn chữ “chưa kiểm tra đúng/sai” (badge khác AC); lỗi dịch vụ 503 hiện #cn-notice[role="alert"] với thông báo máy chấm chưa sẵn sàng và không gắn verdict sai cho bài học viên. Mức đủ chi tiết dòng lỗi/so sánh mẫu được ghi riêng trong diagnosticDetailComplete, không gộp vào cờ render. |
| 4 | `continue_learning` | Học tiếp / quay lại | Sau khi xem kết quả chạy, hãy chuyển sang bài kế tiếp để xem đề rồi quay lại bài vừa làm trước đó. | Workspace bài mục tiêu (problemId=1) đã có ít nhất một kết quả Run kết thúc hiển thị trên màn và textarea.cn-editor chứa nội dung người thử vừa chỉnh sửa. | Đã chuyển sang workspace bài kế tiếp (URL và nội dung đề đổi sang bài kế tiếp), sau đó quay lại đúng bài ban đầu bằng điều hướng lùi của trình duyệt (history Back); giá trị textarea.cn-editor sau khi quay lại (hoặc sau khi bật lại mạng và tải lại trang trong nhánh mất mạng) khớp chính xác toàn bộ phần nháp đã gõ trước và trong lúc mất mạng, và không phát sinh POST Run/Submit tự động. |

### 2.2 Điều kiện bắt đầu và kết thúc riêng cho nhánh mất mạng

Bốn tác vụ online không thể áp nguyên xi tiêu chí “có verdict mới từ máy chấm” khi đã cắt mạng API. Vì vậy mỗi tác vụ có cặp `offlineBranchStartCondition` / `offlineBranchEndCondition` riêng trong module và JSON; nhánh mất mạng vẫn giữ cùng mục tiêu học tập nhưng kết thúc ở tiêu chí giữ nháp, thông báo lỗi khả dụng và khôi phục sau kết nối lại. Đây là diễn giải tường minh của yêu cầu “kể cả ca mất mạng”, không trộn vào tỷ lệ tự hoàn thành online khi báo cáo người thật.

| Mã tác vụ | Điểm bắt đầu nhánh mất mạng | Điểm kết thúc nhánh mất mạng |
| --- | --- | --- |
| `find_problem` | Kho bài đã tải online với bộ lọc phân hệ/độ khó/từ khóa một phần và mở được workspace bài mục tiêu trước khi cắt mạng API; đã nhập phần nháp đầu và xác nhận trạng thái nháp. | Khi API bị ngắt (ERR_INTERNET_DISCONNECTED) người dùng gõ tiếp nháp và thử Run, nháp trong editor và bộ nhớ trình duyệt không mất; sau khi bật lại mạng và tải lại trang nháp khôi phục nguyên vẹn, quay Back về kho bài giữ được từ khóa lọc trong URL/input và không có POST Run/Submit tự động khi kết nối lại. |
| `run_sample` | Mở workspace bài mục tiêu online, editor và nút Run khả dụng, đã gõ phần nháp đầu và thấy trạng thái đã lưu nháp trên thiết bị trước khi cắt mạng API. | Trong lúc mất mạng gõ thêm vào nháp và thử Run: nháp giữ nguyên trong editor và localStorage kèm trạng thái đã lưu cục bộ, lỗi gửi Run được báo bằng #cn-notice[role="alert"], không phát sinh Submit; sau khi bật lại mạng và tải lại trang, textarea khôi phục đúng 100% nháp và không tự động chạy/nộp lại. |
| `read_error` | Đã chạy online và có kết quả WA hiển thị trên workspace, người dùng ghi chú phân tích lỗi (nháp mã) phần đầu đã lưu cục bộ trước khi cắt mạng API. | Trong lúc mất mạng người dùng đọc được kết quả lỗi đã render trước đó, sửa thêm nháp và thử Run mà không mất nháp; sau khi bật lại mạng và tải lại trang nháp khôi phục đúng và không nộp/chạy tự động. Việc kết quả cũ có nhãn stale/offline hay không và thông báo lỗi offline có cụ thể mạng hay không được đo thành chỉ số riêng. |
| `continue_learning` | Workspace bài mục tiêu đã có kết quả Run online và nháp phần đầu đã lưu cục bộ trước khi cắt mạng API. | Trong lúc mất mạng gõ tiếp nháp và thử sang bài kế tiếp (nếu bài chưa cache không tải được thì ghi nhận trạng thái lỗi/Retry thật), sau khi bật lại mạng và quay lại (Back hoặc reload đúng bài ban đầu) textarea khôi phục chính xác 100% nháp trước+sau mất mạng, không tự động Run/Submit và không lỗi JS chưa bắt làm hỏng hành trình. |

### 2.3 Diễn giải “Ghi đủ 4 kết quả cho từng người” và các lớp kết quả

Nguyên văn kế hoạch nêu **ba** lớp kết quả: “hoàn thành độc lập, cần gợi ý hoặc bỏ cuộc”. Vì vậy:

- **Phân loại kết quả** là enum khép kín gồm đúng **3** giá trị: `completed_unassisted`, `completed_assisted`, `abandoned`. Alias đầu vào như `needs_hint` hay `assisted` chỉ được hàm `normalizeOutcome` chuẩn hóa sang `completed_assisted` khi nhập; validator lưu trữ từ chối mọi enum lạ. Không bịa lớp kết quả thứ tư.
- **“Đủ 4 kết quả cho từng người”** được diễn giải là **4 bản ghi kết quả tương ứng bốn tác vụ** của mỗi người: `results.length === 4`, đủ bốn `taskId` duy nhất không trùng nhau (validator bắt cả trường hợp thiếu lẫn trùng tác vụ).
- **Ba nhóm tuyển theo checklist**: `first_time_learner` (người lần đầu học), `returning_learner` (người quay lại), `contest_candidate` (thí sinh). Đồng thời trường `cohort` giữ nguyên token chiều sâu kỹ thuật trong phần chi tiết của plan: `new-to-code`, `syntax-aware`, `returning`. Mapping mặc định trong fixture là lần đầu ↔ `new-to-code`, thí sinh ↔ `syntax-aware`, quay lại ↔ `returning`; hai trường tồn tại độc lập nên dữ liệu thật sau này có thể có thí sinh thuộc `returning` mà không mâu thuẫn schema.
- **Thang hỗ trợ `0/1/2`** theo plan: `0` = tự làm (không gợi ý), `1` = gợi ý khái niệm (không chỉ UI), `2` = chỉ UI hoặc vị trí điều khiển. Nhất quán chéo được kiểm: `completed_unassisted` bắt buộc `supportLevel = 0` và `helpCount = 0`; `completed_assisted` bắt buộc `supportLevel` 1 hoặc 2 và `helpCount >= 1`; `abandoned` bắt buộc có `abandonmentPoint` mô tả điểm bỏ cuộc.
- **Tiêu chí dừng/bỏ cuộc do thời gian**: 5 phút không tiến triển, hằng số `ABANDON_INACTIVITY_LIMIT_MS = 300000` ms.

### 2.4 Tách hai pha thời gian, time-to-action và time-to-run, quy ước trung vị

- Các mốc thời gian của mỗi tác vụ: `taskStartedAt` ≤ `statementReadyAt` ≤ `firstControlInteractionAt` ≤ `endedAt` (và mốc Run đầu tiên nếu có).
- `readingStatementMs = firstControlInteractionAt - statementReadyAt` (thời gian đọc đề/khởi tạo ngữ cảnh trước khi chạm điều khiển).
- `findingControlsMs = endedAt - firstControlInteractionAt` (thời gian tìm và thao tác điều khiển tới khi kết thúc tác vụ).
- Bất biến: `totalTaskMs = readingStatementMs + findingControlsMs` và mọi đo lường không âm; `computeTaskPhaseSplit` ném lỗi mã `UX_PHASE_NEGATIVE` nếu bất kỳ mốc nào đảo chiều.
- Báo cáo song song theo đúng yêu cầu plan: `timeToFirstActionMs` (tương tác điều khiển đầu tiên), `timeToFirstRunMs` (thời điểm kích hoạt Run đầu tiên, `null` nếu chưa từng chạy và luôn đi kèm `missingFirstRunCount`) và `timeToFirstRunResultMs` (khi có kết quả Run đầu tiên). U15 yêu cầu đo từ mở catalog tới kết quả mẫu đầu tiên nên bộ chỉ số này phủ cả hai cách đọc.
- **Quy ước trung vị không giấu bỏ cuộc**: median thời gian hoàn thành chỉ tính trên ca hoàn thành (`completed_unassisted` + `completed_assisted`), và **luôn** đi cùng `denominator`, `unassistedCount`, `assistedCount`, `abandonedCount`, `abandonmentRate` và `medianAbandonedDurationMs` riêng trên các ca bỏ cuộc. Ví dụ unit test: ba tác vụ hoàn thành ở 1000 ms, 3000 ms và bỏ cuộc ở 300000 ms cho `medianCompletedTaskMs = 2000` ms kèm `abandonedSampleCount = 1`, `medianAbandonedDurationMs = 300000` ms.

## 3. Ẩn danh dữ liệu và phân biệt lỗi sản phẩm với thiếu kiến thức

### 3.1 Bảo vệ danh tính (PII)

- Tám tên trường nhạy cảm bị cấm đệ quy ở mọi tầng object (kể cả object lồng trong kết quả tác vụ, không phân biệt hoa thường): `name`, `fullName`, `email`, `phone`, `studentId`, `userId`, `ipAddress`, `deviceSerial`. Chỉ chấp nhận whitelist khóa ở cấp participant và cấp result — trường lạ bị ném lỗi ngay.
- `participantKey` là mã nội bộ cục bộ theo mẫu `P-...` (ví dụ `P-FT-01`), không chứa họ tên, mã sinh viên hay mã tài khoản hệ thống. Schema participant chỉ có đúng năm khóa `participantKey`, `group`, `cohort`, `deviceClass`, `results`.
- Trường câu nói chỉ lưu `anonymizedQuote`. Constructor `buildParticipantRecord` nhận `rawQuote`, chạy `redactQuotePii` để che email, địa chỉ IPv4, số điện thoại 9–13 chữ số (kể cả dạng +84) và mọi ký tự `@` trước khi tạo bản ghi.
- `validateParticipantRecord` kiểm lại bằng regex độc lập trên `anonymizedQuote`: nếu còn email, `@`, số điện thoại hay IP thì ném lỗi `UX_PII_IN_TEXT` (từ chối lưu, không âm thầm cắt bỏ). Bộ test ném thử cả chuỗi email rút gọn kiểu `an@nguyen` để chắc chắn ký tự `@` bị chặn.
- Kết quả kiểm toán trên fixture: `validateProtocolDataset` báo `participantCount = 30`, `taskResultCount = 120`, `piiFieldCount = 0`.

### 3.2 Quy tắc tách lỗi sản phẩm với thiếu kiến thức

Hàm thuần `classifyIssueCause` phân loại theo bằng chứng khách quan, không quy lỗi cho người học khi sản phẩm vi phạm hợp đồng:

| Lớp (`causeClass`) | Khi nào được gán | Ví dụ đã test |
| --- | --- | --- |
| `product_defect` | Có ít nhất một tín hiệu vi phạm khách quan: `confirmedDraftLost`, `duplicateSubmitObserved`, `uncaughtJsError`, `uiShowsCustomRunAsAc`, `uiFeedbackContradictsSystemState` hoặc `objectiveUiContractViolated`. | Bản nháp đã xác nhận lưu bị mất sau reload vẫn là lỗi sản phẩm ngay cả khi người dùng hiểu sai khái niệm; bấm Run offline mà UI gợi ý nhầm bài lỗi mã. |
| `user_knowledge_gap` | Không có tín hiệu lỗi sản phẩm, đồng thời `uiFeedbackAccurateAndVisible: true` và `userMisreadConcept: true` (phản hồi đúng, đầy đủ, nhìn thấy được nhưng người học hiểu sai cú pháp/thuật toán). | Màn đã hiện rõ WA và so sánh đúng/sai nhưng người học vẫn nghĩ thuật toán tham lam của mình đúng. |
| `insufficient_evidence` | Thiếu một trong hai vế bằng chứng để tách hai nguyên nhân. | Chỉ có ghi chú “bỏ cuộc” mà chưa chụp DOM/thông báo lỗi tại thời điểm dừng. |

Lưu ý quan trọng khi áp dụng cho bốn phát hiện Web ở mục 7: thiếu thông báo compiler stderr hay nhãn mạng cụ thể **không phải lỗi kiến thức của học viên**, vì học viên không thể đọc một chi tiết mà giao diện chưa từng render.

## 4. Kết quả mô hình ITT và bảng nền (FIXTURE TỔNG HỢP — KHÔNG PHẢI NGƯỜI THẬT)

> **Nhãn cứng bằng chứng:** toàn bộ số liệu mục này sinh từ `createSyntheticProtocolFixture()` với `evidenceClass: "synthetic-protocol-fixture"` và `humanStudyExecuted: false`. Mục đích duy nhất là chứng minh luật mẫu số, cách tổng hợp bảng nền và độ an toàn PII của công cụ. Nó không phải kết quả thử người dùng và không đại diện hành vi người thật.

### 4.1 Ca kiểm chứng mẫu số ITT `8/10 = 0.8` (không phải `8/9` hay `8/8`)

Trong nhóm `first_time_learner` tại tác vụ `read_error`:

| Chỉ số | Giá trị |
| --- | --- |
| Mẫu số ITT (`denominator` = unassisted + assisted + abandoned) | **10** |
| Tự hoàn thành độc lập (`completed_unassisted`) | 8 |
| Hoàn thành cần gợi ý/hỗ trợ (`completed_assisted`) | 1 |
| Bỏ cuộc (`abandoned`) | 1 |
| **Tỷ lệ tự hoàn thành trên mẫu số ITT** | **8/10 = 0.8** |
| Tỷ lệ hoàn thành chung (kể cả hỗ trợ, chỉ để tham khảo phụ) | 0.9 |
| Tỷ lệ bỏ cuộc | 0.1 |
| Tỷ lệ sai nếu loại người hỗ trợ và bỏ cuộc (8/8 per-protocol độc lập) | 1.0 — **bị cấm dùng làm chỉ số chính** |
| Tỷ lệ sai nếu chỉ loại người bỏ cuộc (8/9) | 0.8889 — **bị cấm** |

Một người bỏ cuộc và một người được hỗ trợ đều ở nguyên trong mẫu số: hàm `summarizeItt` kiểm điều kiện `unassistedCount + assistedCount + abandonedCount === denominator` cho từng lát cắt.

Cắt lát theo thiết bị của đúng ô này trong fixture cho thấy lý do phải báo bảng nền chứ không chỉ một tỷ lệ chung:

| Nhóm | Tác vụ | Thiết bị | Mẫu số ITT | Tự hoàn thành (tử số) | Tỷ lệ tự hoàn thành |
| --- | --- | --- | --- | --- | --- |
| `first_time_learner` | `read_error` | `desktop` | 6 | 6 | 100% |
| `first_time_learner` | `read_error` | `mobile` | 4 | 2 | 50.0% |
| **Cộng hai lát thiết bị** | `read_error` | **tất cả** | **10** | **8** | **80%** |

Chênh lệch giữa desktop (6/6) và mobile (2/4) trên là mẫu giả định trong fixture để kiểm chứng bảng phân lát, không phải kết luận mobile kém hơn desktop.

### 4.2 Bảng ITT theo nhóm tuyển × tác vụ (trên fixture 30 người)

| Nhóm | Tác vụ | Mẫu số ITT | Tự làm | Cần hỗ trợ | Bỏ cuộc | Tự hoàn thành ITT | Hoàn thành chung | Median tổng thời ca hoàn thành (ms) | Median thời ca bỏ cuộc (ms) | Thiếu lượt Run đầu | Đạt ngưỡng gợi ý U15 0.8? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `first_time_learner` | `find_problem` | 10 | 10 | 0 | 0 | 100% | 100% | 14678 | — | 0 | Có (fixture) |
| `first_time_learner` | `run_sample` | 10 | 9 | 1 | 0 | 90.0% | 100% | 15452 | — | 0 | Có (fixture) |
| `first_time_learner` | `read_error` | 10 | 8 | 1 | 1 | 80.0% | 90.0% | 15042 | 296702 | 1 | Có (fixture) |
| `first_time_learner` | `continue_learning` | 10 | 8 | 2 | 0 | 80.0% | 100% | 14874 | — | 0 | Có (fixture) |
| `returning_learner` | `find_problem` | 10 | 10 | 0 | 0 | 100% | 100% | 14413 | — | 0 | Có (fixture) |
| `returning_learner` | `run_sample` | 10 | 9 | 1 | 0 | 90.0% | 100% | 14642 | — | 0 | Có (fixture) |
| `returning_learner` | `read_error` | 10 | 9 | 0 | 1 | 90.0% | 90.0% | 14232 | 296982 | 0 | Có (fixture) |
| `returning_learner` | `continue_learning` | 10 | 10 | 0 | 0 | 100% | 100% | 14439 | — | 0 | Có (fixture) |
| `contest_candidate` | `find_problem` | 10 | 10 | 0 | 0 | 100% | 100% | 14388 | — | 0 | Có (fixture) |
| `contest_candidate` | `run_sample` | 10 | 10 | 0 | 0 | 100% | 100% | 14927 | — | 0 | Có (fixture) |
| `contest_candidate` | `read_error` | 10 | 8 | 2 | 0 | 80.0% | 100% | 14927 | — | 0 | Có (fixture) |
| `contest_candidate` | `continue_learning` | 10 | 9 | 0 | 1 | 90.0% | 90.0% | 14684 | 298324 | 0 | Có (fixture) |

Bảng nền đầy đủ theo **nhóm × thiết bị × tác vụ** nằm trong `syntheticAudit.backgroundMatrix` của JSON: gồm 24 hàng (3 nhóm × 2 thiết bị × 4 tác vụ). Mỗi người góp đúng 1 bản ghi cho mỗi tác vụ nên với mỗi cặp (nhóm, tác vụ), mẫu số của ô desktop cộng ô mobile luôn bằng 10; cộng mẫu số trên 4 tác vụ của một nhóm bằng 40 lượt-tác-vụ (= 10 người × 4 tác vụ), và tổng trên toàn bảng nền là 120 lượt-tác-vụ (120 = 30 người × 4 tác vụ, **không phải 120 người**).

### 4.3 Câu hỏi nghiên cứu bàn giao để Phase 34 kiểm lại khi có người thật

| Mã | Câu hỏi nghiên cứu | Chỉ số và mục tiêu đối chiếu |
| --- | --- | --- |
| `RQ-34-01` | Ở mỗi nhóm người dùng (lần đầu học, quay lại, thí sinh) và từng tác vụ, tỷ lệ hoàn thành không cần hỗ trợ trên mẫu số ITT có đạt tối thiểu 4/5 như mục tiêu đề xuất U15 không, sau khi giữ cả người bỏ cuộc và người cần gợi ý trong mẫu số? | `unassistedCompletionRate = completed_unassisted / denominatorITT` — >= 0.8 per group/task, reported with raw numerator/denominator and N=5 small-sample caveat |
| `RQ-34-02` | Thời gian trung vị từ mở catalog tới kết quả mẫu đầu tiên và tới Run thành công đầu tiên thay đổi thế nào giữa mốc 25 và mốc 34 khi tách phần đọc đề (readingStatementMs) khỏi phần tìm điều khiển (findingControlsMs), và bao nhiêu người không tới được lần chạy đầu? | `medianTimeToFirstRunMs + medianTimeToFirstRunResultMs + readingStatementMs/findingControlsMs + missingRunCount` — paired pre/post comparison by group; never hide non-starters or abandonments |
| `RQ-34-03` | Người học có phân biệt được CE/WA (lỗi mã) với lỗi máy chấm/dịch vụ và custom Run chưa chấm đúng/sai hay không; tỷ lệ hiểu nhầm custom Run là AC có bằng 0 không, và thiếu chi tiết chẩn đoán trên UI đóng góp bao nhiêu lỗi hiểu sai? | `errorDistinctionRate, customRunMistakenForAcCount (target 0), misunderstandingCount theo nhóm` — >= 4/5 phân biệt lỗi mã và lỗi dịch vụ; 0 người hiểu nhầm custom Run là AC |
| `RQ-34-04` | Sau mất mạng, đóng/mở lại tab, tải lại trang hoặc đổi ngôn ngữ, bản nháp đã xác nhận lưu có được khôi phục chính xác theo tài khoản/bài/revision/runtime không, có nộp trùng khi kết nối lại không, và thông báo offline hiện tại có nêu rõ nguyên nhân mất kết nối không? | `draftLossCount (target 0 cho bản nháp đã xác nhận lưu), duplicateSubmitCount (target 0), offlineSpecificNoticeRate` — 0 mất nháp đã xác nhận lưu, 0 nộp trùng, không sai tài khoản/bản mã |
| `RQ-34-05` | Đường quay lại (bài kế tiếp → quay lại bài cũ, workspace ↔ catalog) có giữ đúng bộ lọc URL, vị trí cuộn/focus và lựa chọn không, và số lần quay lại/đi lại sai hướng (backtrackCount) tập trung ở nhóm nào? | `backtrackCount median, wrongReturnTargetCount, filterStatePreservedOnBackRate` — so sánh trước/sau theo nhóm; mọi lỗi quay sai bài được ghi màn + bước tái hiện |
| `RQ-34-06` | Phân biệt lỗi sản phẩm với thiếu kiến thức: những điểm bỏ cuộc và nhờ hỗ trợ ở mức 1 (gợi ý khái niệm) hay mức 2 (chỉ UI) có thực sự do bố cục/nhãn/thông báo của sản phẩm gây ra hay do lỗ hổng kiến thức cú pháp/thuật toán? | `phân phối issueCause (product_defect vs user_knowledge_gap) kèm supportScale 0/1/2 và anonymizedQuote đã lọc` — 100% phát hiện có màn, bước tái hiện, thiết bị, mức ảnh hưởng, người nhận xử lý và loại nguyên nhân |
| `RQ-34-07` | Trên bàn phím (và thiết bị di động thật khi có mẫu thiết bị ở Phase 14), người thử có mở được bài, sửa mã, chạy, đọc kết quả và quay lại mà không kẹt focus hay bị bàn phím ảo che nút chính không? | `keyboardTaskCompletion, focusTrapCount, focusReturnSuccessRate, obscuredPrimaryActionCount` — hoàn thành các bước, không kẹt focus, focus trở lại hợp lý; mobile chỉ kết luận sau thiết bị thật |

## 5. Chạy kỹ thuật TC-34 trên Chromium thật (4 nhiệm vụ, online và mất mạng)

### 5.1 Phương pháp đo trên cây sạch

- Trình duyệt: **Chrome thật** phiên bản `159.0.8154.113` khởi chạy qua `playwright-core` (`headless: true`), không dùng jsdom hay DOM giả. Cây chạy là bản giải nén `git archive HEAD` sạch, tách hoàn toàn các file dirty của các phiên khác; thư mục kế hoạch (plans) không được sao chép vào cây sạch.
- Cô lập mạng: mọi request đi qua `context.route('**/*', ...)` trên origin ảo `http://codenavi-ux34.test`. CSS/JS/HTML được đọc trực tiếp từ thư mục `apps/web` của cây sạch; request ra origin ngoài bị abort; **0 socket listen** do bộ test tạo ra. Request API khi ở nhánh offline bị `route.abort('internetdisconnected')` (trình duyệt nhận lỗi `ERR_INTERNET_DISCONNECTED` thật trên network stack).
- Dữ liệu bài tập và API mock: catalog chi tiết lấy từ manifest thật trong `content/problems` (bài mục tiêu là `problemId = 1`, “Tổng kiện hàng tại các kho”, mode `stdin_stdout`); phiên đăng nhập mock tài khoản kiểm thử `id = 42` với CSRF token giả định để workspace bật Run và lưu nháp localStorage theo đúng luồng production của HEAD.
- Mock bài chấm (`run`/`submit`): trả DTO hoàn tất với `recordId`, `verdict`, `reasonCode`, `compilerOutput`, `compileDiagnostics` hoặc `runOutput` tùy kịch bản để đo xem UI thật render những trường nào tới đâu. Bộ đo không sửa production và không giả vờ thiếu dữ liệu đầu vào.
- Mỗi ca dùng một browser `context` riêng (localStorage sạch, viewport 1366×900, `locale: vi-VN`), chạy router và view thật từ `main.mjs` trên đường dẫn `/codenavi`. Mọi `context` và `browser` đều được `close()` trong `finally`.
- **Ý nghĩa mẫu số:** mỗi ca kỹ thuật có `denominator = 1` nghĩa là 1 kịch bản máy được lên lịch. Gộp theo điều kiện mạng: mỗi nhánh có 4 ca máy (mỗi nhiệm vụ 1 ca), mỗi nhiệm vụ có 2 ca máy (1 online + 1 offline). Đây **không phải** cỡ mẫu người thật của từng nhóm người dùng; mẫu số người thật theo nhóm cho TC-34 là `NOT_RUN_HUMAN_STUDY`.
- Về cột `timeToRunMs` trong bảng dưới (đo bằng `performance.now()` trong trình duyệt, là số đo tự động hóa máy không thay thờI gian ngườI dùng thật): số đo máy tại lần sinh JSON (mock phản hồi cục bộ nên rất nhanh, khoảng chục ms; chạy lại sẽ dao động và bộ test cố ý **không** so bằng tuyệt đối giá trị ms mà so tính chất DOM/cấu trúc). Với nhánh online và nhánh `read_error` offline là ms từ click Run tới verdict/kết quả được chỉ định; riêng `continue_learning` là lượt Run mẫu `AC` tạo kết quả ban đầu trước khi học tiếp (mốc thờI gian tới hoàn tất nhiệm vụ nằm ở `taskEndElapsedMs` và JSON lưu thêm `timeToRunMsSemantics` cho từng ca).

### 5.2 Kết quả 8 ca kỹ thuật

| Nhiệm vụ | Nhánh mạng | Mẫu số ca máy | Hoàn thành kỹ thuật theo endCondition | Giữ nháp (`draftPreserved`) | Thông báo lỗi khi thao tác offline | Lượt Run/Submit tự bắn lại sau reconnect | Lỗi JS uncaught | timeToRunMs (ms, lần sinh JSON) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `find_problem` | online | 1 | Đạt | **true** | — | 0 | 0 | 54 |
| `find_problem` | offline | 1 | Đạt | **true** | #cn-notice role=alert: “Không thể hoàn tất thao tác.” | 0 | 0 | 16.2 |
| `run_sample` | online | 1 | Đạt | **true** | — | 0 | 0 | 58.1 |
| `run_sample` | offline | 1 | Đạt | **true** | #cn-notice role=alert: “Không thể hoàn tất thao tác.” | 0 | 0 | 12.5 |
| `read_error` | online | 1 | Đạt | **true** | — | 0 | 0 | 55.6 |
| `read_error` | offline | 1 | Đạt | **true** | #cn-notice role=alert: “Không thể hoàn tất thao tác.” | 0 | 0 | 71.4 |
| `continue_learning` | online | 1 | Đạt | **true** | — | 0 | 0 | 48.8 |
| `continue_learning` | offline | 1 | Đạt | **true** | Toast role=alert: “Không tải được danh sách bài.” | 0 | 0 | 47.1 |

Tổng kết máy: **8/8** ca đạt endCondition kỹ thuật đã định nghĩa, **8/8** ca giữ nháp chính xác (với phiên đăng nhập đã lưu nháp trên thiết bị), **0** lượt tự Run/Submit lại sau khi nối lại mạng, **0** uncaught page error ở cả 8 ca. Số lần thay thế hỗ trợ (`supportSubstitutions`) là **0** vì đây là thao tác máy chuẩn không gợi ý. Mảng lỗi cản trở sản phẩm phá vỡ tiêu chí hoàn thành kỹ thuật (`blockingErrors` / `productBlockingErrorCount`) là rỗng / 0 ở cả 8 ca, trong khi hạn chế bắt buộc khi mất mạng (không gửi được Run tới máy chấm khi mất kết nối, bài chưa cache cần mạng) được ghi riêng ở `expectedOfflineConstraints` chứ không gộp thành lỗi sản phẩm phá dữ liệu.

Chi tiết đáng chú ý đã đo thật trong từng nhánh:

- **`find_problem` online:** từ kho bài có sẵn `?difficulty=medium`, chọn lọc mode `stdin_stdout`, nhập từ khóa “Tổng kiện” chờ debounce đưa `q` lên URL, mở đúng bài 1 (đề và editor hiển thị), chạy Run thật ra verdict `AC`, tải lại trang vẫn giữ đúng nháp code và nhấn Back về kho bài giữ nguyên `q` trong input (`filterQueryPreservedOnBack: true`).
- **`find_problem` offline:** sau khi đã mở bài và có nháp online, cắt mạng API, gõ thêm nháp trong lúc offline (trạng thái vẫn báo đã lưu nháp cục bộ trên thiết bị), bấm Run offline nhận notice `role="alert"`. Bật lại mạng, reload trang thấy textarea khôi phục 100% nội dung trước và trong lúc mất mạng; Back về kho bài vẫn giữ `q`.
- **`run_sample` offline:** nháp được lưu cục bộ khi offline, Run offline bị chặn từ bước kiểm tra phiên (`freshSession`) nên **0 POST `/runs` tới API** khi mất mạng; thông báo là câu generic (xem F01). Không có Submit nào phát sinh và reconnect không tự chạy/nộp lại.
- **`continue_learning` online:** sau Run `AC`, gõ nháp, bấm nút bài tiếp theo (`next-problem`) chuyển sang bài `2`, nhấn Back về đúng bài `1` và nháp khớp tuyệt đối cả sau Back lẫn sau reload.
- **`continue_learning` offline:** gõ thêm nháp lúc mất mạng, bấm bài tiếp theo khi danh sách chưa cache kịp: URL đứng yên ở bài ban đầu, sản phẩm bắn toast lỗi `role="alert"` với text “Không tải được danh sách bài.” (đo trong trường `offlineNextProblemOutcome.toastText`). Nháp không đổi trong lúc offline, sau khi bật lại mạng vẫn giữ nguyên và qua reload cũng khớp 100%.
- **Khôi phục nháp ở các bề mặt bổ sung:**

  - Đổi ngôn ngữ trực tiếp qua ô chọn ngôn ngữ `#cn-locale` (không reload) sang tiếng Anh: `htmlLang` đổi sang `en` và nội dung textarea giữ chính xác từng ký tự nháp trước đó (`draftExactAfterLocaleSwitch: true`).
  - Phiên **khách chưa đăng nhập** ở workspace: nút Run bị khóa (`runEnabled: false`), nhãn nháp hiển thị “Đăng nhập để lưu bản nháp”, số khóa bắt đầu bằng `codenavi:draft:` trong localStorage sau khi gõ là **0** (`guestWorkspaceCodeDraftSavedInLocalStorage: false`). Đây là hành vi thiết kế gắn scope nháp với tài khoản, không phải mất một bản nháp mà hệ thống đã xác nhận lưu. Hệ quả UX cần lưu ý cho đo phiên thật: học viên chưa đăng nhập gõ code rồi tải lại trang workspace sẽ không khôi phục được code từ localStorage, trong khi màn game lại có nháp khách (xem mục 5.4).

### 5.3 Đo phản hồi lỗi trên `read_error` online: WA, CE, custom Run và lỗi dịch vụ

| Kịch bản phản hồi | Badge hiển thị (`.cn-verdict`) | `#cn-result-status` (aria-live) | Dòng reason render ra | Chip mẫu (`data-state`) | Hiện stderr/output chẩn đoán? | Kết luận |
| --- | --- | --- | --- | --- | --- | --- |
| Run mẫu sai (WA, DTO kèm `runOutput` stdout `0\n`) | `WA` | `WA` | `WRONG_ANSWER` (thô mã code, `data-reason-code="WRONG_ANSWER"`) | `[fail]` (1 chip ví dụ công khai của bài 1) | Không hiện output thực tế, không khối diff/so sánh mẫu | Badge WA khác AC và có mã lý do, nhưng thiếu chi tiết chẩn đoán (F02) |
| Biên dịch lỗi (CE, DTO kèm `compilerOutput` + `compileDiagnostics` dòng 3 SyntaxError) | `CE` | `CE` | “Lỗi biên dịch” (`data-reason-code="COMPILE_ERROR"`) | `[fail]` | Không (`showsCompilerMessage = false`, `hasLineJumpControl = false`) | Badge CE phân biệt WA/AC đúng, nhưng thiếu nội dung lỗi biên dịch và vị trí dòng (F03) |
| Custom Run (`runKind: custom`, `verdict: null`, chạy xong) | “Đã chạy — chưa kiểm tra đúng/sai” | “Đã chạy — chưa kiểm tra đúng/sai” | Không gắn mã lỗi học viên | Không gắn chip fail | Hiện khối stdout của custom Run | **Không nhầm custom Run là AC** — đạt yêu cầu U15 ở mức nhãn render |
| Lỗi dịch vụ HTTP 503 `CAPABILITY_UNAVAILABLE` | Không đổi verdict bài học viên (badge trong khay vẫn là lượt trước) | “Đã chạy — chưa kiểm tra đúng/sai” (cờ status lượt trước) | Notice `#cn-notice` `role="alert"`: “Máy chấm cho lựa chọn này chưa sẵn sàng.” | Không gán thêm chip lỗi mới | Thông báo riêng cho trạng thái máy chấm | Lỗi dịch vụ có alert riêng, khác nhãn lỗi mã ở mức render online |

Tổng hợp: `waCeBadgesDistinct = true`, `customRunNotMisreadAsAc = true`, `errorVsServiceDistinctionRendered = true`, nhưng `diagnosticDetailComplete = false`. Nhờ tách hai cờ này mà báo cáo vừa ghi nhận phần U15 đạt ở mức nhãn (WA/CE khác AC, custom Run không bị gắn nhãn AC, lỗi 503 có alert riêng) vừa không che giấu thiếu hụt chẩn đoán CE/WA. Ở nhánh offline của tác vụ đọc lỗi, kết quả WA online đã render vẫn giữ nguyên chuỗi văn bản khi bấm Run offline thất bại, **nhưng `staleResultIndicatorShown = false`** (không có nhãn kết quả cũ/stale/offline — F04).

### 5.4 Đối chứng trên bề mặt game (`level-view.mjs`) và chế độ khách

- Mở màn game cấp độ code (`/codenavi/game/level/1`, render bởi `apps/web/src/features/game/level-view.mjs`) với phiên khách, gõ thêm nháp: nháp được lưu ngay vào localStorage dưới khóa scoped theo domain, owner `guest`, level, revision và runtime (`guestDraftSavedInStorage: true`), editor giữ đúng nháp (`editorRetainedExactDraft: true`).
- Khi Run trả WA trên màn game này: badge là `WA`, dòng lý do hiển thị nhãn tiếng Việt **“Sai kết quả”** thay vì mã thô `WRONG_ANSWER`, và các chip ví dụ giữ trạng thái trung lập `unknown` (`chipStates = [unknown]`, `chipStatesAllUnknown = true`) thay vì tô tất cả là fail. Đây là bằng chứng trực tiếp cho thấy trong chính sản phẩm đã có mô hình render WA thận trọng hơn để tham chiếu khi sửa workspace (F02).
## 6. Bảng đối chiếu tĩnh Web ↔ Android Compose (chưa kết luận hành vi Compose)

### 6.1 Phạm vi và trục token

- Contract tĩnh `infra/release/android-compose-tokens-v1.json`: `androidSkinAxis: "none-v1"` (chỉ Soft), `sketchWebOnly: true` (skin Sketch chỉ có trên Web), `ownerSignOff: "pending"`, số tổ hợp Web trong CSS là 8, số tổ hợp được đưa vào contract Android là 4 (`light-vi`, `light-en`, `dark-vi`, `dark-en`).
- Cách đo: mở trang harness nạp stylesheet thật `apps/web/src/styles/tokens.css` trong Chrome thật, đặt `data-theme` (`light`/`dark`), `data-skin="soft"` và `lang` (`vi`/`en`) trên phần tử `.cn-app` lẫn `documentElement`, đọc `getComputedStyle` rồi gán màu vào `color` của phần tử probe để trình duyệt resolve mọi `var()` và `color-mix()` (bao gồm cả kết quả CSS Color 4 dạng `color(srgb ...)` mà Chrome xuất cho giá trị mix có alpha) trước khi chuẩn hóa sang `#AARRGGBB`.

### 6.2 Kết quả so token màu, scale và hằng Kotlin

| Tổ hợp | Màu thuần khớp / tổng màu thuần trong JSON | Token màu lệch | Token sai lệch | Scale khớp (spacing + radius + font size) | Ghi chú `--focus-ring` |
| --- | --- | --- | --- | --- | --- |
| `light-vi` | 122/122 | 0 | 0 | 25/25 (đều khớp 100%) | JSON `#00000000`, Web là giá trị box-shadow — tách riêng, xem 6.4 |
| `light-en` | 122/122 | 0 | 0 | 25/25 (đều khớp 100%) | JSON `#00000000`, Web là giá trị box-shadow — tách riêng, xem 6.4 |
| `dark-vi` | 122/122 | 0 | 0 | 25/25 (đều khớp 100%) | JSON `#00000000`, Web là giá trị box-shadow — tách riêng, xem 6.4 |
| `dark-en` | 122/122 | 0 | 0 | 25/25 (đều khớp 100%) | JSON `#00000000`, Web là giá trị box-shadow — tách riêng, xem 6.4 |

Kết quả tổng hợp: `allPureColorTokensMatchInBrowserCss = true`, `allScaleTokensMatchInBrowserCss = true`, `allKotlinHexTokensMatchJson = true` (đối chiếu 24 hằng `LIGHT_HEX_*` / `DARK_HEX_*` parse bằng regex trực tiếp từ `apps/android/app/src/main/java/dev/codenavi/app/core/designsystem/ThemeTokens.kt` với JSON), và `allWcagContrastChecksPass = true`.

### 6.3 Bảng 12 cặp tương phản WCAG AA (`ComposeTokenContrastTest.kt` tương đương, tính lại bằng module thuần)

| Tên cặp | Theme | Màu chữ (token) | Nền (token) | Tỷ số tương phản đo từ hex JSON | Ngưỡng | Đạt |
| --- | --- | --- | --- | --- | --- | --- |
| `text_on_background` | light | `--text` | `--bg` | 16.15 | >= 4.5 | Có |
| `text_on_panel` | light | `--text` | `--panel` | 17.5 | >= 4.5 | Có |
| `muted_on_background` | light | `--muted` | `--bg` | 6.15 | >= 4.5 | Có |
| `muted_on_panel` | light | `--muted` | `--panel` | 6.67 | >= 4.5 | Có |
| `onAccent_on_accent` | light | `--on-accent` | `--accent` | 5.48 | >= 4.5 | Có |
| `accent_on_panel` | light | `--accent` | `--panel` | 5.48 | >= 4.5 | Có |
| `text_on_background` | dark | `--text` | `--bg` | 16.31 | >= 4.5 | Có |
| `text_on_panel` | dark | `--text` | `--panel` | 15.28 | >= 4.5 | Có |
| `muted_on_background` | dark | `--muted` | `--bg` | 8.46 | >= 4.5 | Có |
| `muted_on_panel` | dark | `--muted` | `--panel` | 7.92 | >= 4.5 | Có |
| `onAccent_on_accent` | dark | `--on-accent` | `--accent` | 12.14 | >= 4.5 | Có |
| `accent_on_panel` | dark | `--accent` | `--panel` | 11.81 | >= 4.5 | Có |
Tỷ số thấp nhất trong 12 cặp là **5.48** (vẫn cao hơn ngưỡng 4.5 của WCAG AA). Bộ test chạy lại phép tính này và kiểm ngưỡng 4.5 tồn tại trong `apps/android/app/src/test/java/dev/codenavi/app/core/designsystem/ComposeTokenContrastTest.kt`.

### 6.4 Focus: bằng chứng hiện có và khoảng chờ kiểm chứng

- Trên Web: `--focus-ring` trong CSS là box-shadow 2px `color-mix` (đọc trong `apps/web/src/styles/design-system/tokens/primitives.css`), đồng thời nút Run mẫu trên nền primary khi nhận focus bằng bàn phím/chương trình khởi đầu được đo thực tế có `focusVisibleMatches = true`, `outlineStyle = solid`, `outlineWidth = 2px`, `outlineColor` light = `rgb(255, 255, 255)` và dark = `rgb(4, 23, 15)`.
- Trong `android-compose-tokens-v1.json`, giá trị `--focus-ring` là `#00000000` (alpha = 0) — không tương đương trực tiếp một lớp box-shadow Web. Nếu Phase 11 map máy móc giá trị hex trong suốt này làm màu viền focus duy nhất thì chỉ báo focus bàn phím có thể biến mất (F05). Bằng chứng tĩnh không đủ để kết luận hành vi focus trên Compose.
- Kích thước chạm tối thiểu: `ThemeTokens.kt` khai báo `MinTouchTarget = 48.dp` và `CatalogScreen.kt` dùng `heightIn(min = DesignTokens.MinTouchTarget)` cùng `.semantics { contentDescription = ... }` trên Card bài. Ở lượt đo Chromium viewport 390×844 sau khi chuyển tab sang editor, nút Run của workspace có chiều cao CSS **36 px** (rộng 124.7 px, vị trí bottom 799.8 px so với chiều cao viewport 844 px). Con số CSS này thấp hơn 48 dp của đặc tả Android, cần đối chiếu lại trên thiết bị cảm ứng thật ở Phase 14 (chưa phải phép đo bàn phím ảo).

| Mối quan tâm focus | Bằng chứng Web hiện tại | Bằng chứng tĩnh Compose | Trạng thái xác minh |
| --- | --- | --- | --- |
| Focus visible indicator | CSS :focus-visible uses --focus-ring box-shadow ring; Chromium focused button sample captured in cssComputedTokenComparison[].focusedButtonSample. | ThemeTokens/ColorScheme token + Compose focus semantics; Compose JSON --focus-ring is #00000000 placeholder. | `pending-phase-11-compose-runtime-and-phase-14-device` |
| Focus order & dialog focus trap / return | Native DOM tab order + createFocusTrap in overlay.mjs; workspace modal traps verified by existing ui-interaction tests on HEAD. | Compose semantics modifiers static review only; focus traversal runtime not executed. | `pending-phase-11-compose-runtime` |
| Touch target minimum | CSS button heights vary by class/viewport; measured on Chromium, not physical touch. | ThemeTokens.kt MinTouchTarget = 48.dp; CatalogScreen.kt uses heightIn(min = DesignTokens.MinTouchTarget): true | `pending-phase-14-device-verification` |

### 6.5 Trạng thái màn catalog và trạng thái lỗi cần đối chiếu khi chạy Compose

Các tên trạng thái và `testTag` dưới đây được đối chiếu trực tiếp bằng chuỗi literal trong `apps/android/app/src/main/java/dev/codenavi/app/feature/catalog/CatalogScreen.kt` (bộ test xác nhận từng tên trạng thái và tag literal đều tồn tại trong source Kotlin):

| Trạng thái Compose trong `CatalogScreen.kt` | Tag / testTag literal tương ứng trong source | Có trong Kotlin? | Trạng thái tương ứng bên Web | Đã chạy runtime Compose? |
| --- | --- | --- | --- | --- |
| `Loading` | `catalog_loading` | Có | Skeleton bảng kho bài / `aria-busy="true"` trên vùng kết quả | Không — `NOT_RUN` |
| `EmptyCatalog` | `catalog_empty` | Có | Trạng thái kho bài trống khi không có bài theo nguồn | Không — `NOT_RUN` |
| `FilterTooNarrow` | `catalog_filter_narrow` | Có | Trạng thái lọc/tìm kiếm không khớp bài nào + thao tác xóa lọc | Không — `NOT_RUN` |
| `StaleContent` | `catalog_stale_banner` | Có | Banner/kết quả cũ: Web có vùng kết quả nhưng sau lỗi Run offline chưa gắn nhãn stale (F04) | Không — `NOT_RUN` |
| `JudgePaused` | `catalog_judge_paused` | Có | Notice `role="alert"` khi HTTP 503 `CAPABILITY_UNAVAILABLE` (đã đo online) | Không — `NOT_RUN` |
| `SessionExpired` | `catalog_session_expired` | Có | Luồng `freshSession` lỗi / invalidation session và notice | Không — `NOT_RUN` |
| `ErrorState` | `catalog_error` | Có | Màn lỗi route có nút “Thử lại” và trạng thái “Không tải được danh sách bài.” toast khi offline | Không — `NOT_RUN` |
| `Content` | `catalog_list` | Có | Danh sách bài `tr[data-problem-id]` render trong kho bài | Không — `NOT_RUN` |

Đối chiếu copy lỗi mạng: `ErrorMapper` trong `apps/android/app/src/main/java/dev/codenavi/app/core/model/Models.kt` map các mã `"NETWORK_OFFLINE"`, `"OFFLINE"`, `"IOException"` sang thông báo tiếng Việt **“Đang ngoại tuyến. Đang hiển thị dữ liệu đã lưu trên máy.”** — cụ thể hơn hẳn câu notice generic “Không thể hoàn tất thao tác.” mà workspace Web đang hiện khi Run offline thất bại. Đây là điểm đối chiếu rất có giá trị cho bảng trạng thái và là bằng chứng định hướng sửa F01/F04 trên Web, chứ **không phải** bằng chứng rằng màn Compose runtime đã hiển thị đúng câu đó khi chạy app thật.

| Bảng trạng thái rút gọn từ JSON kiểm toán | Trạng thái Web | Trạng thái tĩnh Compose | Runtime Compose đã kiểm? |
| --- | --- | --- | --- |
| Loading / aria-busy | Catalog skeleton / #cn-catalog-results aria-busy | Loading composable + testTag | Không (`NOT_RUN`) |
| EmptyCatalog vs FilterTooNarrow | Empty state messaging + reset filter affordance | Separate EmptyCatalog and FilterTooNarrow states | Không (`NOT_RUN`) |
| StaleContent / offline cached data | Workspace result does not mark stale after offline Run failure (measured in task read_error offline) | Explicit StaleContent state + offline ErrorMapper copy | Không (`NOT_RUN`) |
| JudgePaused / CAPABILITY_UNAVAILABLE | 503 CAPABILITY_UNAVAILABLE -> role=alert notice (measured in read_error online) | JudgePaused state distinct from learner error | Không (`NOT_RUN`) |
| SessionExpired | freshSession failure path -> session invalidation / notice | SessionExpired state in CatalogScreen.kt | Không (`NOT_RUN`) |

### 6.6 Danh mục bắt buộc phải để lại cho Phase 11 và Phase 14

- **Phase 11 — chạy runtime ứng dụng Compose khi ứng dụng sẵn sàng (`pendingPhase11ComposeRuntimeVerification: true`):**
  - Khởi động màn catalog Compose thật và kiểm 8 trạng thái `Loading`, `EmptyCatalog`, `FilterTooNarrow`, `StaleContent`, `JudgePaused`, `SessionExpired`, `ErrorState`, `Content` cùng `testTag` và semantics tương ứng.
  - Kiểm focus bàn phím thật trên Compose: focus indicator có nhìn thấy rõ không (không bị ánh xạ từ màu `#00000000`), thứ tự tab/focus traversal, focus return sau dialog/bottom sheet và `contentDescription` của từng Card bài.
  - Kiểm `ErrorMapper` và trạng thái offline thật khi mất kết nối mạng thay vì chỉ đọc chuỗi trong source Kotlin.
- **Phase 14 — xác minh trên thiết bị Android thật (`pendingPhase14DeviceVerification: true`):**
  - Đo touch target thực tế tối thiểu 48 dp, hành vi cuộn/bàn phím ảo che nút Run/Submit, chuyển panel statement/editor trên màn hẹp và xoay màn hình (rotation).
  - Kiểm TalkBack thật khi đọc catalog, bài, trạng thái lỗi và thông báo offline; kiểm khôi phục nháp sau process death / khóa mở máy và mất mạng thật ngoài radio sóng.
- Cho đến khi hai phần trên chạy xong và có bản ghi xác nhận, mọi câu trả lời về hành vi Compose và “đã đạt UX mobile” giữ nguyên là **`NOT_RUN`**. Giá trị `ownerSignOff` trong JSON vẫn là `"pending"` và bản kiểm toán giữ nguyên trạng thái đó.

## 7. Hồ sơ các phát hiện (mỗi phát hiện có màn, bước tái hiện, thiết bị, mức ảnh hưởng và owner)

Năm phát hiện dưới đây đều được đo trực tiếp từ DOM/Chromium hoặc đối chiếu trực tiếp JSON token trên HEAD, và được test kiểm tra đủ các trường bắt buộc trong `browserTechnicalAudit.observedFindings`. Vì chưa chạy phiên người thật, chúng được trình bày theo đúng quy tắc “Thiếu người thật thì chỉ báo cáo đánh giá chuyên gia / kiểm chứng kỹ thuật, giữ thử người dùng ở trạng thái chờ”.

### UX34-F01 — Thông báo khi bấm Run lúc mất mạng không nêu nguyên nhân mất kết nối

- **Màn / bề mặt:** Workspace mã (/codenavi/problems/:id), #cn-notice
- **Loại nguyên nhân (`issueCause`):** `product_defect`
- **Mức độ nghiêm trọng:** medium
- **Mức ảnh hưởng:** Người học không phân biệt được lỗi do mạng của mình với lỗi mã/máy chấm; dễ thử lại nhiều lần hoặc hoảng loạn nhầm bài lỗi.
- **Thiết bị / viewport / môi trường đo:** Chromium desktop 1366x900 (route mock ngắt mạng)
- **Owner (người nhận xử lý):** Web workspace & UX messaging owner (Phase 34 remediation backlog)
- **Liên hệ mục tiêu U15 / giao thức:** U15 “Hiểu lỗi” (phân biệt lỗi mã và lỗi dịch vụ) + U3 dòng mất kết nối
- **Bước tái hiện:**
  1. Mở bài 1 khi đang đăng nhập, gõ nháp tới khi trạng thái hiện đã lưu bản nháp.
  2. Ngắt mạng API (offline / ERR_INTERNET_DISCONNECTED).
  3. Bấm Run mã và đọc thông báo trong #cn-notice.
- **Bằng chứng đo được lưu trong JSON:** giá trị chi tiết nằm tại trường `browserTechnicalAudit.observedFindings` (mã `UX34-F01`) của `infra/release/ux-protocol-audit-v1.json`. Tóm tắt các trường chính: expectedBetterCode = “NETWORK_OFFLINE hoặc tương đương nêu rõ mất kết nối và nháp đã lưu trên máy”; noticeRole = “alert”; noticeText = “Không thể hoàn tất thao tác.”.
- **Vị trí source HEAD đối chiếu:** trong `apps/web/src/features/workspace/workspace-view.mjs`, hàm `submit` bắt đầu dòng 2064 gọi `await freshSession(main)` ở dòng 2073 trước khi gửi `POST /runs`. Khi mất mạng bước này thất bại trước nên chưa có POST Run tới server, rơi vào catch dòng 2119 gọi thông báo lỗi chung (`errorMessage` fallback về câu chung chung thay vì nhận diện lỗi mạng offline).

### UX34-F02 — Run mẫu WA hiển thị reasonCode thô và tô fail mọi chip ví dụ nhưng không hiện output thực tế/diff từng mẫu

- **Màn / bề mặt:** Workspace mã — khay kết quả Run (.cn-result-body, .cn-sample-chips)
- **Loại nguyên nhân (`issueCause`):** `product_defect`
- **Mức độ nghiêm trọng:** medium
- **Mức ảnh hưởng:** Người học thấy tất cả ví dụ “fail” dù chưa biết ví dụ nào sai và không thấy output thực tế để so với output mong đợi; nhãn WRONG_ANSWER thô bằng tiếng Anh giữa nhãn Việt.
- **Thiết bị / viewport / môi trường đo:** Chromium desktop 1366x900
- **Owner (người nhận xử lý):** Workspace result rendering owner
- **Liên hệ mục tiêu U15 / giao thức:** U15 “Hiểu lỗi” + U3 bảng trạng thái lỗi WA
- **Bước tái hiện:**
  1. Mở workspace bài 1, chạy một bản giải sai để server trả verdict WA, reasonCode WRONG_ANSWER và runOutput stdout "0".
  2. Đọc dòng reason trong .cn-result-body và trạng thái data-state trên các .cn-sample-chips.
- **Bằng chứng đo được lưu trong JSON:** giá trị chi tiết nằm tại trường `browserTechnicalAudit.observedFindings` (mã `UX34-F02`) của `infra/release/ux-protocol-audit-v1.json`. Tóm tắt các trường chính: actualOutputRendered = `false`; comparisonBlockRendered = `false`; reasonCodeAttr = “WRONG_ANSWER”; reasonTextRendered = “WRONG_ANSWER”; runOutputPresentInDto = `true`; sampleCountInProblem1 = `1`.
- **Vị trí source HEAD đối chiếu và đối chứng bề mặt game:** `apps/web/src/features/workspace/workspace-view.mjs` hàm `reasonLabel` ở dòng 165 không có nhãn cho mã `WRONG_ANSWER` trong `REASON_LABELS` nên fallback trả thẳng chuỗi mã; dòng 2281 gán `state: current.verdict === 'AC' ? 'pass' : 'fail'` cho mọi chip khi `runKind === 'samples'`. Trong khi đó `apps/web/src/features/game/level-view.mjs` ở cùng cây HEAD hiển thị nhãn Việt “Sai kết quả” và để chip ở trạng thái `unknown` trung lập — bằng chứng rằng mô hình trạng thái cẩn trọng hơn đã tồn tại trong sản phẩm. (Bài 1 có 1 ví dụ công khai nên đo được 1 chip; quy tắc dòng 2281 áp dụng cho toàn bộ chip của bài khi WA.)

### UX34-F03 — CE trên workspace chỉ hiện “Lỗi biên dịch”, không render compilerOutput / compileDiagnostics / nhảy dòng

- **Màn / bề mặt:** Workspace mã — khay kết quả Run cho verdict CE
- **Loại nguyên nhân (`issueCause`):** `product_defect`
- **Mức độ nghiêm trọng:** high
- **Mức ảnh hưởng:** Bài toán “Đọc/hiểu lỗi CE” bị cản trở bởi sản phẩm: học viên biết bài CE nhưng không biết lỗi ở dòng nào hay thông báo biên dịch ra sao nếu chỉ nhìn workspace (khác lỗ hổng kiến thức người dùng).
- **Thiết bị / viewport / môi trường đo:** Chromium desktop 1366x900
- **Owner (người nhận xử lý):** Workspace compile diagnostics & editor gutter owner
- **Liên hệ mục tiêu U15 / giao thức:** U15 “Hiểu lỗi” yêu cầu phân biệt CE và lỗi dịch vụ; hỗ trợ sửa lỗi biên dịch
- **Bước tái hiện:**
  1. Mở workspace bài 1, gửi bản Run mà máy chấm trả CE kèm compilerOutput và compileDiagnostics (line 3 SyntaxError).
  2. Kiểm tra văn bản trong .cn-result-body có chứa SyntaxError hay nút/link nhảy tới dòng 3 không.
- **Bằng chứng đo được lưu trong JSON:** giá trị chi tiết nằm tại trường `browserTechnicalAudit.observedFindings` (mã `UX34-F03`) của `infra/release/ux-protocol-audit-v1.json`. Tóm tắt các trường chính: compileDiagnosticsProvidedInMockDto = `true`; compilerOutputProvidedInMockDto = `true`; domainModuleCompileDiagnosticsImportedByWorkspaceView = `false`; hasLineJumpControl = `false`; reasonCodeAttr = “COMPILE_ERROR”; reasonTextRendered = “Lỗi biên dịch”; showsCompilerMessage = `false`.
- **Vị trí source HEAD đối chiếu trên cây sạch:** `apps/web/src/features/workspace/workspace-view.mjs` dòng 2244–2252 chỉ render nhãn reason, dòng 2267 chỉ gọi khối output cho custom Run, còn `apps/web/src/domain/compile-diagnostics.mjs` (module phân tích chẩn đoán biên dịch đã có trong domain) không được `workspace-view.mjs` import. Bộ test có assertion xác nhận sự vắng import này trên HEAD.

### UX34-F04 — Sau khi Run offline thất bại, khay kết quả WA cũ vẫn hiển thị nguyên trạng không nhãn stale/offline

- **Màn / bề mặt:** Workspace mã — #cn-result-status và .cn-result-body sau lỗi mạng
- **Loại nguyên nhân (`issueCause`):** `product_defect`
- **Mức độ nghiêm trọng:** medium
- **Mức ảnh hưởng:** Người học có thể đọc phải kết quả WA cũ và tưởng đó là phản hồi cho lần sửa mã vừa bấm Run lúc mất mạng.
- **Thiết bị / viewport / môi trường đo:** Chromium desktop 1366x900
- **Owner (người nhận xử lý):** Workspace console/result state owner
- **Liên hệ mục tiêu U15 / giao thức:** U15 “Hiểu lỗi” + “Tiếp tục sau gián đoạn”; đối chiếu Compose StaleContent ở bảng trạng thái
- **Bước tái hiện:**
  1. Chạy online để có kết quả WA hiển thị.
  2. Ngắt mạng, sửa nháp rồi bấm Run lần nữa để lượt Run mới lỗi mạng.
  3. Quan sát #cn-result-status và .cn-result-body.
- **Bằng chứng đo được lưu trong JSON:** giá trị chi tiết nằm tại trường `browserTechnicalAudit.observedFindings` (mã `UX34-F04`) của `infra/release/ux-protocol-audit-v1.json`. Tóm tắt các trường chính: offlineNoticeText = “Không thể hoàn tất thao tác.”; resultBodyTextUnchanged = `true`; staleResultIndicatorShown = `false`.

### UX34-F05 — Token --focus-ring trong android-compose-tokens-v1.json là #00000000 trong khi Web dùng box-shadow ring

- **Màn / bề mặt:** Thiết kế token chéo Web ↔ Android Compose (focus indicator)
- **Loại nguyên nhân (`issueCause`):** `product_defect`
- **Mức độ nghiêm trọng:** low
- **Mức ảnh hưởng:** Nếu Phase 11 map máy móc #00000000 của --focus-ring thành màu focus thay vì vẽ ring/border tương đương, chỉ báo focus bàn phím trên Compose có thể vô hình. Cần kiểm chứng runtime Phase 11.
- **Thiết bị / viewport / môi trường đo:** Static JSON + Chromium computed CSS (Soft skin, light/dark)
- **Owner (người nhận xử lý):** Compose design-system owner (Phase 11) + Android UX reviewer
- **Liên hệ mục tiêu U15 / giao thức:** U15 “Dùng bàn phím” + bàn giao bảng token/focus/trạng thái Phase 34
- **Bước tái hiện:**
  1. Mở infra/release/android-compose-tokens-v1.json so sánh --focus-ring với giá trị CSS computed trên trang tokens.css.
  2. Kiểm tra bảng cssComputedTokenComparison[].specialShadowToken trong JSON kiểm toán.
- **Bằng chứng đo được lưu trong JSON:** giá trị chi tiết nằm tại trường `browserTechnicalAudit.observedFindings` (mã `UX34-F05`) của `infra/release/ux-protocol-audit-v1.json`. Tóm tắt các trường chính: composeJsonValue = “#00000000”; noteVi = “Web --focus-ring là box-shadow color-mix 2px; JSON Compose ghi #00000000. Phải kiểm focus thật trên Compose ở Phase 11, không suy từ placeholder màu trong suốt.”; token = “--focus-ring”; webRawComputed = “0 0 0 2px color-mix(in srgb, #047857 32%, transparent)”.

## 8. Đối chiếu mục tiêu U15, ngưỡng suy luận và quyết định bàn giao

| Mục tiêu U15 / điều kiện bàn giao | Kết quả bằng chứng hiện có | Kết luận được phép nói |
| --- | --- | --- |
| Tự hoàn thành tối thiểu 4/5 (`>= 0.8`) ở mỗi nhóm người | Chưa chạy người thật (`NOT_RUN_HUMAN_STUDY`). Trên fixture tổng hợp mô hình tính đúng tỷ lệ này (ví dụ ô kiểm chứng = 0.8). Trên máy Chromium kỹ thuật các ca online đều hoàn tất nhưng không đo được năng lực/tự làm của con người. | Chưa đánh giá được mục tiêu trên người thật. Không dùng tỷ lệ ca máy thay tỷ lệ tự hoàn thành của người dùng. |
| Phân biệt lỗi mã (CE/WA) và lỗi dịch vụ `>= 4/5`; không hiểu nhầm custom Run là AC | Nhãn render trên Web đã phân biệt badge WA vs CE vs AC, custom Run có nhãn chữ “Đã chạy — chưa kiểm tra đúng/sai” (0 lần bị gắn nhãn AC trong ca máy), lỗi 503 có alert riêng. Nhưng câu notice offline và thiếu chi tiết CE/WA làm tỷ lệ **hiểu** trên người thật chưa đo được; `diagnosticDetailComplete = false`. | Đạt kiểm chứng nhãn render ở mức DOM; tỷ lệ người hiểu đúng và tỷ lệ 4/5 vẫn `NOT_RUN_HUMAN_STUDY`. |
| Không mất bản nháp đã xác nhận lưu | 8/8 ca máy workspace với phiên đăng nhập giữ nháp chính xác qua offline Run lỗi, reload sau reconnect, Back từ bài tiếp theo và đổi ngôn ngữ in-place; 0 lần tự Run/Submit lại sau reconnect. Lưu ý phạm vi: chỉ áp cho bản nháp **đã được hệ thống xác nhận lưu cục bộ của tài khoản đăng nhập**; nháp của khách chưa đăng nhập ở workspace không được lưu ngay từ đầu theo thiết kế hiện tại. | Trên phạm vi ca kỹ thuật Chromium + localStorage của cây HEAD, không quan sát thấy mất nháp đã xác nhận lưu và không có lỗi mất dữ liệu mở từ bộ ca máy này. Chưa thay kiểm chứng trên thiết bị thật và chưa có biên bản người thật. |
| Không nộp trùng, không sai tài khoản / bản mã | 0 POST `/submissions` trong toàn bộ các ca Run mẫu (bao gồm sau reconnect); mọi ca dùng một tài khoản mock cố định id 42 và `revisionId` ổn định của bài 1; chưa thử kịch bản đổi tài khoản giữa phiên hay `revisionId` đổi trên server thật. | Đạt trên phạm vi kịch bản máy đã chạy; các tình huống đổi tài khoản/trùng lặp cạnh tranh cần bộ kiểm riêng khi đo người thật/thiết bị thật. |
| Đối chiếu U15 bàn phím / mobile / Compose | Bàn phím: thao tác bàn phím thật (Tab/focus/keyboard type/Ctrl+A/Ctrl+End) hoạt động trên editor textarea và nút native. Mobile: chỉ viewport Chromium 390px và tab di động thật. Compose: chỉ tĩnh. | Không tuyên bố đạt UX mobile; Compose runtime ở Phase 11, thiết bị ở Phase 14 đều `NOT_RUN`. |

### 8.1 Đề xuất trạng thái 12 mục checklist (tick/open) và lý do phạm vi

Nguyên tắc áp dụng: mục nào đòi người dùng thật, tỷ lệ tự hoàn thành của con người, người dùng chưa chỉ dẫn, kết luận hành vi Compose trên thiết bị hoặc phần kỹ thuật chưa đạt đều **giữ `open` (`[ ]`)**. Chỉ đề xuất `tick` mục mà test trên cây sạch chứng minh đầy đủ đúng phạm vi nói trong mục đó, đồng thời ghi rõ phạm vi và giới hạn ngay trong ghi chú bàn giao.

| # | File checklist (trong thư mục kế hoạch cục bộ) | Đề xuất | Căn cứ và phạm vi ghi trong note |
| --- | --- | --- | --- |
| 1 | Phase 25, checklist nghiên cứu mục 1 (chọn 3 nhóm người và cho làm 4 tác vụ không chỉ nút) | Giữ `open` | Giao thức và 4 prompt không chỉ nút đã hoàn thiện trong module/JSON, nhưng chưa tuyển và chưa cho người thật làm 4 tác vụ; theo mục “Khi không đạt” của plan thì giữ thử người dùng ở trạng thái chờ (`NOT_RUN_HUMAN_STUDY`). |
| 2 | Phase 25, checklist nghiên cứu mục 2 (ghi thời gian, số lần quay lại, bỏ cuộc, trợ giúp, câu nói ẩn danh; phân biệt nguyên nhân) | Giữ `open` | Schema trường đo, thang hỗ trợ 0/1/2, lọc PII và hàm `classifyIssueCause` đã được test chứng minh trên fixture `synthetic-protocol-fixture` (`piiFieldCount = 0`), nhưng chưa thu thập từ phiên người thật. |
| 3 | Phase 25, checklist nghiên cứu mục 3 (mỗi phát hiện có màn, bước tái hiện, thiết bị, mức ảnh hưởng và owner) | **Đề xuất `tick`** | Chỉ với phạm vi hồ sơ phát hiện từ kiểm chứng kỹ thuật Chromium thật + đánh giá chuyên gia trên HEAD: 5 phát hiện F01–F05 trong JSON và mục 7 có đủ 5 yếu tố (test assert bắt buộc). Ghi rõ đây chưa phải phát hiện từ quan sát phiên người thật. |
| 4 | Phase 25, Kiểm tra bàn giao mục 1 (điểm bắt đầu/kết thúc, 3 lớp phân loại, tách đọc đề/tìm điều khiển) | **Đề xuất `tick`** | Test trên module thuần chứng minh đủ start/end condition, 3 lớp outcome khép kín, công thức cộng hai pha không âm và ném lỗi khi âm. |
| 5 | Phase 25, Kiểm tra bàn giao mục 2 (`TC-25 ·` mẫu số giữ cả bỏ cuộc/hỗ trợ, đủ 4 kết quả, không lưu danh tính) | **Đề xuất `tick`** | Test chứng minh trên model + fixture gắn nhãn `synthetic-protocol-fixture`: ITT 8/10 = 0.8 (bỏ cuộc và hỗ trợ ở trong mẫu số), mỗi người đúng 4 kết quả 4 tác vụ, `piiFieldCount = 0` và validator chặn mọi PII. Note ghi rõ chưa thay nghiên cứu người thật. |
| 6 | Phase 25, Kiểm tra bàn giao mục 3 (`Bàn giao bằng chứng —` bảng nền nhóm/thiết bị/tác vụ và câu hỏi nghiên cứu cho 34) | **Đề xuất `tick`** | JSON có bảng nền 24 hàng (nhóm × thiết bị × tác vụ) tính bởi hàm thuần được test đối chiếu mẫu số, kèm 7 câu hỏi nghiên cứu `RQ-34-01`..`RQ-34-07` cho Phase 34. Phạm vi dữ liệu bảng nền là fixture tổng hợp gắn nhãn cứng. |
| 7 | Phase 34, mục 1 (lặp tác vụ với người dùng chưa chỉ dẫn, nhóm mới/quen) | Giữ `open` | Chưa có người dùng thật chưa được chỉ dẫn (`NOT_RUN_HUMAN_STUDY`); chạy máy không thay thế điều kiện này. |
| 8 | Phase 34, mục 2 (so tỷ lệ tự hoàn thành, time tới Run, lỗi hiểu sai, đường quay lại; duyệt web + đặc tả tĩnh Android; Compose 11, thiết bị 14) | Giữ `open` | Chỉ hoàn thành phần đo kỹ thuật Web và đối chiếu tĩnh Android; chưa có tỷ lệ tự hoàn thành người thật để so, chưa có owner duyệt Web (`ownerSignOff: pending`), Compose 11 và thiết bị 14 đều chưa chạy. |
| 9 | Phase 34, mục 3 (ghi tử số, mẫu số, tình huống thất bại; đối chiếu U15, đóng lỗi mất dữ liệu trước bàn giao) | Giữ `open` | Đã ghi tử/mẫu số và tình huống thất bại của model fixture lẫn máy; trên máy không quan sát mất nháp đã lưu, nhưng chưa đối chiếu U15 trên người thật, chưa đủ cơ sở tuyên bố bàn giao U15 hoàn tất và chưa có owner sign-off. |
| 10 | Phase 34, Kiểm tra bàn giao mục 1 (giữ cùng đề/điều kiện/tiêu chí; so tỷ lệ tự làm, trung vị thời gian, số lần hỗ trợ theo nhóm) | Giữ `open` | Model đã định nghĩa cùng đề/điều kiện/tiêu chí và tính median/support kèm abandon rate trên fixture, nhưng chưa có dữ liệu người thật để so tỷ lệ tự làm theo nhóm. |
| 11 | Phase 34, Kiểm tra bàn giao mục 2 (`TC-34 ·` 4 nhiệm vụ kể cả mất mạng, không mất nháp, mẫu số từng nhóm, lỗi cản trở riêng, chưa kết luận Compose) | Giữ `open` | Phần máy đã chạy đủ 8 ca (4 nhiệm vụ × online/offline), 8/8 giữ nháp phiên đăng nhập, lỗi cản trở và hạn chế offline tách riêng, chưa kết luận hành vi Compose. Tuy nhiên mục này yêu cầu báo mẫu số từng nhóm người thật (mới chỉ có mẫu số fixture và mẫu số ca máy) và nháp khách ở workspace chưa được lưu theo thiết kế; giữ `open` cho tới khi có kết quả người thật xác nhận. |
| 12 | Phase 34, Kiểm tra bàn giao mục 3 (`Bàn giao bằng chứng —` biên bản U15 và bảng token, focus, trạng thái cần đối chiếu Compose ở 11 và thiết bị ở 14) | **Đề xuất `tick`** | Chỉ với phạm vi **gói bàn giao tài liệu và bảng đối chiếu** (không phải đã chạy Compose): tài liệu mục 5–8 và JSON chứa biên bản đo kỹ thuật theo U15 cùng bảng token/focus/trạng thái đối chiếu Compose; test kiểm các bảng này tồn tại và cờ `pendingPhase11ComposeRuntimeVerification`/`pendingPhase14DeviceVerification` đều là `true`, `composeBehaviorConclusion: NOT_RUN`, `ownerSignOff: pending`. |

## 9. Lệnh kiểm chứng trên cây sạch và cách chạy lại

Các lệnh dưới đây chạy từ thư mục gốc của cây sạch `git archive HEAD` đã chép bốn file mới vào đúng vị trí whitelist (không chép thư mục kế hoạch, có junction `node_modules` trỏ tới dependencies có sẵn, xóa biến môi trường `NODE_TEST_CONTEXT` khi spawn test). Kết quả lần chạy kiểm chứng được controller ghi nhận kèm wall time trong báo cáo bàn giao:

1. `node --test tests/infra/ux-protocol-tc25-34.test.mjs` — chạy 4 test (model ITT/PII/nguyên nhân, integrity hash/Compose tĩnh, chạy lại Chromium thật 8 ca và so khớp JSON).
2. Kiểm `serializeDeterministic(buildRouteSnapshotData())` từ `tests/contracts/generate-compat-snapshot.mjs` khớp nguyên byte `packages/contracts/fixtures/compat/route-snapshot.json`, kèm `node --test tests/contracts/api-evolution-tc22.test.mjs` (8 test).
3. `node --test tests/infra/folder-layout.test.mjs` (13 test, 0 skipped).
4. `node infra/scripts/gates/boundaries.mjs` (kiểm ranh giới kiến trúc, module mới không vi phạm).
5. `node infra/scripts/gates/check-doc-links.mjs docs/ux-research-tc25-34.md` (kiểm mọi link Markdown và mọi đường dẫn backtick thuộc cây taxonomy hiện hành).
6. `node tests/e2e/design-system-page-browser.mjs` (kiểm trang design system bằng trình duyệt thật).

Ghi chú về tính ổn định khi chạy lại: các số đo ms trong JSON và bảng mục 5.2 là số đo của một lần sinh tệp bằng chứng. Khi chạy lại `node --test`, bộ test đo lại thời gian thực và chỉ đối chiếu các trường cấu trúc ổn định (`taskId`, `networkBranch`, `denominator`, `technicalCompleted`, `draftPreserved`, thông báo offline, số lượt tự bắn lại sau reconnect, `checks`, `pageErrors`, các nhãn lỗi và cờ chi tiết chẩn đoán) cùng bảng màu CSS computed; do đó test ổn định trước jitter thời gian máy mà không làm lỏng kiểm chứng hành vi.
