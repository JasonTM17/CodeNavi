<!-- layout: historical -->

# Quan sát Phase 96 — trace 5 chặng, nhãn metric, trễ cảnh báo và trực từ biên nhận (môi trường thử cục bộ)

## 1. Phạm vi bằng chứng và vị trí tệp

Tài liệu này bổ sung bằng chứng cho 3 mục đang mở trong checklist Phase 96, nối tiếp phần TC-96 đã đạt trước đó (xem [tài liệu TC-96](observability-tc96.md)). Phần TC-96 cũ dùng nhãn `simulated-model` thuần trong bộ nhớ; phần bổ sung này chạy **pipeline thử cục bộ thật** (`local-test-pipeline`) gồm **2 HTTP server thật** bind `127.0.0.1` cổng `0` (cổng ephemeral) kèm **hàng đợi async trong tiến trình** (FIFO, giới hạn concurrency 4), đồng thởi dùng mô hình đồng hồ ảo xác định (`deterministic-virtual-clock`) cho cửa sổ cảnh báo 5 phút và probe timer thật rút gọn (`scaled-real-timer-probe`).

Ba nhãn bằng chứng dùng trong JSON bằng chứng:

- **`local-test-pipeline`**: chạy thật qua HTTP loopback (không phải staging, không phải Spring/PostgreSQL HA). Đo duration thật bằng `performance.now()` trên từng tiến trình máy chủ.
- **`deterministic-virtual-clock`**: mô hình cửa sổ thời gian 5 phút chạy trên đồng hồ ảo tất định, dùng đúng ngưỡng rule TC-96 và ít nhất 100 mẫu mỗi cửa sổ (mô hình sinh 150 mẫu đầy đủ trên mỗi cửa sổ). Số liệu này tái lập từng byte.
- **`scaled-real-timer-probe`**: probe timer `setTimeout`/`setInterval` thật với cửa sổ rút gọn 200 ms chỉ để xác nhận bộ đánh giá cảnh báo bằng timer thật bắn đúng chặng và tự hết cảnh báo khi gỡ lỗi. JSON bằng chứng chỉ lưu boolean kết quả của probe này, không lưu số ms trôi giữa các lần chạy.

Các tệp mới và tệp tham chiếu:

- Module trace, metric và log privacy: `infra/release/observability/pipeline-trace-model.mjs`
- Module đánh giá cảnh báo, chạy trên đồng hồ ảo và runbook tra cứu: `infra/release/observability/alert-evaluator.mjs`
- Script audit sinh JSON chuẩn (hỗ trợ cờ `--out <dir>`): `infra/release/observability-phase96-audit.mjs`
- JSON bằng chứng canonical (khóa sắp xếp, xuống dòng LF, kết thúc bằng một ký tự LF duy nhất): `infra/release/observability-phase96-evidence-v1.json`
- Bộ test tự động: `tests/infra/observability-phase96.test.mjs`
- Module TC-96 đã có (dùng lại parser `traceparent`, p95 và bộ scrub nền): `infra/release/observability-slo.mjs` và catalog `packages/contracts/operations/observability-slo-v1.json`
- Code Node đối chiếu (chỉ đọc, không sửa): `apps/api/src/platform/observability/judge-metrics.ts`, `apps/api/src/platform/observability/metrics.ts`, `apps/api/src/platform/observability/logger.ts`, `apps/api/src/platform/observability/routing.ts`, `apps/api/src/platform/analytics/consent.ts` và `packages/contracts/schema/protocol-v1.schema.json`

Script audit không đọc thư mục kế hoạch, thư mục Git hay tệp môi trường. Bộ test cũng không đọc thư mục kế hoạch hay thư mục Git — mọi trích dẫn nguyên văn từ tài liệu kế hoạch đã được đối chiếu sẵn theo dòng ở `HEAD` và ghi kèm số dòng.

## 2. Nối trace ID qua 5 chặng (bao gồm hiển thị) và quy tắc đồng hồ

### 2.1. Tên chặng và ánh xạ tên trong brief

Bảng chặng trong catalog TC-96 (`observability-slo-v1.json`) đặt tên 5 chặng là `admission`, `queue`, `execute`, `finalize`, `display`. Để khớp cả hai cách gọi, module hỗ trợ ánh xạ chính thức:

| Chặng chuẩn TC-96 (`stage` label) | Tên mô tả tiếng Việt | Tên thay thế trong brief (`STAGE_ALIASES` chấp nhận) |
|---|---|---|
| `admission` | tiếp nhận | `admission` |
| `queue` | chờ / hàng đợi | `queue` |
| `execute` | thực thi / chạy | `execution`, `run` |
| `finalize` | chốt kết quả | `finalization` |
| `display` | hiển thị | `display` |

Cả `normalizeStageName` lẫn hàm mô phỏng bơm chậm đều nhận tên thay thế (`execution`, `finalization`) và chuẩn hóa về `execute`, `finalize`. Chặng `display` được đo duration và gắn span đầy đủ, nhưng **không có rule bắn cảnh báo thứ 5** (giữ đúng thiết kế TC-96: 4 rule cho 4 chặng lõi).

### 2.2. Đường truyền `traceparent` qua HTTP thật và qua hàng đợi

Định dạng W3C áp dụng đúng policy v1 của TC-96: `00-<32 hex thường>-<16 hex thường>-01`, cấm `ff`, cấm hex hoa, cấm ID toàn `0` và cấm khoảng trắng thừa.

Trong `local-test-pipeline`, mỗi lượt nộp đi qua 4 hop HTTP thật có đặt header `traceparent` và 1 hop hàng đợi có envelope metadata:

1. Client gọi HTTP POST tới server A (tiếp nhận) với header `traceparent` gốc; server A đo span `admission` trên `performance.now()` cục bộ.
2. Server A đưa task vào hàng đợi async. Envelope chỉ chứa `metadata.traceparent` (cùng mã nhận biết `receiptId`/`submissionRef` dạng băm và `pillar`); **không chứa `code`/`sourceCode` và không chứa `userId`**. Bộ kiểm tra ghi nhận `serializedEnvelopeContainsCodeCanary = false` cho mọi envelope.
3. Coordinator lấy task khỏi hàng đợi, tính thời gian chờ hàng đợi trên **cùng một đồng hồ monotonic của coordinator** (`dequeueMono - enqueueMono`) và tạo span `queue` với `parentSpanId` bằng `spanId` của chặng tiếp nhận. Sau đó coordinator gọi HTTP POST sang server B (worker thực thi) kèm header `traceparent` mới mang `spanId` của chặng `queue`.
4. Server B đo span `execute` bằng `performance.now()` của B (gồm các pha con `compile`/`run`/`check` đo cục bộ), rồi gọi HTTP POST ngược lại server A vào endpoint chốt kết quả kèm header `traceparent` mang `spanId` của chặng `execute`. Server A tạo span `finalize` (`parentSpanId` = `spanId` của `execute`) và lưu projection kết quả.
5. Client kiểm tra trạng thái sẵn sàng (các lần poll chưa sẵn sàng không sinh span), nhận header phản hồi `traceparent` tiếp nối từ `finalize`, rồi gửi HTTP GET đọc biên nhận có trace tới server A. Server A tạo span `display` với `parentSpanId` = `spanId` của `finalize` và trả về biên nhận dạng DTO không chứa mã nguồn.

Kết quả kiểm chứng trên mọi lượt chạy thật: **cả 5 span dùng chung 1 `traceId`**, có **5 `spanId` khác nhau**, chuỗi `parentSpanId` nối tiếp liền mạch (`admission → queue → execute → finalize → display`), 4/4 header `traceparent` gửi đi khớp với giá trị máy nhận đọc được. JSON bằng chứng đếm tổng cộng **40 HTTP hop traceparent** cho 10 lượt nộp kiểm tra của phiên live (40/40 khớp).

### 2.3. Quy tắc đồng hồ: không trừ hai đồng hồ chưa đồng bộ

- Mỗi chặng chỉ lấy **hiệu đồng hồ monotonic cục bộ trong chính tiến trình của nó** (`performance.now()` trên máy đo span đó). Trường `durationMethod` ghi rõ `sum-of-local-monotonic-durations`; tổng thời gian lượt nộp là **tổng các duration cục bộ**, không phải hiệu wall-clock giữa máy đầu và máy cuối, và không cộng p95 các chặng.
- Thời gian chờ hàng đợi (`queue.durationMs`) lấy hiệu mốc enqueue và dequeue **trên một đồng hồ monotonic duy nhất của coordinator** (`processA:coordinator-monotonic`), không lấy mốc wall-clock của worker trừ mốc wall-clock của coordinator.
- Thí nghiệm lệch giờ wall-clock: process A đặt offset `+30.000 ms`, process B đặt offset `-45.000 ms` (chênh nhau 75 giây). Trong mô hình tất định với các host xen kẽ `+30s` / `-45s`, phép trừ naive `wallStart[chặng sau] - wallEnd[chặng trước]` cho kết quả **`[-74995, 75005, -74995, 75005]` ms** — tức có **2 khoảng âm (~-75 giây)** và **2 bước nhảy dương phi lý (~+75 giây)** trong khi duration thật chỉ vài chục tới vài nghìn ms. Trong pipeline loopback thật, khoảng trễ wall-clock naive giữa `queue` (A, +30s) và `execute` (B, -45s) cũng luôn âm (xấp xỉ `-75.000 ms` cho mọi lượt).
- Cùng seed và cùng kịch bản bơm, khi đổi `wallOffsetsMs` từ lệch lớn về `0` (hoặc đổi thành `0 / +120s / -90s / +300s / -60s`), **duration monotonic từng chặng, kết quả chẩn đoán và toàn bộ `timelineEvents` cảnh báo (gồm p95, thời điểm bắn, owner, traceId) giữ nguyên 100%**.

Ví dụ trace tất định trong evidence: duration monotonic 5 chặng `[30, 120, 1820, 45, 25]` ms (đã bơm `execute` thêm 1500 ms trên nền 320 ms), tổng `2040` ms, trong khi các khoảng wall naive ở trên sai lệch hàng chục giây.

## 3. Bảng ánh xạ metric → O1 và làm rõ nhãn J5

### 3.1. Ngân sách O1 và nguồn ngưỡng nguyên văn

Mục O1 trong tài liệu kế hoạch nằm tại neo `<a id="ops">` (dòng 2151), tiêu đề `### O1 · Ngân sách hiệu năng đề xuất` (dòng 2154). Các trích dẫn nguyên văn đã kiểm chứng là chuỗi con đúng của từng dòng:

| Metric family (trong catalog mới) | Chỉ số / nhãn | Mục tiêu liên kết | Ngưỡng | Trạng thái ngưỡng và trích dẫn |
|---|---|---|---|---|
| `codenavi_http_o1_request_duration_seconds` | Histogram HTTP p95 theo `route` cố định (4 route nằm trong allowlist `routing.ts`) | **O1 hàng API** (dòng 2160) | Đọc p95 **≤ 400 ms**, xác nhận Submit p95 **≤ 750 ms** | `proposed-o1` — plan ghi "Đề xuất". Trích nguyên văn: `"p95 đọc catalog/history và xác nhận Submit tại tải mục tiêu"` và `"Đề xuất ≤ 400 ms cho đọc và ≤ 750 ms cho xác nhận. Nếu vượt thì kiểm tra truy vấn, lock và kích thước phản hồi"` |
| `codenavi_pipeline_stage_duration_seconds` với `stage="admission"` | p95 xử lý tiếp nhận trước khi vào hàng đợi | **O1 API xác nhận Submit** (tách chờ chấm) | `TC96_ADMISSION_SLOW` = **750 ms** | `proposed-o1`. Rule bắn theo quy tắc p95 2 cửa sổ 5 phút liên tiếp |
| `codenavi_judge_queue_age_seconds` và `codenavi_pipeline_stage_duration_seconds` với `stage="queue"` | p95 chờ enqueue→dequeue / tuổi hàng đợi theo `pillar` | **O1 hàng Hàng đợi** (dòng 2161) + **J4 bước 4** (dòng 943); liên hệ phần tách chờ của J5 | Chưa có con số ms được phê duyệt; mô hình dùng ngưỡng đề xuất `TC96_QUEUE_SLOW` = **5000 ms** (`proposed`) và mốc hồi quy J4 **p95 toàn trình tăng tối đa 10% trên cùng tải** | Trích nguyên văn O1 Hàng đợi: `"Đo riêng p95 chờ và p95 toàn trình theo J4, không mất task, hàng đợi trở lại mốc bình thường sau đợt tăng tải. Giới hạn nhận thêm khi quá tải"`. Trích nguyên văn J4 dòng 943: `"p95 toàn trình từng cặp cũ tăng tối đa 10% so với mốc cùng tải"` |
| `codenavi_judge_phase_duration_seconds` | Histogram theo `pillar` và `phase` (`compile`, `run`, `check`, `total` — đúng `JUDGE_PHASES` của `judge-metrics.ts`) | **O1 Chất lượng** (tách lỗi hệ thống) và theo dõi pha chấm | `TC96_EXECUTE_SLOW` = **2000 ms** (`proposed`); tỉ lệ SE tham chiếu `0.05` (`proposed` từ catalog TC-96) | O2 dòng 2175 yêu cầu bổ sung pha `compile/run/check` và ghi thiếu dữ liệu khi thiếu mẫu, không suy pha con bằng phép chia |
| `codenavi_pipeline_stage_errors_total` (`stage`, `errorKind`) và `codenavi_judge_verdicts_total` (`pillar`, `verdictClass`) | Phân tách lỗi hạ tầng / hủy khỏi verdict học viên | **O1 Chất lượng** (dòng 2162) | Mất kết quả hoặc trùng thưởng = **0** | Trích nguyên văn dòng 2162: `"Mất kết quả hoặc trùng thưởng phải bằng 0 trong bộ thử. Tạm dừng mở rộng khi lỗi hệ thống tăng"`. Tín hiệu tuổi job lâu nhất tăng 3 lần lấy mẫu kèm hoàn thành thấp hơn nhận ở dòng 230 |
| `codenavi_projection_lag_seconds`, `codenavi_outbox_lag_seconds` | Độ trễ chốt→projection và outbox | **O2 bước 3** (dòng 2176) và runbook `display` / `finalize` | Theo dõi runbook (không tạo alert thứ 5 cho `display`) | O2 dòng 2176: nếu GET vẫn nhanh nhưng điểm cập nhật muộn thì điều tra consumer và phát lại sự kiện trước khi tăng API replica |

Nguyên tắc tính p95 toàn trình tuân thủ trích dẫn ngắn tại dòng 2166 của kế hoạch: `"không cộng p95 của các chặng"` — tổng duration phải tính trên từng lượt có đủ mốc monotonic cục bộ.

### 3.2. Sự thật về nhãn "hàng chờ tới J5" và giới hạn so với runtime Node hiện hữu

- **Lệch nhãn J5 trong kế hoạch:** dòng Bằng chứng của Phase 96 (dòng 4784) ghi liên kết hàng chờ tới J5. Tuy nhiên tiêu đề dòng 920 là `### J5 · Hiệu chỉnh công bằng giữa các ngôn ngữ`. Trích nguyên văn hàng CPU/wall time (dòng 924): `"Báo cáo p50/p95 và số lượt, phân biệt chờ hàng đợi, compile, khởi động và chạy"`. **J5 nói về công bằng giữa các ngôn ngữ, không đặt ngân sách độ trễ hàng đợi.** Điểm liên quan thật của J5 là yêu cầu tách thời gian chờ hàng đợi khỏi thời gian biên dịch và chạy để không chấm công bằng sai. Do đó bảng trên liên kết hàng chờ sang **O1 Hàng đợi + J4** và nêu rõ mối liên hệ đúng nghĩa với J5, thay vì gán nhầm ngưỡng hàng đợi vào J5. Cách xử lý này nhất quán với ghi chú đã có trong `docs/archive/phases/observability-tc96.md`.
- **Đối chiếu code Node ở `HEAD` (chỉ đọc):** `apps/api/src/platform/observability/judge-metrics.ts` đã có **đủ 5 family** (`codenavi_judge_queue_age_seconds`, `codenavi_judge_phase_duration_seconds`, `codenavi_judge_lease_lost_total`, `codenavi_judge_cleanup_unconfirmed`, `codenavi_leaderboard_update_seconds`), `JUDGE_PHASES` gồm `['compile', 'run', 'check', 'total']` và `sanitizeLabel` map giá trị ngoài allowlist về `'other'`. Tuy nhiên tầng `judging-context.ts` trên `HEAD` chỉ phát `phase = 'total'`, nên phép đo pha con `compile/run/check` và `projection_lag_seconds` trong module mới là **metric của mô hình / `local-test-pipeline`**, chưa được nối vào `apps/api/**` (thư mục này ngoài phạm vi được phép sửa). Ngoài ra trần trong `apps/api/src/platform/observability/metrics.ts` là `MAX_SERIES_PER_METRIC = 2000` **cho mỗi family**, không phải trần 400 series toàn cụm; histogram gốc của `judge-metrics.ts` có `6 mode × 7 runtime × 4 phase = 168` tổ hợp (2016 dòng `_bucket`) nên sẽ vượt 400 nếu cộng cả family đó nguyên trạng. Vì vậy trần 400 được áp dụng và đo đạc trên **toàn bộ 10 family trong catalog mới Phase 96** của tài liệu này, có ghi rõ phạm vi.

## 4. Nhãn metric theo môn, loại lỗi và trần cardinality `<= 400 series`

### 4.1. Giá trị nhãn thật từ codebase và tách lỗi học viên khỏi lỗi hạ tầng

- **Nhãn môn `pillar`:** dùng đúng giá trị `ANALYTICS_PILLARS` trong `apps/api/src/platform/analytics/consent.ts` (cũng là giá trị `pillar` của campaign catalog): `algorithm`, `sql`, `system_design`, `design_pattern` và giá trị dự phòng `other` (tổng 5 giá trị). Chữ viết tắt trong brief được ánh xạ: `sysdesign` → `system_design`, `pattern` → `design_pattern`.
- **Nhãn loại lỗi / kết quả:** catalog dùng hai trục hữu hạn đóng:
  - `verdictClass` (9 giá trị): đúng 8 giá trị `VERDICTS` của `protocol-v1.schema.json` (`AC`, `WA`, `CE`, `RE`, `TLE`, `MLE`, `OLE`, `SE`) cộng thêm trạng thái vòng đời `CANCELLED`. Trong đó `WA/CE/RE/TLE/MLE/OLE` là nhóm verdict học viên, `SE` là lỗi hệ thống và `CANCELLED` là trạng thái hủy.
  - `errorKind` (7 giá trị): `none`, `validation_rejected`, `timeout`, `resource_exhausted`, `upstream_unavailable`, `sandbox_error`, `cancelled`. Hàm `classifyErrorKind` phân nhóm rõ `learner_verdict` / `infrastructure` / `cancelled` / `success` / `learner_rejected`.

### 4.2. Bộ lọc label allowlist và công thức trần series

`recordSafeMetric` trong `infra/release/observability/pipeline-trace-model.mjs` áp dụng 3 lớp chặn:

1. **Allowlist khóa nhãn theo từng family:** chỉ giữ những key khai báo trong `family.labels`. Mọi key khác (`userId`, `uid`, `accountId`, `learnerId`, `submissionId`, `traceId`, `code`, `sourceCode`, `source`, `token`, `password`, key tự chế chứa mảnh code...) đều bị bỏ rơi trước khi tạo khóa series. Các giá trị ngoài enum được map về `'other'` nếu enum có `'other'`, ngược lại bị từ chối cả mẫu (`LABEL_VALUE_NOT_ALLOWED`) chứ không tạo series mới.
2. **Trần cứng `maxSeries` toàn registry:** trước khi tạo mới một tổ hợp nhãn, kiểm tra số tổ hợp hiện có chưa chạm `maxSeries` (mặc định 400); chạm trần thì từ chối với `SERIES_BUDGET_EXCEEDED`. Test có kiểm cả trường hợp hạ `maxSeries` xuống 3 để chứng minh cơ chế chặn cứng thực sự hoạt động.
3. **`traceId` không bao giờ là nhãn metric:** `traceId` chỉ nằm trong span, log đã lọc và context của alert. Nó không xuất hiện trong `labels` của series và cũng không lọt vào text exposition. Cả canary code `CANARY_SECRET_CODE_9f3a`, token `tok_live_canary_abc123` lẫn toàn bộ `traceId` của các trace đã chạy đều được quét trên text exposition và cho kết quả **0 lần xuất hiện**.

Công thức đếm series Prometheus theo cách **chặt nhất** (tính cả `_bucket` cho mọi ngưỡng gồm `+Inf`, cộng `_sum` và `_count`):

- `counter` / `gauge`: `tích số lượng giá trị enum của các nhãn`.
- `histogram`: `tích số lượng giá trị enum × (số bucket + 3)` (`số bucket + 1` dòng `_bucket` gồm `le="+Inf"`, cộng 1 dòng `_sum` và 1 dòng `_count`).

`exportPrometheusText` xuất text exposition chuẩn (`# HELP`, `# TYPE`, các dòng `_bucket{le="..."}`, `_sum`, `_count`) và `parsePrometheusText` phân tích ngược lại, đếm **số cặp `(tên metric, tập nhãn)` khác nhau** — chính là số time series Prometheus thực tế.

### 4.3. Bảng ngân sách cardinality từng family

| Metric family | Loại | Khóa nhãn (enum size) | Tổ hợp nhãn | Series mỗi tổ hợp | Tổng series tối đa |
|---|---|---|---|---:|---:|
| `codenavi_pipeline_stage_duration_seconds` | histogram | `stage` (5) | 5 | 11 | 55 |
| `codenavi_judge_phase_duration_seconds` | histogram | `pillar` (5), `phase` (4) | 20 | 8 | 160 |
| `codenavi_pipeline_stage_errors_total` | counter | `stage` (5), `errorKind` (7) | 35 | 1 | 35 |
| `codenavi_judge_verdicts_total` | counter | `pillar` (5), `verdictClass` (9) | 45 | 1 | 45 |
| `codenavi_http_o1_request_duration_seconds` | histogram | `route` (4) | 4 | 10 | 40 |
| `codenavi_judge_queue_age_seconds` | gauge | `pillar` (5) | 5 | 1 | 5 |
| `codenavi_projection_lag_seconds` | gauge | (không nhãn) | 1 | 1 | 1 |
| `codenavi_outbox_lag_seconds` | gauge | (không nhãn) | 1 | 1 | 1 |
| `codenavi_judge_lease_lost_total` | counter | `pillar` (5) | 5 | 1 | 5 |
| `codenavi_judge_cleanup_unconfirmed` | gauge | `pillar` (5) | 5 | 1 | 5 |
| **Tổng cộng** | — | — | **126 tổ hợp** | — | **352 series** |

- **Trần 400 series:** tổng lý thuyết tối đa là **352 series ≤ 400** (dư địa 48 series).
- **Kiểm tra bão hòa toàn bộ enum:** khi ghi mẫu hợp lệ cho cả 126 tổ hợp nhãn và phân tích ngược text exposition, số time series Prometheus đếm được từ file text là **đúng 352** (khớp tuyệt đối công thức và exporter), `<= 400`.
- **Chạy đa môn bình thường trên `local-test-pipeline`:** text exposition thu được từ các lượt chạy thật có **205 series ≤ 400**.
- **Bão tấn công nhãn:** bơm **50.000 mẫu độc hại** với **50.000 `userId` khác nhau**, `traceId` khác nhau, key nhãn mới theo từng mẫu, code/SQL/JWT/canary trong giá trị nhãn và route động. Số time series Prometheus đạt **242 series sau đợt 1** và **giữ nguyên 242 series sau đợt 2** (plateau hoàn toàn dưới các ID mới liên tục), `labelAllowlistDroppedKeyCount` gần 600 nghìn lượt key bị loại, 0 key cấm và 0 canary lọt vào exposition. Bộ test cũng chạy thêm đợt bão 10.000 mẫu độc lập xác nhận `<= 400`.

## 5. Gây trễ riêng từng chặng, độ trễ cảnh báo và quy tắc gán đúng chặng

### 5.1. Cửa sổ rule và quy tắc attribution

Rule cửa sổ bám sát bảng xử lý sự cố của kế hoạch (dòng 229), trích nguyên văn:

- Cửa sổ vượt ngưỡng: `"p95 vượt mục tiêu O1 trong hai cửa sổ 5 phút liên tiếp, mỗi cửa sổ từ 100 mẫu hợp lệ"`.
- Thiếu mẫu: `"Nếu thiếu mẫu báo thiếu dữ liệu, không mặc định đạt"`. Mô hình trả trạng thái `INSUFFICIENT_DATA` (`firing: false`), không bao giờ trả `OK` hay bắn mặc định.
- Hồi phục: `"Hai cửa sổ đủ mẫu trở lại trong ngưỡng"` — sau khi `FIRING`, cần 2 cửa sổ 5 phút liên tiếp đủ mẫu trở lại trong ngưỡng mới phát sự kiện `ALERT_RESOLVED` (chuyển `status` về `OK`).

**Quy tắc attribution (`ATTRIBUTION_RULE`):**

- Mỗi rule chỉ đọc các mẫu duration **monotonic cục bộ của chính chặng nó đo** (không đọc duration toàn trình của lượt nộp, và không suy ngược từ chỉ số hàng đợi tăng do chặng khác chậm).
- Chặng `queue` chỉ đo khoảng chờ **enqueue → dequeue trên đồng hồ monotonic của coordinator trước khi giao task đi chạy**; phần xử lý của worker nằm trong `execute` trên đồng hồ cục bộ của worker. Nhờ đó khi một chặng bị bơm chậm riêng lẻ trên pipeline thử không bão hòa nguồn lực, duration monotonic đo được của 3 chặng còn lại giữ nguyên nền và không bị gắn nhầm là chặng chậm.
- Với chẩn đoán một biên nhận đơn lẻ (mục 7), quy tắc chọn chặng gốc là: ưu tiên chặng mang `errorKind` khác `none` nếu có; nếu không thì chọn chặng có tỉ số `durationMs / thresholdMs` lớn nhất. Với 4 ca bơm chậm đơn lẻ, cả hai cách đều trỏ về đúng chặng bị bơm.

### 5.2. Kết quả bơm chậm riêng từng chặng (`deterministic-virtual-clock`, thang mẫu thật của rule)

Mỗi ca chạy trên timeline ảo gồm 12 cửa sổ 5 phút, **150 mẫu/cửa sổ** (đủ trần tối thiểu 100 mẫu), `windowMs = 300.000 ms`, `consecutiveWindows = 2`. Bơm riêng một chặng từ mốc `faultOnsetMs` tới `faultClearMs` trong khi các chặng còn lại chạy baseline (`admission` 30 ms, `queue` 120 ms, `execute` 320 ms, `finalize` 45 ms, `display` 25 ms cộng nhiễu nhỏ `-3..+3` ms). Lệch giờ wall-clock các host đặt `+30s / -45s` nhưng không ảnh hưởng kết quả.

| Chặng bơm (tên chuẩn / tên brief) | Độ bơm thêm | Ngưỡng rule (trạng thái) | p95 hai cửa sổ bắn (ms) | Số alert bắn / chặng trong `stage` | Alert chặng khác bắn nhầm | `ownerRole` | Độ trễ cảnh báo từ lúc bơm (onset) | Độ trễ hết cảnh báo sau khi gỡ bơm |
|---|---:|---|---|---|---|---|---|---|
| `admission` (`admission`) | +900 ms | 750 ms (`proposed-o1`) | 934 / 934 | **1** / `admission` | **0** | `api-owner` | **600.000 ms** (10 phút) | **600.000 ms** |
| `queue` (`queue`) | +8000 ms | 5000 ms (`proposed`) | 8124 / 8124 | **1** / `queue` | **0** | `judge-scheduler-owner` | **600.000 ms** | **600.000 ms** |
| `execute` (`execution`) | +4000 ms | 2000 ms (`proposed`) | 4324 / 4324 | **1** / `execute` | **0** | `sandbox-executor-owner` | **600.000 ms** | **600.000 ms** |
| `finalize` (`finalization`) | +900 ms | 600 ms (`proposed`) | 949 / 949 | **1** / `finalize` | **0** | `settlement-owner` | **600.000 ms** | **600.000 ms** |

- **Tỉ lệ trỏ đúng chặng: 4/4 (100%)**, tổng số alert báo nhầm chặng khác = **0**.
- Cách hiểu con số `600.000 ms` từ onset: khi bơm bắt đầu trùng đầu cửa sổ 5 phút thứ nhất, đủ 2 cửa sổ liên tiếp hoàn chỉnh mất đúng `2 × 300.000 = 600.000 ms`. Nếu bơm bắt đầu **lệch nhịp cửa sổ** vào phút cuối cửa sổ (`faultOnsetMs = 890.000 ms` trong cửa sổ `[600.000, 900.000)`), cửa sổ đầu có quá ít mẫu chậm nên chưa breach p95; alert bắn ở cuối cửa sổ thứ 2 tiếp theo (`1.500.000 ms`), cho độ trễ thật từ đúng mốc bơm là **610.000 ms** (`alertLatencyFromFaultOnsetMs`) trong khi độ trễ tính từ đầu cửa sổ breach đầu tiên vẫn là **600.000 ms**. Cả hai số đều được ghi trong evidence. Đây là độ trễ cấu hình cửa sổ của mô hình, **chưa cộng** thời gian scrape interval, rule evaluation interval hay `for:`/group interval của Alertmanager thật.
- **Bơm riêng `display` (+900 ms):** duration `display` vẫn được đo, nhưng **0 alert bắn** (`participatesInAlerting: false`). Chạy baseline không bơm: **0 alert bắn**.
- **Thiếu mẫu:** một cửa sổ breach 120 mẫu đi kèm cửa sổ 99 mẫu dù p95 rất lớn → kết quả `INSUFFICIENT_DATA`, `firing: false` (không `OK`). Một đợt lỗi ngắn hoàn toàn nằm trong 2 cửa sổ chỉ có 99 mẫu → **0 alert bắn** (`firingEventCount = 0`, `insufficientDataRuleHolds = true`).
- **Đối chứng trên pipeline loopback thật:** chạy bơm trễ thật ngắn từng chặng (`admission` +60 ms, `queue` +60 ms, `execute` +90 ms, `finalize` +60 ms) qua 2 HTTP server loopback và hàng đợi async, chặng có duration monotonic đo được lớn nhất trên trace khớp **4/4 chặng đã bơm**.

### 5.3. Đối chứng bằng timer thật trên tường (`scaled-real-timer-probe`)

Để chứng minh vòng lặp đánh giá cảnh báo chạy được trên timer thật (không chỉ vòng lặp đồng bộ trên đồng hồ ảo), `runRealTimerAlertProbe` dùng `setInterval` 20 ms và các tác vụ `sleep` thật với cấu hình rút gọn có ghi nhãn rõ: cửa sổ 200 ms, ngưỡng 25 ms, tối thiểu 2 mẫu/cửa sổ, 2 cửa sổ liên tiếp để bắn và 2 cửa sổ sạch để hồi phục. Bơm thật ~50 ms/tác vụ trong khoảng 900 ms rồi gỡ bơm.

Kết quả chạy đo bằng `performance.now()` (các lần chạy trong quá trình phát triển đều đạt, số ms trung bình minh họa dao động rất nhỏ quanh 388–395 ms cho độ trễ bắn và khoảng 450–455 ms cho độ trễ hết): alert **bắn thật** với `firedStage === 'execute'`, thời gian bắn lớn hơn tối thiểu ngân sách 1 cửa sổ và nhỏ hơn ngưỡng trên rộng rãi (bao gồm độ trễ lập lịch Windows), sau đó **tự hết cảnh báo sau khi gỡ lỗi**. JSON bằng chứng chỉ lưu các boolean `fired`, `firedStageMatchesTarget`, `resolvedAfterFaultRemoved`, `firedAfterMinWindowBudget`, `firedWithinGenerousBound` (tất cả `true` cho hai chặng probe `admission` và `execute`) để đảm bảo tính tái lập tuyệt đối của file JSON. Probe tự dọn toàn bộ timer trong `finally`.

## 6. Lọc dữ liệu riêng trong nhật ký (`codeLeakCount = 0`, `tokenLeakCount = 0`, `piiLeakCount = 0`)

### 6.1. Lớp bảo vệ và so với `logger.ts` hiện hữu

Hàm `scrubPipelineLog(record)` và `scrubPipelineText(text)` trong `infra/release/observability/pipeline-trace-model.mjs` không sửa object đầu vào (clone sâu, chống tham chiếu vòng bằng `[CIRCULAR]`). Lớp này dùng lại bộ lọc nền đã kiểm chứng của `observability-slo.mjs` và bổ sung:

| Nhóm dữ liệu | Xử lý trong module mới | So với `apps/api/src/platform/observability/logger.ts` (chỉ đọc) |
|---|---|---|
| Định danh học viên (`userId`, `uid`, `accountId`, `learnerId`, không phân biệt hoa thường/`_`/`-`) | Thay bằng **khóa băm HMAC-SHA256** dạng `hmac256:<16 hex>` với khóa HMAC bí mật nội bộ không bao giờ ghi vào log. Cùng một ID luôn cho cùng hash (còn tương quan được lượt lỗi của một tài khoản nếu có thẩm quyền giữ khóa), không suy ngược được ID gốc từ log | `logger.ts` có `SENSITIVE_KEY_PATTERN` cho mật khẩu/token/cookie nhưng không băm `userId` |
| Email và trường `email`/`emailAddress` | Thay `[REDACTED_EMAIL]`; mọi địa chỉ email trong chuỗi free-text cũng bị regex thay | `logger.ts` chưa có rule email riêng |
| Mật khẩu, `Authorization`, Bearer token, JWT 3 đoạn base64url (`eyJ...`), `sessionToken`, cookie `session=` / `connect.sid=`, `Set-Cookie` | Mask `[REDACTED]` (hoặc `Bearer [REDACTED]`, `session=[REDACTED]`) kể cả khi nằm lồng trong object/mảng hay chuỗi mô tả tự do | `logger.ts` có mask Bearer và secret key=value nhưng chưa có regex JWT độc lập (đã ghi trong TC-96) và chưa mask `session=...` trong cookie tự do |
| Mã nguồn và SQL | Mask khóa `source`/`sourceCode`/`sqlQuery`/`codeSnippet` và key `code` khi giá trị giống code; quét free-text các mẫu Python `def ...:` + thân hàm, JS `function`/arrow block, Java `public class ... {`, C++ `#include`/`int main`, câu `SELECT ... FROM ...` dài > 40 ký tự, cặp `code=`/`password=`/`token=` có ngoặc kép, và các mảng canary `CANARY_*` / `tok_live_*` | `logger.ts` chưa mask key `sourceCode` hay block code học viên (đã kiểm chứng trong `observability-tc96.test.mjs`) |
| Trường tương quan vận hành | **Giữ nguyên** `traceId`, `receiptId`/`submissionRef`, `stage`, `verdict`, `errorKind`, `reasonCode` và mã lỗi ngắn kiểu `RATE_LIMITED` | Phù hợp yêu cầu truy vết theo biên nhận mà không đọc code học viên |

### 6.2. Kết quả đo lượt rò rỉ

- **Ma trận log chuyên dụng:** 5 ngôn ngữ/mô hình mã (Python, JavaScript, Java, C++ và SQL) đều nhúng canary `CANARY_SECRET_CODE_9f3a`, kèm JWT hợp lệ 3 đoạn base64url, Bearer `tok_live_canary_abc123`, chuỗi cookie session, `email` học viên, trường `password`, `userId`/`uid`/`accountId` và mảng lồng sâu. Kết quả quét trên toàn bộ dòng JSON đã serialize: **`codeLeakCount = 0`**, **`tokenLeakCount = 0`**, **`piiLeakCount = 0`**, trong đó `codeLeakCount` tính cả chuỗi con `9f3a` và `CANARY_SECRET_CODE`, `tokenLeakCount` tính cả tiền tố `tok_live_`, tiền tố JWT `eyJ` và mảnh payload JWT, `piiLeakCount` tính cả regex email bất kỳ còn sót lại.
- **Log sinh ra thật từ `local-test-pipeline`:** các handler cố tình truyền code canary, token, email, mật khẩu, header `Authorization` và chuỗi SQL chứa dữ liệu bí mật vào logger. Quét toàn bộ dòng NDJSON đã xuất thu được thêm một lần nữa `codeLeakCount = 0`, `tokenLeakCount = 0`, `piiLeakCount = 0` (trường tổng hợp `combined*LeakCount` trong evidence đều bằng `0`).
- Lưu ý trung thực: bộ lọc này đang nằm trong module mới và được pipeline thử cục bộ gọi trực tiếp; **chưa nối vào** `apps/api/src/platform/observability/logger.ts` (vốn ngoài whitelist sửa đổi) hay Logback của Spring.

## 7. Trực vận hành từ một biên nhận (runbook, owner và giới hạn diễn tập người thật)

### 7.1. Bảng stage → owner và liên kết runbook

Bảng `RUNBOOK_STAGE_TABLE` trong `infra/release/observability/alert-evaluator.mjs` ánh xạ `ownerRole` theo đúng danh mục role đã dùng trong TC-96 (`observability-slo-v1.json`), đồng thởi dẫn chiếu bảng ứng phó O2 và phần phân công trong kế hoạch (`### O2 · Giám sát và ứng phó` dòng 2168, các dòng 2180–2183, và neo `<a id="ownership-transition">` dòng 2394):

| Chặng | Tên tiếng Việt | `ownerRole` | Nhóm chịu trách nhiệm tương ứng | Ngưỡng tham chiếu | Liên kết mục tiêu | Nguồn trích chiếu |
|---|---|---|---|---|---|---|
| `admission` | tiếp nhận | `api-owner` | Nhóm API / Web edge | 750 ms (`proposed-o1`) | O1 API ≤ 750 ms xác nhận Submit, tách chờ chấm | O1 dòng 2160, O2 dòng 2178–2183 |
| `queue` | chờ / hàng đợi | `judge-scheduler-owner` | Điều phối hàng đợi / Judge scheduler | 5000 ms (`proposed`) | O1 Hàng đợi dòng 2161 + J4 mốc ≤ 10% + tín hiệu tuổi job dòng 230 (J5 chỉ liên hệ tách chờ) | O1 dòng 2161, J4 dòng 943, O2 dòng 2180 ("Vận hành kiểm tra heartbeat, slot và image") |
| `execute` | thực thi / chạy | `sandbox-executor-owner` | Hạ tầng sandbox / Judge executor | 2000 ms (`proposed`); SE ratio 0,05 (`proposed`) | O1 Chất lượng tách SE khỏi WA/CE/TLE + O2 bổ sung `compile/run/check` | O1 dòng 2162, O2 dòng 2175, J5 dòng 924–930 |
| `finalize` | chốt kết quả | `settlement-owner` | Chốt kết quả / Settlement & DB on-call | 600 ms (`proposed`) | O1 mất kết quả/trùng thưởng = 0 + O2 xử lý điểm lệch/kết quả lặp | O1 dòng 2162, O2 dòng 2182 |
| `display` | hiển thị | `api-owner` | Nhóm API / Projection read | 400 ms observational (`proposed-o1`, không có rule alert thứ 5) | O1 đọc ≤ 400 ms + O2 điều tra projection consumer | O2 dòng 2176, O1 dòng 2160 |

Bảng `RUNBOOK_ERROR_KIND_TABLE` bổ sung tra cứu theo `errorKind` cho các lớp hạ tầng/hủy: `sandbox_error`/`timeout`/`resource_exhausted`/`upstream_unavailable` (tương ứng `SE`) → `sandbox-executor-owner`; `cancelled` (`CANCELLED`) → tra theo chặng xảy ra hủy (`admission` → `api-owner`, `queue` → `judge-scheduler-owner`, `execute` → `sandbox-executor-owner`, `finalize` → `settlement-owner`); `validation_rejected` → `api-owner`.

### 7.2. `resolveReceiptDiagnosis` chỉ đọc DTO biên nhận không chứa mã nguồn

Cơ chế đảm bảo người trực không cần (và công cụ cũng không được phép) đọc mã nguồn học viên:

1. `projectReceiptDto(record)` chỉ tạo object mới từ danh sách khóa cho phép tường minh: `receiptId`, `traceId`, `submissionRef`, `pillar`, `status`, `verdictClass`, `errorKind`, `totalDurationMs`, `stageDurationsMs`, `stageErrorKinds`, `spanSummaries` (mỗi phần tử chỉ có `stage`, `spanId`, `parentSpanId`, `durationMs`, `errorKind`) và `durationMethod`. Dù record đầu vào có thêm trường `sourceCode`, `code` hay `userId`, DTO đều không mang theo và không có các key đó.
2. `resolveReceiptDiagnosis(receiptId, traceStore)` bọc DTO bằng **Proxy đếm mọi lượt đọc thuộc tính** (`accessedFields`). Bất kỳ key nào được đọc mà tên khớp mẫu nhạy cảm (`source`, `code`, `sql`, `script`, `payload`, `program`, `stdin`, `stdout`) đều bị ghi vào mảng `codeFieldsRead`. Hàm trả về kèm `codeFieldsRead` và `dtoKeysAllowlisted` để kiểm toán trực tiếp, không tự tuyên bố suông.
3. Kết quả trả về gồm `slowStage` (kèm `briefStageAlias`), nhãn tiếng Việt, `durationMs`, `thresholdMs`, `thresholdStatus`, `thresholdExceeded`, `errorKind`, `verdictClass`, `ownerRole`, `ownerTeamVi`, danh sách bước chẩn đoán (`diagnosticSteps`/`runbookSteps`), `objectiveLinks` (O1/J4 và ghi chú J5) và `planCitation`.

Kết quả chạy trên **7 lớp lỗi** (`RUNBOOK_FAULT_FIXTURES`, mỗi record thử nghiệm cố tình gắn thêm `sourceCode`/`code` chứa canary để kiểm chứng bộ lọc):

| Lớp lỗi thử (`faultType`) | Ground truth chặng / `ownerRole` | Kết quả trả về chặng / `ownerRole` | `durationMs` / `thresholdMs` | `thresholdExceeded` | Số lượt đọc code (`codeFieldsRead`) |
|---|---|---|---|---|---|
| Bơm `admission` (+900 ms) | `admission` / `api-owner` | khớp 100% | 930 / 750 | `true` | `[]` (0) |
| Bơm `queue` (+8000 ms) | `queue` / `judge-scheduler-owner` | khớp 100% | 8120 / 5000 | `true` | `[]` (0) |
| Bơm `execute` (`execution`, +4000 ms) | `execute` / `sandbox-executor-owner` | khớp 100% | 4320 / 2000 | `true` | `[]` (0) |
| Bơm `finalize` (`finalization`, +900 ms) | `finalize` / `settlement-owner` | khớp 100% | 945 / 600 | `true` | `[]` (0) |
| Lỗi hạ tầng `SE` (`sandbox_error` tại `execute`) | `execute` / `sandbox-executor-owner` | khớp 100% | 2720 / 2000 | `true` | `[]` (0) |
| `CANCELLED` tại `queue` | `queue` / `judge-scheduler-owner` | khớp 100% | 120 / 5000 | `false` (xử lý theo chặng mang `errorKind = cancelled`) | `[]` (0) |
| `CANCELLED` tại `admission` | `admission` / `api-owner` | khớp 100% | 30 / 750 | `false` (xử lý theo chặng mang `errorKind = cancelled`) | `[]` (0) |

Ngoài 7 ca trên, tra cứu một `receiptId` không tồn tại trả về `found: false`, `reasonCode: 'RECEIPT_NOT_FOUND'` với `codeFieldsRead = []`. Một ca lỗi `SE` cũng được tạo thật trên pipeline loopback HTTP rồi tra cứu qua `resolveReceiptDiagnosis` và trả về đúng chặng `execute` (`codeFieldsRead = []`). `errorKindOwnerCrossCheck` luôn khớp với `ownerRole` trên toàn bộ 7 ca.

### 7.3. Quyết định bảo thủ cho mục nghiệm thu trực vận hành

Mục checklist thứ ba có chữ **"Trực vận hành chỉ ra đúng chặng chậm và chủ xử lý từ một biên nhận..."** — chủ ngữ là **con người trực vận hành**. Máy đã kiểm chứng công cụ tra cứu runbook và DTO không code đạt độ chính xác 7/7 lớp lỗi với 0 truy cập trường code, nhưng **buổi diễn tập với người trực thật** (`người trực thật diễn tập`) **chưa chạy (`NOT_RUN`)**. Do đó đề xuất của tài liệu này là **giữ mục thứ ba `open`**, chỉ đóng khi có diễn tập trực thật. Ngược lại hai mục đầu là hành vi hệ thống trên môi trường thử, được đề xuất `tick` kèm ghi chú phạm vi rõ ràng `môi trường thử cục bộ`.

## 8. Phạm vi `NOT_RUN` và đề xuất cập nhật checklist

Các hạng mục sau **chưa chạy (`NOT_RUN`)** và không nằm trong bằng chứng `PASS` của tài liệu này:

- Scrape `/metrics` bằng **Prometheus thật**, hiển thị trên **Grafana thật**, phát cảnh báo/paging qua **Alertmanager thật** và đo độ trễ Alertmanager thật (bao gồm `scrape_interval`, `evaluation_interval`, `for` và group interval).
- Metric và độ trễ trên cụm **PostgreSQL 17 Patroni HA / PgBouncer** thật, HikariCP trên **Spring** thật, `pg_stat_statements`, `pg_stat_io`, `age(datfrozenxid)`, Patroni sync lag, `synchronous_commit` wait, dead tuples/autovacuum và tải trên **staging thật** (mục 4 catalog 352 series ở đây là catalog mô hình mới, không chứa các family PG/HA chưa phát).
- Nối `scrubPipelineLog` vào `logger.ts` của Node hay Logback của Spring runtime thật.
- Truyền `W3C traceparent` qua message broker ngoài (Kafka/Redis/RabbitMQ) hoặc giữa các dịch vụ Spring / Go worker / Python worker thật (hiện kiểm chứng qua HTTP loopback thật giữa 2 server và hàng đợi async trong tiến trình).
- Diễn tập bơm trễ trên staging thật và nghiệm thu với người trực vận hành thật.

Đề xuất cho chủ session có thẩm quyền cập nhật checklist (agent viết bài này không sửa tệp checklist hay `plan.md`):

| Mục trong checklist Phase 96 | Đề xuất | Ghi chú phạm vi đi kèm |
|---|---|---|
| 1. Nối trace ID qua tiếp nhận, chờ, thực thi, chốt và hiển thị; tách số đo theo môn/loại lỗi, loại mã nguồn và nhãn định danh khỏi metric | **`tick`** | Đạt trên `local-test-pipeline` (2 HTTP server loopback `127.0.0.1:0` + async queue, header `traceparent` và metadata envelope, 5 chặng gồm `display`, đồng hồ monotonic cục bộ chịu lệch giờ `+30s/-45s`); metric tách `pillar` thật và `errorKind`/`verdictClass` hữu hạn, allowlist key chặt, 352 series lý thuyết ≤ 400 (bão 50.000 mẫu giữ plateau 242 series), 0 canary trong metric/log. Spring/Patroni/PgBouncer HA và tải staging thật `NOT_RUN`. |
| 2. Gây trễ riêng từng chặng trên môi trường thử, đo độ trễ cảnh báo và kiểm tra nhật ký không chứa dữ liệu riêng | **`tick`** | Đạt trên môi trường thử cục bộ: 4 ca bơm đơn lẻ trỏ đúng 4/4 chặng (4 chặng lõi), 0 alert nhầm, bơm `display` 0 alert, cửa sổ thiếu mẫu `INSUFFICIENT_DATA`; độ trễ bắn 600.000 ms (onset đầu cửa sổ) và 610.000 ms (onset lệch cuối cửa sổ) trên mô hình ảo cùng hồi phục sau 2 cửa sổ sạch, kèm probe timer thật bắn và hết đúng chặng; `codeLeakCount = tokenLeakCount = piiLeakCount = 0`. Prometheus/Grafana/Alertmanager thật và staging thật `NOT_RUN`. |
| 3. Trực vận hành chỉ ra đúng chặng chậm và chủ xử lý từ một biên nhận, không cần đọc code học viên | **`open`** | Công cụ `resolveReceiptDiagnosis` và DTO không code đã kiểm chứng máy 7/7 lớp lỗi đúng chặng/owner với `codeFieldsRead = []`; tuy nhiên diễn tập người trực vận hành thật từ biên nhận (`NOT_RUN`) chưa thực hiện nên giữ mở theo đúng nghĩa chữ của nghiệm thu. |

## 9. Lệnh kiểm chứng ngoại tuyến

Các lệnh dưới đây chạy từ gốc repo (hoặc từ bản cây sạch `HEAD` khi sao chép các tệp mới vào):

```sh
node infra/release/observability-phase96-audit.mjs
node infra/release/observability-phase96-audit.mjs --out <thu-muc-tam>
node --test tests/infra/observability-phase96.test.mjs
node --test tests/infra/observability-tc96.test.mjs
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/observability-phase96.md
```

Kiểm tra đồng nhất JSON: chạy lệnh `--out` ra thư mục tạm ngoài workspace và so khớp byte với `infra/release/observability-phase96-evidence-v1.json` — hai file giống hệt nhau từng byte (đã kiểm chứng trong bộ test bằng cách gọi `buildObservabilityPhase96Evidence()` và so sánh chuỗi canonical hóa). Cổng HTTP trong test chỉ dùng loopback `127.0.0.1` cổng `0`; mọi server và timer đều được đóng trong `finally` nên tiến trình test thoát sạch, không treo.
