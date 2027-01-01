# Bằng chứng TC-63 — Duyệt 32 màn SQL trên PostgreSQL 17 và MySQL 8.4 thật

Ngày kiểm chứng: 2026-12-28 (môi trường Windows, Docker Desktop Linux engine, Python 3.12 từ venv của SQL worker).

## 1. Trạng thái tổng thể và phân định phạm vi

- **Bộ test, cổng kiểm soát và hygiene Docker: PASS.** Cả chế độ mặc định và opt-in thật `CODENAVI_SQL_TC63_DOCKER=1` đều exit 0; opt-in chạy **7 test, 0 skipped, 0 failed**, wall **204.543 giây** (dưới ngưỡng 480 giây).
- **Kết quả chứng nhận nội dung bộ bài: FAIL nếu tiêu chí là đủ 64/64 cặp được chứng nhận — con số thật là 58/64 cặp `certified=True` (PG 30/32, MySQL 28/32).** Bộ test không ép `certifiedCount == 64`; nó chứng minh cổng chặn đúng từng cặp và ghi lại đúng kết quả engine.
- Oracle reference đạt AC trên **62/64 cặp** (`oracleAC = 62/64`; từng bộ dữ liệu: **270 AC / 10 WA** trên tổng **280 bộ** chạy thật). Cả **280/280 bộ dữ liệu** (140 mỗi dialect, gồm 32 public + 108 hidden mỗi dialect) đều được chạy cho oracle — không bỏ sót bộ nào.
- Mutant: chạy **64/64 mutant sẵn có** (mỗi manifest chỉ chứa **1** mutant mỗi dialect, nên `mutantsRun = mutantsTotal = 1` trên mỗi cặp; không có mutant thứ hai trong manifest). Phân bố verdict: **WA = 60, AC (lọt qua sai) = 3, RE = 1, CE = 0, TLE/OLE/SE khác = 0** (PG: WA 30 / AC 1 / RE 1; MySQL: WA 30 / AC 2).
- Cổng chứng nhận chặn đúng cặp và không lan sang cặp anh em: 3 lượt mutant `AC` lọt đều bị chặn với `blockReason="WRONG_VARIANT_PASSED"`; cặp `22` và `32` trên PostgreSQL vẫn `certified=True` dù cùng bài đó trên MySQL bị chặn; cặp anh em cùng bài trên engine còn lại không bị ảnh hưởng. Không sửa bất kỳ oracle, expected hay manifest nào để khớp engine.

Các phần **đã chạy thật** so với **NOT_RUN**:

| Hạng mục | Trạng thái | Phạm vi / bằng chứng |
|---|---|---|
| 64 cặp `(levelId, dialect)` trên PG 17 và MySQL 8.4 thật | PASS thực thi (64/64 executed) | 64 `Slot` container dùng-một-lần, không tái dùng slot giữa bài hay giữa dialect; `len(set(containerIds)) = 64`; mọi `tcpPort` là cổng loopback ngẫu nhiên, không cái nào trùng 8888 |
| Reference trên mọi bộ dữ liệu (public + hidden) | PASS thực thi (280/280 bộ) | 280 kết quả verdict oracle thật: 270 `AC`, 10 `WA` (`comparisonReasonCode = COLUMN_TYPE_MISMATCH` ở 10 bộ của bài 22 và 32 trên MySQL) |
| Mutant theo manifest | PASS thực thi (64/64 mutant) | Chạy hết toàn bộ mutant có trong manifest (1/dialect/bài), mỗi lượt chạy dataset trên fixture vừa nạp lại sạch và dừng mutant ở lần lỗi non-AC đầu tiên đúng ngữ nghĩa submit |
| Kiểm chéo pipeline nguyên bản `execute_job` | PASS (AC 4/4 trên cả hai engine) | Chạy `manifest_job(..., purpose="submit")` + `execute_job` thật cho bài `01-paid-orders` (level `21`) trên cả PG và MySQL; trùng khớp oracle AC của vòng lặp tối ưu. Chạy kiểm chéo bổ sung thật trên các cặp lỗi (mục 5) cũng xác nhận cùng verdict |
| Cổng chặn mutant lọt đúng cặp, không sửa kỳ vọng | PASS | Unit test thuần + chứng cứ live: 3 lượt mutant `AC` bị chặn `WRONG_VARIANT_PASSED`, không lan sang cặp cùng bài ở dialect khác |
| Mô hình giữ nháp khi đổi dialect | PASS ở mức client-side state model | Hàm/lớp pure trong test kiểm nháp tách biệt theo `(levelId, dialect)` và không tự chạy engine ngầm (`implicit_runs == 0`); **UI web thật `NOT_RUN`** |
| Spring `v1` submit/poll adapter nối vào SQL worker | NOT_RUN | Adapter Spring `v1` chưa nối vào SQL worker; bản kiểm này gọi trực tiếp driver/executor của `workers/sql` |
| Topology Linux bare-metal `--network none` + Unix socket | NOT_RUN | Trên Windows `Slot` dùng `bridge` + `loopback-tcp` và cả 64 lần đo `slot.isolation_evidence()` đều có `productionIsolationEvidence = False` (đúng thiết kế hiện tại của `slots.py`) |
| Chứng nhận G6 (`npm run certify:sql:local`) và tập 272 khóa của Phase 52 trên target chấm độc lập | NOT_RUN | Script `infra/scripts/certify/certify-local-sql.mjs` đọc `.env` (bị luật cấm tuyệt đối chạm) và thoát mã 2 `BLOCKED` trên Windows vì yêu cầu host Linux bind-mount cùng clean commit. Không chạy script này |
| Gỡ nhãn `draft` trên 32 README SQL | NOT_RUN (cố ý không gỡ) | Cả **32/32 README** còn chuỗi `draft` (case-insensitive). Không sửa README và nội dung cũng mới chỉ chứng nhận 58/64 cặp (chưa đủ điều kiện 64/64 của plan) |

## 2. Thông tin chung theo engine (đo trên slot thật)

| Thuộc tính | PostgreSQL | MySQL |
|---|---|---|
| Image pin digest | Suy ra từ `infra/docker/images.lock.json` (`CODENAVI_SQL_SANDBOX_PG_IMAGE` = `postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`) | Suy ra từ lock (`CODENAVI_SQL_SANDBOX_MYSQL_IMAGE` = `mysql:8.4@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00`) |
| `serverVersion` từ `driver.provision` | `17.12 (Debian 17.12-1.pgdg13+1)` (phiên bản ngắn `17.12`) | `8.4.13` |
| Driver version (`provision` trả về) | `psycopg 3.3.9` | `PyMySQL 1.2.4` |
| Collation DB (`datcollate` / `@@collation_database`) | `en_US.utf8` (ctype `en_US.utf8`) | `utf8mb4_0900_bin` (server `utf8mb4_0900_bin`, charset `utf8mb4`, kết nối candidate `utf8mb4_0900_bin`) |
| Timezone | session admin `Etc/UTC`, role candidate `UTC`, `search_path` candidate `pg_catalog, exercise` | `@@time_zone` server/root `+00:00`, candidate `+00:00`; `driver.execute` set `+00:00` (`candidateExecuteTimeZone = +00:00`) |
| Kiểu so sánh (`comparison`) | `bag` 32/32, tolerance 0, không ép tên cột (`checkColumnNames=false`, `matchColumnsByName=false`) | `bag` 32/32, tolerance 0, cùng cấu hình |
| Cách ly đo được (`isolationEvidence`) | `bridge` + `loopback-tcp`, `productionIsolationEvidence=False` (32/32) | `bridge` + `loopback-tcp`, `productionIsolationEvidence=False` (32/32) |
| Số cặp certified / tổng | 30/32 | 28/32 |
| Số cặp oracle AC toàn bộ bộ dữ liệu / tổng | 32/32 (140/140 bộ AC) | 30/32 (130/140 bộ AC) |
| Phân bố verdict mutant | WA 30, AC 1, RE 1 trên 32 chạy (32 có sẵn) | WA 30, AC 2 trên 32 chạy (32 có sẵn) |

Ghi chú pin: các suite SQL và tutor-index suy ra ảnh thật từ `infra/docker/images.lock.json` qua `tests/support/docker_image_lock.py` (hàng "Image pin digest" ở trên là pin hiện hành). Lần chạy ghi trong tài liệu này (2026-12-27/28) còn dùng ảnh pre-lock `postgres:17@sha256:00bac32e…` và `mysql:8.4@sha256:40cbe63f…` — đó là quan sát lịch sử của lần đo, không phải pin hiện tại; chạy lại TC-63 trên pin hiện hành (2027-01-01, 64/64 cặp certified) báo `serverVersion` PG `17.12 (Debian 17.12-1.pgdg12+1)` và MySQL `8.4.13`.

Cột biến thể tự luyện/mutant được chạy: mỗi bài có đúng 1 chuỗi trong `mutantSolutions[dialect]` (32 chuỗi mutant mỗi dialect), nên toàn bộ **1/1 mutant mỗi cặp** được chạy (64/64 tổng cộng). Cột "Biến thể sai (mutant) đã chạy" trong bảng 32 × 2 mô tả phần SQL bị biến thể thay đổi (bỏ/thêm token so với `referenceSolutions` cùng dialect) cùng số mutant `WA`/chạy và số lọt `AC` từng dialect.

| Chỉ số mỗi lượt bộ dữ liệu oracle (ms), trung bình / p95 | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|
| prepare (nạp/reset fixture + parse oracle) | 124.5 / 254.0 | 269.8 / 389.7 |
| query (`driver.execute` thuần) | 40.0 / 50.7 | 91.0 / 144.6 |
| compare (`compare()`) | 0.1 / 0.1 | 0.1 / 0.1 |
| parse (`validate_sql` AST subprocess) | 109.7 / 488.8 | 122.7 / 601.4 |

Thời gian trung bình toàn bộ lượt đời của một cặp trên slot dùng-một-lần (bao gồm tạo/khởi động container, provision, mọi lần nạp/reset và truy vấn oracle + mutant): PG mean `4474` ms (p95 `4936` ms), MySQL mean `13788` ms (p95 `15801` ms). `parse` có p95 cao do lần đầu gặp một chuỗi SQL mới `validate_sql` phải spawn subprocess Python để phân tích AST (p50 chỉ ~1 ms nhờ cache trong process). Phương pháp p95: nội suy tuyến tính vị trí `(n-1)*0.95` trên mảng đã sort.

Kiểm chéo pipeline nguyên bản (`execute_job`, `purpose="submit"`, bài `01-paid-orders`):

| Engine | Verdict / reasonCode | Passed / total (completed) | `timingMs` (parse / prepare / query / compare / total, ms) | Wall (ms) | Khớp oracle AC của vòng lặp tối ưu |
|---|---|---|---|---|---|
| PostgreSQL 17 | AC / ACCEPTED | 4/4 (4) | 2609.0 / 5141.0 / 204.0 / 0.0 / 14859.0 | 14863.1 | True |
| MySQL 8.4 | AC / ACCEPTED | 4/4 (4) | 2578.0 / 32109.0 / 235.0 / 0.0 / 41546.0 | 41553.5 | True |

## 3. Bảng 32 × 2 (32 màn × 2 dialect)

Mỗi ô ghi `certified` của cổng, số bộ oracle `AC`/tổng bộ chạy (đã chạy 100% bộ dữ liệu mỗi bài) và số mutant `WA`/số mutant đã chạy. `rev` trong ngoặc là 12 ký tự đầu của SHA-256 (đã chuẩn hóa LF) của `manifest.json` — manifest có `contractVersion = 1` và không có trường `revision` riêng.

| Level | Slug (sha256:12 của manifest LF) | Kỹ năng (tags) / fixture | Biến thể sai (mutant) đã chạy | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|---|---|---|
| 21 | 01-paid-orders (297bd1ac0af2) | filter, null, boundary; 4 bộ (1 pub/3 hid) | thêm: AND amount > 0 | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 22 | 02-product-projection (1ae4699a67f5) | projection, duplicates; 4 bộ (1 pub/3 hid) | thêm: DISTINCT | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 23 | 03-store-revenue (f6786530b25e) | aggregate, decimal, null; 4 bộ (1 pub/3 hid) | bỏ: WHERE status = 'paid' | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 24 | 04-customers-no-orders (294bc2276de0) | anti-join, not-exists; 4 bộ (1 pub/3 hid) | bỏ: c.id); thêm: c.id AND o.status = 'paid') | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 25 | 05-count-present-values (e686aca14de5) | count, null; 4 bộ (1 pub/3 hid) | bỏ: COUNT(amount); thêm: COUNT(*) | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 26 | 06-monthly-revenue (ca159dbf701d) | dates, aggregate; 4 bộ (1 pub/3 hid) | bỏ: WHERE status='paid' | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 27 | 07-above-average-orders (425182f1de96) | subquery, average; 4 bộ (1 pub/3 hid) | bỏ: >; thêm: >= | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 28 | 08-multiple-regions (a8e8e99820c3) | distinct, group-by; 4 bộ (1 pub/3 hid) | bỏ: COUNT(DISTINCT region) COUNT(DISTINCT r...; thêm: COUNT(region) COUNT(region) | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 29 | 09-dense-sales-rank (5b5b4c80971c) | window, dense-rank, ties; 4 bộ (1 pub/3 hid) | bỏ: DENSE_RANK(); thêm: RANK() | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 30 boss | 10-latest-transaction (01bdb38175d9) | row-number, tie-breaker, bigint; 4 bộ (1 pub/3 hid) | bỏ: DESC); thêm: ASC) | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 31 | 11-running-balance (e022b1d2c938) | window, rows-frame; 4 bộ (1 pub/3 hid) | bỏ: occurred_on, id ROWS BETWEEN UNBOUNDED ...; thêm: occurred_on) | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 32 | 12-previous-calendar-month (82e99cfc3e28) | lag, missing-month; 4 bộ (1 pub/3 hid) | bỏ: CASE WHEN month_number - LAG(month_numb... | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 33 | 13-top-two-tiers (1d0fb862f007) | top-n, ties; 4 bộ (1 pub/3 hid) | bỏ: DENSE_RANK(); thêm: ROW_NUMBER() | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 34 | 14-all-required-categories (c098346380da) | division, not-exists, empty; 4 bộ (1 pub/3 hid) | bỏ: NOT EXISTS 1 FROM required_categories r...; thêm: COUNT(*) p.customer_id=c.id) = (SELECT ... | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 35 | 15-product-pairs (50f659e8fe80) | self-join, duplicates; 4 bộ (1 pub/3 hid) | bỏ: DISTINCT | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 36 | 16-inactive-accounts (bde9ffb4a1cb) | dates, outer-join, boundary; 4 bộ (1 pub/3 hid) | bỏ: >=; thêm: > | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 37 | 17-completion-rate (0377dec16e35) | ratio, decimal, zero-denominator; 4 bộ (1 pub/3 hid) | bỏ: COUNT(k.id)=0 END)*100.0/COUNT(k.id); thêm: COUNT(k.status)=0 END)*100.0/COUNT(k.st... | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 38 | 18-reused-codes (e78ab2a7b593) | having, null, collation; 4 bộ (1 pub/3 hid) | bỏ: WHERE code IS NOT NULL | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 39 | 19-bounded-hierarchy (f64a0adae2e2) | recursive-cte, bounded-recursion; 4 bộ (1 pub/3 hid) | bỏ: c.depth<3); thêm: c.depth<2) | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 40 boss | 20-combine-sources (302fc5809eea) | union-all, duplicates, null; 4 bộ (1 pub/3 hid) | bỏ: ALL | certified=True; oracle AC 4/4; mutant WA 1/1 | certified=True; oracle AC 4/4; mutant WA 1/1 |
| 80 | 21-consecutive-streak-runs (e98203d81dd4) | gaps-and-islands, window, dates; 5 bộ (1 pub/4 hid) | bỏ: DISTINCT | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 81 | 22-session-segmentation (ef40772e8d89) | sessionization, lag, timestamps; 5 bộ (1 pub/4 hid) | bỏ: >; thêm: >= | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=False (ORACLE_NOT_ACCEPTED); oracle AC 0/5 (oracle lỗi); mutant WA 1/1 |
| 82 | 23-rolling-three-day-sales (3cc706617fdf) | rolling-window, dates, self-join; 5 bộ (1 pub/4 hid) | bỏ: a.sale_date, CAST(SUM(b.amount) a JOIN ...; thêm: sale_date, CAST(SUM(amount) OVER (ORDER... | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 83 | 24-monthly-retention-cohort (1973d40bc5a9) | cohort, retention, dates; 5 bộ (1 pub/4 hid) | bỏ: DISTINCT | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 84 | 25-yoy-growth-rate (8e8c6e199c2e) | lag, yoy, zero-denominator; 5 bộ (1 pub/4 hid) | bỏ: OR prev_rev = 0 | certified=False (NO_EXPECTED_MUTANT_REJECTION); oracle AC 5/5; mutant WA 0/1 (RE) | certified=False (WRONG_VARIANT_PASSED); oracle AC 5/5; mutant WA 0/1, lọt AC 1 |
| 85 | 26-funnel-conversion-pivot (818d8d929db7) | pivot, conditional-aggregation, funnel; 5 bộ (1 pub/4 hid) | bỏ: COUNT(DISTINCT COUNT(DISTINCT COUNT(DIS...; thêm: COUNT( COUNT( COUNT( | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 86 | 27-median-order-value (b7384a5f6f4d) | median, window, statistics; 5 bộ (1 pub/4 hid) | bỏ: WHERE amount IS NOT NULL),; thêm: ), | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 87 | 28-bom-cost-rollup (8616d90822f6) | recursive-cte, bom, cost-rollup; 5 bộ (1 pub/4 hid) | bỏ: ALL | certified=False (WRONG_VARIANT_PASSED); oracle AC 5/5; mutant WA 0/1, lọt AC 1 | certified=False (WRONG_VARIANT_PASSED); oracle AC 5/5; mutant WA 0/1, lọt AC 1 |
| 88 | 29-reconciliation-discrepancies (69da43a0d19a) | reconciliation, outer-join, null; 5 bộ (1 pub/4 hid) | bỏ: COALESCE(i.amount, -999999999) COALESCE...; thêm: i.amount | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 89 | 30-top-two-per-department (d5388d899224) | window, dense-rank, top-n; 5 bộ (1 pub/4 hid) | bỏ: DENSE_RANK(); thêm: ROW_NUMBER() | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 90 | 31-first-order-share (f79cd6090298) | row-number, first-value, tie-breaker; 5 bộ (1 pub/4 hid) | bỏ: ASC); thêm: DESC) | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=True; oracle AC 5/5; mutant WA 1/1 |
| 91 boss | 32-sla-breach-minutes (0dc40a371fc9) | sla, case-when, boundary; 5 bộ (1 pub/4 hid) | bỏ: > >; thêm: >= >= | certified=True; oracle AC 5/5; mutant WA 1/1 | certified=False (ORACLE_NOT_ACCEPTED); oracle AC 0/5 (oracle lỗi); mutant WA 1/1 |

## 4. Sáu cặp chưa certified và nguyên nhân gốc đo được

Danh sách đầy đủ cũng nằm trong `livePairGateCertification` của file JSON evidence (đường dẫn ở mục 9).

| Cặp `(levelId:dialect)` | Slug | `blockReason` | Oracle (mức bộ / nguyên nhân comparator) | Mutant | Nguyên nhân gốc và cách cổng xử lý |
|---|---|---|---|---|---|
| 84:postgresql | 25-yoy-growth-rate | `NO_EXPECTED_MUTANT_REJECTION` | 5/5 `AC` | `RE` (`SQL_EXECUTION_ERROR`, lỗi tại bộ `edge-1` sau khi `sample` AC) | Mutant bỏ `OR prev_rev = 0` trong nhánh bảo vệ trước phép chia. `edge-1` có năm liền kề với `prev_rev = 0.00`: trên PG phép chia `/0` phát lỗi division by zero nên driver trả verdict `RE` thay vì `WA`. Không có mutant nào lọt thành `AC`, nhưng bài chỉ có 1 mutant nên danh sách verdict là `["RE"]`, không đủ điều kiện ít nhất 1 mutant `WA` của quy tắc chứng nhận. Cổng trả `certified=False`, `rejectionNote` giải thích loại từ chối non-WA (`RE`/`CE`) và không tính là lọt sai |
| 87:postgresql | 28-bom-cost-rollup | `WRONG_VARIANT_PASSED` | 5/5 `AC` | `AC` (lọt trên 5/5 bộ) | Mutant đổi `UNION ALL` thành `UNION` trong recursive CTE. Phép `UNION` khử trùng trên cả tuple trung gian `(part_id, mult, depth)`: cả 5 fixture không sinh hai dòng trung gian trùng tuyệt đối (các nhánh hội tụ khác `depth` hoặc hệ số `mult`, không có cạnh song song trùng cùng qty), nên hai câu cho cùng kết quả `total_cost`. Mutant sai về ý đồ học tập lọt thành đúng -> cổng chặn cặp `87:postgresql` với `WRONG_VARIANT_PASSED` |
| 81:mysql | 22-session-segmentation | `ORACLE_NOT_ACCEPTED` | 5/5 `WA` (`comparisonReasonCode = COLUMN_TYPE_MISMATCH`, mức job `reasonCode = RESULT_MISMATCH`) | `WA` (`comparisonReasonCode = COLUMN_TYPE_MISMATCH` từ bộ đầu) | `SUM(CASE WHEN ... THEN 1 ELSE 0 END)` trên MySQL 8.4 trả kiểu vật lý `DECIMAL` (`NEWDECIMAL` -> `"decimal"`), trong khi `spec.columns` và expected khai cột `session_count` kiểu `"integer"`. `compare` kiểm kiểu cột trước giá trị hàng nên mọi bộ đều `WA` `COLUMN_TYPE_MISMATCH`, kể cả bộ `edge-2` có 0 dòng. Trên PG `SUM(int4)` trả `int8` (OID 20 -> `"integer"`) nên AC 5/5. Hệ quả: mutant WA trên MySQL cũng chủ yếu do lệch kiểu cột chứ chưa chứng minh được nó bắt đúng lỗi học tập `>` thành `>=`. Cổng chặn đúng `81:mysql` (`certified=False`), không lan sang `81:postgresql` |
| 84:mysql | 25-yoy-growth-rate | `WRONG_VARIANT_PASSED` | 5/5 `AC` | `AC` (lọt trên 5/5 bộ) | Cùng mutant bỏ `OR prev_rev = 0`, nhưng trên MySQL 8.4 với `sql_mode` của slot, phép `/0` trong SELECT trả về `NULL` (kèm warning) thay vì báo lỗi. Giá trị `NULL` này trùng nhánh `THEN NULL` mà oracle kỳ vọng ở `edge-1`, nên bảng kết quả của mutant giống hệt bảng reference trên 5/5 bộ. Mutant lọt thành đúng trên MySQL -> cổng chặn riêng cặp `84:mysql` (`WRONG_VARIANT_PASSED`) |
| 87:mysql | 28-bom-cost-rollup | `WRONG_VARIANT_PASSED` | 5/5 `AC` | `AC` (lọt trên 5/5 bộ) | Cùng root cause `UNION` so với `UNION ALL` như trên PG: fixture không đủ để phân biệt hai phép hợp trên tuple trung gian. Lọt `AC` -> cổng chặn `87:mysql` |
| 91:mysql | 32-sla-breach-minutes | `ORACLE_NOT_ACCEPTED` | 5/5 `WA` (`comparisonReasonCode = COLUMN_TYPE_MISMATCH`, mức job `RESULT_MISMATCH`) | `WA` (`comparisonReasonCode = COLUMN_TYPE_MISMATCH`) | Cùng root cause `SUM(CASE...)` trả `DECIMAL` trên MySQL trong khi `spec.columns` khai `breached` là `integer` (PG `SUM` trả `bigint` -> `integer` nên PG AC 5/5 và mutant WA đúng). Cổng chặn `91:mysql`, không lan sang `91:postgresql` |

Đối chiếu thêm bằng chính `execute_job` nguyên bản (chạy bổ sung ngoài file test, cùng image pin và temp slot root riêng, dọn sạch 100% sau run) cho 6 lượt đại diện các lỗi trên — verdict trùng khớp hoàn toàn với vòng lặp tối ưu:

| Lượt kiểm `execute_job` (`purpose="submit"`) | Verdict / reasonCode từ `execute_job` | `passed` / `completedDatasets` (trên tổng bộ) | Wall thực đo |
|---|---|---|---|
| Bài 22 (`22-session-segmentation`) reference trên MySQL | `WA` / `RESULT_MISMATCH` | 0 passed; dừng sau bộ đầu (`completedDatasets=1`/5) | 13.66 s |
| Bài 32 (`32-sla-breach-minutes`) reference trên MySQL | `WA` / `RESULT_MISMATCH` | 0 passed; dừng sau bộ đầu (`completedDatasets=1`/5) | 13.47 s |
| Bài 25 mutant trên PostgreSQL | `RE` / `SQL_EXECUTION_ERROR` | 1 passed rồi lỗi ở bộ 2 (`completedDatasets=1`/5) | 9.97 s |
| Bài 25 mutant trên MySQL | `AC` / `ACCEPTED` | 5/5 (`completedDatasets=5`/5) | 51.58 s |
| Bài 28 mutant trên PostgreSQL | `AC` / `ACCEPTED` | 5/5 (`completedDatasets=5`/5) | 18.09 s |
| Bài 28 mutant trên MySQL | `AC` / `ACCEPTED` | 5/5 (`completedDatasets=5`/5) | 49.62 s |

Hướng xử lý nội dung đề xuất cho content owner (TC-63 **không tự sửa** manifest/expected):
- Bài 22 và 32 trên MySQL: thống nhất hợp đồng kiểu cột của cột đếm — hoặc `CAST(... AS SIGNED)` / tương đương trong reference SQL theo đúng dialect (đưa kiểu vật lý về integer), hoặc quyết định đổi kiểu `spec.columns` và oracle sang `decimal` nếu muốn chấp nhận kiểu trả về tự nhiên của `SUM` trên MySQL. Phải đánh giá nhất quán giữa câu đề và reference, không sửa chỉ để ép test xanh.
- Bài 25: nếu muốn mutant tạo `WA` chứ không phải `RE`/`AC`, cần mutant nhắm vào sai lệch giá trị mà cả hai engine đều biểu đạt được (ví dụ thay `NULL` mục tiêu bằng giá trị sai xác định, hoặc điều chỉnh kỳ vọng/mutant có chủ đích về lỗi chia-zero), và fixture đã có `prev_rev=0` tại `edge-1` nên bộ phân biệt đã tồn tại nhưng bị khác biệt xử lý `0/0` giữa hai engine che mất.
- Bài 28: bổ sung fixture có cấu trúc sinh ra đúng duplicate tuple `(part_id, mult, depth)` trong bước đệ quy (ví dụ hai cạnh giống hệt nhau từ cùng cha về cùng con cùng `qty` nếu schema cho phép, hoặc đổi mutant nhắm đúng lỗi BOM thực tế như thiếu `CAST`/nhầm `qty` tích lũy).

## 5. Khác biệt thực đo giữa PostgreSQL 17 và MySQL 8.4

- Không có cặp nào có hai kết quả oracle khác nhau do thứ tự hàng: tất cả 64 spec dùng `comparison.mode = "bag"` nên thứ tự dòng không ảnh hưởng kết quả chấm trừ khi thay đổi cả túi hàng.
- Collation thực tế: PG database mặc định `en_US.utf8` (`ctype` `en_US.utf8`); MySQL server/database `utf8mb4_0900_bin` (collation binary nên so sánh chuỗi phân biệt hoa/thường, tránh bẫy mặc định `*_ci` case-insensitive nêu ở Phase 59). DDL của cả 32 bài không khai `COLLATE`/`CHARACTER SET` riêng nên kế thừa mặc định DB này. Timezone candidate đều về UTC (`UTC` trên PG nhờ `ALTER ROLE ... SET timezone='UTC'`; `+00:00` trên MySQL do driver set session).
- Kiểu trả về của hàm tổng hợp `SUM` trên số nguyên là khác biệt thực đo quan trọng nhất: PG trả `bigint` (`integer` trong driver), MySQL trả `DECIMAL` (`decimal` trong driver) -> làm bài 22 và 32 oracle `WA` `COLUMN_TYPE_MISMATCH` trên MySQL dù cùng câu SQL văn bản.
- Ngữ nghĩa chia cho không: PG phát lỗi runtime (`RE` qua `SQL_EXECUTION_ERROR`), MySQL trả `NULL` trong truy vấn SELECT theo cấu hình hiện tại -> cùng một mutant bỏ guard `prev_rev=0` bị `RE` trên PG nhưng lọt `AC` trên MySQL.
- Năm bài có chuỗi `referenceSolutions` khác nhau giữa hai dialect (dịch cú pháp SQL theo ngôn ngữ engine): `16-inactive-accounts` (`DATE '...' - date` so với `DATEDIFF`), `21-consecutive-streak-runs` (`login_date - CAST(... AS INT)` so với `DATE_SUB(..., INTERVAL ... DAY)`), `22-session-segmentation` (`EXTRACT(EPOCH FROM ...)` so với `DATE_ADD(..., INTERVAL 30 MINUTE)`), `23-rolling-three-day-sales` (`a.sale_date - 2` so với `DATE_SUB`), `24-monthly-retention-cohort` (`CAST(... AS INT)` so với `CAST(... AS DECIMAL(10,0))`). Cả 5 bài đều đạt oracle `AC` trên cả hai engine.
- 27 bài còn lại dùng chung chuỗi reference cho hai engine. Kết quả mutant phân biệt engine: bài 25 (`RE` ở PG, `AC` lọt ở MySQL); bài 28 lọt `AC` ở cả hai; bài 22 và 32 đều có mutant `WA` nhưng ở PG là do sai lệch dữ liệu trả về (`WA`/`RESULT_MISMATCH`, lý do comparator cụ thể ghi ở cuối mục này) còn ở MySQL bị lệch kiểu cột che trước (`COLUMN_TYPE_MISMATCH`). Trong live evidence, mutant trên PG của bài 22 có comparator reason đầu tiên là RESULT_MISMATCH và bài 32 là RESULT_MISMATCH (mức job đều là `RESULT_MISMATCH`).

## 6. README `draft`, giấy phép và metadata campaign/revision

- README: 32/32 thư mục `content/problems/sql` có `README.md`; cả **32/32** chứa chuỗi `draft` (case-insensitive, chuỗi cuối dạng trạng thái nháp cần kiểm chứng native engine). `editorial.md` cũng có 32/32. Không file nào bị sửa (hash LF của manifest và README giữ nguyên trước/sau live run; danh sách file modified tracked trong git giữ nguyên đúng baseline trước khi subagent chạy).
- Giấy phép: cả 32 `manifest.json` SQL có `provenance.license = "AGPL-3.0-only"` (32/32). Đối chiếu đọc thử 2 bài đầu mỗi pillar khác (dùng `problem.json`, không phải `manifest.json`): algorithms (`01-warehouse-totals`, `02-delivery-windows`) và system-design (`01-viral-blog-launch`, `02-media-feed-bandwidth`) đều là `CC0-1.0` — khớp mô tả 67 bài CC0 và 32 bài SQL AGPL trong [README.md](../README.md).
- Catalog campaign: 32 thư mục `*/manifest.json` trong `content/problems/sql` (0 `problem.json`), 32 level `pillar == "sql"` trong `content/game/campaign.json` map 1–1 qua `slug`, 32 `levelId` duy nhất, tất cả `status = "published"`, `track = "sql"`, manifest `mode = "sql_query"`, `runtimes = ["postgresql", "mysql"]`, `contractVersion = 1`. Đủ 64 khóa `(levelId, dialect)` duy nhất (`32 × 2`).
- World `sql-1-analytics`: 20 level `levelId` `"21"`..`"40"`, `maxStars = 60` trên đối tượng `world` trong `campaign.json` (`20 × 3 = 60`); level object không có field `maxStars` (mang `budget` với `hard`/`silver`/`gold` đều `null`) — test kiểm đúng vị trí field thật. Boss theo `isBoss = True`: levelId `"30"` và `"40"`.
- World `sql-2-advanced`: 12 level `levelId` `"80"`..`"91"`, `maxStars = 36` trên world (`12 × 3 = 36`). Boss theo `isBoss = True`: levelId `"91"` duy nhất. Các số này trùng mô tả trong plan (`30, 40` và `91`).
- Ma trận ID / dialect / kiến thức (`tags` của manifest đối chiếu `topics` của level trong JSON evidence) / fixture / hash revision nằm ở bảng mục 3 và mục `curriculum` của JSON evidence. Phần "bản dịch" đối chiếu ở mức nội dung đề tiếng Việt trong `statement`/`README.md` và sự khác biệt cú pháp 5 bài giữa hai dialect ở mục 5; không có bản dịch SQL riêng ngoài câu reference theo dialect.

## 7. Phát hiện trong `workers/sql` và tooling (chỉ đọc, không sửa source)

1. **`run_catalog` lỗi thời với bộ 32 bài:** trong [integration.py](../workers/sql/src/codenavi_sql/certification/integration.py), hàm `run_catalog` quét `root.glob("*/manifest.json")` nhưng kết thúc bằng `if len(checks) != 20: raise AssertionError(...)` (dòng 174). Bộ SQL hiện có 32 `manifest.json` nên `run_catalog` chắc chắn fail assertion 20 sau khi đã chạy tốn kém toàn bộ 32 bài. TC-63 vì vậy không gọi `run_catalog` mà tự chạy vòng 32 bài. Ngoài ra `run_catalog` gọi reference với `purpose="validate"` (khiến các lỗi `RE`/`TLE`/`MLE`/`OLE` bị `executor.py` đổi thành `SE`) và bắt mutant phải đúng `WA` (`raise AssertionError` nếu `bad["verdict"] != "WA"`): cách viết này fail cứng trên mutant bị lọc bởi `RE` (như bài 25 trên PG) và không phân biệt được "mutant bị chặn nhưng không phải WA" với "mutant lọt thành AC" — trong khi cổng chứng nhận TC-63 phân loại rõ `WRONG_VARIANT_PASSED` so với `NO_EXPECTED_MUTANT_REJECTION`.
2. **Chi phí container khi dùng `execute_job` cho quét curriculum:** trong [executor.py](../workers/sql/src/codenavi_sql/execution/executor.py), `with Slot(...)` nằm **trong** vòng lặp `for dataset in datasets:` (dòng 102), nên mỗi dataset tạo một container mới (và `provision` lại role/grants từ đầu). Thực đo cross-check chỉ 4 bộ của một bài `01-paid-orders` đã mất `14.9` s trên PG và `41.6` s trên MySQL. Quét đầy đủ 32 bài × nhiều mutant bằng `execute_job` trực tiếp sẽ sinh hàng nghìn lượt tạo container, vượt xa ngân sách 10 phút. Cách TC-63 dùng **1 `Slot` mới cho mỗi cặp `(manifest, dialect)`** — tổng đúng 64 slot cho 64 cặp, tuyệt đối không cấp lại slot giữa bài hay giữa hai dialect — rồi dọn bằng quyền admin/author giữa các bộ dữ liệu trên chính slot đó (PG `DROP SCHEMA ... CASCADE` + tạo lại schema sở hữu bởi `codenavi_author` + grant lại; MySQL drop sạch bảng trong DB `codenavi` bằng root với FK check tắt trong lúc drop/nạp và grant lại SELECT cho candidate), luôn kiểm số bảng sau khi dọn = 0 trước khi nạp và tập tên bảng sau nạp bằng chính xác tập bảng của DDL dataset. Trước lần nạp đầu tiên của mỗi slot đều đo được `initialUserTables = 0` (64/64 slot). Mọi dataset của mutant cũng được nạp lại sạch trước khi chạy nên không nhiễm trạng thái từ lượt trước.
3. **Watchdog có thể dừng container:** `guarded` trong `workers/sql/src/codenavi_sql/execution/drivers/common.py` và nhánh vượt giới hạn kết quả trong `workers/sql/src/codenavi_sql/execution/drivers/mysql.py` gọi `slot.terminate()` khi timeout/OLE, làm container của slot dừng hẳn. Khi tái dùng slot cho nhiều truy vấn, bắt buộc chạy reference trước và dừng lượt truy vấn sau ngay khi gặp verdict non-AC kiểu watchdog nếu muốn bảo toàn slot — TC-63 chạy oracle trước, mutant sau và dừng mỗi mutant ở lần non-AC đầu tiên giống `execute_job`. Thực tế 64 mutant không phát sinh `TLE` hay `OLE` nào nên mọi slot đều chạy xong và dọn bình thường.
4. **`reasonCode` tổng hợp che mất chi tiết `COLUMN_TYPE_MISMATCH` ở dataset hidden:** `execute_job` (dòng 126) luôn ghi `reasonCode = "RESULT_MISMATCH"` cho mọi so sánh không bằng nhau, còn `publicFeedback` chỉ gắn cho dataset public. Vì bộ `edge-*` đều hidden, qua `execute_job` một mình sẽ không thấy chi tiết `COLUMN_TYPE_MISMATCH` (chỉ thấy `WA`/`RESULT_MISMATCH`). TC-63 lưu song song `reasonCode` theo hợp đồng `execute_job` và `comparisonReasonCode = comparison.reason_code` để truy nguyên nguyên nhân gốc chính xác mà vẫn tương thích hợp đồng executor.
5. **Giới hạn bằng chứng cách ly trên Windows:** `slots.py` (đọc tham chiếu [slots.py](../workers/sql/src/codenavi_sql/execution/slots.py)) trên Windows publish cổng TCP loopback ngẫu nhiên qua mạng `bridge` nên `isolation_evidence().productionIsolationEvidence` luôn `False`. Bằng chứng TC-63 này chứng minh kết quả chấm thật trên hai engine và vòng đời container dùng-một-lần sạch, không thay thế chứng nhận topology `--network none` + Unix socket trên Linux.
6. **`certify:sql:local` không chạy được trong ngữ cảnh này:** script `infra/scripts/certify/certify-local-sql.mjs` đọc file `.env` ở bước đầu (chạm vào file được bảo vệ tuyệt đối) và từ chối chạy trên `win32` với exit 2 `BLOCKED` (yêu cầu đường dẫn bind-mount chia sẻ với daemon trên host Linux, đuôi `0700` và git worktree sạch). Do đó G6 này và chứng nhận 272 khóa của Phase 52 trên môi trường độc lập phải ghi `NOT_RUN` thay vì tuyên bố đạt từ kết quả slot loopback của TC-63.

## 8. Kiểm hợp đồng thuần đã chạy (pure tests)

File test mới tests/sql/test_tc63_sql_curriculum_dual_dialect.py (không đụng test cũ) có 6 pure test và 1 live integration test trong class được trang trí bằng `@unittest.skipUnless(os.environ.get("CODENAVI_SQL_TC63_DOCKER") == "1", ...)`:

- Catalog 32 `manifest.json`, không `problem.json`, 32 level `pillar == "sql"` map 1–1 `slug`, 32 `levelId` duy nhất; world 20/12 level, `maxStars` 60/36 từ world, `isBoss` thật `30, 40` và `91`; `mode`, `runtimes`, `referenceSolutions`, `mutantSolutions` non-empty cho cả hai dialect; `SqlSpec.parse` thành công cho 64 spec.
- 64 khóa `(levelId, dialect)` duy nhất, mỗi khóa trỏ đúng 1 slug và 1 dialect thuộc `('postgresql', 'mysql')` (đối chiếu song song cả hai chiều).
- Hàm `evaluate_pair_certification(oracle_verdicts, mutant_verdicts, mutant_expected_verdict="WA")`: chỉ `True` khi oracle non-empty toàn `AC`, không có mutant nào `AC` và có ít nhất 1 mutant đạt `mutant_expected_verdict`. Bất kỳ mutant `AC` nào cũng trả `certified=False, blockReason="WRONG_VARIANT_PASSED"`. Chứng minh cặp PG 21 với `["WA", "AC"]` bị chặn `WRONG_VARIANT_PASSED` trong khi cặp MySQL 21 với `["WA", "WA"]` vẫn `certified=True`, và input oracle giữ nguyên không bị hàm sửa. Bẫy `oracle_verdicts=[]`, chứa `WA` hoặc `SE` đều bị chặn; mutant toàn `RE`/`CE` hoặc rỗng cũng `certified=False` kèm `rejectionNote` riêng về loại từ chối non-WA.
- Model trạng thái nháp `DialectDraftModel` khóa theo `(levelId, dialect)` (khởi tạo từ `starterCode` thật của manifest): viết nháp PG, đổi sang MySQL viết nháp khác, đổi lại PG lấy đúng nháp cũ không bị ghi đè; thêm level khác không lẫn nháp; đổi dialect không chạy engine ngầm. Đây là kiểm hợp đồng model client-side, UI thật `NOT_RUN`.
- Chỉ đọc README và license: 32/32 README tồn tại và còn `draft`; 32/32 license SQL `AGPL-3.0-only`; mẫu 2 bài mỗi pillar algorithms và system-design đều `CC0-1.0`; hash trước/sau không đổi.

## 9. Lệnh chạy lại chính xác (PowerShell) và kết quả đã ghi nhận

Tệp test pin sẵn hai digest image bên trong `SlotConfig`, nên chế độ opt-in chỉ cần biến `CODENAVI_SQL_TC63_DOCKER=1` (không cần đặt `CODENAVI_POSTGRES_IMAGE` hay `CODENAVI_MYSQL_IMAGE`). Mọi lệnh Python dưới đây đều đặt `PYTHONDONTWRITEBYTECODE=1` và `PYTHONPATH=workers/sql/src`.

Chế độ mặc định (không Docker, chạy toàn bộ `tests/sql`):

```powershell
Remove-Item Env:CODENAVI_SQL_TC63_DOCKER -ErrorAction SilentlyContinue
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONPATH='workers/sql/src'
& 'workers/sql/.venv/Scripts/python.exe' -m unittest discover -s tests/sql -p "test_*.py"
```

Kết quả thực tế đã chạy lệnh trên: exit `0`, `Ran 99 tests` (10.027s thời gian test, 10.630s wall PowerShell; lượt chạy lại cuối đo được cũng cùng Ran 99 / skipped 5 / exit 0), `OK (skipped=5)` — **94 pass, 5 skipped, 0 fail**. Đúng 5 skip dự kiến: **4 test** thuộc class Docker opt-in của TC-49 và **1 test** thuộc class Docker opt-in của TC-63; không có skip ngoài dự kiến. Lệnh `npm run test:sql` cũng đã chạy với cùng biến môi trường bytecode: exit `0`, `Ran 99 tests` (12.471s wall), `OK (skipped=5)` (pass 94, skipped 5, fail 0).

Chế độ opt-in thật trên PostgreSQL 17 và MySQL 8.4:

```powershell
$env:CODENAVI_SQL_TC63_DOCKER='1'
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONPATH='workers/sql/src'
& 'workers/sql/.venv/Scripts/python.exe' -m unittest discover -s tests/sql -p "test_tc63_*.py" -v
```

Kết quả thực tế lượt hoàn chỉnh chính thức sau cùng: exit `0`, `Ran 7 tests in 204.065s`, `OK` (**7 pass, 0 skipped, 0 failed**), wall PowerShell **204.543 giây** (< 480 giây). Một lượt hoàn chỉnh trước đó với cùng tập kiểm đo wall 226.291 giây (cũng dưới 480 giây).

Các cổng Node và kiểm hygiene sau chạy:

```powershell
docker ps -a --filter "name=codenavi-sql-"
node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/sql-curriculum-tc63.md
```

Kết quả hygiene sau opt-in: lọc container tên `codenavi-sql-` rỗng; 64 `containerId` duy nhất từ `slot.container_id` đều không còn trong `docker ps -aq` và `docker container inspect` trên cả 64 ID trả mã lỗi (`returncode=1`, danh sách container còn tồn tại là `[]`); container gắn nhãn `io.codenavi.managed=sql-slot` ngoài baseline = 0; thư mục root slot sau khi thoát mọi context còn 0 phần tử và toàn bộ thư mục tạm cha của slot bị xóa sau `tearDownClass` (`slotTempParentRemoved = True`, `slotRootRemoved = True`, `tearDownSafetyNetRemovals = 0`); toàn bộ 24 container có trong baseline trước run vẫn tồn tại nguyên ID và nguyên tên (trong lúc chạy có tiến trình ngoài tạo thêm container khác không thuộc `codenavi-sql-*` — những container đó của phiên khác được giữ nguyên không đụng tới). Không bao giờ chạy `docker prune` dưới mọi hình thức.

Các đường dẫn evidence (chỉ nhắc bằng chữ/fence vì thuộc thư mục bị gitignore, không dùng Markdown link):

```text
plans/261226-1624-codenavi-judge-roadmap/reports/tc-63-sql-curriculum-results.json
plans/261226-1624-codenavi-judge-roadmap/reports/phase-63-report.md
tests/sql/test_tc63_sql_curriculum_dual_dialect.py
```

## 10. Đề xuất tick checklist Phase 63 (file checklist gốc chưa sửa)

Thành phần thực hiện TC-63 không sửa `phase-63-sql-curriculum.md` hay `plan.md`. Dưới đây là đề xuất cho controller/quyền chủ phase:

- Có thể tick (kèm ghi chú phạm vi bắt buộc):
  - Dòng đối chiếu catalog/README/trạng thái xuất bản/revision và ma trận: đã đối chiếu đủ 32 slug ↔ 32 level, 20+12 world, boss, `published`, `contractVersion=1` + hash LF manifest làm định danh revision vì manifest không có trường `revision` riêng; ma trận 32×2 kèm tags, fixture, mutant và kết quả thật đã lập. Ghi rõ phần "bản dịch/tác vụ vận dụng" chỉ kiểm ở mức nội dung đề/manifest, chưa kiểm UI vận dụng.
  - Dòng `TC-63 · Đủ 64 khóa bài và dialect. Một biến thể sai lọt qua phải chặn chứng nhận đúng cặp, không sửa kỳ vọng để khớp engine.` — **chỉ ở nghĩa đặc tả cổng**: đã chạy đủ 64 khóa trên hai engine thật, chứng minh cả unit lẫn live rằng mutant lọt `AC` bị chặn đúng cặp (`WRONG_VARIANT_PASSED`) không lan sang cặp anh em và không sửa kỳ vọng. **Bắt buộc ghi kèm chú thích: kết quả chứng nhận nội dung bộ bài mới đạt 58/64 cặp (`certifiedCount=58`), không đồng nghĩa 64/64 bài đã đủ điều kiện xuất bản.** Nếu quy ước của dự án gắn dòng tick này với việc cả 64 cặp phải certified thì giữ dòng này mở — lựa chọn bảo thủ là giữ mở cho tới khi 64/64.
  - Dòng bàn giao bằng chứng "Bảng 32 × 2 gồm kết quả, phiên bản driver, collation và biến thể tự luyện": bảng 32 × 2 ở mục 3 đã có đủ bốn nhóm thông tin này từ chạy thật (kèm server version, collation và timing mean/p95 ở mục 2), ghi rõ bảng phản ánh trung thực 58/64 cặp certified thay vì bảng toàn xanh.
- Giữ mở:
  - Dòng kiểm bài tổng hợp / recursive CTE / chuỗi ngày / dữ liệu thưa / đối soát và "Thử đổi dialect khi còn nháp": các nhóm chủ đề này đã nằm trong 64 cặp chạy thật, nhưng giữ nháp mới kiểm ở model thuần (UI `NOT_RUN`) và các bài tổng hợp/BOM/đệ quy còn lỗi oracle kiểu hoặc mutant không phân biệt được trên ít nhất một engine.
  - Dòng "Đủ 32 ID và 64 tổ hợp được đối chiếu với 52, không gắn nhãn đã hỗ trợ chỉ từ manifest": mới 58/64 tổ hợp certified, và chưa chạy đối chiếu trên target chấm độc lập của Phase 52/G6 (`NOT_RUN`).
  - Dòng "Ghép mỗi bài với truy vấn đúng và biến thể sai nhắm đúng lỗi học tập...": mutant bài 25 và 28 chưa tạo được sai lệch kết quả `WA` nhắm đúng lỗi học tập (25 bị `RE` trên PG và lọt `AC` trên MySQL; 28 lọt `AC` trên cả hai), còn mutant bài 22/32 trên MySQL bị lệch kiểu `SUM` che lỗi.
  - Cổng gỡ nhãn `draft` 32 README: giữ nguyên nhãn `draft` cho cả 32 file cho tới khi có 64/64 certified thật và đủ bằng chứng Phase 52 theo điều kiện của plan.

## 11. Tài liệu và mã nguồn liên quan (đọc tham chiếu)

- [integration.py](../workers/sql/src/codenavi_sql/certification/integration.py), [executor.py](../workers/sql/src/codenavi_sql/execution/executor.py), [slots.py](../workers/sql/src/codenavi_sql/execution/slots.py)
- [postgresql.py](../workers/sql/src/codenavi_sql/execution/drivers/postgresql.py), [mysql.py](../workers/sql/src/codenavi_sql/execution/drivers/mysql.py), [comparator.py](../workers/sql/src/codenavi_sql/grading/comparator.py)
- [sql-policies.md](sql-policies.md), [README.md](../README.md)
