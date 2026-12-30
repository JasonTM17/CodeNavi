<!-- layout: historical -->

# Phase 06 · Bằng chứng cuộc đua async, ý định hiện hành và vòng đời biên soạn

Tài liệu ghi lại phạm vi và số đo thực của gói bằng chứng Phase 06:

- `tests/spec-models/domain/current-intent-navigation.mjs` — mô hình thuần buộc ngữ cảnh bài hiện hành `{problemId, mode, revisionId}` với `intentSeq` tăng đơn điệu, kho điểm theo khóa `(problemId, mode, revisionId)` và chặn điều hướng theo ý định cũ.
- `infra/release/learning-race-phase06-audit.mjs` — audit chạy trên cây sạch `git archive HEAD`: HTTP `createApp` + `MemoryStore` trên `127.0.0.1` cổng 0, DOM Chromium thật qua virtual origin `http://codenavi.test` bằng `context.route` (0 socket lắng nghe), và luồng HTTP biên soạn 06H.
- `infra/release/learning-race-phase06-evidence-v1.json` — bằng chứng JSON chuẩn hóa, không chứa cổng, timestamp, UUID hay đường dẫn máy.
- `tests/infra/learning-race-phase06.test.mjs` — kiểm thử mô hình thuần và đối chiếu `deepEqual` sống với bằng chứng đã ghi.

Phạm vi trung thực: mọi kết quả dưới đây chạy cục bộ, ngoại tuyến trên cây `git archive HEAD`. Executor dùng trong audit:

- `algorithm`: executor dev-local Node của `createApp` (`CODENAVI_DEV_LOCAL=1`, tiến trình con Node cục bộ, không phải GoJudge sandbox).
- `sql`: executor `node:sqlite` trong tiến trình, đăng ký trên hàng đợi thật của `createApp` (worker PostgreSQL/MySQL gốc chưa chạy).
- `patterns`: executor dev-local Node của `createApp`.
- `system-design`: mô phỏng `sysdesign_sim` trong tiến trình.
- 06H: executor kiểm thử nội bộ đăng ký qua `registerExecutor` để kiểm tra vòng đời phiên bản.

## 1. TC-06 — Chạy A, sang B trước khi A trả về, đủ bốn môn

Cách tạo cuộc đua: với từng môn, hai đề khác nhau A và B được nạp sẵn làm bản phát hành (`published`). Bài A được nạp hàng đợi `POST /codenavi/api/v1/submissions` (trả 202, bản ghi ở trạng thái `queued`, tác vụ nền chưa chạy). Sau đó bài B được nạp, chạy xong bằng `executeTask` và đọc lại qua HTTP; chỉ khi B đã hoàn tất và trả về thì tác vụ A mới được chạy và đọc. Thứ tự logic cố định: A nạp = 1, B nạp = 2, B lưu kết quả = 3, đọc B = 4, A lưu kết quả = 5, đọc A = 6; do đó `seqB < seqA` luôn đúng mà không cần `sleep`.

| Môn | Đề A / Đề B | mode / runtimeId | revision A / B | Thứ tự B xong trước A | History A trước → sau | History B trước → sau | Điểm/verdict A, B | B không bị ghi đè | A cập nhật lịch sử A đúng 1 lần |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| algorithm | 1 / 2 | `stdin_stdout` / `javascript` | `tc06-p06-rev-algorithm-a` / `tc06-p06-rev-algorithm-b` | B lưu=3 < A lưu=5 | 1 → 1 | 1 → 1 | AC, AC (không có stars công khai) | true | true (`sequence` 0 → 3, 1 hàng history) |
| sql | 22 / 23 | `sql_query` / `postgresql` | `tc06-p06-rev-sql-a` / `tc06-p06-rev-sql-b` | B lưu=3 < A lưu=5 | 1 → 1 | 1 → 1 | AC, AC (không có stars công khai) | true | true (`sequence` 0 → 3, 1 hàng history) |
| patterns | 53 / 54 | `design_pattern` / `javascript` | `tc06-p06-rev-patterns-a` / `tc06-p06-rev-patterns-b` | B lưu=3 < A lưu=5 | 1 → 1 | 1 → 1 | AC, AC, stars 3 / 3 | true | true (`sequence` 0 → 3, 1 hàng history) |
| system-design | 41 / 42 | `system_design` / `sysdesign_sim` | `tc06-p06-rev-system-design-a` / `tc06-p06-rev-system-design-b` | B lưu=3 < A lưu=5 | 1 → 1 | 1 → 1 | AC, AC, stars 3 / 3 | true | true (`sequence` 0 → 3, 1 hàng history) |

Số đo chi tiết cho cả bốn môn:

- `recordIdsDistinct` = true; mỗi môn hàng `records` cho A = 1 và cho B = 1.
- Trước khi A xong: chi tiết A có `lifecycle = queued`, `verdict = null`, `sequence = 0`; chi tiết B có `lifecycle = finished`, `verdict = AC`, đúng `problemId`, `revisionId`, `source` của B.
- Sau khi A xong: chi tiết B giữ nguyên `problemId`, `revisionId`, `source`, `lifecycle = finished`, `verdict = AC`; ảnh chụp hàng `records` của B trước và sau khi A đến muộn giống hệt nhau (`bRecordUnchangedAfterALate = true`).
- A xong: `reasonCode` lần lượt `ALL_TESTS_MATCH` (algorithm, sql), `ALL_PATTERN_CHECKS_PASSED` (patterns), `SLO_AND_BUDGET_MET` (system-design); `generation = 1`; `sequence` 0 → 3; không có hàng `record.histories` nào (chưa từng chấm lại).
- Lịch sử A: tổng 1 trước khi A xong, 1 sau khi A xong, 1 sau 3 lần đọc lặp lại, 1 sau khi gửi lại y hệt khóa idempotency (trả 202 cùng `recordId`); mục duy nhất mang đúng `problemId`/`revisionId` của A.
- Lịch sử B: tổng 1 trước và sau khi A đến muộn; không chứa `recordId` của A.
- Lịch sử gộp không lọc theo đề: tổng sau từng môn lần lượt 2, 4, 6, 8, mọi `recordId` phân biệt, chứa cả A và B.
- Lần đọc lặp lại chi tiết A (3 vòng) ổn định: cùng `recordId`, `lifecycle = finished`, `verdict = AC`.

Kết luận TC-06 phía máy chủ: không ghi đè B; lịch sử A chỉ được cập nhật đúng một lần dưới chính đề A; lịch sử B không đổi.

## 2. Ý định hiện hành — mô hình thuần và DOM Chromium thật

Mô hình `current-intent-navigation.mjs` có các nghĩa vụ được kiểm chứng:

- `bindIntent({problemId, mode, revisionId})` tăng `intentSeq` đơn điệu (1 → 2 → 3) và đặt lại điểm hiển thị theo đúng ngữ cảnh mới (không rò điểm của A sang B).
- `applyServerResult` chỉ chấp nhận kết quả máy chủ (`source` nếu có phải là `server`), lưu vào kho theo khóa `(problemId, mode, revisionId)` đúng một lần cho mỗi `recordId`; kết quả trùng bị đánh dấu `DUPLICATE_RESULT`, kết quả có `intentSeq` cũ hơn bản đã lưu bị đánh dấu `STALE_RESULT`.
- Chỉ kết quả khớp ngữ cảnh hiện hành và khớp `intentSeq` hiện hành mới cập nhật điểm hiển thị (`APPLIED_CURRENT`). Kết quả muộn của A khi đang ở B trả `STORED_ONLY`, `appliedToStore = true`, `visibleScoreUpdated = false`, điểm hiển thị vẫn của B.
- `requestNavigate({to, intentSeq})` chỉ cho phép khi `intentSeq` bằng đúng ý định hiện hành; ý định cũ trả `allowed = false`, `reason = STALE_INTENT`; không có ý định hiện hành trả `NO_CURRENT_INTENT`.

Bằng chứng mô hình thuần (Node):

| Bước | Kết quả đo |
| --- | --- |
| Buộc A rồi B | `intentSeq` 1 → 2; điểm hiển thị sau khi buộc B là `null` |
| Kết quả B (`intentSeq = 2`, stars 2) | `APPLIED_CURRENT`, cập nhật hiển thị B 2 sao |
| Kết quả A đến muộn (`intentSeq = 1`, stars 3) | `STORED_ONLY`; kho A ghi 3 sao, `appliedCount = 1`; hiển thị vẫn B 2 sao; `visibleScoreUpdated = false` |
| Gửi lại kết quả A | `DUPLICATE_RESULT`; `appliedToStore = false`; kho A vẫn `appliedCount = 1`, 3 sao |
| Điều hướng với `intentSeq = 1` | bị từ chối `STALE_INTENT` |
| Điều hướng với `intentSeq = 2` | được phép `NAVIGATED`, `navigationCount = 1` |
| Quay lại buộc A (seq 3) | nạp lại điểm A từ kho (`scoreHydratedFromStore = true`, 3 sao) |
| Kho điểm | 2 khóa, `appliedCount` A = 1, B = 1 |

Bằng chứng DOM Chromium thật (virtual origin `http://codenavi.test`, `context.route`, 0 socket lắng nghe, 0 yêu cầu mạng ra ngoài, 0 lỗi trang):

| Quan sát DOM | Giá trị đo |
| --- | --- |
| A bắt đầu (seq 1), yêu cầu kết quả A bị giữ trong route | `aRequestHeldWhileBSwitched = true` |
| Sang B (seq 2), kết quả B về trước | DOM: problem 202, mode `sql_query`, revision `tc06-intent-rev-b`, điểm `2★ / 2`, `scoreProblemId = 202`, seq 2, pathname `/harness.html`; `APPLIED_CURRENT` |
| Thả kết quả A muộn | `STORED_ONLY`; kho A 101 ghi 3 sao `appliedCount = 1`; `visibleScoreUpdated = false`; điểm hiển thị vẫn B 2 sao; DOM sau A giống hệt DOM trước A; pathname vẫn `/harness.html` |
| Yêu cầu điều hướng cũ (`intentSeq = 1`) | bị từ chối `STALE_INTENT`; DOM không đổi; nhật ký điều hướng 0 |
| Người dùng bấm nút điều hướng theo ý định hiện hành (seq 2) | được phép `NAVIGATED`, `navigationCount = 1`, nhật ký DOM ghi `/codenavi/problems/101` đúng 1 lần |
| Kho điểm và ý định sau cùng | 2 khóa, `appliedCount` A = 1, B = 1; hiển thị vẫn B 2 sao; ý định hiện hành vẫn B seq 2 |

Phạm vi DOM: đây là harness DOM tập trung trên module thuần mới, không phải toàn bộ workspace SPA (các tệp workspace đang bẩn trong cây làm việc bị bỏ qua; audit chỉ chạy trên cây sạch).

## 3. 06H — Vòng đời biên soạn: bằng chứng một phần, còn mở

Chạy HTTP thật trên `createApp` sạch (`MemoryStore`, `127.0.0.1` cổng 0, xác thực theo vai trò tác giả/admin/học viên qua lớp `authenticate` của ứng dụng, CSRF + `Origin`):

| Bước | Kết quả đo |
| --- | --- |
| Tạo nháp | HTTP 201, trạng thái `draft`; danh mục khách tổng 0, không chứa nháp; chi tiết khách HTTP 404 `PROBLEM_NOT_FOUND` |
| Duyệt riêng (review/approve) | Không có tuyến đường trong danh mục định tuyến (60 điểm cuối, nhóm authoring 10 điểm cuối, 0 tuyến review/approve); thăm dò HTTP 404 `ROUTE_NOT_FOUND` |
| Máy kiểm chứng (`validate`) | HTTP 200, trạng thái `validated`, runtimes `[python]` (đây là kiểm chứng máy, không phải duyệt của người) |
| Xuất bản (`publish`) bởi admin | HTTP 200, trạng thái `published`; danh mục khách tổng 1, đúng revision 1 và tiêu đề bản 1; chi tiết khách 200 |
| Nộp cũ của học viên trên bản 1 | HTTP 202; chạy xong `AC`, `finished`, gắn revision 1 |
| Nhận báo lỗi | Không có tuyến đường report/issue/complaint/ticket trong danh mục (0 tuyến); thăm dò HTTP 404 `ROUTE_NOT_FOUND` |
| Sửa phiên bản (bản 2) | Tạo nháp 201 `draft` (danh mục vẫn giữ bản 1); `validate` 200 `validated`; `publish` 200 `published`; danh mục khách tổng 1, chuyển sang revision 2 và tiêu đề bản 2, tiêu đề cũ vắng mặt; danh sách revision 2 mục, cả bản 1 và 2 đều `published` |
| Xung đột bản cũ (nháp 3 chưa kiểm chứng) | Tạo nháp 3 HTTP 201; `publish` trả HTTP 409 `VALIDATED_REVISION_REQUIRED`; con trỏ bản phát hành vẫn ở bản 2; danh mục không đổi; không có trường `expectedVersion` trong hợp đồng `publish` tại HEAD |
| Bản nộp cũ sau khi phát hành bản 2 | Vẫn trỏ revision 1, `AC`; lịch sử học viên vẫn 1 hàng cho đề; không trỏ bản hiện hành 2 |
| Đối soát | 19 kiểm tra, 0 lỗi khớp; xem bảng dưới |

Bảng đối soát 06H:

| Đại lượng | Giá trị đo |
| --- | --- |
| Hàng revision trong kho / danh sách API | 3 / 3 |
| Trạng thái revision (sắp xếp) | `draft`, `published`, `published` |
| Hàng publication cho đề | 1; con trỏ hiện hành khớp bản 2; digest khớp digest bản 2 |
| Hàng problem trong miền | 1; `hidden = false` |
| Danh mục công khai | tổng 1; revision khớp bản 2; tiêu đề khớp bản 2 |
| Hàng bản nộp cũ của đề | 1; revision khớp bản 1; digest khớp bản 1; không khớp bản hiện hành 2 |
| Audit revision | tạo 3, kiểm chứng 2, xuất bản 2, lưu trữ 0 |
| Số kiểm tra đối soát / lỗi | 19 / 0 (`mismatchCount = 0`) |

Lý do 06H vẫn **mở**: tại HEAD sạch không tồn tại tuyến đường duyệt riêng (review/approve) và không tồn tại tuyến đường nhận báo lỗi cho đề (report/issue/complaint/ticket); cả hai thăm dò HTTP đều trả 404 `ROUTE_NOT_FOUND` (đối chiếu danh mục 60 điểm cuối, nhóm authoring 10 điểm cuối). `publish` cũng không nhận trường `expectedVersion` mà dùng hàng rào trạng thái/digest/epoch xuất bản (409). Vì vậy chỉ phần nháp → kiểm chứng máy → xuất bản → sửa phiên bản → xung đột bản cũ → đối soát được chứng minh thực trên HTTP; hai tiểu mục duyệt riêng và nhận báo lỗi không thể chạy thật nên mục 06H chưa thể đánh dấu hoàn tất.

## 4. Các mục NOT_RUN và giới hạn

- Máy chủ Spring thật: `NOT_RUN`.
- Nghiên cứu người học thực tế: `NOT_RUN_HUMAN_STUDY`.
- Phê duyệt của chủ sản phẩm: `PENDING_HUMAN`.
- Chứng nhận G6 trên hệ đích: `NOT_RUN`.
- Trình đọc màn hình: `NOT_RUN_SCREEN_READER`.
- Chạy GitHub Actions CI: `NOT_RUN_CI`.
- Sandbox Linux bên ngoài: `NOT_RUN_EXTERNAL_SANDBOX`.
- Worker SQL PostgreSQL/MySQL gốc: `NOT_RUN`; chỉ dùng `node:sqlite` trong tiến trình.
- Không dùng Docker, không dùng MongoDB ngoài, không dùng GoJudge sandbox, không dùng cổng 8888.
- Không chạm cây làm việc bẩn của production; mọi lần chạy lấy từ `git archive HEAD` mới.
- Không có tuyến duyệt riêng hay nhận báo lỗi tại HEAD: xem mục 3.
