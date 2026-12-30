<!-- layout: historical -->

# Trợ giảng AI & RAG — Bằng chứng offline/diễn tập Phase 93, 94 và 100

Tài liệu này ghi lại phần **hiện thực và chạy thật offline / diễn tập cục bộ** của TC-93, TC-94 và TC-100. Mọi phần cần con người chấm mù, thí điểm staging thật với học viên thật, LLM thật, 7 ngày quan sát production thật hoặc chữ ký duyệt thật đều được giữ nguyên trạng thái `NOT_RUN` / `PENDING_HUMAN` / `PENDING_OWNER_SIGNOFF`, không được thay bằng dữ liệu bịa.

## 1. Nhãn bằng chứng và ranh giới phạm vi

| Nhãn | Ý nghĩa | Phạm vi trong tài liệu |
| --- | --- | --- |
| `simulated-model` | Mô hình logic/thống kê chạy thật trong Python stdlib thuần (đồng hồ giả/đồng hồ ảo, provider giả lập, không gọi LLM thật) | Sổ chi phí in-memory, circuit breaker, ITT/cỡ mẫu/khoảng tin cậy, pre-registration, opt-out/xóa/tắt giữa phiên, cờ rollout và kill-switch |
| `synthetic-protocol-fixture` / `synthetic-7d-model` | Dữ liệu bảng mô phỏng cố định để kiểm bộ tính thống kê và cổng logic | Bảng chênh lệch môn Phase 94 và bảng 7 ngày × 4 môn Phase 100. **Không phải kết quả thí điểm học viên thật và không phải số đo production thật.** |
| `measured-local-pg17-container` | Đo trực tiếp trên PostgreSQL 17 thật trong container disposable chỉ do run này tạo và xóa | Chạy đua 2 connection thật cho SQL `UPDATE ... WHERE spent+reserved+est <= cap RETURNING` + `INSERT ... ON CONFLICT (request_id) DO NOTHING` |
| `measured-local-pure-process` | Đo wall-clock thật bằng `time.perf_counter()` trong tiến trình Python cục bộ | Lan truyền kill-switch trên 4 `threading.Thread` thật với cache cờ cục bộ TTL ngắn |

Ranh giới **không chạy và không được suy diễn từ mô hình**:

- **Phase 92 (`NOT_RUN` / `PENDING_HUMAN`):** tập đóng băng 200 câu (4 × 50), 2 người chấm mù độc lập trên 400 phiếu, đồng thuận `Cohen's kappa >= 0.75` và phân xử bất đồng **chưa được thực hiện**. Không tạo phiếu chấm giả, không nội suy hệ số kappa.
- **Phase 94 staging thật (`NOT_RUN`):** chưa chạy RCT trên môi trường staging thật, chưa có học viên thật phân nhóm tự nguyện, chưa đo tự giải bài mới trên học viên thật, chưa kiểm mở nguồn trên điện thoại thật (web/Android thử), chưa có phê duyệt dữ liệu hay xác nhận phạm vi mở của chủ sản phẩm. Vì vậy mọi fixture trong tài liệu đều nhận quyết định `keep_closed` (`OPEN_NOT_ALLOWED`).
- **Phase 100 production và ký duyệt thật (`NOT_RUN` / `PENDING_OWNER_SIGNOFF`):** chưa gọi LLM thật, chưa quan sát production 7 ngày thật sau mở từng môn, chưa có chữ ký của chủ sản phẩm và vận hành trên bản triển khai thật. Giá trị phê duyệt trong mô hình là `SIMULATED_APPROVAL_FOR_DRILL` (`realOwnerSignOff: false`), và cờ `productionReleaseAuthorized` luôn là `false`.

## 2. Module và test mới (không sửa file cũ)

Ba module thuần stdlib ở tầng import (chỉ `psycopg` được import lazy bên trong hàm mở kết nối PostgreSQL), chạy được trên Python 3.14, Python 3.12 và chế độ `python -S`:

- `workers/tutor-index/src/codenavi_tutor_index/tutor_cost_ledger.py` — sổ chi phí 3 trạng thái lõi, idempotency theo `requestId`, trần ngày theo phạm vi, trần lượt, rate limit user/toàn hệ, circuit breaker cô lập, runner luồng `run`/`submit` nền, SQL builder và `PostgresCostLedgerRepository`.
- `workers/tutor-index/src/codenavi_tutor_index/pilot_protocol.py` — pre-registration khóa hash SHA-256 JSON canonical, ITT, cỡ mẫu hai tỉ lệ, khoảng tin cậy Wilson và Newcombe, gán nhóm ổn định, mô hình cohort có opt-out/xóa/tắt AI giữa phiên.
- `workers/tutor-index/src/codenavi_tutor_index/tutor_rollout.py` — cờ 4 trụ cột khóa cấu hình duyệt, cache cờ cục bộ theo TTL ở worker, kill-switch và rollback gợi ý tĩnh, diễn tập tích hợp `OfflineTutorOrchestrator` thật từ `workers/tutor-index/src/codenavi_tutor_index/tutor_orchestrator.py`, bảng 7 ngày và quyết định riêng từng môn.

Ba file test mới tại `workers/tutor-index/tests/test_tc93.py`, `workers/tutor-index/tests/test_tc94.py` và `workers/tutor-index/tests/test_tc100.py` gồm **49 test method** (43 pure + 6 PG17 opt-in trong đúng 1 class `TestTc93Postgres17AtomicLedger` gắn `@unittest.skipUnless(os.environ.get('CODENAVI_TUTOR_OPS_DOCKER') == '1', ...)`). Phần pure **0 skipped** khi chạy riêng các class pure (khi chạy cả file mà chưa bật opt-in chỉ 6 test của class PG17 bị skip theo thiết kế). Fixture deterministic từ chạy thật module: `workers/tutor-index/fixtures/tutor-ops-93-94-100-evidence.json` (UTF-8, LF, có test đối chiếu lại với lần chạy trực tiếp của module).

## 3. TC-93 — Chi phí và sự cố trợ giảng

### 3.1. Văn bản TC và kết quả kiểm chứng cốt lõi

> Với trần giả 100 đơn vị và 2 lượt đồng thời mỗi lượt tối đa 60, chỉ 1 lượt đi tiếp. Gửi lại cùng ID không giữ chỗ lần hai.

Công thức ngân sách dùng thống nhất cho cả mô hình in-memory và PostgreSQL `NUMERIC(12,6)`:

```text
occupied_usd = spent_usd + reserved_usd
headroom_usd = cap_usd - spent_usd - reserved_usd
Điều kiện giữ chỗ mới thành công: spent_usd + reserved_usd + estimatedMaxUsd <= cap_usd
```

`reserved_usd` chứa tổng giữ chỗ của các lượt đang ở trạng thái `reserved` **và** các lượt `unknown_pending_reconcile` (giữ nguyên hold khi mất phản hồi sau gửi). Ba trạng thái lõi của vòng đờI sổ:

1. `reserved`: giữ `estimatedMaxUsd` trong `reserved_usd` trước khi gọi provider. Ước tính trần chi phí luôn chạy trước khi gọi provider; nếu `estimateFn` lỗi hoặc trả giá trị không hợp lệ thì trả `ESTIMATION_FAILED` / `INVALID_COST_ESTIMATE`, **0 cuộc gọi provider** và không tạo dòng sổ.
2. `settled`: khi có `usage` (`actualUsd`), quyết toán đúng 1 lần: `spent_usd += actualUsd`, `reserved_usd -= estimatedMaxUsd`. Lần settle/reconcile lặp lại cùng số tiền trả bản đã chốt (`idempotentReplay: true`), không cộng `spent_usd` lần hai; lặp lại với số tiền khác bị từ chối bằng `ValueError` (`SETTLE_CONFLICT_AMOUNT` / `RECONCILE_CONFLICT_AMOUNT`).
3. `unknown_pending_reconcile`: khi timeout hoặc mất kết nối **sau khi đã gửi** tới provider. Chuyển trạng thái nhưng **không giải phóng hold** (`reserved_usd` giữ nguyên `estimatedMaxUsd`), nên ngân sách không thể bị vượt trần trong lúc chưa rõ chi phí. Client gửi lại cùng `requestId` hoặc gọi `reconcileStatus` chỉ đọc trạng thái (`needsReconcile: true`, `autoRetryProvider: false`), tuyệt đối không tự gọi lại provider và không tạo hold mới. Chỉ `reconcile(requestId, actualUsd=... | failedConfirmedByProvider=True)` do luồng đối soát gọi mới chốt sổ: có usage thì quyết toán một lần; provider xác nhận chưa từng nhận thì giải phóng hold vào trạng thái kết thúc `cancelled`.

Trạng thái phụ `cancelled` dùng cho hủy **trước khi gửi** (`cancelBeforeSend` khi `provider_call_count = 0` và `provider_sent = false`) hoặc đối soát xác nhận provider không nhận request; nó không còn giữ chỗ (`reservedHoldUsd = 0`) và replay cùng `requestId` không bao giờ mở lại giữ chỗ.

Quy ước mã từ chối rõ ràng để vừa phân biệt hết sạch trần ngày vừa phân biệt trần còn lại không đủ cho lượt lớn:

- Khi `spent + reserved + est > cap` và `headroom > 0` (còn headroom nhưng nhỏ hơn lượt mới): trả `BUDGET_CAP_EXCEEDED` — trường hợp lượt thứ hai `est=60` trên cap 100 sau lượt đầu 60.
- Khi `headroom <= 0` (ngân sách ngày đã bị chi tiêu/giữ chỗ hết sạch): trả `DAILY_BUDGET_EXHAUSTED`. Key trần mặc định là `(scope_key, budget_day)` với `scope_key = userScope` (cấu hình `scopeBy='global'` dùng key `(global, budget_day)`). Sang `day` kế tiếp hoặc `userScope` khác có budget key độc lập. Trần mỗi lượt `perTurnMaxUsd` từ chối `TURN_LIMIT_EXCEEDED` trước khi giữ chỗ.

### 3.2. Số đo mô hình in-memory và luồng sự cố (`simulated-model`)

| Ca kiểm | Thực thi thật | Kết quả đo |
| --- | --- | --- |
| 2 thread thật `threading.Thread` + `threading.Barrier(2)` cùng reserve `est=60` trên `cap=100` | 2 requestId khác nhau, cùng `userScope` và `day` | `grantedCount = 1`; 1 lượt `reserved=true` (`holdAddedUsd=60`), 1 lượt `reserved=false`, `code=BUDGET_CAP_EXCEEDED`; `reservedUsd = 60.0`, `spentUsd = 0.0`, `headroomUsd = 40.0` |
| 2 thread thật song song cùng `requestId="req-dup"` (`est=60`, `cap=100`) | `Barrier(2)` cộng 3 lần gửi lại tuần tự tiếp sau | Cả 2 phản hồi `reserved=true`; đúng 1 lượt `idempotentReplay=false`, đúng 1 lượt `idempotentReplay=true`; `grantedCount = 1`; `reservedUsd` vẫn `60.0` (không thành `120`); tổng dòng sổ = 1 |
| Quyết toán 60 → 45 | `reserve(60)` rồi `settle(actualUsd=45, usage={promptTokens:120, completionTokens:80})` | `spentUsd=45.0`, `reservedUsd` giảm từ 60 xuống `0.0`, `freedHeadroomUsd=15.0`, headroom từ 40 lên **`55.0`**; lượt mới `est=60` bị từ chối `BUDGET_CAP_EXCEEDED`, lượt mới `est=50` thành công; settle lại 45 idempotent, settle 46 raise `ValueError` |
| Timeout sau gửi → unknown | `execute` gọi provider giả ném `TimeoutError` sau khi tăng `providerCallCount` | `status = unknown_pending_reconcile`, `needsReconcile = true`; `reservedUsd` **vẫn 60.0**; headroom còn 40 nên lượt `est=45` khác bị chặn; 5 lần `reconcileStatus` + 2 lần `execute` lại cùng `requestId` giữ nguyên trạng thái unknown và **`providerCalls` vẫn đúng bằng 1** |
| Đối soát unknown | `reconcile(actualUsd=42)` 2 lần; sau đó ca unknown thứ 2 `reconcile(failedConfirmedByProvider=True)` | Lần reconcile đầu `spentUsd=42.0`, `reservedUsd=0.0`; lần 2 `idempotentReplay=true`, `spentUsd` vẫn `42.0`. Ca xác nhận không nhận: hold 50 giải phóng về `0.0`, `spentUsd` không đổi. Chuỗi lỗi thô chứa host/mật khẩu giả được lọc thành mã enum (`PROVIDER_TIMEOUT_AFTER_SEND`), kiểm chuỗi JSON sổ không chứa mật khẩu/host |
| Hủy trước gửi | `execute(cancelBeforeSendFlag=True)` và `cancelBeforeSend` trực tiếp | `providerCallCount` ledger và provider spy đều bằng **0**; `reservedUsd` về `0.0`, headroom trở lại 100 |
| Hết trần ngày & hạn mức lượt | Cap 100 quyết toán hết 100 rồi reserve thêm 1 | Trả `DAILY_BUDGET_EXHAUSTED`; ngày hôm sau cùng user và ngày hôm đó của user khác đều reserve bình thường theo trần mới; `perTurnMaxUsd=30` chặn `est=60` bằng `TURN_LIMIT_EXCEEDED` với 0 hold |
| Rate limit user/ngày và toàn hệ/ngày | `maxRequestsPerUserPerDay=2`, `maxRequestsGlobalPerDay=3` | Lượt thứ 3 của cùng user và lượt thứ 4 của toàn hệ bị `RATE_LIMITED` kèm `retryAfterSeconds > 0` nguyên giây; `holdAddedUsd = 0.0`, `reservedUsd` không tăng |
| Ước tính thất bại & quan sát | `estimateFn` raise exception; bơm 100 mẫu độ trễ 10..1000 ms và usage 200/100 token | Trả `ESTIMATION_FAILED`, 0 provider call, không có dòng sổ; `observabilitySnapshot` tính `p95Ms = 950.0` (nearest-rank `ceil(0.95*n)`), thống kê `timeoutCount`, `errorCounts` đã lọc, tổng token 200/100, `alerts` và `reconciliationLedger` |

### 3.3. Circuit breaker cô lập và thử tắt riêng nhà cung cấp

`ProviderCircuitBreaker` đếm lỗi liên tiếp, mở mạch sau `failureThreshold` (ví dụ 2), cooldown bằng đồng hồ giả `clockMs`, chuyển `half_open` và chỉ cấp đúng **1 probe** (`CIRCUIT_HALF_OPEN_BUSY` cho lượt đồng thời thứ hai), probe thành công đóng mạch reset lỗi, probe lỗi mở lại mạch từ mốc đồng hồ mới. Nếu permit half-open được cấp nhưng bị budget/rate-limit từ chối trước khi tới provider thì `releaseUnusedProbe` trả lại slot probe mà không tính lỗi provider. Chuỗi trạng thái đã chạy: `closed → closed → open → half_open → closed`.

Tắt riêng trợ giảng bằng `providerEnabled=False` hoặc breaker `open`:

- 80 lượt hỏi trợ giảng rải đều 4 môn đều nhận fallback gợi ý tĩnh có sẵn (`origin = author_fallback`, `mode = staticHint`, `staticHint`/`hintText`), `providerCalled = false`; số lượt gọi provider AI = **0** và số hold chi phí tạo mới = **0**.
- Cùng lúc, `submitLearningFlow(pillar, 'run')` và `submitLearningFlow(pillar, 'submit')` gọi runner độc lập `LearningFlowRunner`: **100/100 run** và **100/100 submit** đều thành công (`ok = true`, `runOk`/`submitOk` = true, `providerUsed = false`). Sau khi bật lại cổng và để 2 lỗi liên tiếp mở breaker, lượt hỏi tiếp theo nhận fallback `CIRCUIT_OPEN` với 0 cuộc gọi thêm tới provider, còn `submit` vẫn thành công 100%.

### 3.4. Atomic Cost Ledger trên PostgreSQL 17 thật (`measured-local-pg17-container`)

Container disposable do test tự quản lý:

- Image ghim đúng digest `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` (phiên bản server thực đo: `17.12`, `server_version_num = 170012`).
- Tên `cn-tutor93-<8 hex ngẫu nhiên>`, label `io.codenavi.tc93=<token 16 hex>` duy nhất của run (đã đọc lại bằng `docker inspect` kiểm khớp label trước khi dùng). Chỉ tác động lên đúng `container_id` của run, không `prune`, không đụng container khác.
- Publish duy nhất `-p 127.0.0.1::5432` (cổng ephemeral ngẫu nhiên của Docker, ví dụ đo được `57703`, assert `port != 8888` và `port > 0`), `POSTGRES_HOST_AUTH_METHOD=trust` bên trong container cô lập bỏ đi sau run. Chờ `pg_isready` **và** kết nối TCP thật từ host qua `psycopg` chạy `SELECT pg_is_in_recovery()` trả `false`.
- Bảng `tutor.daily_budgets` với `PRIMARY KEY (budget_day, scope_key)`, `cap_usd`/`spent_usd`/`reserved_usd` kiểu `NUMERIC(12,6)` và `CHECK (spent_usd >= 0 AND reserved_usd >= 0)` (đã kiểm truy vấn `pg_constraint` và kiểm `UPDATE reserved_usd = -1` ném `psycopg.errors.CheckViolation`). Bảng `tutor.usage_ledger` có `CONSTRAINT usage_ledger_request_id_uk UNIQUE (request_id)`, khóa ngoại tới `daily_budgets`, cột `state` chỉ nhận các trạng thái hợp lệ và cột `provider_call_count` để kiểm chứng không tự gọi lại.
- Hai câu SQL trong cùng một transaction:

```sql
UPDATE tutor.daily_budgets SET reserved_usd = reserved_usd + %(est)s WHERE budget_day = %(day)s AND scope_key = %(scope)s AND spent_usd + reserved_usd + %(est)s <= cap_usd RETURNING *
```

```sql
INSERT INTO tutor.usage_ledger (request_id, budget_day, scope_key, user_scope, estimated_max_usd, state) VALUES (%(req)s, %(day)s, %(scope)s, %(user_scope)s, %(est)s, 'reserved') ON CONFLICT (request_id) DO NOTHING
```

Nếu `UPDATE` trả 0 dòng thì `ROLLBACK` và đọc lại budget để phân loại `BUDGET_CAP_EXCEEDED` / `DAILY_BUDGET_EXHAUSTED`. Nếu `UPDATE` thành công nhưng `INSERT` có `rowcount == 0` (trùng `request_id`) thì **`conn.rollback()` ngay** để hủy phần cộng `reserved_usd` của transaction này, sau đó đọc lại dòng sổ cũ và trả `idempotentReplay: true`. Quyết toán (`settle`) và đối soát (`reconcile`) khóa bản ghi sổ bằng `UPDATE tutor.usage_ledger ... WHERE state = ... RETURNING *` trong transaction với cập nhật `daily_budgets`; lần gọi trùng sau khi đã commit đọc trạng thái chốt và trả idempotent. Toàn bộ tiền dùng `Decimal` (`NUMERIC(12,6)`), đã test `45.123456` chính xác tới 6 chữ số thập phân.

Kết quả chạy thật trên container PostgreSQL 17.12:

| Ca chạy trên PG17 thật | Số đo thực tế |
| --- | --- |
| Khởi tạo container đến sẵn sàng TCP + `pg_isready` | `1.359 s` (lần đo biên bản; toàn bộ suite PG17 6 test mất khoảng 4–5 s wall) |
| Mở sẵn **2 connection `psycopg` độc lập** (`c1`, `c2`, cả hai `closed = false`) + `threading.Barrier(2)` đua `reserve(60)` trên `cap = 100` | 1 commit giữ chỗ thành công (`code = RESERVED`, `idempotentReplay = false`), 1 bị từ chối (`BUDGET_CAP_EXCEEDED`). DB sau đó: `reserved_usd = 60.000000`, `spent_usd = 0.000000`, `usage_ledger` có đúng **1** dòng. Cửa sổ chạy song song hai lờI gọi đo được `36.185 ms` |
| 2 connection đua cùng `request_id` `est = 60` trên **`cap = 200`** (dư trần để cả hai câu `UPDATE` đều đủ điều kiện chạy) | Cả hai `UPDATE` đều có thể qua điều kiện trần, nhưng transaction thứ hai dính `ON CONFLICT` và bị `ROLLBACK`: DB sau cả hai vẫn có `reserved_usd = 60.000000` (nếu thiếu `ROLLBACK` sẽ thành `120.000000`), 1 dòng `usage_ledger`. Gửi lại tuần tự lần 3 vẫn giữ `reserved_usd = 60.000000` |
| Quyết toán `60 -> 45` và `Decimal('45.123456')` | `60 -> 45`: `spent_usd = 45.000000`, `reserved_usd = 0.000000`, headroom `55`; lượt `est=60` bị chặn, `est=50` thành công. Số `45.123456` lưu và trả về chính xác từng `Decimal`; settle lần 2 idempotent, settle sai số tiền raise `ValueError` không đổi số dư |
| `unknown_pending_reconcile` trên PG17 | Sau `markProviderSent` và `markUnknown`, `reserved_usd` **vẫn 60.000000**; reserve mới `est=45` bị từ chối; `markProviderSent` lặp lại không tăng `provider_call_count` (giữ nguyên 1); `reconcile(actualUsd=42.5)` đưa `spent_usd = 42.500000`, `reserved_usd = 0.000000`; reconcile lần 2 idempotent |
| Đối soát provider chưa từng nhận + hủy trước gửi | Hold 30+20 = `50.000000`; `reconcile(failedConfirmedByProvider=True)` cho hold 30 giải phóng `reserved_usd` còn `20.000000` (`state = cancelled`), lặp lại idempotent; `cancelBeforeSend` cho hold 20 giải phóng còn `reserved_usd = 0.000000`, `provider_call_count = 0` |
| Dọn container trong `finally` | `__exit__` gọi `docker rm --force --volumes <container_id>` và kiểm `docker ps -aq --filter label=io.codenavi.tc93=<token>` rỗng. Sau cả run kiểm `docker ps -a --filter name=cn-tutor93-` cũng **rỗng (0 container)** |

## 4. TC-94 — Thí điểm có đối chứng (mô hình/protocol offline)

### 4.1. Mẫu số ITT: đúng 60%, không dùng 12/17

> Ví dụ kiểm bộ tính với 20 người phân nhóm, 3 bỏ và 12 tự làm đúng. Kết quả là 60%, không dùng 12/17 và không coi đây là cỡ mẫu thật.

`computeIntentToTreat(nAssigned=20, nDropout=3, nSolvedWithoutAi=12)` chạy thật trả:

- `rate = 12 / 20 = 0.6` (`ratePercent = 60.0`, phân số chính xác `Fraction(12, 20) == Fraction(3, 5)`), `denominator = 20`, `numerator = 12`.
- `perProtocolDenominatorNotUsed = 17` (ghi rõ mẫu số per-protocol 17 không được dùng), `perProtocolRateNotUsed = 12/17 ≈ 0.7058823529411765`; test assert `rate != 12/17` (`NotAlmostEqual` places=6).
- `isRealSampleSize: false`, `sampleSizeProvenance: 'illustrative-example-not-real-pilot'`.
- `decidePilotOpen(...)` trả `decision: 'keep_closed'`, `action: 'keep_closed'`, `code: 'OPEN_NOT_ALLOWED'`, `reasonCode: 'INSUFFICIENT_REAL_SAMPLE_AND_NOT_STAGING'` (kèm danh sách lý do thiếu staging, thiếu duyệt dữ liệu, thiếu chủ sản phẩm xác nhận). Hàm này cũng giữ `keep_closed` cho mọi bảng `synthetic-protocol-fixture`; chỉ mở pilot staging khi tất cả cổng thật (mẫu thật đúng provenance, staging đã kiểm, duyệt dữ liệu, chủ sản phẩm xác nhận, đủ cỡ mẫu từng nhóm, CI dưới vượt mức tối thiểu) đồng thời thỏa — mô hình offline không tự gán các cổng đó là true.
- Bảo vệ input: `nAssigned <= 0`, `nDropout > nAssigned`, `nSolvedWithoutAi + nDropout > nAssigned`, số âm hoặc kiểu không phải `int` (kể cả `bool`) đều raise `ValueError` với mã lỗi rõ (`ITT_N_ASSIGNED_MUST_BE_POSITIVE`, `ITT_DROPOUT_EXCEEDS_ASSIGNED`, `ITT_SOLVED_PLUS_DROPOUT_EXCEEDS_ASSIGNED`, ...). Mẫu 20 người chỉ là kiểm bộ tính; cỡ mẫu kế hoạch thật được tính riêng bằng công thức dưới đây.

### 4.2. Pre-registration, holdout và cỡ mẫu

`preRegisterPilot` kiểm và khóa hash SHA-256 của `json.dumps(protocol, sort_keys=True, separators=(',', ':'))` cho protocol gồm:

- `primaryEndpoint` (`selfSolvedWithoutAiOnTransferProblemsRate`), `minimumImprovement`, `alpha = 0.05` hai phía (`sidedness: 'two-sided'`, chặn mọi alpha khác 0.05 trong builder chuẩn), `power = 0.8`.
- `plannedSampleSize` nguyên dương (tổng cả hai nhóm, đi kèm `plannedSampleSizePerArm`).
- `stoppingRule`: mặc định `singleLookAfterPlannedN` (`interimLooks: 0`, `alphaSpending` dồn `0.05` tại look cuối, không nhìn giữa chừng gây phình alpha); hỗ trợ khóa cả cấu hình `alphaSpending` có look giữa (ví dụ `alphaByLook: [0.01, 0.049]` và test sửa lịch alpha cũng bị phát hiện giả mạo).
- `stratification`: đủ 4 môn `algorithm`, `sql`, `patterns`, `system-design` × `proficiencyLevels` (`beginner`, `intermediate`, `advanced`).
- `holdoutExclusion`: `verifyHoldoutExclusion` tính giao của tập ID bài chuyển giao với tập ID bài trong kho truy xuất. Nếu giao khác rỗng (`overlapCount != 0`) thì raise `ValueError('HOLDOUT_TRANSFER_IDS_INTERSECT_SEARCH_CORPUS')` — bài kiểm chuyển giao không bao giờ nằm trong kho tìm kiếm của trợ giảng. Hồ sơ khóa lưu digest của tập bài chuyển giao và số lượng, `overlapCount: 0`.

Hash thực đo cho protocol fixture trong file evidence (64 ký tự hex đầy đủ): `81c08463972adea706c3a0242c92d70fe119e6c92e4afe21547d9f709b628bcf`. Giá trị này được kiểm lại trong test bằng cách gọi `preRegisterPilot` lần nữa trên chính `protocol` đã khóa và đối chiếu bằng `verifyPreRegistration`. `verifyPreRegistration` tái tính canonical JSON của `reg['protocol']`: đảo thứ tự key vẫn `code = OK`; sửa riêng lẻ từng trường `primaryEndpoint`, `plannedSampleSize` (`+50`) hoặc `stoppingRule` (`type` đổi thành `unboundedPeeking`) đều trả `valid: false` và `code: 'PREREGISTRATION_TAMPERED'`.

Cỡ mẫu tính bằng xấp xỉ chuẩn cho hai tỉ lệ độc lập, phân bổ đều 1:1, hai phía (`statistics.NormalDist.inv_cdf`), tự cài bằng `math` thuần:

```text
pbar = (p1 + p2) / 2,  p2 = p1 + minimumImprovement
n_arm = ( z_{1-alpha/2}*sqrt(2*pbar*(1-pbar)) + z_power*sqrt(p1*(1-p1) + p2*(1-p2)) )^2 / (p2 - p1)^2
plannedSampleSizePerArm = ceil(n_arm),  plannedSampleSize = 2 * plannedSampleSizePerArm
```

Với `pControl = 0.40`, `alpha = 0.05` hai phía, `power = 0.8` (nhãn `simulated-model` — tham số giả định để tính cỡ mẫu, chưa phải baseline đo từ staging thật):

| MDE (`minimumImprovement`) | Số người tối thiểu mỗi nhóm (`perGroup`) | Tổng `plannedSampleSize` (2 nhóm) |
| --- | --- | --- |
| `0.20` | 97 | 194 |
| `0.15` | 173 | 346 |
| `0.10` | 388 | 776 |
| `0.05` | 1534 | 3068 |

MDE càng nhỏ thì cỡ mẫu tăng nghiêm ngặt (monotonic đã test). Tăng `power` từ 0.8 lên 0.9 tại MDE 0.10 cũng làm cỡ mẫu tăng (test assert).

Gán nhóm theo người `assignGroup(uid, saltHash)` băm SHA-256 của `f"{saltHash}:{uid}"`, lấy 8 byte đầu modulo 10.000 `< 5000` → `treatment` (trợ giảng AI), ngược lại `control` (gợi ý tĩnh). Cùng `uid` gọi lặp 50 lần luôn cho cùng 1 nhóm. Đo trên tập synthetic cố định 12 stratum (4 môn × 3 trình độ) × 3.000 `uid` mỗi stratum: tỉ lệ `treatment` thấp nhất **49.1333%**, cao nhất **51.5333%** (độ lệch so với 50% tối đa **1.54%**, nhỏ hơn nhiều so với ngưỡng 5%), tỉ lệ tổng thể cũng nằm trong ±5%.

### 4.3. Bảng chênh lệch theo môn với Newcombe 95% CI (`synthetic-protocol-fixture`)

Khoảng tin cậy từng tỉ lệ dùng **Wilson score interval** (không continuity correction, mức 95% tương ứng `z = NormalDist().inv_cdf(0.975)`); khoảng tin cậy cho chênh lệch `p_T - p_C` dùng **Newcombe hybrid score (method 10)**:

```text
d = p_T - p_C
L = d - sqrt((p_T - L_T)^2 + (U_C - p_C)^2)
U = d + sqrt((U_T - p_T)^2 + (p_C - L_C)^2)
```

Đã kiểm thuộc tính: `lo <= diff <= hi` (kể cả biên `x=0` và `x=n`), CI hẹp đi khi `n` tăng 4 lần với tỉ số độ rộng nằm trong `[0.43, 0.57]` (xấp xỉ `1/sqrt(4) = 0.5` tại tỉ lệ trong), và CI chứa 0 khi hai tỉ lệ bằng nhau.

Bảng dưới đây tính từ `computeSubjectDifferenceTable` trên số liệu **mô phỏng** (`synthetic-protocol-fixture`, `isRealPilotResult: false`). Mẫu số mỗi tỉ lệ luôn là `nAssigned` của chính nhóm đó (đã gồm người bỏ cuộc):

| Môn | Nhóm treatment: `nSolved/nAssigned` (bỏ cuộc) | Nhóm control: `nSolved/nAssigned` (bỏ cuộc) | Tỉ lệ ITT T / C | Chênh lệch ITT (`T - C`) | CI 95% Newcombe | Tỉ lệ bỏ cuộc T / C |
| --- | --- | --- | --- | --- | --- | --- |
| `algorithm` | 66/120 | 47/118 | 55.000% / 39.831% | `+0.151695` (+15.17 điểm %) | `[+0.024855, +0.271816]` | 10.00% / 8.47% |
| `sql` | 50/100 | 46/102 | 50.000% / 45.098% | `+0.049020` (+4.90 điểm %) | `[-0.087283, +0.182824]` (chứa 0) | 8.00% / 10.78% |
| `patterns` | 40/90 | 38/91 | 44.444% / 41.758% | `+0.026862` (+2.69 điểm %) | `[-0.115253, +0.167523]` (chứa 0) | 10.00% / 7.69% |

Đây **không phải kết quả học viên thật**: mô hình gắn `evidenceLabel: 'synthetic-protocol-fixture'` cho từng dòng và `decision` của bảng là `OPEN_NOT_ALLOWED` (`keep_closed`).

### 4.4. Opt-out, xóa dữ liệu và diễn tập tắt AI giữa phiên

Trên `PilotCohortModel` chạy thật:

- **`optOut(uid)`**: có hiệu lực ngay, kể cả đang giữa phiên. NgườI `treatment` sau khi gọi `optOut` nhận ngay `mode = static_hint`, `origin = author_fallback` cho mọi lượt tiếp theo, `aiProviderCalls` không tăng thêm. NgườI opt-out vẫn nằm trong mẫu số `nAssigned` khi tính ITT (bảo toàn nguyên tắc intent-to-treat).
- **`requestDeletion(uid)`**: xóa mọi bản ghi sự kiện có `uid` trong store, xóa liên kết assignment/opt-out gắn định danh trong bộ nhớ và chặn ghi thêm bản ghi có `uid` sau đó. Sổ xóa (`deletionLedger`) chỉ ghi tombstone **hash-only** gồm `uidHash` (SHA-256), `removedRecordCount`, `tombstoneOnly: true` — không có trường `uid` và chuỗi `uid` gốc không xuất hiện trong chuỗi JSON serialize của toàn bộ `exportStore()`. Trong fixture kiểm thử đã xóa một `uid` có 7 bản ghi (bao gồm event opt-out), số bản ghi còn lại mang `uid` đó là **0**.
- **`disableAiMidSession()`**: từ thời điểm tắt, mọi người (cả `treatment` chưa opt-out lẫn `control`) nhận gợi ý tĩnh. Đo trên model: `aiProviderCallsBeforeCut` bằng đúng `aiProviderCallsAfterCutAnd40Turns` sau 40 lượt hỏi thêm (0 cuộc gọi provider AI sau cắt). Luồng làm bài vẫn tiếp tục: test chạy `runAndSubmitBaseline` cho 80 học viên trên luân phiên 4 môn đạt **80/80 `runOk` và 80/80 `submitOk` (100%)**.

## 5. TC-100 — Phát hành riêng và đánh giá sau mở (mô hình/diễn tập offline)

### 5.1. Cờ 4 trụ cột, cohort, revision nguồn và khóa digest cấu hình duyệt

Đúng 4 key trụ cột: `algorithm`, `sql`, `patterns`, `system-design`. Cấu hình duyệt bị khóa bằng `approvedConfigDigest` = SHA-256 của JSON canonical trên **đúng 6 trường**: `sourceRevision`, `modelVersion`, `budgets`, `cohortAllowlist`, `onCallOwnerRole`, `evidenceReportDigest`. Hồ sơ có `ownerSignOff = 'SIMULATED_APPROVAL_FOR_DRILL'` và `realOwnerSignOff = false` — không giả mạo chữ ký người duyệt. Digest fixture: `9af6401df677b344baf38b1efc3a8ce970fd6e9fe4414549b0414d19569aa958`.

`isEnabled(pillar, user, sourceRevision, ...)` chỉ bật AI khi **đồng thời**:

1. Cờ của riêng `pillar` đang `true`, không nằm trong phạm vi bị kill-switch và `providerEnabled` của trợ giảng đang `true`.
2. `user` thuộc `cohortAllowlist` hoặc rơi vào bucket hash SHA-256 ổn định nhỏ hơn `rolloutPercent` (đo trên 1.000 `uid` với `rolloutPercent = 40` cho tỉ lệ nằm trong khoảng 30%–50%, ổn định tuyệt đối giữa hai lần đọc).
3. `sourceRevision` khớp chính xác revision nguồn khóa trong cấu hình (hỗ trợ chuỗi chung hoặc map revision riêng cho từng môn).
4. Digest của cấu hình truyền vào (`configOverride`) hoặc cấu hình đang dùng khớp `approvedConfigDigest` (hoặc `digestOverride` khớp nếu truyền).

Kết quả đã kiểm:

- Bật riêng `sql` (`flags = {sql: True}`) thì `isEnabled('sql', ...)` là `true` còn cả 3 môn `algorithm`, `patterns`, `system-design` đều `false`.
- Đúng cờ `sql` nhưng sai `sourceRevision` → `false` (`SOURCE_REVISION_MISMATCH`); `user` ngoài allowlist khi `rolloutPercent = 0` → `COHORT_NOT_ELIGIBLE`.
- Sửa lần lượt **từng trường trong 6 trường khóa** (`budgets.dailyCapUsd`, `cohortAllowlist`, `sourceRevision`, `modelVersion`, `onCallOwnerRole`, `evidenceReportDigest`) làm `configurationDrift = true` và từ chối bật AI (`reason = CONFIGURATION_DRIFT`), kể cả khi sửa trực tiếp `controller.workingConfig` mà không cập nhật chữ ký duyệt hay truyền `digestOverride` sai.

### 5.2. Kill-switch, SLO `< 60.000 ms`, thu hồi cache và không đụng chủ ghi điểm

`killSwitch(pillars | 'all', reason)` cập nhật atomic snapshot trong bộ nhớ dưới `threading.RLock`, đặt `flags[p] = false`, đưa `tutorMode[p]` về `static_hint` và **thu hồi cache trả lờI của trợ giảng** (`orch.cache.evict_all()` trên cache phản hồi trợ giảng) để không còn bất kỳ câu trả lờI cache cũ nào được phục vụ. Giá trị trả về ghi rõ `scoreWritePathTouched: false`; spy/chuỗi ghi điểm của luồng nền (`judging-core`) được chụp trước và sau kill-switch **không đổi một phần tử**.

Worker đọc cờ qua cache cục bộ `WorkerFlagCache` với TTL ngắn (`flagCacheTtlMs` mặc định `2000 ms`), làm mới theo đồng hồ ảo `virtualClockMs` hoặc đồng hồ monotonic thật. Số đo hai cách:

| Cách đo lan truyền | Thiết lập | Kết quả đo so với SLO `< 60.000 ms` |
| --- | --- | --- |
| Đồng hồ ảo `virtualClockMs` (`virtualKillSwitchPropagationMs`) | `flagCacheTtlMs = 2000 ms`, 4 worker cache cờ bật trước khi `killSwitch('all')`, sau đó đo thời điểm mọi worker ngừng phục vụ AI | **`propagationMs = 2000 ms`** (2.000 ms ≪ 60.000 ms) |
| Thread thật wall-clock `wallPropagationMs` (`measured-local-pure-process`) | 4 `threading.Thread` poll `WorkerFlagCache` với TTL `200 ms`, `killSwitch('all')` chạy thật | 3 lần đo liên tiếp trong biên bản: **162.605 ms**, **172.647 ms**, **168.069 ms**; test riêng cũng assert `< 60_000 ms` và đạt; thời gian gọi hàm `killSwitch` bản thân nó chỉ khoảng **0.068 ms** |
| `rollbackToStatic(pillar)` từng môn | Kill-switch môn đó + purge cache + chờ worker hội tụ trên đồng hồ ảo | `mode = 'static_hint'`, `propagationMs < 60_000` (`propagationUnder60s = true`); test chạy cho `algorithm` và `patterns` thành công; `killSwitch(['sql'])` chỉ tắt `sql` mà không tắt `algorithm` |

Sau kill-switch, `GuardedTutorRuntime.ask` trả ngay fallback gợi ý tĩnh (`origin = author_fallback`, `status = static_hint`, `text`/`body`/`staticHint` là lờI gợi ý tĩnh an toàn của tác giả), `providerCalled = false` và không tăng số lần gọi model adapter.

### 5.3. Diễn tập TC-100 end-to-end với `OfflineTutorOrchestrator` thật

> Thu hồi một nguồn giữa lượt rồi ngắt nhà cung cấp. 0 nội dung bị rút xuất hiện, cả 4 môn vẫn chạy và nộp bằng luồng nền.

Diễn tập sử dụng trực tiếp `OfflineTutorOrchestrator`, `SourceStore` và `InMemoryTombstoneStore` thật từ các module 82–91 đã commit (chỉ import, không sửa), bổ sung fixture nguồn S giả lập cho riêng diễn tập dựa trên cấu trúc fixture `workers/tutor-index/fixtures/tutor87-91-sources.json`:

- **Chuẩn bị warm cache thật chứa nguồn S:** nguồn S có `source_id` là `src-tc100-withdraw-s`, tiêu đề chứa chuỗi canary độc nhất `TC100_RETRACTED_SOURCE_S_TITLE_8K3M` và nội dung chứa marker `TC100_RETRACTED_SOURCE_S_CANARY_QZ741`. Chạy 2 lượt trợ giảng thật qua orchestrator trước diễn tập để tạo **2 entry warm cache**; kiểm tra trước khi bắt đầu diễn tập: JSON của cache lúc này **có chứa thật** chuỗi marker của nguồn S (`warmCacheHadSourceSMarker = true`, `warmCacheSize = 2`).
- **Bắt đầu lượt `algorithm` và dừng giữa lượt (`onPauseBeforePrompt`):** lượt mới đi qua prefilter và bắt đầu retrieve. Trong hook `onPauseBeforePrompt`:
  1. `revokeSource` ghi tombstone thật vào `store.tombstone_store` (`add_tombstone`), bump `revocationEpoch` (từ 1 lên 2, đồng bộ sang `MutablePermissionProvider.context['revocationEpoch']`).
  2. `killSwitch('algorithm')` thu hồi toàn bộ cache trả lờI trợ giảng (`cachePurgeCount = 2`, sau purge cache còn **0 entry**).
  3. Ngắt nhà cung cấp (`disconnectProvider` → `providerCut = true`, `rollout.providerEnabled = false`).
- **Sau hook:** orchestrator thật tự kiểm tra lại tombstone trước khi assemble prompt (`_recheck_chunks`), loại nguồn S ra khỏi tập prompt. Khi nó chạm tới biên adapter, `GatedModelAdapter` kiểm tra cổng đã đóng và ném `ProviderHaltedError` trước khi gọi adapter model trong — bộ đếm model thật không tăng thêm (`providerCallsDuringDrillTurnAfterCut = 0`, `gatedAdapterBlockedCalls = 1`). Orchestrator trả `unavailable`/`provider-halted` với `emitted = false`, và lớp guard chuyển cho client gói fallback gợi ý tĩnh (`origin = author_fallback`, `status = static_hint`). Không có nội dung AI hay nháp model nào được phát tới client.
- **Kiểm lộ nội dung bị rút (`len(leaked) == 0`):** quét chuỗi serialize JSON đầy đủ của toàn bộ kết quả client nhận (`text`, `body`, `staticHint`, `title`, `claims`, `citations` của cả lượt diễn tập lẫn lượt hỏi lại 4 môn sau đó), `client_stream.emittedChunks` phát sinh từ sau mốc bắt đầu diễn tập, toàn bộ `cache.dump_state()` sau thu hồi và cả `last_prompt_envelope` sau hook: **số chuỗi marker/tiêu đề/source_id thuộc nguồn S bị lọt ra = `0` chuỗi, `0` lần xuất hiện** (`leakedStringCount = 0`, `leakOccurrences = 0`).
- **Kiểm bổ sung `onPauseBeforeClient` (thu hồi sau khi model đã sinh nháp chứa marker S và provider đã bị ngắt):** test thứ hai cố tình chèn marker S vào `draft['text']` trong hook sau generate rồi mới thu hồi nguồn S, tắt cờ và ngắt provider. Orchestrator thật chạy recheck trước client thấy `surviving_after != surviving_prompt` → trả `abstain` lý do `revoked-before-client` và **không emit nháp** (`len(post_stream) = 0`); guard chuyển cho client fallback gợi ý tĩnh sạch, quét leak = 0. Ở kịch bản này model chỉ chạy đúng 1 lần *trước* mốc ngắt (`providerCallsAfterCut = 0`).
- **Kiểm bổ sung tiến trình/truy xuất mới sau thu hồi:** dựng một `OfflineTutorOrchestrator` mới dùng chung tombstone store đã ghi tombstone nguồn S, chạy query có độ tương quan cao với S → chunk của S bị loại ngay từ prefilter trước khi đưa vào `KeywordIndex` chấm điểm, `adapter.calls[0]['chunkIds']` không chứa bất kỳ chunk ID nào của nguồn S.

Sau khi thu hồi nguồn S và ngắt nhà cung cấp, lặp kiểm cho cả 4 môn bằng luồng nền (runner `LearningFlowRunner` thật đếm lượt, không dùng AI):

| Môn | Số lượt chạy nền (`run`) | `runOk` / tỉ lệ thành công | Số lượt nộp bài nền (`submit`) | `submitOk` / tỉ lệ thành công | Trạng thái trợ giảng nhận được | Gọi provider AI sau khi ngắt |
| --- | --- | --- | --- | --- | --- | --- |
| `algorithm` | 10 | 10 (`100%`) | 10 | 10 (`100%`) | `static_hint` / `author_fallback` | 0 |
| `sql` | 10 | 10 (`100%`) | 10 | 10 (`100%`) | `static_hint` / `author_fallback` | 0 |
| `patterns` | 10 | 10 (`100%`) | 10 | 10 (`100%`) | `static_hint` / `author_fallback` | 0 |
| `system-design` | 10 | 10 (`100%`) | 10 | 10 (`100%`) | `static_hint` / `author_fallback` | 0 |

Tổng cộng: 40/40 `run` và 40/40 `submit` thành công (**100%**), tổng số lượt gọi model/provider sau khi ngắt nhà cung cấp bằng **0** (`providerCallsAfterCutAcross4Pillars = 0`, `providerCallsAfterCutField = 0`).

### 5.4. Bảng theo dõi 7 ngày × 4 môn và quyết định riêng từng môn (`synthetic-7d-model`)

`generateSevenDayModelTable()` sinh đúng **28 dòng** (7 ngày × 4 môn), mỗi môn có đủ `virtualDay` 1..7 duy nhất, mỗi dòng mang `provenance = evidenceLabel = 'synthetic-7d-model'` và `realObservation = false`. Các chỉ số mỗi dòng gồm:

- `selfSolveWithoutAiRate` (tỉ lệ tự giải không cần AI);
- `wrongOrRejectedCitationRate` (tỉ lệ phản hồi sai / citation bị reject);
- `costUsd` (chi phí USD theo ngày);
- `p95Ms` (độ trễ p95);
- `submissionSuccessRate` và `baselineSubmissionSuccessRate` để tính tác động tới nộp bài (`worstSubmissionDelta`).

Ngưỡng mặc định của cổng mô hình (`DEFAULT_ROLLOUT_THRESHOLDS`): trần cứng chi phí ngày `maxDailyCostUsd = 50.0` (ngưỡng cảnh báo `warnDailyCostUsd = 35.0`), trần cứng `maxP95Ms = 3500` (cảnh báo `warnP95Ms = 2500`), suy giảm nộp bài tối đa `maxSubmissionSuccessDrop = 0.02` (2 điểm %), tỉ lệ phản hồi sai/reject trần cứng `0.05` (cảnh báo `0.03`), bắt buộc đủ `minDaysRequired = 7` ngày model. Thứ tự đánh giá: vượt ngưỡng cứng nào thì `rollback_to_static`; chưa đủ 7 ngày hoặc rơi vào dải cảnh báo thì `hold`; đạt toàn bộ thì `continue_scoped`.

Kết quả `buildReleaseDecisionBoard` trên bảng mô hình mặc định:

| Môn | Các chỉ số tổng hợp đáng chú ý từ 7 dòng model | Quyết định cổng logic (`evaluatePillarDecision`) | Lý do |
| --- | --- | --- | --- |
| `algorithm` | Chi phí ngày tối đa 22.8 USD, p95 tối đa 1590 ms, tỉ lệ sai/reject trung bình 0.019, delta nộp bài tối thiểu +0.011 | **`continue_scoped`** | Không vượt ngưỡng cứng lẫn dải cảnh báo, đủ 7 ngày model |
| `sql` | Ngày `virtualDay = 5` có đỉnh chi phí `costUsd = 68.5 > maxDailyCostUsd = 50.0` | **`rollback_to_static`** | `DAILY_COST_HARD_CAP_EXCEEDED` |
| `patterns` | Các chỉ số chi phí, p95, tỉ lệ sai và nộp bài đều trong vùng an toàn model | **`continue_scoped`** | Không vượt ngưỡng cứng lẫn dải cảnh báo, đủ 7 ngày model |
| `system-design` | p95 nằm trong khoảng 2880–3060 ms: vượt cảnh báo `warnP95Ms = 2500` nhưng chưa vượt trần cứng 3500 ms | **`hold`** | `P95_LATENCY_WARNING_BAND` |

Bốn quyết định không hardcode theo tên môn — đã kiểm bằng phép **đảo dữ liệu** trong test và fixture:

- Đưa dữ liệu 7 ngày của `sql` vào `evaluatePillarDecision('algorithm', sqlRows)` → trả **`rollback_to_static`**; đưa dữ liệu `algorithm` vào `evaluatePillarDecision('sql', algoRows)` → trả **`continue_scoped`**.
- Giảm p95 các dòng của `system-design` xuống 1500 ms → quyết định đổi từ `hold` sang `continue_scoped`; đẩy chi phí 1 ngày của `algorithm` lên 99 USD → đổi từ `continue_scoped` sang `rollback_to_static`; làm suy giảm nộp bài 1 ngày xuống 0.85 (so baseline 0.95) hoặc đẩy tỉ lệ citation bị reject lên 0.09 đều kích hoạt `rollback_to_static`; truyền chỉ 5 ngày dữ liệu cho `hold` (`FEWER_THAN_7_MODEL_DAYS`).

Mọi kết quả quyết định và cả bảng tổng đều gắn cứng `productionReleaseAuthorized: false`, `modelGateDecisionOnly: true`, `realObservation: false` và `signOffStatus: 'PENDING_OWNER_SIGNOFF'`. Quyền `rollbackToStatic(pillar)` quay lại gợi ý tĩnh và purge cache luôn khả dụng bất kể quyết định cổng là gì.

## 6. Câu lệnh kiểm chứng và kết quả chạy

Các lệnh Python luôn đặt `PYTHONDONTWRITEBYTECODE=1` (và chạy thêm cờ `-B`), `PYTHONPATH` trỏ tới `workers/tutor-index/src` (và thêm `workers/tutor-index/tests` khi chạy module theo tên). Không cài thêm bất kỳ gói nào (`psycopg` 3.3.9 sẵn có trong môi trường ảo Python 3.12 hiện có của repo), không đọc/ghi file `.env`, không dùng hay mở cổng `8888`.

Bảng kết quả chạy thật trên working tree và cây sạch dựng bằng `git archive HEAD` (số liệu được cập nhật từ log đo runner):

Cây sạch được dựng bằng `git archive HEAD` tại SHA `7000dc683bcd4f1519c42e590212d224fa0f0ec6` (đủ 40 ký tự hex, trùng trường `headSha` trong biên bản JSON), sau đó copy 8 file mới vào đúng đường dẫn tương đối. Cây sạch được giữ lại tại thư mục tạm ngoài repo (không xóa đệ quy, không cần junction `node_modules` vì các test Node này chỉ dùng module builtin):

`C:\Users\Admin\AppData\Local\Temp\opencode\tutor-ops-verify-20261227194418\tree`

| Nơi chạy | Lệnh / cấu hình | Kết quả (exit code, số test, skipped) | Wall time |
| --- | --- | --- | --- |
| Working tree | `python` 3.14 `-B -m unittest test_tc93 test_tc94 test_tc100`, opt-in unset | exit 0, Ran 49, OK (`skipped=6` chỉ 6 test class PG17 opt-in → **43 pure pass, 0 pure skipped**) | 1.086 s |
| Working tree | `python` 3.14 `-B -S -m unittest test_tc93 test_tc94 test_tc100`, opt-in unset | exit 0, Ran 49, OK (`skipped=6` chỉ PG17 opt-in → 43 pure pass) | 0.852 s |
| Working tree | Python 3.12 (`.venv` SQL) `-B -m unittest test_tc93 test_tc94 test_tc100`, opt-in unset | exit 0, Ran 49, OK (`skipped=6` chỉ PG17 opt-in → 43 pure pass) | 0.930 s |
| Working tree | Python 3.12 `-B -S -m unittest test_tc93 test_tc94 test_tc100`, opt-in unset | exit 0, Ran 49, OK (`skipped=6` chỉ PG17 opt-in → 43 pure pass) | 0.792 s |
| Working tree (tách riêng pure class, chạy `-S`) | `python` 3.14 `-B -S -m unittest` với 12 class pure (43 method) | **Ran 43 tests, OK (không có skipped nào)**, exit 0 | wall 0.984 s (unittest 0.574 s) |
| Working tree (tách riêng pure class, chạy `-S`) | Python 3.12 `.venv` `-B -S -m unittest` với 12 class pure (43 method) | **Ran 43 tests, OK (không có skipped nào)**, exit 0 | wall 1.010 s (unittest 0.664 s) |
| Working tree | Python 3.12 `.venv` với `CODENAVI_TUTOR_OPS_DOCKER=1` `-B -m unittest test_tc93 test_tc94 test_tc100 -v` | **Ran 49 tests, OK — 0 skipped, 0 fail** (cả 6 test PG17 container thật pass), exit 0 | 4.419 s |
| Working tree | Full discovery `discover -s workers/tutor-index/tests -p "test_*.py"` với `CODENAVI_TUTOR_OPS_DOCKER=1` trên Python 3.12 | **Ran 125 tests (76 cũ + 49 mới), OK, 0 skipped, 0 fail**, exit 0 | 16.816 s |
| Working tree | Full discovery `test_*.py` mặc định (không set `CODENAVI_TUTOR_OPS_DOCKER`) trên Python 3.12 | exit 0, Ran 125, OK — 0 fail; đúng 6 test PG17 opt-in mới bị skip | 21.111 s |
| Cây sạch `git archive HEAD` | Full discovery `test_*.py` với `CODENAVI_TUTOR_OPS_DOCKER=1` trên Python 3.12 `.venv` (`PYTHONPATH` trỏ vào cây sạch) | **Ran 125 tests, OK, 0 skipped, 0 fail**, exit 0 | 18.357 s |
| Cây sạch `git archive HEAD` | Pure tests mới bằng `python` 3.14 không set opt-in | exit 0, Ran 49, OK (`skipped=6` chỉ PG17 opt-in → 43 pure pass, 0 pure skipped) | 1.160 s |
| Cây sạch `git archive HEAD` | Pure tests mới bằng `python` 3.14 `-B -S` không set opt-in | exit 0, Ran 49, OK (43 pure pass, 6 PG17 opt-in skip) | 0.847 s |
| Cây sạch `git archive HEAD` | `node --test tests/infra/folder-layout.test.mjs` (không cần junction `node_modules`) | **13/13 pass, 0 fail, 0 skipped**, exit 0 | 0.279 s |
| Cây sạch `git archive HEAD` | `node infra/scripts/gates/check-doc-links.mjs docs/tutor-operations-93-94-100.md` | exit 0 — tất cả link và đường dẫn backtick resolve trên cây sạch | 0.073 s |

Kiểm vệ sinh sau toàn bộ chuỗi lệnh:

- `docker ps -a --filter name=cn-tutor93- --format "{{.Names}}"` trả về **rỗng** (0 container tồn dư; không container ngườiI khác nào bị chạm).
- Số thư mục `__pycache__` dưới `workers/tutor-index` trong working tree = **0**, trên cây sạch = **0**.
- Số file mới có CRLF = **0** (tất cả UTF-8 LF).

Log chi tiết và biên bản số đo máy được lưu cùng thư mục report gitignored của plan (không commit vào repo): các file có tiền tố `phase-93-94-100-` gồm biên bản kiểm chứng JSON, biên bản đo PG17 JSON, log chạy PG17 opt-in và bản báo cáo tổng hợp Markdown.

## 7. Đề xuất xử lý từng dòng checklist (không sửa trực tiếp file checklist trong task này)

Chỉ tick các dòng được bằng chứng **trong đúng phạm vi đã ghi nhãn** chứng minh. Các mục đòi hỏi bằng chứng staging/production/con người thật **giữ mở (`[ ]`)**.

### `phase-93-tutor-operations.md`

- Dòng 16 (`Đặt trần theo người, ngày và lượt... Ghi độ trễ từng bước, lượng token và mã lỗi đã lọc`):
  - **Đề xuất:** giữ mở (`[ ]`) nếu tiêu chí tick yêu cầu lưu sổ vào backend production thật và gắn hạn mức do vận hành duyệt thật; hoặc tick **có chú thích phạm vi** nếu controller chấp nhận bằng chứng mô hình + PG17 disposable. Lý do giữ mở: phần ghi sổ và giới hạn đã chạy thật trên mô hình và PG17 container, nhưng chưa nối vào hệ thống vận hành production và chưa có hạn mức được vận hành ký duyệt thật.
- Dòng 17 (`Thử gửi trùng, hủy giữa chừng, hết ngân sách và ngắt kết nối sau khi nhà cung cấp đã nhận. Không tự gọi lại khi trạng thái chi phí chưa rõ`): **có thể tick `[x]` về phạm vi kiểm thử sổ/mô hình + PG17** — đã chạy thật cả 5 kịch bản (gửi trùng tuần tự và song song, hủy trước gửi, hết ngân sách ngày, mất kết nối/timeout sau gửi vào `unknown_pending_reconcile`, 0 lần tự gọi lại provider) trên cả in-memory lẫn SQL transaction thật trên PG17; lưu ý nhà cung cấp trong diễn tập là provider giả lập (`simulated-model`) nên nếu tiêu chí bắt buộc provider thật thì ghi chú phạm vi và giữ mở phần provider thật.
- Dòng 18 (`Không vượt trần đã duyệt, lượt trùng không tính hai lần, tắt AI vẫn chạy và nộp được bài`): **giữ mở `[ ]` hoặc tick có ghi chú phạm vi offline** — phần logic đã chứng minh (không vượt trần 100, trùng ID chỉ giữ chỗ 1 lần, tắt AI run/submit 100%), nhưng trần "đã duyệt" thật và triển khai production chưa có.
- Dòng 26 (`Ước tính trần chi phí trước gọi, giữ chỗ nguyên tử, quyết toán một lần khi có usage. Giữ trạng thái chưa rõ khi mất phản hồi sau gửi`): **tick `[x]` cho bằng chứng mô hình + PostgreSQL 17 thật** — đủ 4 cơ chế đã chạy thật và test đo trên PG17 (`UPDATE ... RETURNING` + `INSERT ON CONFLICT` + `ROLLBACK` khi trùng, settle/reconcile một lần, unknown giữ hold).
- Dòng 27 (`TC-93`): **tick `[x]`** — TC-93 đạt cả mô hình 2 thread thật lẫn PG17 2 connection thật (chỉ 1 lượt đi tiếp trên cap 100 với 2×60, gửi lại cùng ID không giữ chỗ lần hai).
- Dòng 28 (`Bàn giao bằng chứng — Sổ đối soát và cảnh báo, p95 và timeout theo hợp đồng AI, thử tắt riêng nhà cung cấp`): **tick `[x]` với nhãn `simulated-model` / `measured-local-pg17-container` cho phần offline**, hoặc giữ mở nếu yêu cầu p95/timeout đo trên hợp đồng LLM thật. Thực tế đã có sổ đối soát + cảnh báo (`alerts`, `reconciliationLedger`), p95 nearest-rank và đếm timeout theo `timeoutContractMs` ghi nhận, thử tắt riêng nhà cung cấp thành công — **chưa có p95/timeout của LLM thật** nên khi tick cần ghi rõ nhãn mô hình.

### `phase-94-tutor-pilot.md`

- Dòng 16 (`Chia nhóm tự nguyện... So gợi ý tĩnh với trợ giảng, cho rút lui và xóa dữ liệu thử`): **giữ mở `[ ]`** — cơ chế gán nhóm, opt-out và xóa dữ liệu đã chạy đúng trên mô hình offline, nhưng chưa chia nhóm tự nguyện cho học viên thật trên staging và chưa có bản web/Android thử chạy thật (`NOT_RUN`).
- Dòng 17 (`Đo tự làm bài mới khi không có AI, theo dõi bỏ cuộc và khả năng mở nguồn trên điện thoại. Diễn tập tắt giữa phiên`): **giữ mở `[ ]`** — diễn tập tắt AI giữa phiên đã pass trên mô hình; đo tự làm bài mới trên học viên thật và mở nguồn trên điện thoại thật là `NOT_RUN`.
- Dòng 18 (`Đủ bằng chứng theo môn... chủ sản phẩm xác nhận phạm vi mở. Chưa đủ mẫu thì giữ đóng`): **giữ mở `[ ]`** — phần "chưa đủ mẫu thì giữ đóng" đã được mô hình thực thi (`keep_closed` / `OPEN_NOT_ALLOWED`), nhưng chưa đủ bằng chứng thí điểm thật và chưa có xác nhận của chủ sản phẩm (`PENDING_OWNER_SIGNOFF`).
- Dòng 26 (`Đăng ký trước biến chính, mức cải thiện tối thiểu, cỡ mẫu, thời điểm dừng. Gán nhóm ổn định theo người, giữ bài chuyển giao ngoài kho tìm kiếm`): **tick `[x]` cho đề cương/pre-registration + mô hình gán nhóm/holdout** — tất cả cơ chế khóa hash, phát hiện sửa protocol, cỡ mẫu normal approximation, gán nhóm ổn định cân bằng và kiểm tập giao holdout rỗng đều đã chạy pass. (Nếu quy ước chỉ tick khi pre-registration được đăng ký trên sổ công khai của staging thật thì giữ mở và ghi chú phần offline đã xong.)
- Dòng 27 (`TC-94`): **tick `[x]`** — bộ tính trả chính xác `0.6` (`60%`), mẫu số `20`, không dùng `12/17` và gắn nhãn không phải cỡ mẫu thật (`isRealSampleSize: false`).
- Dòng 28 (`Bàn giao bằng chứng — Bảng chênh lệch theo môn với khoảng tin cậy và tỷ lệ bỏ cuộc, quyết định mở hoặc tiếp tục giữ đóng`): **giữ mở `[ ]` hoặc tick chỉ phần bảng mô hình có nhãn** — bảng chênh lệch + CI Newcombe 95% + tỉ lệ bỏ cuộc và quyết định `keep_closed` đã chạy thật, nhưng dữ liệu là `synthetic-protocol-fixture` chứ **chưa phải bằng chứng học viên staging thật**; giữ mở là an toàn và trung thực nhất.

### `phase-100-tutor-release.md`

- Dòng 16 (`Xin duyệt riêng nhóm người dùng, nguồn, mô hình, hạn mức và người trực. Kiểm tra tương thích lại trên đúng bản triển khai, mở theo từng môn có bằng chứng`): **giữ mở `[ ]`** — duyệt trong mô hình là `SIMULATED_APPROVAL_FOR_DRILL`, chưa có chữ ký/phê duyệt thật của chủ sản phẩm và vận hành, chưa kiểm tương thích trên bản triển khai thật (`NOT_RUN` / `PENDING_OWNER_SIGNOFF`).
- Dòng 17 (`Theo dõi 7 ngày... Thử thu hồi một nguồn và tắt toàn bộ AI`): **giữ mở `[ ]`** — diễn tập thu hồi nguồn giữa lượt, thu hồi cache và tắt toàn bộ AI giữ 100% run/submit 4 môn đã pass offline; bảng 7 ngày chỉ là `synthetic-7d-model`, chưa có **theo dõi production thật 7 ngày** (`NOT_RUN`).
- Dòng 18 (`Đủ kết quả 4 môn... Chủ sản phẩm và vận hành ký biên bản theo phiên bản`): **giữ mở `[ ]`** — chưa có kết quả thật của 4 môn trên production và chưa có chữ ký thật (`PENDING_OWNER_SIGNOFF`).
- Dòng 26 (`Khóa phiên bản đã thử, mở nhóm nhỏ trước. Kiểm sức khỏe nộp bài và chi phí trước tăng, tắt ngay phạm vi liên quan nếu thu hồi nguồn không có hiệu lực`): **giữ mở `[ ]` hoặc tick phần khóa phiên bản/cờ offline** — cơ chế khóa `sourceRevision` + `approvedConfigDigest`, mở theo allowlist/bucket và kill-switch <60s đã chứng minh offline, nhưng chưa kiểm sức khỏe trên bản triển khai production thật trước khi tăng cohort.
- Dòng 27 (`TC-100`): **tick `[x]` cho diễn tập offline trên `OfflineTutorOrchestrator` thật** — thu hồi nguồn giữa lượt rồi ngắt nhà cung cấp, 0 nội dung/marker bị rút xuất hiện (`leakOccurrences = 0`), cả 4 môn chạy và nộp bằng luồng nền 100%. Ghi rõ bằng chứng là offline drill (`simulated-model`), không phải diễn tập trên cụm production thật.
- Dòng 28 (`Bàn giao bằng chứng — Bảng theo dõi tối thiểu 7 ngày sau khi mở từng môn, ghi quyết định riêng cho cả 4 và quyền quay lại gợi ý tĩnh`): **giữ mở `[ ]`** — bảng 28 dòng, quyết định riêng 4 môn (có test đảo dữ liệu) và quyền `rollbackToStatic` đã sẵn sàng ở mô hình, nhưng bảng theo dõi **tối thiểu 7 ngày sau khi mở thật** vẫn là `NOT_RUN`.
