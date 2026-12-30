<!-- layout: historical -->

# Bằng chứng TC-59..TC-62 — Mô hình domain offline, parity comparator Python và kiểm chứng dual-dialect thật

Ngày kiểm chứng: 2026-12-28 (Windows 11, Node v24.12.0, Python 3.12 của môi trường ảo SQL worker, Docker Desktop Linux engine).

## 1. Kết quả tổng quan và cách chạy lại

| Hạng mục | Trạng thái | Kết quả đo được |
|---|---|---|
| Test mặc định offline (không Docker) | PASS | `node --test tests/infra/sql-pedagogy-tc59-62.test.mjs` -> 25 test pass, 0 fail, **0 skipped**, exit 0 (~1 giây) |
| Parity với `comparator.py` thật | PASS | **194/194 ca khớp 100%** (deep-equal toàn bộ 8 trường kết quả: `equal`, `comparisonReasonCode`, `errorCode`, `errorClass`, `errorVerdict`, `verdict`, `reasonCode`, `outcome`); phủ **10 màn manifest thật × 2 dialect** + 126 ca cấu trúc; Python chỉ spawn **1 lần** cho cả batch (~0,19–0,35 giây); **0 skipped** |
| Opt-in Docker thật PG 17 + MySQL 8.4 | PASS | `$env:CODENAVI_SQL_PEDAGOGY_DOCKER='1'; node --test tests/infra/sql-pedagogy-live-docker.test.mjs` -> 1 test pass, 0 fail, **0 skipped**, exit 0; wall ~11 giây (< 180 giây) |
| Cô lập container trong opt-in | PASS | Tối đa **2 container cùng lúc** (`maxConcurrentObserved = 2`); `Slot` tự dọn trong `with`; **0 container owned còn sót** sau run, **0 container baseline bị mất**; cổng TCP loopback ngẫu nhiên (không dùng cổng 8888) |
| Cổng layout / boundary / doc-link | PASS | Kiểm trên cây `git archive HEAD` sạch (kết quả ghi ở mục 8) |

Lệnh chạy lại (trong fenced block để chạy trực tiếp, không phải đường link):

```powershell
# Chế độ mặc định: không Docker, 0 skipped, gồm parity Python thật
node --test tests/infra/sql-pedagogy-tc59-62.test.mjs

# Opt-in chạy thật trên PostgreSQL 17 và MySQL 8.4
$env:CODENAVI_SQL_PEDAGOGY_DOCKER='1'
node --test tests/infra/sql-pedagogy-live-docker.test.mjs
Remove-Item Env:\CODENAVI_SQL_PEDAGOGY_DOCKER

# Cổng kiểm tra cấu trúc và tài liệu
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/sql-pedagogy-59-62.md
```

Khi chạy file Docker mà **không** đặt biến môi trường opt-in, test này cố ý skip với lý do rõ `Opt-in live Docker: set CODENAVI_SQL_PEDAGOGY_DOCKER=1 ...`. Điều này chỉ áp dụng cho file opt-in; file mặc định `tests/infra/sql-pedagogy-tc59-62.test.mjs` luôn có **0 skipped**.

Mọi lờI gọi Python đều đặt `PYTHONDONTWRITEBYTECODE=1`, cờ `-B` và `PYTHONPATH` trỏ tuyệt đối vào thư mục mã nguồn SQL worker của đúng cây đang kiểm tra, nên **không sinh tệp bytecode mới** trong mã nguồn Python của repo.

## 2. Kiến trúc mô hình offline (browser-safe thuần)

Các module đặt trong `apps/web/src/domain/sql-learning/` không import `node:*`, không đọc `process.env`, không đụng DOM/fetch, không `eval`, không đồng hồ hay số ngẫu nhiên. Test mặc định quét cả mã nguồn lẫn import để chứng minh tính thuần này.

| File | Trách nhiệm |
|---|---|
| `tests/spec-models/domain/sql-learning/select-projection.mjs` | Phase 59 / TC-59: thứ tự viết vs logic, pipeline `FROM / WHERE / SELECT / DISTINCT` theo từng pha có bảng trung gian, nhãn hàng (`rowLabels`) tồn tại kể cả khi ẩn `id`, multiset counts, collation CS/CI, bài chuyển giao và parser SQL học viên tự viết (không `eval`) |
| `tests/spec-models/domain/sql-learning/join-lineage.mjs` | Phase 60 / TC-60: LEFT JOIN ON vs WHERE bằng reducer thật, cờ `nullExtended`, `COUNT(order_id)` vs `COUNT(*)`, sơ đồ nhãn văn bản kèm ký hiệu + màu, cardinality explosion 1:N / M:N, `NOT IN` NULL (3-valued truth table) vs `NOT EXISTS`, lineage chỉ theo catalog công khai |
| `tests/spec-models/domain/sql-learning/null-window.mjs` | Phase 61 / TC-61: `COUNT(*)`/`COUNT(col)`, `RANK()`/`ROW_NUMBER()` và tie-breaker, khung `ROWS` vs `RANGE`, median lẻ/chẵn, integer division theo dialect, 3-valued logic + `COALESCE`, bảo vệ timestamp thiếu timezone |
| `apps/web/src/domain/sql-learning/comparison-model.mjs` | Phase 62 / TC-62: bản mirror thuần browser của `workers/sql/src/codenavi_sql/grading/comparator.py`, `workers/sql/src/codenavi_sql/contracts/payload.py` và `workers/sql/src/codenavi_sql/contracts/codec.py`; dựng feedback public/hidden và rút gọn preview |
| `tests/spec-models/domain/sql-learning/index.mjs` | Barrel export namespace thuần (tránh trùng tên giữa các module) |
| `infra/release/sql-pedagogy-audit.mjs` | Node orchestration (import-safe, không chạy gì khi import): gọi Python comparator theo batch 1 lần, dựng 194 ca parity, chạy opt-in Docker `Slot` 2 luồng tối đa |

## 3. TC-59 — Chọn cột, lọc dòng và collation thực tế

### 3.1 Kết quả mô hình offline

- Thứ tự viết `sqlPhaseOrder('written')` trả `['SELECT', 'FROM', 'WHERE']`; thứ tự suy luận logic `sqlPhaseOrder('logical')` trả `['FROM', 'WHERE', 'SELECT']`. Hai mảng khác nhau và được test kiểm trực tiếp.
- Fixture `PRODUCTS_FIXTURE` có id `101` tên `Bút`, id `102` tên `Bút`, id `103` tên `Vở` (hai mã khác nhau cùng tên Bút).
  - Chiếu `SELECT name` không DISTINCT: **3 dòng** (`Bút` xuất hiện **2 lần**, `Vở` **1 lần**), cột cuối chỉ còn `['name']` nhưng `rowLabels` vẫn là `['row#101', 'row#102', 'row#103']` — ẩn `id` không làm mất hay gộp dòng.
  - Thêm DISTINCT sau khi học viên dự đoán: **2 dòng** (`Bút` 1, `Vở` 1).
  - Dự đoán sai (ví dụ đoán 2 dòng cho phép chiếu thường): `predictionChecked.matches = false`, `autoAddedDistinctOnFailure = false`, trả lại `recoveredBaseWhenWrong` là bảng gốc 3 dòng có nhãn — không tự thêm DISTINCT.
- Đảo thứ tự đầu vào (4 hoán vị test): tổng luôn 3 và multiplicities luôn `Bút:2, Vở:1` (`sameMultiplicities = true`).
- Chọn cột trước rồi lọc `paid` (`mode: 'projection-first'`, `SELECT name` rồi `WHERE status = 'paid'`):
  - Pha `FROM`: 3 dòng, 5 cột.
  - Pha `SELECT`: 3 dòng, 1 cột, giữ đủ 3 nhãn hàng.
  - Pha `WHERE`: **2 dòng**, 1 cột, bỏ 1 dòng (`row#102` nhận truth `FALSE`), giữ nhãn `['row#101', 'row#103']`.
  - So với `logical-sql` (`FROM → WHERE → SELECT`): `WHERE` chạy khi bảng còn 5 cột (3→2 dòng), sau đó `SELECT` thu còn 1 cột; bảng cuối giống nhau.
- Bài chuyển giao (`buildTransferLesson`): đổi cột hiển thị từ `name` sang `price`, từ thẻ trực quan (chưa có SQL) sang SQL tự viết `SELECT price FROM products WHERE status = 'paid'`; chạy parser thuần trả 3 giá trị giá cho các đơn paid, kiểm trên cấu hình cả hai dialect.
- Collation model: `collationEquals('Paid','paid','case-sensitive') = false`, `'case-insensitive' = true`; `NULL` so sánh trả `null` (UNKNOWN). Mô hình đặt collation mặc định của Slot MySQL là case-sensitive, không giả định `*_ci`.

### 3.2 Collation thật đo trên Slot (PG 17.12 và MySQL 8.4.13)

Đã chạy trực tiếp bằng cursor SQL trên `Slot` thật, không mô phỏng:

| Phép đo trên Slot thật | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|
| Thông tin version đo được | `17.12 (Debian 17.12-1.pgdg13+1)` | `8.4.13` |
| Collation DB / server / connection | `datcollate = en_US.utf8`, `datctype = en_US.utf8` | `@@collation_database = utf8mb4_0900_bin`, `@@collation_server = utf8mb4_0900_bin`, `@@collation_connection = utf8mb4_0900_bin`, charset `utf8mb4` |
| Collation của cột `items.status VARCHAR(16)` | mặc định DB `en_US.utf8` (case-sensitive) | `utf8mb4_0900_bin` (đọc từ `information_schema.columns`) |
| Literal `'Paid' = 'paid'` (`CASE WHEN ... THEN 1 ELSE 0 END`) | **0** (không bằng) | **0** (không bằng) |
| `SELECT COUNT(*) FROM items WHERE status = 'Paid'` trên dữ liệu có 2 dòng `'paid'` | **0 dòng** | **0 dòng** |
| Case-insensitive tường minh: PG `lower('Paid') = lower('paid')`; MySQL `'Paid' COLLATE utf8mb4_0900_ai_ci = 'paid'` | **1** (`LOWER` khớp) | **1** (`utf8mb4_0900_ai_ci` khớp) |
| `SELECT name` (ORDER BY id) | `Bút, Bút, Vở` (3 dòng) | `Bút, Bút, Vở` (3 dòng) |
| `SELECT DISTINCT name` | 2 dòng | 2 dòng |
| `WHERE status = 'paid'` | `Bút, Vở` (2 dòng) | `Bút, Vở` (2 dòng) |

Kết luận đo lường: giả định phổ biến "MySQL mặc định là `*_ci` nên `'Paid'` khớp `'paid'`" **không đúng với Slot CodeNavi** vì `slots.py` truyền `--collation-server=utf8mb4_0900_bin` và driver MySQL cũng mở kết nối với collation `utf8mb4_0900_bin`. Muốn học viên thấy hành vi `*_ci` phải nêu rõ đó là collation cột/truy vấn chọn tường minh (hoặc kỳ vọng chung ngoài Slot CodeNavi), không được gắn nhầm cho seed mặc định.

## 4. TC-60 — Ghép bảng, lực lượng bản ghi, `NOT IN` NULL và lineage

### 4.1 Số liệu JOIN tính từ reducer thật và đối chiếu engine thật

Fixture khách: A (ký hiệu ●, màu #2563eb) có 2 đơn paid (101: 100, 102: 150); B (▲, #d97706) có 1 đơn pending (103: 70); C (■, #059669) không có đơn.

| Phép đo | Kết quả mô hình offline | PostgreSQL 17.12 thật | MySQL 8.4.13 thật |
|---|---|---|---|
| `LEFT JOIN ... ON c.customer_id = o.customer_id AND o.status = 'paid'` | **4 dòng**: `A→#101, A→#102, B→NULL, C→NULL` | **4 dòng** (`[['A',101],['A',102],['B',null],['C',null]]`) | **4 dòng** (giống hệt) |
| Dòng bổ sung NULL (`nullExtended: true`) | **2 dòng** (B và C; `order_id = null`, `pairLabel` ghi rõ bổ sung NULL) | B, C có `order_id` NULL | B, C có `order_id` NULL |
| `COUNT(o.order_id)` theo khách ở bản ON | **A=2, B=0, C=0** | **2, 0, 0** (kiểu `int`) | **2, 0, 0** (kiểu `int`) |
| `COUNT(*)` theo khách ở bản ON (tương phản) | A=2, B=1, C=1 (đếm cả dòng bổ sung NULL) | — | — |
| Chuyển `o.status = 'paid'` xuống `WHERE` sau `LEFT JOIN` thường | **2 dòng** (`A→#101, A→#102`) | **2 dòng** | **2 dòng** |
| Truth trace tại `WHERE` | 2 `TRUE`, 1 `FALSE` (B pending), 1 `UNKNOWN` (C NULL) | — | — |
| Bảng trung gian theo khách trước GROUP BY ở bản ON | số hàng `[2, 1, 1]`; số dòng NULL bổ sung `[0, 1, 1]`; `COUNT(order_id)` `[2, 0, 0]` | — | — |

Giải thích bẫy: ON quyết định cặp nào ghép được, nhưng LEFT JOIN vẫn giữ mọi khách bên trái và bổ sung NULL khi ON không khớp (nên A 2 dòng + B 1 dòng NULL + C 1 dòng NULL = 4 dòng). Khi điều kiện `status = 'paid'` nằm ở WHERE, nó lọc **sau** phép ghép: dòng B (nếu ON không lọc thì mang pending, nếu là dòng bổ sung NULL thì `NULL = 'paid'` là UNKNOWN) và dòng C đều không cho `TRUE` nên bị loại — khách chưa mua bị mất. Mô hình cũng lưu sẵn các chuỗi giải thích cho từng lý do trên.

Sơ đồ ghép (`buildJoinDiagram`): mỗi node có `symbol` (●/▲/■), `color` và `textLabel` chứa cả ký hiệu lẫn mô tả bằng chữ; `usesColorAlone = false`; mảng `textLines` diễn đạt đầy đủ phép ghép và từng cặp kết quả. Khi sai, hàm trả danh sách nhãn cặp hàng công khai (`publicPairDisplayWhenWrong`) thay vì chèn truy vấn hoàn chỉnh.

### 4.2 Cộng trùng doanh thu sau JOIN (tính từ bảng join mẫu)

| Loại bẫy | Số liệu mô hình tính được |
|---|---|
| 1:N (`orders` join `order_items`): đơn 101 tổng 100 có 2 dòng mặt hàng, đơn 102 tổng 150 có 3 dòng mặt hàng | Doanh thu thật **250** (`100+150`); bảng join có **5 dòng**; `SUM(o.total_amount)` naive = **650** (cộng `100×2 + 150×3`), bị nhân lên **+400** (`inflatedBy = 400`, `isInflated = true`) |
| Dòng nhân bản chỉ ra cụ thể | Đơn 101 lặp 2 lần (vượt 100, nhãn `order #101 × item #1`, `order #101 × item #2`); đơn 102 lặp 3 lần (vượt 300, 3 nhãn tương ứng) |
| Cộng đúng cấp dòng mặt hàng (`line_amount`) | **250** — bằng doanh thu thật |
| M:N (2 promo × 2 campaign cùng vùng `North` join theo khóa không duy nhất) | Tích Đề-các trên khóa `2×2 = 4` cặp; ngân sách thật 80 bị cộng thành **160** (gấp đôi) |

### 4.3 Bẫy `NOT IN` có `NULL` vs `NOT EXISTS` (đo cả model và hai engine)

Subquery `blocklist` chứa `('B', NULL)`; bảng ngoài có mã khách `A, B, C`.

| Truy vấn | Mô hình 3-valued logic | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|---|
| `WHERE code NOT IN (SELECT code FROM blocklist)` | **0 dòng** (`A` và `C`: `IN` = UNKNOWN → `NOT IN` = UNKNOWN; `B`: `IN` = TRUE → `NOT IN` = FALSE) | **0 dòng** | **0 dòng** |
| `WHERE NOT EXISTS (SELECT 1 FROM blocklist b WHERE b.code = customers.code)` | **2 dòng** `['A', 'C']` (truth luôn TRUE/FALSE, không có UNKNOWN) | **2 dòng** `['A', 'C']` | **2 dòng** `['A', 'C']` |

### 4.4 Lineage chỉ trên fixture công khai biên soạn

`resolveLineage(queryRef)` chỉ tra `PUBLIC_LINEAGE_CATALOG` (2 mục công khai khai báo sẵn mapping từng cột đầu ra về `(table, column, role)`). Mọi chuỗi SQL tùy ý, tên không thuộc catalog, null hay số đều trả `{ lineageUnavailable: true, lineage: null, reasonCode: 'LINEAGE_ONLY_ON_CURATED_PUBLIC_FIXTURES' }` — không bao giờ suy đoán lineage bằng regex từ SQL lạ.

## 5. TC-61 — NULL, cửa sổ, trung vị và 3 bẫy khác biệt dialect

### 5.1 Số đếm, đồng hạng và khung ngày

| Nội dung | Mô hình offline | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|---|
| Dãy `[10, NULL, 10]`: `COUNT(*)` / `COUNT(v)` | **3 / 2** (thêm `COUNT(DISTINCT v) = 1`) | **3 / 2** | **3 / 2** |
| `RANK() OVER (ORDER BY score DESC)` trên `[90, 90, 75]` (id 1,2,3) | `[1, 1, 3]` (giữ nhóm đồng hạng) | `[1, 1, 3]` | `[1, 1, 3]` |
| `ROW_NUMBER() OVER (ORDER BY score DESC, id ASC)` | `[1, 2, 3]` (tách từng hàng, thứ tự phụ ổn định; khi đảo đầu vào kết quả không đổi) | `[1, 2, 3]` | `[1, 2, 3]` |
| `RANK() OVER (ORDER BY score DESC, id ASC)` (tie-breaker **trong** OVER) | `[1, 2, 3]` (mô hình nêu rõ thật tế SQL: nếu bỏ tie-breaker vào ORDER BY của RANK thì RANK cũng tách hạng) | `[1, 2, 3]` | `[1, 2, 3]` |

Vì vậy cách phát biểu chính xác được mô hình thể hiện và kiểm thử: **thêm thứ tự phụ vào sắp xếp trình bày (và vào ORDER BY của `ROW_NUMBER`) giúp thứ tự ổn định mà không phá nhóm đồng hạng của `RANK()`**, vì `RANK()` vẫn tính trên `OVER (ORDER BY score DESC)`. Đưa thứ tự phụ thẳng vào `OVER` của `RANK` là một phép tính khác (đã đo cả hai trên engine thật).

Khung cửa sổ trên dãy ngày **1, 2, 5** (có hàng ngày 1, ngày 2, ngày 5; ngày 3 và 4 trống), giá trị `amount` 10, 20, 50:

| Khung / mốc | Ngày mốc 5 (`targetDay = 5`) | Từng hàng theo thứ tự ngày 1,2,5 |
|---|---|---|
| `ROWS BETWEEN 2 PRECEDING AND CURRENT ROW` | **3 hàng**, nhìn thấy các ngày `[1, 2, 5]` (`rowCount = 3`) | số hàng frame `[1, 2, 3]`; ngày 1 bị cắt biên đầu (`clipped-at-start`) |
| `RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW` | Khoảng giá trị đóng `[3, 5]` chỉ chứa ngày 5 có dữ liệu → **1 hàng** (`daysInFrame = [5]`) | số hàng frame `[1, 2, 1]` |

Kiểm thêm biên đóng của `RANGE`: khi bổ sung hàng ngày 3 vào fixture, khung của ngày 5 gồm đúng ngày `[3, 5]` (`includesLowerBoundaryDay3 = true`, 2 hàng). Thay mốc `targetDay = 2` hay `precedingDays` chạy lại hàm cho kết quả mới đúng. Câu chữ kết luận: **3 hàng gần nhất khác với 3 ngày liền kề**.

### 5.2 Câu SQL `RANGE` đo thật trên từng dialect

Cả 5 biến thể câu SQL đều được gửi thẳng xuống hai engine thật, ghi nhận cả trường hợp lỗi cú pháp (không giả định):

| Câu lệnh / biến thể `RANGE` (`COUNT(*) OVER (ORDER BY ... ...) AS n`) | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|
| `ORDER BY d RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW` | Chạy được → `n = [1, 2, 1]` | Chạy được → `n = [1, 2, 1]` |
| `ORDER BY d RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW` (không nháy quanh `2`) | Lỗi cú pháp SQLSTATE **42601** (`SyntaxError`) | Chạy được → `n = [1, 2, 1]` |
| Rút gọn `ORDER BY d RANGE INTERVAL '2' DAY PRECEDING` | Chạy được → `n = [1, 2, 1]` | Chạy được → `n = [1, 2, 1]` |
| `ORDER BY CAST(d AS TIMESTAMP) RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW` | Chạy được → `n = [1, 2, 1]` | Lỗi SQLSTATE **42000** (`ProgrammingError`) |

Vậy câu mẫu an toàn cho cả hai (cột `d DATE`, bảng `events`) là:

```sql
SELECT d, COUNT(*) OVER (ORDER BY d RANGE BETWEEN INTERVAL '2' DAY PRECEDING AND CURRENT ROW) AS n FROM events ORDER BY d
```

Và dạng không nháy `INTERVAL 2 DAY` là cách viết chuẩn quen thuộc của MySQL nhưng PostgreSQL 17 từ chối vì từ khóa `INTERVAL` của PG yêu cầu chuỗi literal. Hai bảng kỳ vọng theo dialect (`dialectWindowRangeSql`) ghi rõ chuỗi SQL và quy tắc này.

### 5.3 Trung vị, integer division và 3-valued logic / múi giờ

- Median:
  - Tập lẻ `[5, 1, 9]` → `5` (`odd-middle`); biên frame ngày 5 trên 3 hàng `[10, 20, 50]` → `20`.
  - Tập chẵn `[1, 2, 8, 9]` → trung bình hai số giữa `2` và `8` = `5` (`even-mean`); frame chẵn ở ngày 2 `[10, 20]` → `15`.
  - NULL không bao giờ đổi thành 0: `median([10, null, 20, 30])` bỏ qua NULL và cho **20** (nếu thay NULL bằng 0 thì trung bình hai số giữa sẽ là `15` — test khẳng định 20 và `nullsIgnored = 1`); toàn NULL trả `median: null` chứ không phải 0.

| 3 bẫy dialect | PostgreSQL 17.12 thật | MySQL 8.4.13 thật |
|---|---|---|
| (a) `SELECT 1 / 2 AS v` | giá trị `0`, Python type `int` (integer division) | giá trị `'0.5000'`, Python type `Decimal` (`div_precision_increment = 4`); mô hình trả `0.5000` kiểu decimal |
| (a bổ sung) `SELECT 1 DIV 2 AS v` | lỗi cú pháp SQLSTATE **42601** (PG không có toán tử `DIV`) | chạy được, kết quả `0` |
| (b) `RANGE INTERVAL '2' DAY PRECEDING` | native chạy được với `INTERVAL '2' DAY` trên cột `DATE` (xem bảng 5.2) | chạy được cả `INTERVAL '2' DAY` lẫn `INTERVAL 2 DAY` trên cột `DATE`; có quy tắc kiểu/cú pháp riêng (bảng 5.2) |
| (c) `NULL = NULL` và `COALESCE` | `(NULL = NULL)` trả `NULL` trong kết quả (biểu diễn SQL UNKNOWN khi chọn ra cột, Python đọc `None`); `COALESCE(NULL,'N/A')` = `'N/A'`; `WHERE NULL = NULL` lọc còn **0 dòng** | giống hệt: `eq_null = null`, `co_val = 'N/A'`, count = **0** |

Mô hình 3-valued logic kiểm thêm bảng 3 dòng `{a=NULL,b=NULL}`, `{a=5,b=5}`, `{a=5,b=7}`: `WHERE a = b` chỉ giữ id `2` (dòng NULL=NULL bị loại vì truth `UNKNOWN`); `WHERE` với hằng `UNKNOWN` giữ 0 dòng; `COALESCE(NULL, NULL)` trả `null` chứ không tự thay bằng `0`.

Bảo vệ múi giờ (`inspectTimestampTimezone`):
- `'2026-01-05 10:00:00'` không kèm timezone → `{ timezoneRequired: true, unverifiedTimezone: true, normalizedIso: null }` (không tự gán UTC hay giờ máy).
- Tên IANA chưa xác minh được offline (ví dụ `'Asia/Bangkok'`) → vẫn `unverifiedTimezone: true`, không bịa offset.
- Có offset inline (`+07:00`) hoặc tham số offset tường minh (`timezone: '+07:00'`) → chuyển UTC chính xác bằng phép toán lịch BigInt: `'2026-01-05T03:00:00Z'`.
- Giá trị `null` → `{ isNull: true, normalizedIso: null, coercedNullToZero: false }` — không biến NULL thành mốc epoch 0.

## 6. TC-62 — So sánh kết quả, `preview.truncated` và parity 194 ca với `comparator.py`

### 6.1 Hợp đồng thật đọc từ code và manifest (không bịa trường)

- Tất cả 32 manifest SQL trong `content/problems/sql/` đều có `manifest.sql.dialects[postgresql|mysql].comparison = {"mode": "bag"}` (test đọc trực tiếp ít nhất 8 manifest và kiểm `comparison.mode === 'bag'`, không tồn tại khóa `orderMode`). Trường `orderMode` bịa sẽ bị `Comparison.parse` từ chối bằng lỗi `INVALID_CONTRACT` — đã đưa một ca riêng vào batch parity chứng minh điều đó.
- Mode thật của engine trong `workers/sql/src/codenavi_sql/contracts/payload.py`: `bag` (mặc định), `ordered` (tuần tự — dùng cho bài yêu cầu thứ tự), `ordered_with_ties` (bằng nhau trong nhóm cùng tie-key, đúng thứ tự các nhóm). Test gọi thẳng policy mode tương ứng khi kiểm bài có yêu cầu thứ tự.
- Hằng số thật trong `workers/sql/src/codenavi_sql/grading/comparator.py` và `Limits`:
  - `bag_equal` dùng `Counter` trên tuple có kiểu khi `absolute_tolerance` và `relative_tolerance` đều bằng 0; khi có tolerance dùng bucket cột non-float + **bipartite augmenting-path matching** (không phải greedy), giới hạn `max_tolerant_rows = 200` (vượt quá → `ConfigurationError` `TOLERANT_MATCHING_LIMIT`, verdict `SE`).
  - `cell_equal` cho ô `float` đặt Decimal context **`prec = 4096`** và so `abs(a-b) <= max(abs_tol, rel_tol * max(abs(a), abs(b)))`.
  - Các mã `reason_code` thật của `compare()` là: `COLUMN_COUNT_MISMATCH`, `COLUMN_NAME_MISMATCH` (khi `check_column_names` hoặc `match_columns_by_name` lệch), `COLUMN_TYPE_MISMATCH`, `ROW_COUNT_MISMATCH`, `ACCEPTED`, `RESULT_MISMATCH`. Comparator **không** trả chuỗi `ORDER_MISMATCH` hay `MULTISET_DIFF` trong `reason_code` — hai nhãn đó nằm ở trường riêng `mismatchCategory` của feedback giáo dục để giải thích cho ngườI học, còn `comparisonReasonCode` giữ nguyên vẹn mã thật của Python.
  - `reason_code` phân biệt hai tầng: lỗi `parse_table`/`collect` (như cell `type` không khớp `column.type` → `JudgeError('COLUMN_TYPE_MISMATCH', 'WA')`, sai số ô trong dòng → `COLUMN_COUNT_MISMATCH` WA, NULL vào cột `nullable=false` → `NULLABILITY_MISMATCH` WA, sai định dạng số/ngày → `INVALID_TYPED_VALUE` RE, vượt byte/số dòng → `OutputLimit` `OUTPUT_LIMIT_EXCEEDED` / `CELL_LIMIT_EXCEEDED` verdict `OLE`; bảng oracle lỗi bị gói thành `INVALID_ORACLE_RESULT` `SE`) khác với lỗi thực thi SQL (`SE`, `RE`, `TLE` — không có bảng kết quả để `compare`).

### 6.2 Bốn quyết định TC-62 (model JS và Python thật cùng khớp)

| Quyết định | Policy thật | Model JS `verdict` / `comparisonReasonCode` / `mismatchCategory` | Python `compare()` thật |
|---|---|---|---|
| Đảo 2 dòng ở bài cho phép không thứ tự | `mode: 'bag'` (mặc định engine) | `AC` / `ACCEPTED` (pass) | `equal=True`, `ACCEPTED` |
| Đảo 2 dòng ở bài yêu cầu thứ tự | `mode: 'ordered'` | `WA` / `RESULT_MISMATCH` / `ORDER_MISMATCH` (fail) | `equal=False`, `RESULT_MISMATCH` |
| Xóa một dòng trùng | `mode: 'bag'` | `WA` / `ROW_COUNT_MISMATCH` / `ROW_COUNT_MISMATCH` (fail) | `equal=False`, `ROW_COUNT_MISMATCH` |
| `NULL` khác chuỗi rỗng `''` | `mode: 'bag'`, cột text nullable | `WA` / `RESULT_MISMATCH` / `MULTISET_DIFF` (fail; cờ gợi ý `nullConfusionHint = true`) | `equal=False`, `RESULT_MISMATCH` |

Các ca chuẩn hóa kiểu đã kiểm cả JS lẫn Python:
- `NULL` khác `''`, khác `' '`, khác `0` integer và khác `0.0` decimal (ô `null` khác kind nên `cell_equal` luôn false).
- Decimal `'10.50'` bằng `'10.5'` và `'1.000'` bằng `'1'`, `'-0.00'` bằng `'0'` (theo giá trị số Decimal), trong khi `integer` khác kind `decimal`/`text` — ô cell `type` không trùng `column.type` bị `decode_cell` loại với WA chứ không tự ép kiểu.
- `1` (integer) và `'1'` (text) không bao giờ bằng nhau vì `cell_equal` kiểm tra `left[0] == right[0]` trước tiên.
- `matchColumnsByName: true` sắp xếp lại cột theo tên expected rồi mới so dòng; trùng tên spec bị chặn ngay từ `Comparison.parse` (`DUPLICATE_COLUMN_NAME`).
- Ca `ordered_with_ties` kiểm cả nhóm hoán vị nội bộ đạt, sai thứ tự nhóm trượt, oracle chưa sắp đúng ném `INVALID_ORACLE_ORDER`, cấm tie-key trên cột `float` (`FLOAT_TIE_KEY_UNSUPPORTED`), chặn `tieKeys` đi kèm `mode: 'bag'` (`INVALID_TIE_KEYS`).
- Instant `'2026-01-01T10:00:00+07:00'` bằng `'2026-01-01T03:00:00Z'`; `timestamp` kèm offset hay `instant` thiếu offset đều bị từ chối đúng quy tắc `codec.py`.

### 6.3 `preview.truncated` trên UI vs chấm bảng đầy đủ ở worker

- `buildComparisonFeedback` luôn gọi `compareTables` trên **toàn bộ bảng đã decode** trước khi tạo `preview`. Trường `verdict`, `reasonCode` và `comparisonReasonCode` của feedback chính là kết quả chấm full bảng (giống cách `workers/sql/src/codenavi_sql/execution/executor.py` tính `comparison` rồi mới gọi `preview` để đưa vào `publicFeedback`).
- Ca test cụ thể: 120 dòng kỳ vọng, 5 dòng đầu khớp nhau, dòng thứ 80 (index 79) ở `actual` bị đổi giá trị. Với `maxDisplayRows = 5`:
  - `preview.truncated = true`, `preview.expectedRows.length = 5`, `mismatchExamples.length <= 2` (giới hạn ví dụ sai công khai).
  - Kết quả chấm full bảng là `WA` / `RESULT_MISMATCH` — trùng Python `compare()` chạy trên đủ 120 dòng.
  - Đối chứng: nếu chấm chỉ trên 5 dòng preview thì kết quả sẽ là `AC` — test chứng minh quyết định worker giữ `WA`, không bị đảo do cắt preview.
  - Trường hợp thiếu hàng nằm ngoài preview: full bảng vẫn báo `ROW_COUNT_MISMATCH` dù `preview.truncated = true`.

### 6.4 Bảo mật dòng hidden trong feedback (quét chuỗi JSON thật)

- Với `visibility: 'hidden'`, `buildComparisonFeedback` chỉ trả: `visibility`, `comparisonRan`, `hasResultTable`, `equal`, `verdict`, `reasonCode`, `comparisonReasonCode`, `mismatchCategory`, `guideHref` và `preview: { truncated, rowsOmitted: true, reasonCode: 'HIDDEN_ROWS_WITHHELD' }`.
- Không có `expectedRows`, `actualRows`, `mismatchExamples`, `totalExpectedRows` hay `totalActualRows`.
- Test chạy 7 kịch bản hidden (row count mismatch, multiset mismatch, order mismatch, column type mismatch, chuỗi dài > preview_cell_bytes, execution error, số nguyên bí mật) với các marker như `SECRET_ALPHA_...`, `SECRET_BETA_...` và chuỗi số 14 chữ số: `JSON.stringify(feedback)` không chứa bất kỳ marker nào.
- Với `visibility: 'public'` (hoặc `'samples'`) feedback mới có `preview` rút gọn theo `maxDisplayRows` và tối đa `maxMismatchExamples` ví dụ sai.

### 6.5 Cơ chế parity JS ↔ Python và phân bố 194 ca

- Phép toán Decimal trong `comparison-model.mjs` dùng `BigInt` có tỉ lệ lũy thừa 10 chính xác (`{ coeff, exp }`), chuẩn hóa trailing zero cho phép bằng/hash giống `Decimal.__eq__`/`__hash__` của Python. Với mọi chuỗi số hợp lệ của codec (độ dài tối đa 1024 ký tự) tích số và hiệu số không bao giờ vượt quá ~1100 chữ số có nghĩa — nhỏ hơn hẳn `prec = 4096`, nên kết quả BigInt chính xác tuyệt đối trùng Decimal 4096 của Python (không sai số float IEEE 754).
- `bag_equal` JS dùng `Map` bộ đếm tuple-key cho trường hợp tolerance 0 và thuật toán augmenting-path BFS từng dòng giống `comparator.py` khi có tolerance, cùng cách chọn `exact_indices` (bỏ cột float có ô NULL) và cùng thứ tự `budget.check({ match: true })` nên các ca `max_match_checks` và `TOLERANT_MATCHING_LIMIT` cũng ném lỗi cùng mã ở cùng bước.
- Ngày/giờ decode theo lịch Gregory bằng BigInt micro-giây (tự cài `daysFromCivil` thuần, không phụ thuộc múi giờ máy chủ), `instant` quy về UTC micro-giây nên so khớp chính xác với `date`/`datetime` của `codec.py`.
- Helper Python nằm trong chuỗi truyền qua `python -B -c <code>` trong `infra/release/sql-pedagogy-audit.mjs` (không tạo file `.py` ngoài whitelist), nhận mảng ca qua stdin JSON, gọi `Column.parse`, `Comparison.parse`, `Limits.parse`, `parse_table`, `compare` thật và xuất JSON mảng kết quả; Node spawn đúng **1 process Python** cho 194 ca.
- Kết quả batch chạy thật: **194/194 khớp từng trường** (`matched = 194`, `mismatch = 0`), trong đó có **10** slug manifest thật (01 tới 10 trong `content/problems/sql/`) × 2 dialect (`postgresql` và `mysql`), lấy policy `comparison` và `limits` nguyên bản từ từng `manifest.sql.dialects[dialect]` và bộ dữ liệu public lẫn hidden.

Phân bố thực tế của 194 kết quả từ Python `comparator.py` (chứng minh batch không tầm thường toàn pass):

| Nhóm kết quả Python | Số ca |
|---|---|
| `AC` (`equal=True`, `ACCEPTED`) | 82 |
| `WA` — `RESULT_MISMATCH` (từ `compare()` khi sai multiset/thứ tự/nội dung) | 36 |
| `WA` — `ROW_COUNT_MISMATCH` (từ `compare()`) | 43 |
| `WA` — `COLUMN_COUNT_MISMATCH` (từ `compare()`) | 1 |
| `WA` — `COLUMN_TYPE_MISMATCH` (từ `compare()`) | 1 |
| `WA` — `COLUMN_NAME_MISMATCH` (từ `compare()`) | 2 |
| Lỗi `WA` từ `parse_table`/`collect` (`COLUMN_TYPE_MISMATCH` 2, `COLUMN_COUNT_MISMATCH` 1, `NULLABILITY_MISMATCH` 1) | 4 |
| Lỗi `OLE` (`OUTPUT_LIMIT_EXCEEDED` 2, `CELL_LIMIT_EXCEEDED` 1) | 3 |
| Lỗi `RE` (`INVALID_TYPED_VALUE` 3, `SQL_SYNTAX_ERROR` mô phỏng 1) | 4 |
| Lỗi `TLE` (`SQL_QUERY_TIMEOUT` mô phỏng 1) và `SE` thực thi (`WORKER_INTERNAL_ERROR` 1) | 2 |
| Lỗi cấu hình `SE` (`INVALID_LIMIT` 3, `INVALID_ORACLE_RESULT` 2, `INVALID_TIE_KEYS` 2, và mỗi loại 1 ca: `UNSUPPORTED_COLUMN_TYPE`, `DUPLICATE_COLUMN_NAME`, `TOLERANT_MATCHING_LIMIT`, `COMPARATOR_BUDGET_EXCEEDED`, `INVALID_ORACLE_ORDER`, `FLOAT_TIE_KEY_UNSUPPORTED`, `INVALID_COMPARISON`, `INVALID_CONTRACT`, `INVALID_TOLERANCE`) | 15 |
| **Tổng** | **194** |

## 7. Bảng tổng hợp số thật hai dialect chạy Docker (opt-in lần cuối)

- Image pin: PostgreSQL dùng `postgres:17` với digest sha256 `00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`; MySQL dùng `mysql:8.4` với digest sha256 `40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` (cả hai lấy từ image sẵn có cục bộ, không pull mới).
- Lần chạy opt-in cuối: wall **11,04 giây** (`11038 ms` đo phía orchestration, toàn bộ subprocess 11,25 giây) — thấp hơn nhiều ngưỡng 180 giây. `Slot` được gọi trực tiếp với `SlotConfig` root tạm riêng từng dialect, không qua `policy.py` hay `executor.py` (vì hai file đó đang có thay đổi chưa commit của agent khác trong working tree); truy vấn chạy trực tiếp bằng native driver `_connect` của `postgresql.py` và `mysql.py`.
- `maxConcurrentObserved = 2`; hai container tạo ra trong run đều bị xóa sạch (`remainingOwnedIds = []`), không container nào trong baseline trước run biến mất (`baselineMissingIds = []`). Sau run kiểm tra `docker ps -a` lọc nhãn `io.codenavi.managed=sql-slot` không còn container nào sót lại từ run này. Cổng TCP loopback ngẫu nhiên (ví dụ 50080, 50078 ở lần cuối), `port8888Used = false`.

| Probe | PostgreSQL 17.12 thật | MySQL 8.4.13 thật | Khớp model offline? |
|---|---|---|---|
| `SELECT name FROM items ORDER BY id` | `['Bút','Bút','Vở']` (3 dòng) | `['Bút','Bút','Vở']` (3 dòng) | Có (3 dòng bag) |
| `SELECT DISTINCT name FROM items ORDER BY name` | `['Bút','Vở']` (2 dòng) | `['Bút','Vở']` (2 dòng) | Có (2 dòng distinct) |
| `SELECT name ... WHERE status = 'paid'` | `['Bút','Vở']` (2 dòng) | `['Bút','Vở']` (2 dòng) | Có (2 dòng) |
| `'Paid' = 'paid'` literal | `0` (false) | `0` (false, do `utf8mb4_0900_bin`) | Có (model CS mặc định = false) |
| `WHERE status = 'Paid'` count | `0` | `0` | Có |
| Case-insensitive tường minh | `LOWER` → `1` | `COLLATE utf8mb4_0900_ai_ci` → `1` | Có (nhánh CI model = true) |
| LEFT JOIN lọc `paid` ở ON | 4 dòng | 4 dòng | Có (`onRowCount = 4`) |
| `COUNT(order_id)` A, B, C bản ON | `2, 0, 0` | `2, 0, 0` | Có (`{A:2,B:0,C:0}`) |
| LEFT JOIN lọc `paid` ở WHERE | 2 dòng | 2 dòng | Có (`whereRowCount = 2`) |
| `NOT IN` subquery có NULL | 0 dòng | 0 dòng | Có (`notInRowCount = 0`) |
| `NOT EXISTS` cùng subquery | 2 dòng (`A, C`) | 2 dòng (`A, C`) | Có (`notExistsRowCount = 2`) |
| `COUNT(*)` / `COUNT(v)` trên `[10,NULL,10]` | `3 / 2` | `3 / 2` | Có (`3 / 2`) |
| `RANK()` trên 90,90,75 | `1, 1, 3` | `1, 1, 3` | Có (`[1,1,3]`) |
| `ROW_NUMBER()` có tie-breaker | `1, 2, 3` | `1, 2, 3` | Có (`[1,2,3]`) |
| `ROWS BETWEEN 2 PRECEDING...` ngày 5 | 3 hàng | 3 hàng | Có (`rowCount = 3`) |
| `RANGE ... INTERVAL '2' DAY PRECEDING` ngày 5 | 1 hàng (`[1,2,1]` cho cả 3 hàng) | 1 hàng (`[1,2,1]`) | Có (`rowCount = 1`) |
| `1 / 2` | `0` (`int`) | `'0.5000'` (`Decimal`) | Có (model khớp chuỗi `'0.5000'`) |
| `1 DIV 2` | lỗi 42601 | `0` | Có (model `supported:false` cho PG) |
| `NULL = NULL` / `COALESCE(NULL,'N/A')` / `WHERE NULL=NULL` | `NULL` / `'N/A'` / `0` dòng | `NULL` / `'N/A'` / `0` dòng | Có |

## 8. Kiểm chứng trên cây sạch `git archive HEAD`

Được thực hiện tại thư mục sạch: `C:\Users\Admin\AppData\Local\Temp\opencode\sql-pedagogy-verify-1798398982014` (ngoài repo, dựng từ `git archive HEAD` tại commit `99bbd8639b9a2f3dfb607c11ffef129ea87870fa`, không chứa các thay đổi chưa commit của session khác), tạo junction `node_modules` về `node_modules` của repo chính và copy đúng 9 file mới trong whitelist vào. Python dùng binary của môi trường ảo SQL worker từ repo chính truyền qua biến `CODENAVI_SQL_PYTHON`, còn `PYTHONPATH` do orchestration tự đặt trỏ tới `workers/sql/src` sạch của cây tạm.

Các lệnh kiểm đã chạy trên cây sạch đó và kết quả quan sát thực tế:

| Lệnh trên cây sạch | Exit code | Kết quả đo được |
|---|---|---|
| `node --test tests/infra/sql-pedagogy-tc59-62.test.mjs` (kèm `CODENAVI_SQL_PYTHON`) | 0 | **25 pass / 0 fail / 0 skipped** (`duration_ms` ~1076 ms); parity Python trên `workers/sql/src` sạch của HEAD: **194/194** khớp 100% |
| `CODENAVI_SQL_PEDAGOGY_DOCKER=1` + `CODENAVI_SQL_PYTHON` rồi `node --test tests/infra/sql-pedagogy-live-docker.test.mjs` | 0 | **1 pass / 0 fail / 0 skipped** (`duration_ms` ~13183 ms; wall probe Python **12902,9 ms** < 180 giây); `maxConcurrentObserved = 2`; `remainingOwnedIds = []`, `baselineMissingIds = []` |
| `docker ps -a --filter label=io.codenavi.managed=sql-slot` sau opt-in | 0 | **Không còn dòng container nào** (0 dòng output) |
| `node --test tests/infra/folder-layout.test.mjs` | 0 | **13/13 pass** (0 fail, 0 skipped) |
| `node infra/scripts/gates/boundaries.mjs` | 0 | Boundary gate passed (724 internal import edges, 271 source files trên cây sạch HEAD + 5 module `.mjs` mới), 0 import cycles |
| `node infra/scripts/gates/check-doc-links.mjs docs/sql-pedagogy-59-62.md` | 0 | `All current-layout doc references resolve (1 files).` |
| Đếm tệp `.pyc` trong thư mục `workers/sql` của cây sạch | — | **0 tệp** (`PYTHONDONTWRITEBYTECODE=1` và `-B` được truyền mọi lượt spawn Python) |

Thư mục cây sạch và junction `node_modules` được **giữ nguyên không xóa** (tuân thủ cấm `Remove-Item -Recurse` trên thư mục có junction). Trên working tree chính sau khi chạy xong các lượt test trên cũng xác minh `git status --short -- workers/sql` rỗng và `docker ps -a` lọc nhãn `sql-slot` không có container nào từ run này.

## 9. Đề xuất tick / giữ mở từng dòng checklist Phase 59–62

Nguyên tắc: các mục chứng minh bằng mô hình domain offline + comparator Python thật + engine Docker thật được đề xuất tick cho phần mô hình/dữ liệu; các mục yêu cầu **ngườI học giải thích**, **học viên tự chọn/dự đoán trên giao diện thật**, **UI/giao diện thật** chưa được kiểm bằng ngườI thật hay trình duyệt DOM thật nên **giữ mở** và đánh dấu `NOT_RUN`. Controller quyết định tick cuối cùng trên checklist tracked (bản thân subagent này không sửa file checklist).

### Phase 59 (checklist phase 59)

| Vị trí dòng checklist | Đề xuất | Căn cứ / phần còn thiếu |
|---|---|---|
| Dòng 16: Dùng bảng nhỏ hai tên Bút khác ID. Cho chọn cột trước, sau đó lọc hàng theo trạng thái paid | Đề xuất tick (mức model) | Pipeline `projection-first` chạy thật có bảng trung gian/nhãn/số dòng-số cột; `SELECT` và `WHERE status='paid'` đã chạy trên cả PG17 lẫn MySQL 8.4 |
| Dòng 17: Dự đoán số hàng và số cột, so bảng kết quả giữ duplicate. Chuyển từ thẻ trực quan sang tự viết truy vấn | Đề xuất tick (mức model) hoặc giữ mở nếu yêu cầu click UI thật | `selectWithPredictionFlow` kiểm dự đoán hàng/cột thật, `buildTransferLesson` + parser SQL tự viết chạy đúng; thao tác chuyển thẻ trên DOM trình duyệt là `NOT_RUN` |
| Dòng 18: NgườI học giải thích được vì sao ẩn ID không làm mất dòng và khi nào WHERE làm giảm số hàng | **Giữ mở** | Cần ngườI học thật giải thích; mới chỉ có model và giải thích mẫu (`NOT_RUN` học viên thật) |
| Dòng 26: Tô dòng qua điều kiện rồi ẩn cột không chọn, số dòng mỗi bước, DISTINCT sau dự đoán | Đề xuất tick (mức model) | `steps` ghi `rowCount`/`columnCount` từng bước, `distinct` chỉ áp dụng khi được bật sau dự đoán, đã chạy cả hai dialect |
| Dòng 27: TC-59 · 3 dòng chiếu tên, 2 với DISTINCT, đảo đầu vào không đổi số lần xuất hiện | Đề xuất tick | Model + 4 hoán vị đầu vào + probe thật trên cả PG17 và MySQL 8.4 đều đạt |
| Dòng 28: Bàn giao bằng chứng — Bảng trung gian trước sau, bài chuyển giao đổi cột, kiểm cả hai dialect | Đề xuất tick (bằng chứng model + hai dialect) | Có đầy đủ bảng trước/sau, bài chuyển giao `name`→`price` và kết quả hai engine thật |

### Phase 60 (checklist phase 60)

| Vị trí dòng checklist | Đề xuất | Căn cứ / phần còn thiếu |
|---|---|---|
| Dòng 16: Khóa màu kèm ký hiệu ghép khách-đơn; thử nhiều đơn, không đơn, chỉ đơn pending | Đề xuất tick (mức model) | Mỗi khách có màu + symbol (●/▲/■) + textLabel; phủ A nhiều đơn, B chỉ pending, C không đơn; không dùng màu một mình |
| Dòng 17: So lọc ON và sau JOIN, đánh dấu hàng bổ sung NULL, tổng hợp đúng cấp cửa hàng | Đề xuất tick (mức model) | `nullExtended` trên từng dòng, so ON/WHERE 4 vs 2 thật trên hai engine; hàm `aggregateByStore` gom đúng cột cửa hàng |
| Dòng 18: Học viên dự đoán số hàng trước GROUP BY, phát hiện doanh thu nhân đôi và giải thích mất khách chưa mua | **Giữ mở** | Cần học viên thật thực hiện/dự đoán/giải thích (`NOT_RUN` học viên thật); model đã tính đúng 4/2, 2/0/0 và doanh thu 250→650 |
| Dòng 26: Tạo A 2 đơn trả, B 1 chờ, C không đơn; chuyển paid từ ON xuống WHERE, giải thích dòng NULL | Đề xuất tick | Fixture đúng A/B/C; kết quả 4 và 2 kiểm chứng cả model lẫn hai engine thật; giải thích UNKNOWN của NULL được tính bằng truth table |
| Dòng 27: TC-60 · ON 4 dòng, WHERE 2 dòng, COUNT(order_id) A,B,C = 2,0,0 ở ON | Đề xuất tick | Khớp chính xác cả offline lẫn PG 17.12 / MySQL 8.4.13 thật |
| Dòng 28: Bàn giao bằng chứng — Sơ đồ ghép có nhãn văn bản, kết quả trung gian theo khách, lỗi cộng trùng sau JOIN | Đề xuất tick (bằng chứng model) | `buildJoinDiagram` có nhãn văn bản/ký hiệu, `perCustomerOn` theo từng khách, `analyzeCardinalityExplosion` tính cả 1:N và M:N từ bảng mẫu; chưa render UI trình duyệt (`NOT_RUN` phần hình ảnh UI) |

### Phase 61 (checklist phase 61)

| Vị trí dòng checklist | Đề xuất | Căn cứ / phần còn thiếu |
|---|---|---|
| Dòng 16: So COUNT sao với đếm cột nullable, tách đồng hạng khỏi vị trí, thêm ngày thiếu phân biệt ba hàng với ba ngày | Đề xuất tick (mức model) | 3 bảng độc lập trong model; `COUNT` 3/2, `RANK`/`ROW_NUMBER` và `ROWS` 3 hàng vs `RANGE` 1 hàng đều kiểm thật trên cả hai dialect |
| Dòng 17: Cho thay mốc thờI gian, thứ tự phụ, giá trị NULL; kiểm biên đầu cuối, số lẻ chẵn khi tính trung vị | Đề xuất tick (mức model) | Tham số `targetDay`/`precedingDays`/`precedingRows`/`direction` thay đổi được và test chạy giá trị khác mặc định; kiểm `clipped-at-start`, biên đóng `RANGE`, median lẻ/chẵn/NULL |
| Dòng 18: NgườI học tự chọn khung cửa sổ đúng và giải thích giá trị thiếu khác 0. Hai dialect có ví dụ hợp lệ | **Giữ mở** | Hai dialect đã có ví dụ hợp lệ chạy thật PASS, nhưng "NgườI học tự chọn và giải thích" chưa kiểm ngườI thật (`NOT_RUN`) |
| Dòng 26: Ba bảng nhỏ độc lập so COUNT, RANK, khung cửa sổ; thứ tự phụ ổn định không phá đồng hạng | Đề xuất tick (mức model) | Ba fixture độc lập; RANK vẫn `[1,1,3]` khi dùng tie-breaker ở tầng trình bày/`ROW_NUMBER`, kèm ghi chú trung thực về RANK khi đưa tie-breaker vào OVER |
| Dòng 27: TC-61 · `[10,NULL,10]` COUNT 3/2; ngày 1,2,5 cho 3 hàng gần nhất và 1 hàng trong ngày 3–5 | Đề xuất tick | Khớp chính xác model và cả hai engine Docker thật |
| Dòng 28: Bàn giao bằng chứng — Bảng kỳ vọng tách theo dialect, múi giờ, đồng hạng | Đề xuất tick (mức model + dialect đã đo) | Bảng kỳ vọng theo dialect ở mục 5–7; xử lý múi giờ thiếu bằng `timezoneRequired`/`unverifiedTimezone`; cách xử lý đồng hạng rõ ràng |

### Phase 62 (checklist phase 62)

| Vị trí dòng checklist | Đề xuất | Căn cứ / phần còn thiếu |
|---|---|---|
| Dòng 16: Định nghĩa thứ tự cột, kiểu số, số lần xuất hiện và ràng buộc thứ tự theo đề; phân biệt lỗi thực thi với sai bảng | Đề xuất tick (mức model + parity Python) | Đã mirror `Comparison`/`Limits`/`parse_table`/`compare`, phân biệt `SE`/`RE`/`TLE`/`OLE` (execution error, không có bảng chấm) với `WA` sai bảng; parity 194/194 |
| Dòng 17: Đảo hàng, bỏ dòng trùng, đổi kiểu, giới hạn hàng hiển thị; đối chiếu bảng đầy đủ worker trước khi rút gọn | Đề xuất tick (mức model + comparator Python) | Ca 120 dòng chứng minh full bảng chấm `WA` trùng Python dù preview chỉ 5 dòng khớp (`preview.truncated = true`); đảo hàng bag/ordered và bỏ trùng đã parity với Python |
| Dòng 18: UI giải thích sai lệch trên dữ liệu công khai, khớp comparator cho cả PostgreSQL và MySQL | **Giữ mở** | Model feedback public khớp comparator và dữ liệu công khai đã chứng minh; **UI trình duyệt thật (DOM/render)** chưa kiểm (`NOT_RUN` giao diện thật) |
| Dòng 26: Chuẩn hóa theo schema bài; so tuần tự khi yêu cầu thứ tự; bộ đếm tuple có kiểu khi bỏ thứ tự; giới hạn ví dụ sai công khai | Đề xuất tick | Chế độ `bag` lấy từ `comparison.mode` thật của manifest; `ordered` dùng khi bài yêu cầu thứ tự; `Counter`/BigInt key tuple có kiểu; `maxMismatchExamples` cắt ví dụ công khai đã test |
| Dòng 27: TC-62 · Đảo 2 dòng chỉ đạt ở bài cho phép, xóa dòng trùng trượt, NULL khác chuỗi rỗng; cả 4 quyết định khớp hợp đồng | Đề xuất tick | Cả 4 quyết định được kiểm qua model JS **và** gọi trực tiếp Python `compare()` trong cùng test mặc định, kết quả khớp 4/4 |
| Dòng 28: Bàn giao bằng chứng — Biên bản so sánh hai dialect, lý do sai theo loại và giao diện không chứa dòng riêng | **Giữ mở** (phần "giao diện") | Biên bản hai dialect và `mismatchCategory` + kiểm 0 marker lọt qua feedback hidden đều PASS ở mức model; thành phần "giao diện" thật trên trình duyệt chưa kiểm (`NOT_RUN`). Nếu controller tách mục này theo bằng chứng dữ liệu thì có thể tick phần model và mở issue UI riêng |

## 10. Phạm vi `NOT_RUN` trung thực và giới hạn

| Hạng mục chưa chạy / không chạy | Trạng thái | Lý do và cách hiểu đúng bằng chứng |
|---|---|---|
| Giao diện web thật (render DOM, click thẻ, hiển thị bảng trung gian/sơ đồ trong trình duyệt) | NOT_RUN | Bản kiểm chỉ chạy module domain `.mjs` thuần và test Node; không mở trình duyệt, không chụp màn hình, không sửa `apps/web/src/features/**` hay components |
| NgườI học thật giải thích, tự dự đoán, tự chọn khung cửa sổ, phát hiện doanh thu nhân đôi | NOT_RUN | Cần phiên kiểm với ngườI dùng thật; các chuỗi giải thích trong model chỉ là nội dung giảng mẫu, không phải bằng chứng năng lực học viên |
| Pipeline chấm đầy đủ `execute_job` + `validate_sql` AST policy của SQL worker trên các fixture TC-59..61 | NOT_RUN | Các probe Docker dùng `Slot` + native driver cursor trực tiếp để đo ngữ nghĩa engine mà không lệ thuộc các sửa đổi chưa commit vào `policy.py`/`executor.py`/`slots.py` của agent khác. Phần comparator đã chạy trực tiếp hàm `compare()` thật của Python (194/194). `execute_job` trên 32 màn hiện có thuộc phạm vi TC-63 riêng |
| Chạy SQL probe của chúng tôi dưới quyền `codenavi_candidate` (non-superuser, read-only transaction) | NOT_RUN | Probe chạy bằng tài khoản bootstrap admin trên `Slot` dùng-một-lần để tự tạo bảng và chạy cả DDL/DML lẫn SELECT trong một slot ngắn hạn |
| Chuẩn hóa tên múi giờ IANA tùy ý (ví dụ múi giờ có DST) khi offline không có tz database | NOT_RUN (cố ý chặn an toàn) | Hàm trả `timezoneRequired: true, unverifiedTimezone: true` thay vì đoán offset; chỉ chuyển đổi khi có offset inline hoặc offset cố định tường minh |
| Suy đoán lineage cho câu SQL tự do của ngườI dùng | NOT_RUN (thiết kế từ chối) | Chỉ phục vụ catalog công khai khai báo sẵn; mọi query ngoài catalog trả `lineageUnavailable: true` |
| Gọi Spring v1 adapter / API HTTP judge thật / G6 certification | NOT_RUN | Nằm ngoài phạm vi TC-59..TC-62 và không được phép chạm cổng dịch vụ khác hay các tiến trình của session song song |
