<!-- layout: historical -->

# Phase 93 — Hoàn thiện hạn mức, đối soát theo requestId, trần gắn digest duyệt, độ trễ từng bước và tắt AI vẫn chấm bài

Tài liệu này tổng hợp phần bổ sung cho Phase 93 sau commit nền `9a0f224` (4 mục đã tick trên PostgreSQL 17.12 container thật + Python stdlib) và commit `f1ca2e7` (bổ sung bằng chứng hạn mức + HTTP thật khi tắt AI, trong đó phát hiện finding khoảng trống tự bấm giờ các bước con trên happy path). Commit tiếp theo sửa đúng **10 dòng bổ sung tại một chỗ** trong `workers/tutor-index/src/codenavi_tutor_index/tutor_cost_ledger.py` (hàm `InMemoryCostLedger.execute`) để khép finding đó, và tick nốt mục hạn mức/độ trễ từng bước còn mở — **Phase 93 đạt 6/6 mục trong phạm vi ghi rõ bên dưới**.

## Chạy ở đâu và phạm vi ghi nhãn

- Audit: `node infra/release/tutor-ops-phase93-audit.mjs` (hỗ trợ `--out <thư_mục>`) sinh [`infra/release/tutor-ops-phase93-evidence-v1.json`](../../../infra/release/tutor-ops-phase93-evidence-v1.json) tất định (`summary` khớp 100% khi chạy lại trên cây `git archive HEAD` sạch).
- Test Node: `node --test tests/infra/tutor-ops-phase93.test.mjs` — chạy lại **toàn bộ** phần Python lẫn HTTP thật (0 skipped).
- Hai phần thực thi:
  1. **Python thuần stdlib** chạy bằng `python -B -S` và `PYTHONDONTWRITEBYTECODE=1` (0 file `.pyc` ghi vào repo, **0 container Docker** trong audit Node, 0 Mongo ngoài). Nhà cung cấp mô hình trong các phép thử ledger là hàm giả lập (`simulated-model`), **0 lời gọi LLM thật**. Riêng hồi quy độc lập kèm `CODENAVI_TUTOR_OPS_DOCKER=1` chạy lại nhóm PostgreSQL thật bên dưới.
  2. **HTTP thật tới `createApp`** (cây sạch `HEAD`, `MemoryStore`, `worker: false`, lắng nghe `127.0.0.1` cổng 0 — không dùng 8888) với executor System Design thật trong tiến trình (`sysdesign_sim`). Run và Submit đi qua HTTP `fetch` thật kèm cookie phiên, CSRF và header `Origin` hợp lệ.

## 1. Độ trễ từng bước: sửa đúng gốc của `execute()` để tự ghi bước con trên happy path

**Finding trước (`FINDING-P93-HAPPY-PATH-AUTOSTEP-LATENCY-GAP`, ở commit `f1ca2e7`)**: trước bản vá, `InMemoryCostLedger.execute()` trên đường thành công chỉ tự ghi `request_total` (nhờ `settle`/`markUnknown` truyền `latencyMs` tổng), bước `estimate` chỉ tự ghi khi ước tính lỗi, còn `reserve` / gọi provider / `settle` không được tự bấm giờ riêng. `stepP95Ms` ghi đúng bước tùy ý (ví dụ `model_generate` p95 = 100 trên 5 mẫu) chỉ khi bên gọi tự gọi `recordLatency`.

**Thay đổi tối thiểu trong `InMemoryCostLedger.execute` (+10 dòng, chỉ thêm phép đo, không đổi chữ ký hàm, ngân sách, trạng thái hay số lần gọi provider)**:
- Sau khi ước tính hợp lệ: tự ghi `recordLatency(..., step="estimate")` cho cả đường thành công (các nhánh lỗi ước tính vẫn ghi `step="estimate"` kèm mã lỗi như cũ, không bị tính hai lần).
- Quanh lời gọi `self.reserve(...)`: tự ghi `step="reserve"` (kể cả khi bị từ chối trần/rate limit).
- Quanh lời gọi `self.cancelBeforeSend(requestId)` nếu hủy trước gửi: tự ghi `step="cancel_before_send"`.
- Quanh lời gọi `providerCall()`: tự ghi `step="provider"` — ghi khi gọi xong trả kết quả và cũng ghi trong nhánh `except (TimeoutError, ConnectionError)` (kèm cờ `timeout=True` đúng loại lỗi).
- Quanh lời gọi `self.settle(...)`: tự ghi `step="settle"`.
- Giữ nguyên truyền `latencyMs` tổng vào `settle`/`markUnknown` như trước để `request_total` vẫn là tổng thời gian end-to-end và vẫn được ghi **đúng 1 lần**; các lệnh ghi latency bước con truyền `errorCode=None` nên **không thay đổi `errorCounts`** (số đếm mã lỗi và lỗi lọc enum giữ nguyên như trước).

**Kết quả đo lại trên `observabilitySnapshot()`**:
- Qua `ledger.execute(...)` trực tiếp trên happy path: `executeHappyPathAutoStepKeysSorted = ["estimate", "provider", "request_total", "reserve", "settle"]` — đủ 5 khóa tự động, không cần bên gọi tự gọi `recordLatency`.
- Qua cổng dịch vụ cấp cao `TutorOperationsService.askTutor(...)` (đường ứng dụng gọi thật): `tutorServiceAskTutorAutoStepKeysSorted = ["estimate", "provider", "request_total", "reserve", "settle"]` — `askTutor` hưởng ngay bấm giờ bước con từ `execute` mà không cần sửa lớp service.
- Trên ca ước tính thất bại: `estimateFailureAutoStepKeysSorted = ["estimate"]` (chỉ bước lỗi tương ứng, không sinh bước giả sau khi dừng sớm).
- `promptTokens` và `completionTokens` vẫn chính xác; mã lỗi đã lọc enum: ném lỗi chứa canary (`password=hunter2`, `password=esthunter`, `token=CANARY_TOKEN_99`, `secret.internal`) vào provider timeout và `errorCode` lỗi thì `errorCounts` chỉ chứa khóa hợp lệ (`nonEnumErrorKeysCount = 0`) và chuỗi JSON telemetry có **0** chuỗi bí mật/mật khẩu canary (`secretOrRawErrorLeakCountInTelemetryJson = 0`).
- **Hồi quy Python**:
  - 37/37 test thuần stdlib (`test_tc93` không phải PG, `test_tc91`, `test_tc100`) chạy bằng `python -B -S` đều pass, 0 fail, 0 skip.
  - Kèm `CODENAVI_TUTOR_OPS_DOCKER=1` trên **PostgreSQL 17.12 container thật dùng-một-lần** (`_DisposablePg17` tự tạo container nhãn `io.codenavi.tc93` bind `127.0.0.1` cổng ngẫu nhiên và tự `docker rm --force --volumes` bằng exact container ID trong `finally`): toàn bộ **20/20 test `test_tc93` pass** (bao gồm nhóm `TestTc93Postgres17AtomicLedger` kiểm nguyên tử SQL `NUMERIC` trên PG thật), `0` skipped, và sau khi chạy còn **0** container `cn-tutor93-*` tồn dư. Controller cũng kiểm chứng lệnh này trên cây sạch của committer trước khi ghi commit.

## 2. Trần theo người/ngày/lượt, giữ chỗ trước gọi và đối soát theo requestId (tiếp tục đạt)

- **Trần theo người, ngày, lượt và tần suất**: hết trần ngày trả `DAILY_BUDGET_EXHAUSTED` (giữ hold 0 thêm), sang ngày mới được cấp lại, người dùng B độc lập với người dùng A; trần mỗi lượt bằng mức trần thì cho giữ, vượt mức trần bị từ chối `TURN_LIMIT_EXCEEDED` với `holdAddedUsd = 0`; giới hạn tần suất trả `RATE_LIMITED` kèm `retryAfterSeconds` nguyên dương.
- **Giữ chỗ trước khi gọi**: spy `providerCall` kiểm ngay bên trong nó thấy bản ghi `requestId` ở `state = reserved`, `budgetSnapshot` đã có `reservedUsd = 60` và headroom còn 40 → `reserveBeforeProviderVerified = true`.
- **Đối soát theo requestId**: quyết toán `actualUsd` một lần; `execute` lặp cùng `requestId` không gọi lại provider; timeout sau gửi giữ `unknown_pending_reconcile` qua 4 lần `reconcileStatus` (`providerCalls` vẫn = 1, không tự retry), sau đó `reconcile(requestId, ...)` chuyển `settled` và lần `reconcile` lặp có `idempotentReplay: true`.

## 3. Không vượt trần đã duyệt, trùng không tính hai lần, tắt AI vẫn chạy và nộp bài (tiếp tục đạt)

- Trần ngày neo vào `TutorRolloutController.approvedConfigDigest` (SHA-256 trên các trường phê duyệt có chứa `budgets`): đổi `dailyCapUsd` từ 100 lên 500 qua `configOverride` bị `evaluateGate` từ chối `enabled: false`, `configurationDrift: true`, `reason: "CONFIGURATION_DRIFT"`.
- Stress 24 thread (`Barrier(24)`, mỗi lượt giữ 40 trên trần ngày 100 mỗi người): chiếm dụng `spent + reserved` quan sát lớn nhất là **80 ≤ 100** mỗi người, không bao giờ vượt trần.
- 20 thread cùng giữ chỗ trên **cùng một `requestId`** (`Barrier(20)`): đúng **1** khoản hold mới (`reservedUsd = 60`), 19 lượt `idempotentReplay`.
- Khi `TutorOperationsService(providerEnabled = False)`: mỗi lượt hỏi tutor trả gợi ý tĩnh `author_fallback` (`providerCalled = false`, `providerSpyCalls = 0`, `ledgerGrantedCount = 0`). Trong trạng thái tắt AI này, gửi **HTTP POST Run thật** và **POST Submit thật** tới `createApp` chạy executor thật `sysdesign_sim`: Run đạt **`AC`** (không có `stars`), Submit đạt **`AC`, `stars = 3`**.

## Ranh giới `NOT_RUN` / nhãn mô hình (không suy rộng)

- LLM/nhà cung cấp AI thật: **`NOT_RUN`** — mọi hàm provider trong bài kiểm là hàm giả lập (`simulated-model`).
- Chữ ký chủ quản lý vận hành thật: `PENDING_HUMAN` — nhãn `SIMULATED_APPROVAL_FOR_DRILL` với `realOwnerSignOff: false` (đã ghi rõ trong evidence).
- Chấm bài thật khi tắt AI kiểm chứng trên môn System Design (`sysdesign_sim` trong tiến trình); 3 môn sandbox ngoài (Algorithm/SQL/Pattern trên Linux go-judge/sandbox) `NOT_RUN_EXTERNAL_SANDBOX`. Chỉ mục còn mở tiếp theo của Phase 93 không còn (6/6 mục kỹ thuật trong phạm vi ghi ở trên đã đạt; việc đo p95/cost với LLM thật trên production thuộc bảng mô hình/đo staging của các phase mô hình khác, ngoài phạm vi offline).
