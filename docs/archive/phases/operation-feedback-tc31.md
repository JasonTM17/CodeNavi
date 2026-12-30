<!-- layout: historical -->

# Phase 31 — Bảng chuyển trạng thái thao tác, phục hồi lỗi và bằng chứng focus

Bổ sung phần còn mở của Phase 31 (bảng chuyển trạng thái theo thao tác, ghép hành động an toàn/nút thử lại/mã hỗ trợ/nhãn song ngữ, giả lập 401/403/409/429/503/timeout sau ghi và bàn giao bằng chứng có nút hành động + focus sau thử lại). Các mục đã tick trước đó (`loadSeq` chặn phản hồi muộn của A sau B, 403 gỡ dữ liệu B, `TC-31`) được giữ nguyên và chạy hồi quy lại.

## Thành phần

1. **Bảng chuyển trạng thái thuần** trong [`tests/spec-models/domain/feedback-states.mjs`](../../../tests/spec-models/domain/feedback-states.mjs) (append-only, không đổi hợp đồng `verdictState`/`patternViolations`/`systemDesignExplanation` đã có; module domain vẫn 0 DOM, 0 fetch, 0 clock):
   - `OPERATION_FEEDBACK_OPERATIONS`: `catalog-read`, `problem-read`, `run`, `submit`, `bookmark-write`.
   - 7 trạng thái lõi theo đúng đề bài: `loading`, `empty`, `session-error`, `offline`, `stale`, `rate-limited`, `unknown-outcome` — cộng 3 trạng thái bổ sung để **không gộp lỗi** vào nhau: `forbidden` (403), `conflict` (409), `service-error` (503/5xx). Cộng thêm `idle`, `ready` và trạng thái kết quả đối soát `reconciled-missing` trong hàm chuyển cạnh.
   - `buildOperationFeedbackTransitionTable()` trả 50 dòng `(operation, state)` và tập cạnh `(operation, from, event, to)`; `nextOperationFeedback(operation, from, event)` xử lý sự kiện tiếp theo; `classifyOperationFailure({ operation, code, httpStatus, isOffline, timeoutAfterWrite })` ánh xạ lỗi HTTP/fetch thật (kể cả `HTTP_403`/`SESSION_REQUIRED` từ body non-JSON và `IDEMPOTENCY_CONFLICT` từ server) sang dòng trạng thái.
   - `planPostWriteTimeoutRecovery({ operation })` định nghĩa chính sách sau timeout của lệnh ghi: `blindRetryAllowed: false`, `fakeSuccessAllowed: false`, `retryLockedUntilReconciled: true`, bước tiếp theo `CHECK_HISTORY_FIRST` và khi thử lại thật (chỉ sau khi lịch sử xác nhận máy chủ chưa nhận lệnh) phải dùng **cùng khóa idempotency**.

2. **Ghép lỗi với hành động an toàn, nút thử lại, mã hỗ trợ và nhãn song ngữ**
   - Mọi dòng `error: true` đều có `safeAction` + `actionLabelVi`/`actionLabelEn` là nút chính **bật** (`enabled`), mảng `controls` đầy đủ `labelVi`/`labelEn`/`disabled`, `supportCode` không rỗng, `messageVi`/`messageEn` và `titleVi`/`titleEn`, `role` thông báo dễ hiểu. Tuyệt đối `fakeSuccess: false`, `autoRetry: false`, `preservesDraft: true`.
   - Riêng `unknown-outcome` (timeout sau khi gửi lệnh ghi): nút `retry` bị **`disabled: true`** ở mọi nút retry trong `controls` (`retryDisabled: true`); hành động an toàn được bật là `check-history` (*Kiểm tra lịch sử trước* / *Check history first*). Chỉ khi đọc lịch sử/receipt xác nhận:
     - `RECONCILED_FOUND` → `ready` (`requiresServerVerdict: true`, không tạo lượt mới);
     - `RECONCILED_MISSING` → `reconciled-missing` — lúc này mới mở nút thử lại bằng tay với cùng khóa idempotency (vẫn không tự gọi `autoRetry`).
   - `session-error` (401), `forbidden` (403), `conflict` (409) cũng khóa nút retry mù (`retryDisabled: true`) và chỉ cho phép hành động an toàn tương ứng (đăng nhập lại / quay về bài công khai / tải bản mới nhất để đối chiếu). `rate-limited` (429) và `service-error` (503) cho thử lại bằng tay, không tự động lặp.

3. **Vá phần hiển thị lỗi của drawer danh sách bài** trong [`apps/web/src/components/problem-drawer.mjs`](../../../apps/web/src/components/problem-drawer.mjs) (dựa trên blob `HEAD` qua `extraHeadEdits`, không lấy file dirty của phiên khác):
   - Trước đây mọi lỗi tải danh sách đều gộp chung thành *"Không tải được danh sách bài. Thử lại"* và không hiển thị mã hỗ trợ. Nay `classifyDrawerLoadError` tách 5 nhóm: lỗi phiên (`SESSION_REQUIRED`/`HTTP_401`), mất quyền (`FORBIDDEN`/`HTTP_403` → `data-feedback-state="forbidden"`), giới hạn tần suất (`RATE_LIMITED`/`HTTP_429`), mất mạng/timeout (`TIMEOUT`/`TypeError` → `offline`), lỗi dịch vụ (`service-error`).
   - Hộp lỗi có `role="alert"`, `data-feedback-state`, `data-support-code`, câu giải thích ngắn + câu hành động an toàn + dòng *"Mã hỗ trợ: `<code>`"* / *"Support code: `<code>`"* và **đúng 1 nút `<button>Thử lại</button>`**. Giữ nguyên hợp đồng cũ: text vẫn chứa `"Không tải được danh sách bài"`, chỉ có `['Thử lại']` trong hộp lỗi, dữ liệu đã mất quyền không được render lại, 0 retry tự động.
   - **Focus sau thử lại** (kể cả khi click gây thay thế nút DOM cũ bằng skeleton):
     - Thử lại vẫn lỗi → focus được đặt lại vào nút thử lại mới (`data-action="retry-catalog"`), không rơi về `BODY`.
     - Đổi ngôn ngữ vi ↔ en khi đang hiện lỗi (`refresh()`) → hộp lỗi render lại bằng ngôn ngữ mới (`Retry` / `Support code: ...`), và nếu focus đang ở nút thử lại thì **giữ focus trên nút thử lại mới**.
     - Thử lại thành công → danh sách render lại và focus chuyển vào ô tìm kiếm bên trong drawer.

## Kết quả kiểm chứng (`tests/infra/operation-feedback-tc31.test.mjs`)

Chạy hoàn toàn trên cây `git archive HEAD` sạch qua committer kiểm chứng trước khi commit:

- **Phần Node thuần**: bảng 50 dòng × đủ 7 trạng thái lõi trên 5 thao tác; mọi dòng lỗi có hành động an toàn, support code, nhãn song ngữ; timeout lệnh ghi → `unknown-outcome` khóa retry còn timeout lệnh đọc → `offline`; các phản ứng 401/403/409/429/503 giữ nguyên mã hỗ trợ server (`IDEMPOTENCY_CONFLICT` không bị ghi đè thành mã chung chung).
- **Phần Chromium thật** (nguồn ảo `http://tc31-phase31.test` chặn toàn bộ bằng `context.route('**/*')`, **0 socket lắng nghe**, không dùng cổng 8888, phục vụ file `.mjs` thật từ `apps/web`):
  1. **`problem-drawer.mjs` production thật**: mô phỏng `401` (body HTML → `SESSION_REQUIRED`), `403` (`FORBIDDEN`), `429` (`RATE_LIMITED`), `503` (`SERVICE_UNAVAILABLE`) — từng trường hợp có đúng `data-feedback-state`, mã hỗ trợ hiển thị, đúng 1 nút `Thử lại`, `role="alert"`, **0 request thêm sau 300 ms**. Focus sau thử lại thất bại nằm trên nút `Thử lại` mới; chuyển `en` đang lỗi hiển thị `Retry` và `Support code:` và giữ focus; thử lại thành công render bài `Bai-OK-Sau-Retry-77` và đưa focus vào ô `INPUT` tìm kiếm. 0 lỗi `pageerror` uncaught.
  2. **Phản hồi muộn khi ngườI dùng đã chuyển bài** trên `renderGameLevelView` production thật: mở bài `11` (route giữ phản hồi `650 ms`) rồi chuyển sang bài `12` (nhanh) — kiểm **cả 2 biến thể** `abort-and-isCurrent` (chuẩn `main.mjs`: `AbortController.abort()` + `ctx.isCurrent()`) và `isCurrent-only-no-abort` (không hủy signal, chỉ `ctx.isCurrent()` trả false). Sau khi A về muộn (đã xác nhận route thực sự fulfill A sau 650 ms), DOM chỉ chứa `STATEMENT_FAST_B_12_UNIQUE` và **không** chứa `STATEMENT_LATE_A_11_UNIQUE`; 0 lỗi `pageerror`. Ngoài ra drawer tiếp tục dùng bộ đếm `loadSeq` đã được TC-31 kiểm chứng.
  3. **Giả lập 401/403/409/429/503 và timeout sau ghi**: gửi `fetch` POST thật từ trình duyệt tới endpoint `/sim-write/*` bị chặn bằng Playwright route. Các mã `401`/`403`/`409`/`429`/`503` trả đúng trạng thái tương ứng (`session-error`/`forbidden`/`conflict`/`rate-limited`/`service-error`), `isSuccess: false`, `fakeSuccess: false`. Timeout sau ghi dùng `AbortSignal.timeout(120)` thật trên request mà "máy chủ" đã đếm nhận lệnh và chỉ phản hồi sau `420 ms`: state machine vào `unknown-outcome`, nút `retry` trong DOM là `<button disabled>` nên gọi `.click()` không kích hoạt handler (`retryClickHadEffect: false`), rồi bấm nút an toàn `check-history` thực hiện **`GET`** đọc lịch sử (1 lượt đọc), nhận `found: true` → chuyển `ready` mà **không tạo thêm bất kỳ lệnh ghi nào**. Tổng số POST write phía route nhận được đúng **6** (`401`/`403`/`409`/`429`/`503`/`timeout-after-write` mỗi loại đúng **1** lần — 0 lệnh mới phát sinh từ retry).

## Giới hạn phạm vi (không suy rộng)

- Phần bảng chuyển trạng thái lệnh ghi (`run`/`submit`/`bookmark-write`) và nút điều khiển được kiểm chứng qua **state machine thật + bộ nút DOM render từ `row.controls` + fetch thật** trong Chromium. Việc nối `planPostWriteTimeoutRecovery` trực tiếp vào nút Run/Submit trong `workspace-view.mjs` **chưa thay đổi trong commit này** (tệp đó đang được một phiên khác sửa dở trong working tree); drawer danh sách bài và màn game `level-view.mjs` thì đã chạy trực tiếp trên mã production thật (riêng `level-view` dùng cơ chế guard sẵn có của nó).
- `workspace-view.mjs` trên `HEAD` đã có guard `routeActive()`/`viewSignal` riêng; phần màn hình workspace chạy từ trình duyệt ngoài luồng này không nằm trong bằng chứng test mới.
- Lỗi thật của môi trường production (Mongo/Postgres ngoài, sandbox ngoài go-judge/SQL) `NOT_RUN` — các mô phỏng lỗi HTTP trong test là **route giả lập tường minh** đúng nghĩa *"Giả lập 401, 403, 409, 429, 503 và timeout sau ghi"*.
