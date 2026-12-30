<!-- layout: historical -->

# Phase 62–63 — Giao diện giải thích sai lệch SQL và kiểm chéo giáo trình 32 môn SQL

Ngày kiểm chứng: 2026-12-28. Bằng chứng đầy đủ ở dạng máy đọc (JSON LF chuẩn hóa, không timestamp, không tên container ngẫu nhiên hay cổng host):

- [Evidence JSON](../../../infra/release/sql-comparison-62-63-evidence-v1.json) (`infra/release/sql-comparison-62-63-evidence-v1.json`)
- Module domain thuần: [comparison-explanation.mjs](../../../apps/web/src/domain/sql-learning/comparison-explanation.mjs)
- Component trình duyệt: [sql-comparison.mjs](../../../apps/web/src/components/sql-comparison.mjs)
- Script audit: [sql-comparison-62-63-audit.mjs](../../../infra/release/sql-comparison-62-63-audit.mjs)
- Test kiểm chứng: [sql-comparison-62-63.test.mjs](../../../tests/infra/sql-comparison-62-63.test.mjs)

## 1. Phạm vi engine chạy thật so với NOT_RUN (trung thực tuyệt đối)

| Hạng mục | Trạng thái | Chi tiết đo được |
|---|---|---|
| PostgreSQL 17 server thật | **RUN — đã chạy thật** | Đúng **1 container dùng-một-lần** từ image pin `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`, bind chỉ `127.0.0.1` cổng host ngẫu nhiên (không phải 8888, port 8888 không dùng). Server đo được: `17.12 (Debian 17.12-1.pgdg13+1)` (`server_version` đầy đủ trong JSON), driver `psycopg 3.3.9`, `datcollate = en_US.utf8`, `TimeZone = UTC`. Container được xóa bằng `docker rm -f <exact-id>` trong `finally`; số container `codenavi-sql63-*` còn sót sau chạy = **0** |
| Bộ chấm thật `comparator.py` và codec/payload | **RUN — đã chạy thật** | Import trực tiếp `codenavi_sql.grading.comparator.compare`, `parse_table`, `driver_cell`, `collect`, `Column`, `Comparison`, `Limits`, `SqlSpec` từ mã nguồn [comparator.py](../../../workers/sql/src/codenavi_sql/grading/comparator.py) và map kiểu vật lý `TYPES` thật từ driver `postgresql.py` của worker. Python luôn chạy cờ `-B`, env `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUTF8=1` và đọc/ghi qua `sys.stdin.buffer` / `sys.stdout.buffer` UTF-8 (**0 file .pyc mới**). Không dùng comparator JS tự chế để thay phán quyết Python |
| Config comparator + metadata dialect MySQL | **RUN (mức comparator/policy metadata)** | Các cấu hình `comparison`/`limits` thật của MySQL lấy từ `manifest.sql.dialects.mysql` được chạy qua đúng `compare()` Python và view-model DOM; metadata `mysql.py` (`TYPES`, collation `utf8mb4_0900_bin`, timezone `+00:00`) dùng trong profile giải thích |
| **MySQL server execution** | **NOT_RUN** (`mysqlServerExecution: 'NOT_RUN'`) | **Không chạy server MySQL thật và không tạo container MySQL nào trong audit này** (`mysqlServerContainerStarted: false`). Mọi con số về hành vi MySQL server dưới đây khi nhắc tới là trích dẫn kết quả đã công bố trước ở [sql-curriculum-tc63.md](../../sql-curriculum-tc63.md), không phải phép đo mới của phiên này |
| G6 certification / đối chiếu target chấm độc lập Phase 52 | **NOT_RUN** (`g6Certification: 'NOT_RUN'`) | Không chạy `certify:sql:local` (script đọc file môi trường bị cấm chạm và yêu cầu host Linux). Theo bằng chứng TC-63 trước đó, chứng nhận nội dung mới **58/64** cặp (PG 30/32, MySQL 28/32) |
| Nhãn `draft` của 32 README SQL | **Giữ nguyên (32/32 còn draft)** | Đo trực tiếp nội dung README: **32/32** README vẫn chứa chuỗi `draft` (case-insensitive). Không sửa file README nào |
| Spring v1 submit/poll adapter và học viên thật | **NOT_RUN / NOT_RUN_HUMAN_STUDY** | Không nối API chấm Spring, không có phiên nghiên cứu người dùng thật |

## 2. Phase 62 — Giao diện giải thích sai lệch trên dữ liệu công khai, khớp comparator cả PostgreSQL và MySQL

### 2.1 Kiến trúc và quy tắc profile dialect

- [comparison-explanation.mjs](../../../apps/web/src/domain/sql-learning/comparison-explanation.mjs) là module **thuần**: không import `node:*`, không đụng DOM, không đọc biến môi trường, không mạng. Hàm `buildSqlComparisonExplanation` nhận bảng wire **công khai** (`expected`, `actual`), hoặc tóm tắt diff chỉ-công-khai `publicFeedback` (kiểm đã đạt: `publicSummaryOnlyInputVerified = true`), kèm `comparison`/`limits` từ manifest. Nó dùng `buildComparisonFeedback`/`compareTables` của [comparison-model.mjs](../../../apps/web/src/domain/sql-learning/comparison-model.mjs) (bản mirror đã đạt 194/194 parity) và **đối chiếu trực tiếp kết quả `compare()` Python thật** qua trường `comparatorResult` (`agreesWithPythonComparator`).
- Hai profile dialect trong view-model là `postgres` (chuẩn hóa từ `postgresql`) và `mysql`, mỗi profile mang theo quy tắc từ cấu hình comparator/driver thật:
  - **Kiểu cột**: 8 kiểu semantic; kiểu ô non-null phải trùng `column.type` (sai → codec chặn WA `COLUMN_TYPE_MISMATCH`); kiểu cột được kiểm trước giá trị hàng. Lưu ý thực đo driver: PG map OID int8→`integer` còn MySQL `SUM` trên integer trả `NEWDECIMAL`→`decimal` (`integerSumSemanticType` trong profile).
  - **Decimal/Float**: `contextPrecision = 4096` cho float với công thức `abs(a-b) <= max(absTol, relTol*max(abs(a),abs(b)))`; cột `decimal` so bằng Python `Decimal` bỏ qua scale thừa (`10.50 = 10.5` là **AC**), nhưng khác giá trị sau làm tròn (`10.50 ≠ 10.51`) là **WA**.
  - **NULL**: ô `{type:'null'}` khác chuỗi rỗng `''`, khác chuỗi space và khác số 0; cột `nullable=false` có NULL bị `NULLABILITY_MISMATCH`.
  - **Collation**: comparator so chuỗi Python exact sau khi driver đọc (`left == right`), không tự áp collation DB trong hàm chấm. Collation DB slot được ghi rõ theo từng profile: PG `en_US.utf8` và MySQL `utf8mb4_0900_bin` (cả hai đều phân biệt hoa/thường ở mức slot). Vì vậy khác `Paid` vs `paid` tạo lý do giáo dục `CASE_COLLATION_MISMATCH` dù mã `comparisonReasonCode` vẫn là `RESULT_MISMATCH` chuẩn của Python.
  - **Thứ tự**: `mode` lấy từ policy thật (`bag` mặc định của 32 manifest, `ordered` hoặc `ordered_with_ties` khi bài yêu cầu thứ tự/tie-key). Chỉ khi `mode ≠ bag` và túi multiset giống nhau mới gắn nhãn giáo dục `ORDER_MISMATCH` (mã Python vẫn là `RESULT_MISMATCH`).
- Khi thiếu bảng công khai / dữ liệu ẩn (`visibility: 'hidden'`) hoặc lỗi thực thi (`SE`/`RE`/`TLE`/`OLE`): view-model **không** xuất dòng hay chỉ số dòng riêng (`mismatches: []`, `publicExpectedRows: []`), chỉ hiển thị verdict/lý do có căn cứ từ comparator và liên kết hướng dẫn (`guideHref`).
- Component [sql-comparison.mjs](../../../apps/web/src/components/sql-comparison.mjs) render toàn bộ bằng `textContent` (không `innerHTML`), bảng public đánh dấu chỉ số `data-public-row-index` chỉ chạy trong khoảng dòng công khai; nút chi tiết là `<button>` gốc nên hỗ trợ phím tắt tự nhiên.

### 2.2 Đối chiếu với Python comparator thật và DOM trình duyệt thật

- Batch Python gọi `compare()` thật trên **40 ca** (20 nhóm tình huống chạy trên cả hai cấu hình dialect `postgresql` và `mysql` lấy từ manifest thật): **40/40 khớp** mã verdict, `equal`, `comparisonReasonCode` và `reasonCode` với view-model.
- Trên Chromium thật (Playwright `context.route('**/*')`, origin ảo `http://sql6263.test`): **0 socket lắng nghe**, 0 request ra ngoài origin, 0 unexpected request, 0 lỗi page. Render 20 lượt DOM trên **cả profile `postgres` và `mysql`** (10 lớp sai lệch × 2 profile): **20/20** phần tử `comparison-reason-code` khớp đồng thời giá trị view-model và `comparisonReasonCode` từ Python (ca lỗi thực thi có `comparisonReasonCode = null` hiển thị nhất quán nhãn `NONE` ở cả ba bên và `EXECUTION_ERROR` ở trường category), đồng thời `comparison-category` và `primary-reason-code` khớp view-model.

| Lớp tình huống | PG comparator code / category | MySQL comparator code / category | Mã lý do giáo dục chính | Khớp Python |
|---|---|---|---|---|
| row-missing-duplicate | ROW_COUNT_MISMATCH / ROW_COUNT_MISMATCH | ROW_COUNT_MISMATCH / ROW_COUNT_MISMATCH | ROW_COUNT_MISMATCH | khớp Python 2/2 |
| row-extra-duplicate | ROW_COUNT_MISMATCH / ROW_COUNT_MISMATCH | ROW_COUNT_MISMATCH / ROW_COUNT_MISMATCH | ROW_COUNT_MISMATCH | khớp Python 2/2 |
| wrong-cell-value-bag | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | WRONG_VALUE | khớp Python 2/2 |
| decimal-scale-equivalent | ACCEPTED / ACCEPTED | ACCEPTED / ACCEPTED | ACCEPTED | khớp Python 2/2 |
| decimal-rounding-difference | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | DECIMAL_ROUNDING_MISMATCH | khớp Python 2/2 |
| float-tolerance-within | ACCEPTED / ACCEPTED | ACCEPTED / ACCEPTED | ACCEPTED | khớp Python 2/2 |
| float-beyond-tolerance | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | DECIMAL_ROUNDING_MISMATCH | khớp Python 2/2 |
| null-vs-empty-string | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | NULL_CONFUSION | khớp Python 2/2 |
| null-vs-zero | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | NULL_CONFUSION | khớp Python 2/2 |
| case-collation-difference | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | CASE_COLLATION_MISMATCH | khớp Python 2/2 |
| bag-order-swapped | ACCEPTED / ACCEPTED | ACCEPTED / ACCEPTED | ACCEPTED | khớp Python 2/2 |
| ordered-order-swapped | RESULT_MISMATCH / ORDER_MISMATCH | RESULT_MISMATCH / ORDER_MISMATCH | ORDER_MISMATCH | khớp Python 2/2 |
| ordered-ties-inner-swap-ok | ACCEPTED / ACCEPTED | ACCEPTED / ACCEPTED | ACCEPTED | khớp Python 2/2 |
| column-count-mismatch | COLUMN_COUNT_MISMATCH / COLUMN_COUNT_MISMATCH | COLUMN_COUNT_MISMATCH / COLUMN_COUNT_MISMATCH | COLUMN_COUNT_MISMATCH | khớp Python 2/2 |
| column-type-mismatch-table | COLUMN_TYPE_MISMATCH / COLUMN_TYPE_MISMATCH | COLUMN_TYPE_MISMATCH / COLUMN_TYPE_MISMATCH | COLUMN_TYPE_MISMATCH | khớp Python 2/2 |
| cell-kind-mismatch-wa | NONE / COLUMN_TYPE_MISMATCH | NONE / COLUMN_TYPE_MISMATCH | COLUMN_TYPE_MISMATCH | khớp Python 2/2 |
| column-name-mismatch | COLUMN_NAME_MISMATCH / COLUMN_NAME_MISMATCH | COLUMN_NAME_MISMATCH / COLUMN_NAME_MISMATCH | COLUMN_NAME_MISMATCH | khớp Python 2/2 |
| match-columns-by-name-ok | ACCEPTED / ACCEPTED | ACCEPTED / ACCEPTED | ACCEPTED | khớp Python 2/2 |
| execution-error-re | NONE / EXECUTION_ERROR | NONE / EXECUTION_ERROR | SQL_EXECUTION_ERROR | khớp Python 2/2 |
| hidden-rows-withheld | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH / MULTISET_DIFF | RESULT_MISMATCH | khớp Python 2/2 |

- **An toàn dữ liệu riêng trong DOM**: bảng hidden mang các chuỗi canary riêng biệt, chuỗi mã học viên bí mật và hai giá trị thập phân canary được gửi xuống Python comparator ở phía Node — comparator thật trả verdict **WA** trên **cả hai cấu hình PG và MySQL** (`p62HiddenComparatorRejectedBothProfiles = true`). Sau đó trang chỉ nhận dữ liệu công khai: quét `page.content()` và `document.body.innerText` trên 8 mảnh cấm tìm được **0** rò rỉ canary/giá trị hidden; số phần tử mang thuộc tính chỉ số dòng riêng = **0**; chỉ số dòng lớn nhất render trong DOM = 2 (nằm trong giới hạn 3 dòng công khai). View-model ở nhánh `hidden` cũng được quét JSON và không chứa chuỗi canary nào.
- **Bàn phím trên DOM thật**: từ trạng thái blur, Tab tới `<select>` dialect sau 1 lần Tab, tới bộ lọc loại lỗi sau 3 lần Tab và tới nút toggle chi tiết đầu tiên sau thêm 1 lần Tab. Nhấn `Enter` mở chi tiết (`aria-expanded="true"` và detail hiển thị) và `Space` đóng lại (`aria-expanded="false"`, detail ẩn) — cả 5/5 mục bàn phím đều đạt.

## 3. Phase 63 mục 0 — Năm nhóm bài tập SQL và thử đổi dialect khi còn nháp

Cả 5 lớp chủ đề đều được thực thi SQL thật trên PostgreSQL 17.12 và chấm lại bằng `compare()` Python với invariant không tầm thường (**5/5 đạt**):

| Chủ đề | Số đo thực tế trên PG 17 thật | Quy tắc sai lệch / biến thể sai bị bắt | Invariant và comparator |
|---|---|---|---|
| Tổng hợp (aggregate, fan-out 1:N) | Doanh thu đúng cửa hàng 1 = **250.00**, tổng thật = **330.00** (2 cửa hàng); truy vấn JOIN thẳng `order_items` cộng dồn doanh thu đơn bị nhân lên thành **650.00** (+400.00), tổng sai **730.00** | Fan-out double-count sau JOIN 1:N bị phát hiện định lượng đúng chênh lệch | Đúng `ACCEPTED`, sai `RESULT_MISMATCH` → comparator chặn (`WA`) |
| Recursive CTE giới hạn độ sâu | Cây 8 nút: truy vấn đúng lấy đến depth < 2 cho **6 nút**, tổng depth = **8**; biến thể lệch ngưỡng `depth < 3` cho **8 nút** (tổng depth 14) | Đếm sai số nút và tổng độ sâu khi cắt nhầm tầng | Đúng `ACCEPTED`, sai `ROW_COUNT_MISMATCH` (`WA`), `exactPathCountMatch = true` |
| Chuỗi ngày (date series) | `generate_series(DATE '2026-03-01', DATE '2026-03-07', INTERVAL '1 day')` LEFT JOIN cho đúng **7 dòng** (7 ngày khác nhau), lấp đủ 4 ngày thiếu (2026-03-02, 2026-03-04, 2026-03-05, 2026-03-07) với doanh thu NULL được giữ nguyên (4 dòng NULL) | Truy vấn không có bảng lịch chỉ trả **3 dòng**, mất 4 ngày trống | Đúng `ACCEPTED`, thiếu ngày bị `ROW_COUNT_MISMATCH` (`WA`). Ghi chú MySQL: không có `generate_series`, phải sinh bằng recursive CTE; MySQL server NOT_RUN |
| Dữ liệu thưa (sparse NULL vs zero-fill) | Pivot giữ NULL còn đúng **2 ô NULL** cho tổ hợp thiếu; bản `COALESCE(..., 0)` làm NULL còn **0** và thay vào bằng **2 ô số 0** | Nhầm vắng mặt (NULL) với giá trị 0 (zero-fill) | Đúng `ACCEPTED`, zero-fill bị `RESULT_MISMATCH` (`WA`) |
| Giao dịch đối soát (transaction reconciliation) | Thử nạp batch làm lệch rồi rollback: sau ROLLBACK số dư tài khoản 1 = **1000.00**, số dòng log đối soát = **0**, tổng số dư bảo toàn = **1500.00**. Chạy lại cùng `batch_id` hai lần qua CTE `INSERT ... ON CONFLICT DO NOTHING RETURNING` + UPDATE: tổng sau lần 1 = **1350.00**, sau lần 2 = **1350.00**, log chỉ còn **1 dòng** | Rollback mất hiệu lực hoặc apply lặp sẽ phá bảo toàn tổng; trạng thái nhân đôi giả định (700.00) bị comparator so ra sai | Bảo toàn tổng và chống lặp đều đúng; sổ cái đúng `ACCEPTED`, sổ cái không idempotent bị `RESULT_MISMATCH` (`WA`) |

### Thử đổi dialect khi còn nháp

- **Model thuần** (`createDialectDraftState`, `updateDraftBuffer`, `switchDraftDialect` trong domain): chạy trên đủ **32 manifest** với `supportedDialects` suy ra trực tiếp từ metadata manifest (`runtimes` giao `sql.dialects` giao `referenceSolutions` non-empty). Kết quả đo:
  - Nháp PG viết dở + con trỏ vùng chọn (ví dụ offset 10..22 hoặc selection cuối văn bản) được giữ **32/32** lần sau chuỗi PG → MySQL → sửa nháp MySQL → quay lại PG.
  - Vị trí con trỏ/selection được giữ đúng **32/32** lần.
  - Tổng số lần chạy SQL ngầm khi đổi dialect (`implicitExecutions`) = **0**.
  - Yêu cầu đổi sang dialect không thuộc `supportedDialects` (`sqlite`, hoặc giả lập bài chỉ hỗ trợ `postgresql` rồi đòi `mysql`) bị chặn đúng **32/32** lần với `lastError = 'DIALECT_NOT_SUPPORTED_BY_LESSON'`, không đổi `activeDialect` và không thêm dialect vào danh sách hỗ trợ.
- **DOM Chromium thật với `<select>`**: gõ thêm chuỗi nháp chưa lưu vào textarea đang mở, dùng bàn phím `ArrowDown`/`ArrowUp` trên `<select>` để chuyển `postgresql → mysql → postgresql`. Kết quả:
  - Nhãn dialect đổi sang `mysql` rồi về đúng `postgresql`, `<select>` đồng bộ đúng value.
  - Văn bản nháp PG sau vòng đổi giữ nguyên từng ký tự (`pgDraftSurvivedRoundTrip = true`); con trỏ/selection khôi phục đúng offset (100..100) (`pgSelectionPreserved = true`).
  - Buffer nháp MySQL riêng biệt cũng được giữ lại trong model sau khi sửa (`mysqlBufferPreservedAfterSwitchBack = true`); tổng lần thực thi ngầm vẫn bằng **0** (`implicitExecutions = 0`).
- **Đối chiếu metadata dialect của 32 manifest**: cả 32 bài đều khai báo cả `postgresql` và `mysql` trong `runtimes`, `sql.dialects` và `referenceSolutions`. Tuy nhiên danh sách này chỉ là **metadata khai báo trong manifest**, không đồng nghĩa bài đã được chứng nhận trên engine: chứng nhận TC-63 trước đó mới đạt 58/64 cặp và G6 của phiên này là `NOT_RUN`. Nút nộp bài của dialect chưa xác minh/G6 vẫn phải giữ trạng thái nháp và không được gắn nhãn đã chứng nhận.

## 4. Phase 63 mục 2 — Ghép đủ 32 bài với truy vấn đúng và biến thể sai nhắm đúng lỗi học tập

### 4.1 Kết quả đo và cách xử lý trung thực mutant lỗi của manifest

Chạy trên **PostgreSQL 17.12 thật**, dùng đúng `SqlSpec.parse` của từng manifest (spec dialect `postgresql`), nạp lại sạch schema `exercise` trước từng bộ dữ liệu, chạy truy vấn trong giao dịch **READ ONLY** có `statement_timeout`, ánh xạ kiểu bằng `TYPES` + `driver_cell`/`collect` thật của driver worker rồi so bằng `comparator.compare()`:

- `lessonsTotal` = **32** (đếm đủ 32 thư mục `content/problems/sql/*/manifest.json` và map 1-1 với **32** level `pillar='sql'` trong `content/game/campaign.json` có 32 `levelId` khác nhau: 21..40 và 80..91).
- `correctPassed` = **32** (truy vấn reference `referenceSolutions.postgresql` đạt AC trên toàn bộ bộ dữ liệu của từng bài: tổng cộng **140/140 bộ dữ liệu AC** trên PG 17).
- `wrongRejectedByComparator` = **32**: mỗi bài có một biến thể sai chính kèm `misconceptionCode` (32 mã lỗi học tập phân biệt) và `misconceptionExplanationVi` cụ thể; biến thể chính thực thi không lỗi và bị `compare()` Python từ chối (`equal=False`, `comparisonReasonCode` khác `ACCEPTED`) trên ít nhất 1 bộ dữ liệu của bài (tổng cộng 61 lượt bộ dữ liệu bị comparator từ chối; số bộ bị từ chối dao động từ 1 đến 3 bộ/bài). Trong đó **13/32** biến thể sai cũng bị từ chối ngay trên bộ dữ liệu công khai `sample`.
- Vì sao 2 bài dùng biến thể sai tự biên (`authored-targeted`) thay vì mutant manifest làm biến thể chính:
  - Bài **25-yoy-growth-rate**: mutant manifest bỏ guard `prev_rev = 0` bị lỗi chia 0 trên PG (`RE`, không phải comparator `WA`) và trên MySQL lại trả NULL trùng kỳ vọng nên lọt `AC`. Biến thể sai chính của audit đảo dấu tử số (`INVERTED_GROWTH_NUMERATOR`, giữ nguyên guard chia 0) tạo sai lệch giá trị rõ ràng bị comparator bắt `WA` cả trên `sample` lẫn các bộ hidden. Nguyên nhân gốc mutant manifest được giữ lại trong mục `engineDifference` và `manifestMutantOnPg`.
  - Bài **28-bom-cost-rollup**: mutant manifest đổi `UNION ALL` thành `UNION` lọt `AC` trên 5/5 bộ fixture hiện có (không sinh duplicate tuple trung gian). Biến thể sai chính `BOM_MULTIPLIER_IGNORED` bỏ nhân hệ số `t.mult` trong tổng chi phí BOM tạo sai giá trị thật và bị comparator bắt `WA`. Điều này bổ sung biến thể chẩn đoán đúng lỗi học tập, không phải sửa manifest hay kỳ vọng.
- Đối chứng đồng thời: audit vẫn chạy mutant manifest gốc trên tất cả bộ dữ liệu và tính verdict dừng ở lỗi non-AC đầu tiên đúng ngữ nghĩa submit: phân bố đo được trên PG là **WA = 30, RE = 1, AC (lọt) = 1** — khớp đúng phân bố PG đã công bố trong TC-63, chứng minh audit không che giấu điểm yếu của bộ mutant gốc.
- Phạm vi engine của mục này: mọi lượt thực thi bài tập đều chạy trên dialect đã khai báo của bài (`dialectExecuted = "postgresql"` cho 32/32 bài). **MySQL server execution trong phiên này là NOT_RUN** (không dựng container MySQL); khác biệt engine MySQL được giải thích từ metadata/policy worker và bằng chứng TC-63 đã công bố, không tuyên bố là chạy server MySQL mới.

### 4.2 Bảng 32 bài đối chiếu thực thi

| Level | Slug | Dialect thực thi | Số bộ chạy | Reference AC | Biến thể sai chính bị comparator chặn | Mã lỗi học tập (nguồn) | engineDifference |
|---|---|---|---|---|---|---|---|
| 21 | 01-paid-orders | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | FILTER_EXTRA_POSITIVE_AMOUNT (mutant manifest) | null (giống nhau) |
| 22 | 02-product-projection | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | PROJECTION_DUPLICATE_ELIMINATED (mutant manifest) | null (giống nhau) |
| 23 | 03-store-revenue | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | AGGREGATE_MISSING_STATUS_FILTER (mutant manifest) | null (giống nhau) |
| 24 | 04-customers-no-orders | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | ANTI_JOIN_PREDICATE_CORRELATION (mutant manifest) | null (giống nhau) |
| 25 | 05-count-present-values | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | COUNT_STAR_COUNTS_NULL (mutant manifest) | null (giống nhau) |
| 26 | 06-monthly-revenue | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | MONTHLY_REVENUE_MISSING_STATUS_FILTER (mutant manifest) | null (giống nhau) |
| 27 | 07-above-average-orders | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | ABOVE_AVERAGE_INCLUSIVE_BOUNDARY (mutant manifest) | null (giống nhau) |
| 28 | 08-multiple-regions | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | DISTINCT_REGION_DEDUP_MISSING (mutant manifest) | null (giống nhau) |
| 29 | 09-dense-sales-rank | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | RANK_GAP_ON_TIES (mutant manifest) | null (giống nhau) |
| 30 | 10-latest-transaction | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | LATEST_TRANSACTION_ORDER_DIRECTION (mutant manifest) | null (giống nhau) |
| 31 | 11-running-balance | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | RUNNING_BALANCE_FRAME_PEER_MERGE (mutant manifest) | null (giống nhau) |
| 32 | 12-previous-calendar-month | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | LAG_ASSUMES_ADJACENT_MONTH (mutant manifest) | null (giống nhau) |
| 33 | 13-top-two-tiers | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | TOP_TIERS_ROW_NUMBER_BREAKS_TIES (mutant manifest) | null (giống nhau) |
| 34 | 14-all-required-categories | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | RELATIONAL_DIVISION_COUNT_MATCH (mutant manifest) | null (giống nhau) |
| 35 | 15-product-pairs | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | SELF_JOIN_PAIR_DUPLICATES (mutant manifest) | null (giống nhau) |
| 36 | 16-inactive-accounts | postgresql | 4 | 4/4 | WA (2/4 bộ bị comparator từ chối) | INACTIVE_DAYS_BOUNDARY_EXCLUSIVE (mutant manifest) | có (xem JSON) |
| 37 | 17-completion-rate | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | COMPLETION_COUNT_NULLABLE_DENOMINATOR (mutant manifest) | có (xem JSON) |
| 38 | 18-reused-codes | postgresql | 4 | 4/4 | WA (1/4 bộ bị comparator từ chối) | REUSED_CODE_NULL_GROUP_FILTER (mutant manifest) | null (giống nhau) |
| 39 | 19-bounded-hierarchy | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | RECURSIVE_DEPTH_LIMIT_OFF_BY_ONE (mutant manifest) | null (giống nhau) |
| 40 | 20-combine-sources | postgresql | 4 | 4/4 | WA (3/4 bộ bị comparator từ chối) | UNION_DISTINCT_LOSES_DUPLICATES (mutant manifest) | null (giống nhau) |
| 80 | 21-consecutive-streak-runs | postgresql | 5 | 5/5 | WA (1/5 bộ bị comparator từ chối) | STREAK_RUN_DEDUP_MISSING (mutant manifest) | có (xem JSON) |
| 81 | 22-session-segmentation | postgresql | 5 | 5/5 | WA (2/5 bộ bị comparator từ chối) | SESSION_GAP_COMPARISON_BOUNDARY (mutant manifest) | có (xem JSON) |
| 82 | 23-rolling-three-day-sales | postgresql | 5 | 5/5 | WA (2/5 bộ bị comparator từ chối) | ROLLING_3DAY_ROWS_VS_CALENDAR (mutant manifest) | có (xem JSON) |
| 83 | 24-monthly-retention-cohort | postgresql | 5 | 5/5 | WA (1/5 bộ bị comparator từ chối) | COHORT_DISTINCT_USER_MISSING (mutant manifest) | có (xem JSON) |
| 84 | 25-yoy-growth-rate | postgresql | 5 | 5/5 | WA (2/5 bộ bị comparator từ chối) | INVERTED_GROWTH_NUMERATOR (tự biên) | có (xem JSON) |
| 85 | 26-funnel-conversion-pivot | postgresql | 5 | 5/5 | WA (1/5 bộ bị comparator từ chối) | FUNNEL_PIVOT_DISTINCT_MISSING (mutant manifest) | null (giống nhau) |
| 86 | 27-median-order-value | postgresql | 5 | 5/5 | WA (1/5 bộ bị comparator từ chối) | MEDIAN_NULL_ORDER_SET_FILTER (mutant manifest) | null (giống nhau) |
| 87 | 28-bom-cost-rollup | postgresql | 5 | 5/5 | WA (3/5 bộ bị comparator từ chối) | BOM_MULTIPLIER_IGNORED (tự biên) | null (giống nhau) |
| 88 | 29-reconciliation-discrepancies | postgresql | 5 | 5/5 | WA (2/5 bộ bị comparator từ chối) | RECONCILIATION_NULL_COMPARISON_TRAP (mutant manifest) | null (giống nhau) |
| 89 | 30-top-two-per-department | postgresql | 5 | 5/5 | WA (3/5 bộ bị comparator từ chối) | DEPARTMENT_TOP_TWO_TIES_SPLIT (mutant manifest) | null (giống nhau) |
| 90 | 31-first-order-share | postgresql | 5 | 5/5 | WA (1/5 bộ bị comparator từ chối) | FIRST_ORDER_TIEBREAK_DIRECTION (mutant manifest) | null (giống nhau) |
| 91 | 32-sla-breach-minutes | postgresql | 5 | 5/5 | WA (2/5 bộ bị comparator từ chối) | SLA_BREACH_BOUNDARY_OPERATOR (mutant manifest) | có (xem JSON) |

Chi tiết 8 bài có `engineDifference` khác `null` (5 bài khác chuỗi SQL giữa hai dialect: `16`, `21`, `22`, `23`, `24`; thêm `17`, `25`, `32` có khác biệt ngữ nghĩa/kết quả kiểu SUM và /0 dù chuỗi SQL chung) và 24 bài có `engineDifference = null` kèm `engineDifferenceReason` nói rõ lý do không khác đều nằm trong [Evidence JSON](../../../infra/release/sql-comparison-62-63-evidence-v1.json). Tất cả giá trị hidden chỉ được lưu ở dạng số đếm/verdict/mã lý do comparator — evidence JSON không chứa dữ liệu ô hidden nào.

## 5. Những phần vẫn giữ mở và cách chạy lại

- Mục **"Đủ 32 ID và 64 tổ hợp được đối chiếu với 52, không gắn nhãn đã hỗ trợ chỉ từ manifest"** giữ **OPEN**: G6/Phase 52 là `NOT_RUN`, chứng nhận trước mới 58/64 cặp, MySQL server ở phiên này `NOT_RUN` và 32/32 README còn `draft`.
- Kiểm chứng chỉ mới ở mức module/component render trên trang thử nghiệm ảo và engine PG thật trong container dùng-một-lần: chưa nối vào màn hình route thật của app, chưa gọi API Spring submit/poll thật, chưa kiểm với học viên con người.

Lệnh chạy lại (cần Docker daemon cho PG 17 và Chromium/Chrome cài sẵn; mọi tiến trình Python đều tự đặt `PYTHONDONTWRITEBYTECODE=1` và `-B`):

```powershell
# Sinh lại evidence JSON (chỉ định thư mục ngoài repo để không đè file bằng chứng đang commit)
node infra/release/sql-comparison-62-63-audit.mjs --out out-audit-tmp

# Chạy bộ test kiểm chứng trực tiếp (tự chạy lại audit thật và đối chiếu evidence đã lưu)
node --test tests/infra/sql-comparison-62-63.test.mjs

# Các cổng kiểm cấu trúc và tài liệu
node --test tests/infra/folder-layout.test.mjs tests/contracts/api-evolution-tc22.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/sql-comparison-62-63.md
```

Tài liệu và mã nguồn liên quan: [comparison-model.mjs](../../../apps/web/src/domain/sql-learning/comparison-model.mjs), [comparison-explanation.mjs](../../../apps/web/src/domain/sql-learning/comparison-explanation.mjs), [sql-comparison.mjs](../../../apps/web/src/components/sql-comparison.mjs), [comparator.py](../../../workers/sql/src/codenavi_sql/grading/comparator.py), [sql-policies.md](../../sql-policies.md), [sql-curriculum-tc63.md](../../sql-curriculum-tc63.md), [campaign.json](../../../content/game/campaign.json).
