<!-- layout: historical -->

# Quan sát một lượt nộp xuyên hệ — Phase 96 / TC-96 (mô hình ngoại tuyến)

## 1. Phạm vi, nhãn bằng chứng và vị trí tệp

Tài liệu này mô tả phần **ngoại tuyến** của Phase 96 / TC-96. Mọi số liệu, dòng thời gian trace, dashboard và kết quả bơm trễ trong phạm vi mô hình đều mang nhãn **`simulated-model`**. Chúng tôi **không** tuyên bố đã chạy Prometheus, Grafana, Alertmanager, Patroni failover, pgBackRest, hay HikariCP trên Spring thật.

- Module mô hình thuần: `infra/release/observability-slo.mjs` (không side-effect khi import, không tự đọc file hay chạy shell).
- Catalog cấu hình: `packages/contracts/operations/observability-slo-v1.json`.
- Bộ test tự động: `tests/infra/observability-tc96.test.mjs`.
- Catalog Go/No-Go liên quan Phase 99: [cutover-verification-tc99.md](cutover-verification-tc99.md).
- Kiến trúc đích tham chiếu: [ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md) và [ADR 0009](../../adr/0009-modular-monolith-service-boundaries.md), [chính sách tương thích API](../../api-compatibility-policy.md).

Bản dashboard tĩnh tự chứa và JSON dữ liệu dashboard (cùng báo cáo phase chi tiết) được lưu trong thư mục gitignored, ghi nhận bằng chữ thường (không dùng Markdown link để tài liệu đạt kiểm tra trên clean checkout):

- plans/261226-1624-codenavi-judge-roadmap/reports/phase-96-dashboard.html (HTML tĩnh, CSS inline, không script ngoài và không gọi mạng)
- plans/261226-1624-codenavi-judge-roadmap/reports/phase-96-dashboard-data.json
- plans/261226-1624-codenavi-judge-roadmap/reports/phase-96-report.md

## 2. Đối chiếu code thật Node hiện hữu với plan và hệ đích Spring / PostgreSQL 17 HA

Trước khi viết mô hình, chúng tôi đã đọc trực tiếp `apps/api/src/platform/observability/judge-metrics.ts`, `apps/api/src/platform/observability/metrics.ts`, `apps/api/src/platform/observability/logger.ts`, `apps/api/src/platform/observability/routing.ts`, `apps/api/src/platform/observability/index.ts`, phần nối metric trong `apps/api/src/app.ts` (so cả bản `HEAD` lẫn working tree bằng lệnh đọc `git show`) và emitter trong `apps/api/src/contexts/judging/service/judging-context.ts`. Định tuyến `/game/weekly` đối chiếu thêm `apps/api/src/transport/routes/game.routes.ts` và `apps/api/src/contexts/game/controller/game-controller.ts`.

| Hạng mục | Code Node thật đang có (đã kiểm trực tiếp) | Mô tả trong plan | Kết luận và cách TC-96 xử lý |
|---|---|---|---|
| Số family trong `judge-metrics.ts` | **Đã đủ 5 family**: `codenavi_judge_queue_age_seconds` (gauge), `codenavi_judge_phase_duration_seconds` (histogram), `codenavi_judge_lease_lost_total` (counter), `codenavi_judge_cleanup_unconfirmed` (gauge, nhãn `mode`), `codenavi_leaderboard_update_seconds` (histogram). `CLEANUP_UNCONFIRMED` **đã có trên cả `HEAD`**, không phải chỉ nằm ở thay đổi chưa commit | Câu ở chiều sâu kỹ thuật nói "mở rộng từ 4/5 họ" và liệt kê `cleanup_unconfirmed` như phần còn thiếu; phần O2 lại đã ghi nhận 5 family | Plan lạc hậu về định nghĩa family: `cleanup_unconfirmed` và allowlist `JUDGE_PHASES` đã có sẵn trong module, không cần sửa `judge-metrics.ts` (và brief cấm sửa `apps/api/**`) |
| Nối metric vào `app.ts` và pha thực tế phát ra | Trên `HEAD` của `apps/api/src/app.ts` đã nối callback `onClaim` (queue age), `onPhase` → `observePhaseDuration`, `onLeaseLost` và đo GET leaderboard / leaderboard/practice → `observeLeaderboardUpdate`. Working tree bẩn của session khác có thêm block `onCleanupUnconfirmed` → `setCleanupUnconfirmed` (không có trên `HEAD`). Trong `judging-context.ts` emitter `onPhase` chỉ phát **`phase: 'total'`** (comment trong code ghi rõ tầng này chỉ đo thật `total`, muốn `compile/run/check` cần thời gian từ executor) | "4/5 family đang nối", thiếu `compile/run/check` và `cleanup_unconfirmed` | Đúng một phần nhưng lệch chi tiết: `onPhase` đã được nối từ trước nhưng chỉ phát `total`; điểm thiếu thật là **executor timing cho compile/run/check** và (trên `HEAD`) callback wiring `cleanup_unconfirmed` chưa commit. Mô hình TC-96 không đụng code này |
| `projection_lag_seconds` | **Chưa có** bất kỳ metric hay mã nào tên `projection_lag` trong `apps/api/src`. `codenavi_leaderboard_update_seconds` có mô tả *"including its projection read"* — đo thời gian HTTP request đọc bảng điểm (bao gồm lần đọc projection), **không phải** độ trễ từ lúc chốt kết quả tới lúc projection đọc được | Yêu cầu bổ sung `projection_lag_seconds` | Thiếu thật. Catalog mô hình bổ sung `codenavi_projection_lag_seconds` gắn nhãn origin `tc96-model-gap-in-node` (chưa phát trên runtime Node) |
| Route `/game/weekly` | Route **đã tồn tại** và nằm trong allowlist tĩnh của `routing.ts` dưới đường dẫn đầy đủ `/codenavi/api/v1/game/weekly`, có controller xử lý `/game/weekly`. Nhánh đo riêng `observeLeaderboardUpdate` trong `app.ts` chỉ kiểm `/leaderboard` và `/leaderboard/practice`, chưa gọi riêng cho weekly; middleware HTTP chung vẫn đo duration theo `normalizeRouteTemplate` | Yêu cầu thêm route `/game/weekly` | Route và allowlist đã có; thiếu là phép đo liên kết projection/update riêng nếu muốn tách. Catalog mô hình đưa đường dẫn đầy đủ vào enum `route` hữu hạn của `codenavi_http_o1_request_duration_seconds` |
| `JUDGE_RUNTIMES` và `'c'` | Gồm đúng **7 runtime**: `cpp`, `python`, `java`, `javascript`, `postgresql`, `mysql`, `sysdesign_sim` — **không có `'c'`** | Liệt kê `'c'` "(nếu giữ C17 — hiện thiếu `'c'`)" | Khớp quyết định **hoãn C17** (mặc định không bật C17). Catalog mô hình giữ đúng 7 runtime và thêm giá trị fallback `'other'` để sanitize giá trị lạ, không thêm `'c'` |
| Nhãn và chống tăng cardinality trên Node | `sanitizeLabel(allowed, value)` map mọi giá trị ngoài allowlist về `'other'`; `metrics.ts` có trần `MAX_SERIES_PER_METRIC = 2000` **trên mỗi metric family**, endpoint `/metrics` được bảo vệ fail-closed bằng `verifyMetricsAuth` (so Bearer token bằng digest SHA-256 constant-time, ngoài `devLocal` khi không cấu hình token thì trả 404). Middleware route dùng template tĩnh hoặc `/__unmatched__` | Trần cardinality `<= 400 series` toàn cụm | Trần 2000/family của Node **không** tương đương trần 400 series tổng. Catalog mới TC-96 thiết kế tổng mọi family trong catalog **≤ 400 series** (275 series thực tế, xem mục 5) |
| Metric PostgreSQL 17 HA, Patroni, HikariCP, outbox | **Chưa có** trong `metrics.ts` hay `judge-metrics.ts` (`pg_stat_statements`, `pg_stat_io`, `age(datfrozenxid)`, Patroni lag, `synchronous_commit` wait, HikariCP, dead tuples/autovacuum, `outbox_lag_seconds` đều không có trong Node) | Yêu cầu bổ sung trên hệ đích | Bổ sung vào catalog mô hình (origin `pg17-ha-target` / `spring-hikari-target`) và runbook; **chưa phát trên hệ thật** |
| Trường `uid` trong log lỗi HTTP | Trong `apps/api/src/app.ts` phần xử lý `http.error` truyền `uid` vào fields của `logger.log` | Yêu cầu không dùng ID học viên làm nhãn metric, lọc dữ liệu riêng | `uid` không phải nhãn metric Prometheus, nhưng là định danh trong log. Mô hình TC-96 không dùng `userId`/`accountId`/`learnerId` làm nhãn metric và chỉ dùng `submissionRef` dạng hash opaque |

## 3. W3C `traceparent`, chuỗi 5 chặng và đồng hồ monotonic nội bộ

### 3.1. Quy tắc W3C Trace Context cho policy v1

Các hàm `parseTraceparent`, `buildTraceparent`, `childTraceparent` trong module mô hình áp dụng:

- Dạng chuỗi `version "-" trace-id "-" parent-id "-" trace-flags`.
- Chỉ chấp nhận `version = "00"`: **cấm `ff`** (W3C cấm version `ff`) và cấm mọi version khác `00` theo chính sách v1 của mô hình.
- `traceId` đúng 32 ký tự hex **thường** (`0-9a-f`), không toàn `0`; `parentId` đúng 16 hex thường, không toàn `0`; `flags` đúng 2 hex thường, bit sampled là `flags & 1` (ví dụ `01` là sampled, `00` là không sampled, `03` có bit sampled bật).
- Không chấp nhận hex hoa, độ dài thừa/thiếu, dấu cách đầu/cuối trong chuỗi, hay input không phải chuỗi — ném `TraceparentError` với `code = "INVALID_TRACEPARENT"`.
- Vector kiểm chứng chuẩn W3C dùng trong test: `00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01`.
- `childTraceparent(traceparent)` giữ nguyên `traceId` và `flags`, sinh một `spanId` con mới 16 hex và đặt vào trường `parent-id` của `traceparent` truyền xuống chặng sau.

### 3.2. Mô hình 5 chặng (`admission` → `queue` → `execute` → `finalize` → `display`)

Mỗi lượt mô phỏng qua `runPipelineTrace`:

- 5 chặng chạy trên 5 "host" riêng trong mô hình. Mỗi host có **đồng hồ monotonic cục bộ** của chính nó (bắt đầu từ origin monotonic khác nhau cho mỗi host, hoặc nhận `monotonicClocks` do test truyền vào với hàm `nowMs()`/`advance()`).
- `durationMs` của một chặng = **mốc đồng hồ monotonic kết thúc trừ mốc monotonic bắt đầu trên chính host đó** (bằng `localElapsedMs` mà host đó đi trước). **Không bao giờ trừ hai mốc wall-clock của hai máy khác nhau.**
- Tổng thời gian lượt nộp dùng cho chẩn đoán là **tổng các duration monotonic cục bộ** của các chặng (`diagnoseTrace` ghi rõ `durationMethod = "sum-of-local-monotonic-durations"`), đúng nguyên tắc không cộng nhầm wall lệch giờ.
- Mỗi hop ghi: `traceId` (không đổi qua 5 hop), `spanId` mới, `parentSpanId` (bằng `spanId` của hop liền trước — chuỗi parent con liền mạch), `stage`, `durationMs`, `errorClass` thuộc enum hữu hạn (`none`, `timeout`, `resource_exhausted`, `upstream_unavailable`, `validation_rejected` — giá trị ngoài enum bị từ chối bằng lỗi), và `submissionRef` là chuỗi hash opaque `subref_<24 hex>` (không phải raw userId).
- `wallStartIso` / `wallEndIso` chỉ là **trường hiển thị tham khảo**, bị dịch theo `wallOffsetsMs` của host. Test chứng minh với offsets `{admission: 0, queue: 120000, execute: -45000, finalize: 300000, display: -90000}` ms (lệch tới +120s, -45s, +300s, -90s) so với offset toàn `0` trên cùng seed/kịch bản (cả baseline lẫn cả 4 ca bơm):
  - duration từng chặng giống hệt 100%;
  - kết quả `diagnoseTrace` (chặng chậm/chiếm ưu thế, tổng duration, tỉ trọng) giống hệt 100%;
  - quyết định alert (`status`, `firing`, `stage`, số alert bắn) và `ownerRole` giống hệt 100%;
  - chỉ chuỗi `wallStartIso`/`wallEndIso` tham khảo thay đổi theo offset tương ứng.

## 4. Bốn cảnh báo chặng, cửa sổ 5 phút và độ trễ phát hiện trong mô hình

### 4.1. Nguồn ngưỡng và quy tắc cửa sổ

Quy tắc cửa sổ được trích đúng từ mục **Điều hành sự cố và giới hạn phê duyệt** của plan (dòng 229): *"p95 vượt mục tiêu O1 trong hai cửa sổ 5 phút liên tiếp, mỗi cửa sổ từ 100 mẫu hợp lệ — API tách truy vấn chậm, lock và chờ queue. Nếu thiếu mẫu báo thiếu dữ liệu, không mặc định đạt"*.

- Cửa sổ đánh giá: `windowMs = 300000` (5 phút), cần `consecutiveWindows = 2` cửa sổ liên tiếp vượt ngưỡng mới bắn (`FIRING`).
- Đủ mẫu: mỗi cửa sổ phải có từ `minSamplesPerWindow = 100` mẫu duration hợp lệ và `totalArrivals >= 100`. Nếu thiếu mẫu (ví dụ 99 mẫu dù p95 rất lớn, hoặc `totalArrivals` thấp hơn 100), kết quả là **`INSUFFICIENT_DATA`** — **không bao giờ trả `OK` và không bắn alert mặc định**. Một cửa sổ bị `INSUFFICIENT_DATA` làm cả cặp cửa sổ trả `INSUFFICIENT_DATA` (`firing: false`). Chỉ khi cả 2 cửa sổ cùng `BREACH` mới trả `FIRING`; nếu chỉ 1 cửa sổ vượt thì trả `OK` (`firing: false`).
- Công thức p95: **nearest-rank**. Sắp xếp mảng số hữu hạn tăng dần (không sửa mảng gốc), `rank = ceil(0.95 * n)` kẹp trong `[1, n]`, `p95 = sorted[rank - 1]` (chỉ số bắt đầu từ 0); mảng rỗng trả `null`. Ví dụ `[1..100]` cho p95 = 95, `[1..20]` cho p95 = 19.

| Chặng | Alert ID | Ngưỡng p95 | Nhãn trạng thái ngưỡng | Owner chịu trách nhiệm (`ownerRole`) | Tín hiệu liên hệ |
|---|---|---|---|---|---|
| `admission` (tiếp nhận) | `TC96_ADMISSION_SLOW` | 750 ms | `proposed-o1` (neo vào O1 xác nhận Submit ≤ 750 ms, O1 vốn ghi "đề xuất") | `api-owner` | p95 xử lý admission trước khi vào queue, tách thời gian chờ chấm; liên quan O1 đọc ≤ 400 ms / confirm ≤ 750 ms |
| `queue` (hàng chờ) | `TC96_QUEUE_SLOW` | 5000 ms | `proposed` (O1 hàng Hàng đợi chưa phê duyệt số ms) | `judge-scheduler-owner` | Tuổi task trong hàng chờ / `queue_age_seconds` p95, tuổi job lâu nhất (plan dòng 230), số slot |
| `execute` (chạy) | `TC96_EXECUTE_SLOW` | 2000 ms (và tham chiếu SE ratio đề xuất 0.05) | `proposed` | `sandbox-executor-owner` | `codenavi_judge_phase_duration_seconds` p95 (`compile`/`run`/`check`) và tỉ lệ lỗi hạ tầng SE tách khỏi WA/CE/TLE (O1 Chất lượng) |
| `finalize` (chốt) | `TC96_FINALIZE_SLOW` | 600 ms | `proposed` | `settlement-owner` | `finalize` duration p95, `lease_lost`, `cleanup_unconfirmed` tăng bất thường, `outbox_lag_seconds` |
| `display` (hiển thị) | **Không có alert thứ 5** (`alertRuleId: null`) | — (theo dõi hậu kỳ) | `observational` | `api-owner` (gắn runbook O1/O2) | `codenavi_projection_lag_seconds`, thời gian đọc leaderboard/weekly |

Chỉ có **4 alert rule** trên **4 chặng lõi** (`admission`, `queue`, `execute`, `finalize`). `display` được đo duration trong mô hình (p95 baseline 28 ms) và có runbook riêng, nhưng không tạo alert thứ 5 gây nhầm kết quả "cả 4 cảnh báo trỏ đúng chặng". Test bơm riêng `display` (+900 ms) xác nhận **0 alert** bắn.

### 4.2. Kết quả chạy 4 ca bơm chậm (từ dashboard dữ liệu thử `simulated-model`)

Mỗi kịch bản chạy 2 cửa sổ 5 phút, **120 mẫu/cửa sổ**, mỗi mẫu là một lượt nộp đi qua đủ 5 chặng. Bơm thêm trễ chỉ trên đồng hồ monotonic của chặng bị bơm. Các chặng khác giữ nguyên phân phối nền cộng nhiễu nhỏ (`-3` đến `+3` ms) để kiểm không báo nhầm.

| Kịch bản bơm | Độ bơm thêm | Số alert bắn | Alert bắn / `stage` trả về | `ownerRole` | p95 cửa sổ 1 / 2 của chặng bơm (baseline) | 3 rule chặng còn lại | Chặng chiếm ưu thế trên trace `submissionRef` mẫu | Độ trễ phát hiện cấu hình window |
|---|---|---|---|---|---|---|---|---|
| Bơm `admission` | +900 ms | **1** | `TC96_ADMISSION_SLOW` / `admission` | `api-owner` | 950 / 950 ms (baseline 33 ms, ngưỡng 750 ms) | Cả 3 đều `OK` | `admission` (64,89% tổng thời gian trace) | 600.000 ms từ đầu cửa sổ 1 |
| Bơm `queue` | +8000 ms | **1** | `TC96_QUEUE_SLOW` / `queue` | `judge-scheduler-owner` | 8.140 / 8.140 ms (baseline 123 ms, ngưỡng 5000 ms) | Cả 3 đều `OK` | `queue` (95,05%) | 600.000 ms |
| Bơm `execute` | +4000 ms | **1** | `TC96_EXECUTE_SLOW` / `execute` | `sandbox-executor-owner` | 4.340 / 4.340 ms (baseline 323 ms, ngưỡng 2000 ms) | Cả 3 đều `OK` | `execute` (95,09%) | 600.000 ms |
| Bơm `finalize` | +900 ms | **1** | `TC96_FINALIZE_SLOW` / `finalize` | `settlement-owner` | 965 / 965 ms (baseline 48 ms, ngưỡng 600 ms) | Cả 3 đều `OK` | `finalize` (65,92%) | 600.000 ms |

Mỗi alert bắn kèm `traceId` 32 hex, `submissionRef` opaque, `windowStartMs`/`windowEndMs`, `alertRaisedAtWindowEnd` (bằng mốc kết thúc cửa sổ 2) và `diagnosis` từ chính trace timeline của `submissionRef` đó chỉ rõ chặng chiếm phần lớn thời gian. Độ trễ phát hiện đo trong mô hình này (`alertRaisedAtWindowEnd - windowStart` của cửa sổ đầu = `2 × 300.000 ms = 600.000 ms`, tức chu kỳ đủ 2×5 phút) là **độ trễ cấu hình window của mô hình**, chưa phải độ trễ Alertmanager thật (mô hình chưa kể thời gian scrape interval, rule evaluation interval, `for:` duration hay group interval của Alertmanager).

### 4.3. Liên kết p95 API tới O1 và sự thật về mục J5

- **O1** (`### O1 · Ngân sách hiệu năng đề xuất`, `<a id="ops">` trong plan, bảng tại dòng 2154–2160): hàng **API** ghi p95 đọc catalog/history ≤ **400 ms** và xác nhận Submit ≤ **750 ms** (cả hai đều là **đề xuất**), yêu cầu **tách thời gian chờ chấm**. Hàng **Chất lượng** yêu cầu tách lỗi hệ thống khỏi WA/CE/TLE và mất kết quả / trùng thưởng phải bằng 0 trong bộ thử. Dashboard và catalog ghi rõ nguồn này (`proposed-o1`).
- **Lệch nhãn trong plan ("hàng chờ tới J5"):** Dòng Bằng chứng của Phase 96 viết *"liên kết p95 API tới O1 và hàng chờ tới J5"*. Tuy nhiên trích đúng mục J5 trong plan (dòng 920, tiêu đề `### J5 · Hiệu chỉnh công bằng giữa các ngôn ngữ`) thì **J5 là mục hiệu chỉnh công bằng giữa các ngôn ngữ**, gồm 5 nhóm: CPU/wall time/startup, bộ nhớ, độ khó và tính ổn định, kiểu dữ liệu và checker, tái lập kết quả. Điểm liên quan hàng chờ duy nhất trong J5 là dòng CPU/wall time yêu cầu báo p50/p95 và **"phân biệt chờ hàng đợi, compile, khởi động và chạy. Không tính thời gian chờ vào giới hạn giải bài"**. J5 **không** đặt ngân sách độ trễ hàng chờ.
- **Kết luận xử lý nhãn mâu thuẫn:** Chúng tôi nêu rõ mâu thuẫn nhãn này thay vì gắn hàng chờ vào J5 sai nghĩa. Liên kết hàng chờ đúng là **O1 hàng `Hàng đợi`** (dòng 2159: theo dõi tuổi task lâu nhất, số slot, thời gian chờ và tốc độ tiêu thụ; *"Đo riêng p95 chờ và p95 toàn trình theo J4"*; không mất task, hàng đợi về lại mốc bình thường sau đợt tăng tải) kết hợp **J4** (`### J4 · Chứng nhận và phát hành có kiểm soát`, bước 4 tách thời gian chờ khỏi biên dịch, so mốc p95 tăng tối đa 10% trên cùng tải) và tín hiệu tuổi job lâu nhất ở dòng 230. Mối liên hệ với J5 chỉ dừng ở việc cả hai cùng yêu cầu **tách thời gian chờ hàng đợi khỏi thời gian compile/run** để không kết luận sai công bằng ngôn ngữ hay hiệu năng. Vì O1 hàng Hàng đợi chưa phê duyệt ngưỡng ms cụ thể, ngưỡng 5000 ms của `queue` trong catalog ghi nhãn `proposed`.

## 5. Trần cardinality `<= 400 series`

### 5.1. Công thức và phạm vi tính

Toàn bộ **19 metric family** trong catalog `observability-slo-v1.json` (bao gồm cả pipeline lẫn các gauge/counter/histogram PostgreSQL 17 HA, Patroni, HikariCP và outbox) được đặt dưới **một trần chung 400 series**, tính bằng `computeMetricSeriesCount(families)`:

- `counter` / `gauge`: `product(|values của từng label|)` (không có label thì tích là 1).
- `histogram`: `product(labels) × (buckets.length + 1 + 2)` = `product(labels) × (buckets.length + 3)` — trong đó `buckets.length + 1` là số dòng `_bucket` (`le` gồm cả `+Inf`), và `2` là `_sum` cùng `_count` mà registry Prometheus thật xuất ra. Đây là công thức **chặt hơn** phương án chỉ tính `_bucket` (`buckets.length + 1`); hàm hỗ trợ tham số `includeHistogramSumCount: false` nếu chỉ muốn đếm `_bucket`, nhưng mặc định và mọi kiểm chứng dùng công thức chặt `buckets.length + 3`.

Kết quả thực tế trên catalog:

- Tổng tổ hợp nhãn gốc (chưa nhân bucket): **134**.
- **Tổng time series tính theo công thức chặt: `275` series (`275 ≤ 400`, dư địa 125 series).**

Phạm vi không cộng dồn các family đã có sẵn của `judge-metrics.ts` vào con số 275 này, và lý do được ghi minh bạch: `codenavi_judge_phase_duration_seconds` hiện hữu có `6 mode × 7 runtime × 4 phase = 168` tổ hợp nhãn, tương đương **2.016** dòng `_bucket` (hoặc **2.352** series nếu tính cả `_sum`/`_count`) nếu mọi tổ hợp được emit — một family đã vượt 400 series khi xét cả chuỗi histogram Prometheus. Vì vậy định nghĩa trần được chọn và nói rõ là: **tổng mọi family trong catalog mới TC-96 ≤ 400 series** (đúng phương án brief cho phép chọn một định nghĩa rõ ràng), đồng thời trong mô hình mới chúng tôi dùng histogram stage theo `stage` (5 giá trị) thay vì nhân chéo mode×runtime×phase để tránh phình series.

### 5.2. Cách `recordMetricSample` chặn bơm cardinality và PII

`recordMetricSample(registry, familyName, labels, value)` thực hiện:

1. Kiểm `familyName` thuộc catalog — family lạ bị từ chối (`UNKNOWN_METRIC_FAMILY`), không tạo entry mới. Giá trị mẫu `value` phải là số hữu hạn (`counter`/`histogram` không âm), sai thì từ chối (`INVALID_SAMPLE_VALUE`).
2. Chỉ duyệt các **khóa label nằm trong `family.labels`** (allowlist tĩnh). Mọi key lạ caller truyền vào như `userId`, `submissionId`, `accountId`, `learnerId` bị **bỏ rơi**, không bao giờ xuất hiện trong object `labels` đã lưu hay trong `seriesKey`.
3. Với từng key label hợp lệ: nếu giá trị nằm trong enum thì giữ nguyên; nếu giá trị ngoài enum mà enum **có `'other'`** (`mode`, `runtime`, `route`, `verdict`) thì map về `'other'`; nếu enum **không có `'other'`** (`stage`, `errorClass`, `hotQueryId`, `ioOp`, `pool`, `state`, `relationClass`, `target`) thì **chặn mẫu** (`LABEL_VALUE_NOT_ALLOWED`) và không tạo series. Nhờ vậy mọi label set lưu được đều thuộc tích Đề-các hữu hạn của enum, và không chuỗi code/JWT/SQL/email nào lọt vào khóa series.

Bằng chứng test đã chạy: bơm **10.000 mẫu** với `userId`/`submissionId`/`accountId`/`learnerId` mới mỗi vòng, thêm key label ngẫu nhiên, và truyền mảnh code SQL/Python/JWT khác nhau vào giá trị label. Kết quả: tổng `recordCount + rejectedCount = 10.000`, số series trong `registry` **chốt không đổi sau mẫu thứ 2.000** (tất cả tổ hợp enum hợp lệ đã đạt và không phình thêm), nhỏ hơn 275 và nằm trong trần 400; mọi `seriesKey` và label set đều không chứa khóa `userId` hay chuỗi sentinel/JWT/code.

## 6. Lọc mã nguồn, token và PII khỏi log — đối chiếu `logger.ts` thật

### 6.1. Đối chiếu logger hiện hữu với mô hình TC-96

Đọc trực tiếp `apps/api/src/platform/observability/logger.ts`:

| Khả năng | `logger.ts` (`StructuredLogger`) hiện đã làm | `scrubLogRecord` / `redactText` trong mô hình TC-96 bổ sung |
|---|---|---|
| Khóa nhạy cảm dạng key | Có `SENSITIVE_KEY_PATTERN` (không phân biệt hoa thường): `password`, `passwd`, `passphrase`, `secret`, `token`, `authorization`, `cookie`, `set-cookie`, `csrf`, `apikey`/`api_key`, `dsn`, `credential(s)`, `privatekey`, `sessionsecret`, `clientsecret`, `smtpurl`, `mongourl`, `idtoken`, `accesstoken`, `refreshtoken`, mã OAuth và `metricstoken` → thay `[REDACTED]` | Thêm `source`, `sourceCode`, `sqlQuery`, `codeSnippet` và `sessionToken` chuẩn hóa theo key đã bỏ `-`/`_` để bắt biến thể viết hoa/lạc dấu; chính sách riêng cho key `code` (xem dưới) |
| Chuỗi giá trị free-text | Mask `Bearer <token>` (giữ chữ `Bearer [REDACTED]`), URI `mongodb://user:pass@` / `smtp(s)://user:pass@`, cặp `password/secret/token/api_key = value` không ngoặc kép | Thêm regex **JWT 3 đoạn base64url đứng độc lập** (`eyJ...`), cặp secret có ngoặc kép hoặc không, **email** → `[REDACTED_EMAIL]`, các mẫu **code học viên** (`#include` + `int main(){...}` C/C++, `public class ... {` Java, `def ...:` kèm thân hàm thụt dòng Python/async Python, `function ... {` và arrow assignment JS) và **`SELECT ... FROM ...` dài > 40 ký tự** |
| Bảo toàn mã lỗi nghiệp vụ | `Error` được serialize với `name`, `code` nếu khớp `SAFE_METRIC_CODE` (`^[A-Z0-9_]{1,64}$`), `status` số nguyên và `message` đã lọc | Không bao giờ mask key `reasonCode`, `errorCode` hay `verdict` (giữ nguyên `errorCode: "SQL_QUERY_TIMEOUT"` và `verdict: "TLE"`). Key `code` chính xác chỉ bị thay `[REDACTED]` khi giá trị trông giống mã nguồn/token dài (dài > 32 ký tự, chứa xuống dòng/`;`/`{`, hoặc mở đầu bằng mẫu code/SQL/JWT), còn mã ngắn kiểu `code: "RATE_LIMITED"` thì giữ |
| Chống vòng lặp / tràn log | Có `WeakSet` chống tham chiếu vòng (`[CIRCULAR]`), giới hạn độ sâu `MAX_REDACT_DEPTH = 6`, cắt mảng 50 phần tử, cắt chuỗi `MAX_STRING_LEN = 1000`, log fail-open khi pipe đóng | `scrubLogRecord` clone sâu tạo object/array mới, không sửa object gốc (test dùng `Object.freeze` sâu để chứng minh), có chống vòng (`[CIRCULAR]`) và giới hạn độ sâu 12. Chưa thay thế các guard sẵn có của `logger.ts` |
| Tích hợp runtime | Đang được dùng trong runtime Node (`apps/api/src/app.ts` truyền `logger` vào middleware telemetry/error handler — và hiện field `http.error` của app có truyền thêm `uid`) | **Chưa** nối vào `logger.ts` (vì brief cấm sửa `apps/api/**`), **chưa** nối vào Logback/Mongo runtime hay Spring. Đây là lớp hàm mô hình thuần kiểm chứng chính sách TC-96 |

Chi tiết pattern tránh bắt nhầm (đã có test dương lẫn âm): pattern Python đòi hỏi `\bdef name(...)\s*:` kèm thân hàm (không ăn nhầm chữ "define"); `SELECT ... FROM ...` chỉ bị mask khi độ dài đoạn khớp > 40 ký tự nên `'SELECT a FROM t'` ngắn không bị mask; mô tả văn bản như `"public class ... không có ngoặc mở"` không có `{` nên không bị mask; `redactText` xử lý các pattern này bất kể chuỗi nằm ở `message`, `stderr` hay `detail`.

Bằng chứng test log đã chạy: dựng các đoạn code thật dạng **Python, JavaScript, Java, C++** và **SQL** chứa chuỗi sentinel bí mật giả (`SECRET_SENTINEL_..._7f3a9b`), cùng **JWT** sinh từ base64url 3 phần hợp lệ bắt đầu bằng `eyJ`, **email** giả (`hocvien.sentinel@example.edu.vn`) và **Bearer token** giả, nhúng vào `message`, `stderr`, `detail`, `code`, `sourceCode`, object lồng nhau và mảng lồng nhau (kể cả chèn giữa câu chữ thường). `JSON.stringify(scrubLogRecord(event))` có **0 sentinel lọt** (`!out.includes('SECRET_SENTINEL')`, không chứa hậu tố `7f3a9b`, không chứa JWT/payload JWT, email hay token), đồng thời giữ nguyên chính xác `traceId`, `verdict` (`'TLE'`), `errorCode` (`'SQL_QUERY_TIMEOUT'`), `reasonCode`, `stage`, `mode` và `runtime`.

## 7. Catalog metric và alert PostgreSQL 17 HA / Spring HikariCP / outbox

Tất cả các family dưới đây đã được tính vào tổng **275 series ≤ 400** ở mục 5. Đây là metric định nghĩa cho **hệ đích** (Spring + PostgreSQL 17 HA theo [ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md)), chưa tồn tại trên exporter Node hiện tại.

| Nhóm | Family trong catalog | Nguồn metric kỹ thuật (label nguồn trong catalog) | Alert trong catalog, ngưỡng và trạng thái | `ownerRole` | Hành động vận hành (`runbookAction`) tóm tắt |
|---|---|---|---|---|---|
| Top query | `codenavi_pg_stat_statements_mean_exec_seconds`, `codenavi_pg_stat_statements_calls_total` | `pg_stat_statements.mean_exec_time` (đổi ms → s) và `pg_stat_statements.calls`, nhãn `hotQueryId` hữu hạn 9 ID | `PG_QUERY_EXEC_TIME_HIGH`: mean_exec > 0,4 s (`proposed`) | `dba-owner` | Đối chiếu top mean_exec_time/calls, chạy `EXPLAIN (ANALYZE, BUFFERS)` trên staging/bản sao (không chạy truy vấn nặng lên primary giờ cao điểm), kiểm index |
| I/O & fsync | `codenavi_pg_stat_io_latency_seconds` | `pg_stat_io` theo `ioOp ∈ {read, write, fsync}` | `PG_IO_LATENCY_HIGH`: p95 > 0,05 s (`proposed`) | `dba-owner` | Kiểm bão hòa I/O, WAL fsync, checkpoint spike và context `pg_stat_io`; tách export trên async replica |
| Wraparound XID | `codenavi_pg_datfrozenxid_age` | `age(datfrozenxid)` từ `pg_database` | `PG_FROZENXID_WRAPAROUND`: **strict `> 500.000.000`** (`specified-in-plan`, nguồn Phase 96 dòng 4791) | `dba-owner` | Kiểm autovacuum bị chặn, transaction idle/xmin cũ, chạy `VACUUM FREEZE` có kiểm soát; không restart Patroni mù quáng |
| Patroni sync lag | `codenavi_patroni_sync_replication_lag_seconds` | Patroni / `pg_stat_replication` sync lag, nhãn `target ∈ {sync_standby, async_replica}` | `PATRONI_SYNC_REPLICATION_LAG_HIGH`: > 5 s (`proposed`) | `dba-owner` | Kiểm Sync Standby state phải đạt `sync` để giữ RPO=0 cho contest, mạng inter-node và WAL sender/receiver |
| `synchronous_commit` wait | `codenavi_pg_synchronous_commit_wait_seconds` | Wait event `synchronous_commit` (`pg_stat_activity`) | `PG_SYNC_COMMIT_WAIT_HIGH`: p95 > 0,05 s (`proposed`) | `dba-owner` | Kiểm commit latency trên Sync Standby, fsync storage; **không tự ý tắt `synchronous_commit`** để che độ trễ |
| HikariCP active/pending/timeout | `codenavi_hikari_connections` (nhãn `pool ∈ {api, worker}`, `state ∈ {active, pending, idle}`), `codenavi_hikari_connection_timeout_total` | HikariCP metrics (Micrometer/MXBean); tham chiếu kích thước bulkhead ADR 0015 §7 (API max 16 timeout 3000 ms, Worker max 8 timeout 2000 ms) | `HIKARI_POOL_SATURATION`: `pending > 0` hoặc timeout > 5/phút (`proposed`) | `api-owner` | Kiểm pool `api`/`worker` theo bulkhead, truy vấn chậm giữ connection và transaction dài; không tăng pool mù quáng vượt PgBouncer/`max_connections` |
| Dead tuples / autovacuum lag | `codenavi_pg_dead_tuples` (`n_dead_tup`), `codenavi_pg_dead_tuple_ratio` (dead/live), `codenavi_pg_autovacuum_lag_seconds` (giây kể từ `last_autovacuum`) | `pg_stat_user_tables` (`n_dead_tup`, `n_live_tup`, `last_autovacuum`), nhãn `relationClass` hữu hạn `{submission_records, judging_tasks}` | `PG_AUTOVACUUM_DEAD_TUPLES_HIGH`: tỉ lệ dead > 0,2 hoặc lag > 3600 s (`proposed`) | `dba-owner` | Kiểm autovacuum bị transaction cũ chặn, cấu hình threshold/scale factor trên bảng nóng và tiến độ vacuum |
| Outbox lag | `codenavi_outbox_lag_seconds` | Tuổi bản ghi outbox chưa publish (`submission.outbox_events`) | `OUTBOX_LAG_HIGH`: > 60 s (`proposed`, liên hệ trigger trong ADR 0015) | `settlement-owner` | Kiểm consumer outbox short polling + jitter (không `LISTEN/NOTIFY` qua PgBouncer `transaction` pooling), dedup `processedEventId`, đối chiếu `projection_lag_seconds` |

Kiểm chứng ngưỡng wraparound bằng hàm `evaluateFrozenXidAge(value)`: giá trị `500_000_000` trả `status: "OK"`, `alert: false` (chưa quá ngưỡng vì ngưỡng là **nghiêm ngặt lớn hơn** `>`); giá trị `500_000_001` trả `status: "FIRING"`, `alert: true`, kèm `ownerRole: "dba-owner"` và `runbookAction`. Giá trị âm hoặc không hữu hạn bị từ chối bằng `RangeError`.

## 8. Tóm tắt dashboard dữ liệu thử (nhúng trực tiếp từ kết quả mô hình)

Bảng tóm tắt dưới đây trùng với nội dung trong dashboard tĩnh và JSON đã lưu ở đường dẫn chữ thường ở mục 1 (đều là **`simulated-model`**):

| Chỉ số dashboard | Giá trị mô hình | Diễn giải cho trực vận hành |
|---|---|---|
| Trace mẫu baseline | `traceId` và `submissionRef` cố định theo seed trong JSON dashboard; 5 span con nối tiếp nhau đúng chuỗi `parentSpanId` → `spanId` | Mở 1 biên nhận bất kỳ theo `submissionRef` là truy được chuỗi span qua 5 chặng |
| p95 baseline 5 chặng (ms) | `admission` 33 · `queue` 123 · `execute` 323 · `finalize` 48 · `display` 28 | p95 tổng lượt phải tính từ tổng duration từng lượt (`sum-of-local-monotonic`), **không cộng p95 của các chặng** (đúng yêu cầu O1 dòng 2164) |
| Khi bơm `admission` (+900 ms) | Chỉ `TC96_ADMISSION_SLOW` bắn → owner `api-owner`; p95 chặng 950 ms; trace mẫu có `admission` chiếm 64,89% | 3 rule `queue`/`execute`/`finalize` đều `OK` |
| Khi bơm `queue` (+8000 ms) | Chỉ `TC96_QUEUE_SLOW` bắn → owner `judge-scheduler-owner`; p95 chặng 8.140 ms; `queue` chiếm 95,05% | 3 rule còn lại `OK` |
| Khi bơm `execute` (+4000 ms) | Chỉ `TC96_EXECUTE_SLOW` bắn → owner `sandbox-executor-owner`; p95 chặng 4.340 ms; `execute` chiếm 95,09% | 3 rule còn lại `OK` |
| Khi bơm `finalize` (+900 ms) | Chỉ `TC96_FINALIZE_SLOW` bắn → owner `settlement-owner`; p95 chặng 965 ms; `finalize` chiếm 65,92% | 3 rule còn lại `OK` |
| Khi bơm `display` (+900 ms) | 0 alert bắn (không có rule thứ 5), duration `display` vẫn được ghi nhận | Xử lý qua runbook projection/O1 nếu `projection_lag_seconds` hoặc O1 đọc lỗi |
| Lệch giờ host (`0, +120s, -45s, +300s, -90s`) | Duration từng chặng, chẩn đoán chặng chậm, quyết định alert và owner giữ nguyên 100% | Chứng minh mô hình không trừ wall-clock khác host |
| Thiếu mẫu | 99 mẫu → `INSUFFICIENT_DATA` (không `OK`, không `FIRE`) | Trực phải kiểm nguồn sinh mẫu/mất telemetry trước, không báo "dịch vụ khoẻ" |
| Cardinality | **275 series** (134 tổ hợp nhãn gốc), trần 400 | 10.000 mẫu label bẩn không tăng series và không lộ `userId` |
| Lọc log | 0 sentinel lọt trên 4 ngôn ngữ + SQL + JWT + email + Bearer | Giữ nguyên `traceId`/`verdict`/`errorCode` để truy vết |

## 9. Hướng dẫn trực theo từng lỗi (không cần đọc mã nguồn học viên)

Nguyên tắc chung khi nhận bất kỳ cảnh báo nào:

1. Mở biên nhận cảnh báo lấy `traceId` và `submissionRef` mẫu đi kèm. Mở trace timeline theo `traceId` (lọc thêm `submissionRef` nếu cần đối chiếu đúng lượt nộp).
2. Đọc `durationMs` từng chặng (`admission`, `queue`, `execute`, `finalize`, `display`) — đây là số đo monotonic nội bộ từng host nên cộng so sánh trực tiếp được; xác nhận chặng nào chiếm tỉ trọng lớn nhất và `errorClass` nào đang tăng. Tuyệt đối không tự trừ `wallStartIso`/`wallEndIso` giữa các host vì đồng hồ máy có thể lệch.
3. Kiểm log đã qua lớp scrub: log chỉ có metadata, enum `errorClass`/`verdict`/`errorCode` và thời gian, **không chứa mã nguồn, SQL gốc hay token**. Người trực **không cần và không được mở mã nguồn học viên** để chẩn đoán sự cố hạ tầng/điều phối theo runbook này. Nếu phát hiện log thô ngoài luồng đã lọc vẫn lộ code/token thì báo ngay `security-owner` và thu hồi quyền truy cập log (theo bảng ứng phó O2 của plan).
4. Nếu trạng thái alert là `INSUFFICIENT_DATA` thay vì `FIRING`/`OK`: xử lý như **thiếu dữ liệu quan sát** — kiểm pipeline đẩy trace/metric, agent thu thập và tỉ lệ lượt hoàn thành; không kết luận dịch vụ đạt SLO.

### 9.1. Runbook từng chặng

- **`TC96_ADMISSION_SLOW` — chặng `admission`, owner `api-owner`**
  1. Xác nhận trên trace timeline `admission.durationMs` chiếm phần lớn tổng thời gian (mô hình: > 64%), tách riêng thời gian chờ chấm ra khỏi p95 API theo O1 (đọc ≤ 400 ms, xác nhận Submit ≤ 750 ms).
  2. Kiểm `pg_stat_statements` top truy vấn theo `mean_exec_time` và `calls` (xem alert `PG_QUERY_EXEC_TIME_HIGH`), lock chờ/`lock_timeout`, `HikariCP` `pending`/`timeout` trên pool `api` (alert `HIKARI_POOL_SATURATION`) và kích thước phản hồi HTTP.
  3. Đối chiếu route có trong allowlist O1 (`/codenavi/api/v1/submissions`, `/codenavi/api/v1/problems`, ...) để xác định có phải tải đột biến đọc hay ghi. Nếu vượt do lỗi truy vấn/lock sau khi giảm tải, dừng tăng lưu lượng theo bảng O2 và bàn giao `dba-owner` nếu bottleneck nằm ở PG.
- **`TC96_QUEUE_SLOW` — chặng `queue`, owner `judge-scheduler-owner`**
  1. Mở biên nhận theo `traceId`, xác nhận `queue.durationMs` chiếm phần lớn thời gian và các chặng `admission`/`execute`/`finalize` chưa vượt ngưỡng riêng.
  2. Kiểm metric tuổi task trong hàng chờ (`queue_age_seconds` trên Node, `codenavi_judge_queue_oldest_age_seconds` trên mô hình), số slot worker đang rỗng/bận và heartbeat worker, số lượt hoàn thành/phút so với số lượt nhận/phút (tín hiệu tuổi job lâu nhất tăng 3 lần lấy mẫu liên tiếp khi hoàn thành thấp hơn nhận — plan dòng 230).
  3. Kiểm phân bổ ưu tiên theo ADR 0015 (contest `1`, practice/game `5`, run `10`, rejudge `50` bị trần ≤ 30% worker slot khi có việc contest), lease hết hạn và worker bị kẹt. Giới hạn nhận thêm / tạm dừng rejudge khi quá tải, không xoá hay bỏ sót task đã nhận. Hết cảnh báo khi hai cửa sổ đủ mẫu liên tiếp trở lại trong ngưỡng.
- **`TC96_EXECUTE_SLOW` — chặng `execute`, owner `sandbox-executor-owner`**
  1. Mở biên nhận theo `traceId`, kiểm `execute.durationMs` và `errorClass` (`timeout`, `resource_exhausted`, `upstream_unavailable` là hạ tầng; tách hẳn khỏi verdict `WA`/`CE`/`TLE`).
  2. Kiểm p95 theo pha `compile`/`run`/`check` trên `codenavi_judge_phase_duration_seconds` khi hệ thống đã phát được pha thật (nhắc lại: Node hiện chỉ phát `total` từ tầng judging context, pha con cần thời gian từ executor) và tỉ lệ `codenavi_judge_system_error_ratio` (SE) theo môn/mode. Không suy thời gian pha con bằng phép chia như O2 cảnh báo.
  3. Kiểm sức khỏe go-judge/sandbox, CPU/RAM host chấm, dung lượng slot và trạng thái image runtime. Nếu lỗi SE tăng, tạm dừng mở rộng môn/runtime bị ảnh hưởng và chuyển về cấu hình đã chứng nhận theo J4/J5 (liên quan fairness: chạy lại ca lỗi trên runtime cố định thay vì đọc code học viên).
- **`TC96_FINALIZE_SLOW` — chặng `finalize`, owner `settlement-owner`**
  1. Mở biên nhận theo `traceId`, xác nhận chậm nằm ở `finalize.durationMs` chứ không phải `execute`.
  2. Kiểm `codenavi_judge_lease_lost_total` (mất lease/fencing), `codenavi_judge_cleanup_unconfirmed` (số sandbox dọn chưa xác nhận) và `codenavi_outbox_lag_seconds` + `codenavi_projection_lag_seconds` để phân biệt chậm ở giao dịch chốt, dọn sandbox hay phát sự kiện.
  3. Trên đích PostgreSQL kiểm transaction chốt ngắn (lease hash/generation trên `judging.tasks`, trạng thái `submission.records`), Hikari pool `worker`, `synchronous_commit` wait và Patroni sync lag. Đối soát số lượt mất kết quả và thưởng trùng — phải bằng 0; nếu thấy trùng thưởng hoặc mất kết quả thì dừng ghi phần thưởng/tạm ngừng mở rộng theo bảng O2 cho tới khi đối soát sạch.
- **Chặng `display` (không có alert thứ 5) và các cảnh báo PG/Hikari/outbox**
  - Khi `codenavi_projection_lag_seconds` hoặc p95 đọc bảng điểm/weekly vượt O1 trong khi chốt (`finalize`) bình thường: kiểm outbox lag, consumer replay và index đọc projection trước khi tăng API replica (đúng nguyên tắc O2 bước 3: GET nhanh nhưng điểm cập nhật muộn thì điều tra consumer và phát lại sự kiện).
  - Cảnh báo `PG_FROZENXID_WRAPAROUND` (`age(datfrozenxid) > 500.000.000`), `PATRONI_SYNC_REPLICATION_LAG_HIGH` (`sync_standby` phải ở trạng thái sync để bảo đảm RPO=0) và `PG_AUTOVACUUM_DEAD_TUPLES_HIGH`: chuyển `dba-owner` theo đúng `runbookAction` trong catalog, không thực hiện thao tác làm mất bảo đảm `synchronous_commit=on` hay failover không kiểm soát.

## 10. Phạm vi `NOT_RUN` và trạng thái checklist Phase 96

Các mục dưới đây đều là **`NOT_RUN`** trong lần bàn giao này (không phải `PASS` và cũng không phải `FAIL` của mô hình):

- Scrape `/metrics` bằng **Prometheus thật**, hiển thị trên **Grafana thật**, paging/thông báo qua **Alertmanager thật** và đo độ trễ Alertmanager thật.
- Đo `pg_stat_statements`, `pg_stat_io`, `age(datfrozenxid)`, Patroni sync replication lag và `synchronous_commit` wait trên **cụm PostgreSQL 17 Patroni HA thật**; đo HikariCP thật trên Spring; đo `outbox_lag_seconds` trên DB đích thật.
- Gắn `scrubLogRecord`/`redactText` vào `logger.ts` của Node hoặc **Logback** của Spring runtime thật.
- Truyền `W3C traceparent` thật qua HTTP và hàng đợi giữa **Spring / Go worker / Python worker** thật (hiện module chỉ mô phỏng chuỗi span trong bộ nhớ).
- Diễn tập bơm trễ từng chặng trên **môi trường staging thật** và nghiệm thu trực vận hành thật với người trực thật.
- Phát thời gian pha `compile`/`run`/`check` từ executor vào `judge-metrics.ts` và phát `projection_lag_seconds` thật trong `apps/api/**` (ngoài whitelist và bị gate `folder-layout.test.mjs` khóa layout).

Đề xuất tick trong checklist Phase 96 (để chủ session có thẩm quyền cập nhật file checklist sau — agent này **không** sửa `phase-*.md` hay `plan.md`):

| Mục trong checklist Phase 96 | Đề xuất | Ghi chú phạm vi chính xác |
|---|---|---|
| "Đo duration riêng mỗi tiến trình, truyền trace qua hàng đợi, không trừ trực tiếp hai đồng hồ chưa đồng bộ. Không dùng ID người học làm nhãn metric." | **Có thể tick ở phạm vi mô hình ngoại tuyến** (hoặc giữ mở nếu tiêu chí yêu cầu runtime thật) | Chỉ chứng minh trên `infra/release/observability-slo.mjs` (`simulated-model`) với 5 host monotonic cục bộ và offsets lệch tới +300s; **chưa** truyền trace qua queue/runtime thật |
| Mục 1 checklist mở rộng: "Nối trace ID qua tiếp nhận, chờ, thực thi, chốt và hiển thị. Tách số đo theo môn và loại lỗi, loại mã nguồn và nhãn định danh khỏi metric." | **Giữ mở** cho runtime thật; có thể ghi chú đã đạt phần mô hình | Chuỗi 5 chặng và nhãn enum bounded đạt trong mô hình; chưa nối Spring/Go/Python trace thật |
| Mục 2 checklist: "Gây trễ riêng từng chặng trên môi trường thử, đo độ trễ cảnh báo và kiểm tra nhật ký không chứa dữ liệu riêng." | **Giữ mở** môi trường thử thật (`NOT_RUN` staging); phần mô hình đã đạt 4/4 chặng | 4 ca bơm chậm trên mô hình trỏ đúng chặng/owner, 0 sentinel lọt log mô hình; chưa chạy môi trường staging thật |
| "TC-96 · Bơm chậm lần lượt ở tiếp nhận, hàng chờ, chạy và chốt. Cả 4 cảnh báo trỏ đúng chặng, không có code hoặc token trong nhật ký." | **Có thể tick ở phạm vi mô hình ngoại tuyến** (ghi rõ `simulated-model`) hoặc **giữ mở** nếu TC bắt buộc hạ tầng thật | 4/4 đúng chặng và owner, đúng 1 alert bắn, 0 code/token/JWT/email lọt log mô hình; phạm vi staging/Alertmanager thật còn `NOT_RUN` |
| "Trực vận hành chỉ ra đúng chặng chậm và chủ xử lý từ một biên nhận, không cần đọc code học viên." | **Giữ mở** nghiệm thu con người (`NOT_RUN` trực thật); runbook + biên nhận mô hình đã sẵn sàng | Runbook mục 9 chỉ dùng `traceId`/`submissionRef` và duration monotonic, cấm đọc code học viên |
| "Bàn giao bằng chứng — Dashboard dữ liệu thử và hướng dẫn trực theo lỗi, liên kết p95 API tới O1 và hàng chờ tới J5." | **Có thể tick phần bàn giao dữ liệu thử + runbook** (kèm ghi chú đã nêu lệch nhãn J5) | Dashboard HTML/JSON tĩnh `simulated-model` và runbook đã có; đã nêu rõ J5 là hiệu chỉnh công bằng ngôn ngữ, hàng chờ thuộc O1 Hàng đợi + J4 |

## 11. Lệnh kiểm chứng ngoại tuyến đã chạy

Chạy từ gốc repo `D:\CodeNavi` (chi tiết mã thoát và số test ở báo cáo cuối của agent):

- `node --test tests/infra/observability-tc96.test.mjs tests/infra/cutover-verification-tc99.test.mjs`
- `node --test tests/infra/folder-layout.test.mjs`
- `node infra/scripts/gates/boundaries.mjs`
- `node infra/scripts/gates/check-doc-links.mjs docs/observability-tc96.md docs/cutover-verification-tc99.md`
