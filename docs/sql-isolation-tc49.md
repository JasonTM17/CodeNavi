# Kiểm chứng môi trường SQL dùng một lần trên PostgreSQL 17 và MySQL 8.4 thật (Phase 49 / TC-49)

Trạng thái: **TC-49 cốt lõi đã được chứng minh trên cả hai engine thật qua container Docker slot (`PASS`)** bằng test `tests/sql/test_tc49_single_use_integration.py` chạy trực tiếp pipeline thật của `workers/sql` (slot lifecycle, driver `psycopg`/`PyMySQL`, `policy.py`, `executor.py`, `comparator.py` — 0 mock cho DB). Chưa chứng minh Linux bare-metal topology `--network none` + Unix socket (`NOT_RUN`) và chưa ghép Spring worker HTTP transport.

## 1. Images digest-pin và hạ tầng slot

| Dialect | Image pin digest | Version server thật | Driver / Python |
|---|---|---|---|
| PostgreSQL 17 | `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` | PostgreSQL `17.12` (Debian) | `psycopg 3.3.9` trên Python 3.12 (venv `workers/sql`) |
| MySQL 8.4 | `mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` | MySQL `8.4.13` | `PyMySQL 1.2.4` |

- `preflight` của slot báo `available=True` cho cả hai dialect.
- Mỗi slot có container ID và slot UUID mới; **trước khi nạp dữ liệu, đếm số bảng user thực tế = 0**; truy vấn tìm marker dữ liệu của job kia trả **0 dòng**.
- Sau `cleanup()` (`slots.py` gọi `docker rm --force --volumes`, kiểm tra `docker ps -aq --filter name=...` rỗng rồi xóa thư mục slot trên đĩa), cả container lẫn thư mục biến mất thật.
- Hai run opt-in liên tiếp của writer (và run kiểm chứng lại của controller trên checkout sạch) đều tạo/kết thúc sạch toàn bộ slot container do mình tạo, 0 container `codenavi-sql-*` sót lại, 0 volume mới sót lại, không đụng tới bất kỳ container dự án khác trên cùng máy Docker Desktop.

## 2. Kết quả bốn kết quả chính + cô lập song song

Mỗi dialect chạy 2 job cùng tên bảng (`items`) nhưng nội dung khác nhau:

- Job 1: 2 dòng marker `job-one-*`.
- Job 2: 4 dòng marker `job-two-*` có cả giá trị `NULL` và dòng trùng (`duplicate`).

| Kết quả | Dialect | Verdict / reason | Số dòng | Marker |
|---|---|---|---:|---|
| 1 | PostgreSQL 17 | `AC / ACCEPTED` | 2 | chỉ `job-one-*` |
| 2 | PostgreSQL 17 | `AC / ACCEPTED` | 4 (gồm NULL & duplicate) | chỉ `job-two-*` |
| 3 | MySQL 8.4 | `AC / ACCEPTED` | 2 | chỉ `job-one-*` |
| 4 | MySQL 8.4 | `AC / ACCEPTED` | 4 (gồm NULL & duplicate) | chỉ `job-two-*` |

Chạy song song 2 lệnh `execute_job` thật trên 2 slot cùng lúc cũng trả `AC` cho cả hai và `publicFeedback` không chứa marker của job kia. Không bao giờ tự đổi engine (dialect) khi truy vấn của dialect gốc lỗi.

## 3. Hủy giữa lúc đọc, timeout và mất client

- **Hủy giữa lúc đọc thật** (câu `SELECT` tổng hợp trên `CROSS JOIN` 3 bảng 500 dòng qua được AST allowlist — không dùng `pg_sleep`):
  - Trước khi gọi hủy, test xác nhận truy vấn **đang active thật** trong `pg_stat_activity` (PG) và `information_schema.processlist` (MySQL).
  - Cả 2 dialect ném `JudgeError(code='CANCELED', verdict='SE')`; watchdog gọi `docker kill` container (`ExitCode=137`); sau cleanup container và thư mục slot đều bị xóa (không cấp lại làm slot bẩn).
  - Lỗi/hủy hạ tầng trả **`SE`** (`verdict='SE'`, không gán `WA` cho học viên khi hủy/treo hệ thống).
- **Timeout câu lệnh**: câu query vượt ngân sách bị cắt bằng `SQL_QUERY_TIMEOUT` / `TLE` (~2.50–2.59s) — đã xác minh live `rolconfig` của PG có `statement_timeout=2000ms` và session MySQL có `max_execution_time=2000`.
- **Hủy lúc đang tạo/provision slot**: trả `verdict='SE'`, `reasonCode='CANCELED'`, `lifecycle='canceled'`, `completedDatasets=0`. Hủy preset trước khi chạy: `CANCELED` với **0 slot được cấp**.
- **Mất client / slot quá hạn**: `reap_expired` của `slots.py` dọn thật (`removed: 1, quarantined: 0`).
- Job đối chứng chạy ngay sau các ca hủy trên slot mới → `AC`, không lẫn dòng từ phiên đã hủy.

## 4. Đối chiếu ngữ nghĩa hai dialect (đã chạy thật trên cả 2 engine)

| Ca kiểm tra | PostgreSQL 17 | MySQL 8.4 | Ghi chú policy/comparator |
|---|---|---|---|
| `COALESCE` với `NULL` | `AC` | `AC` | Chuẩn chung |
| `IFNULL` | `RE / SQL_EXECUTION_ERROR` (PG server `42883`) | `AC` | `sqlglot` parse pass trên AST nhưng policy PG chưa transpile `IFNULL` → `COALESCE` (xem mục 6) |
| `val / 2` với oracle integer `3` | `AC` (PG integer division = 3) | `WA` (`RESULT_MISMATCH` từ `COLUMN_TYPE_MISMATCH`, MySQL trả `3.5000`) | Khác biệt ngữ nghĩa chia số nguyên thật giữa 2 DB — **không bịa pass** |
| `val DIV 2` | `RE / SQL_SYNTAX_ERROR` (policy chặn trước khi cấp slot) | `AC` (3) | `sqlglot` AST policy không nhận `DIV` cho PG |
| Bag `duplicate` + `NULL` so với oracle `DISTINCT` | `equal=False` (`ROW_COUNT_MISMATCH`) — giữ đúng bag semantics | Giống PG | Đúng comparator bag vs set |
| So sánh chuỗi `'Alpha'` / collation | `en_US.utf8` (`['alpha','Alpha','Alpha','ALPHA']` cho `ORDER BY label`) | `utf8mb4_0900_bin` (`['ALPHA','Alpha','Alpha','alpha']`) | Cùng oracle chéo collation → `mismatch` thật (minh họa collation oracle phải theo dialect) |
| `COLLATE` trong câu học viên | Chặn bởi policy (`SQL_AST_NODE_NOT_ALLOWED`) | Chặn bởi policy | Ranh giới allowlist AST nhất quán |
| Decimal `1.230000` vs `1.23` (đúng giá trị số) | `AC` | `AC` | Chuẩn hóa số thập phân qua `Decimal` |
| Decimal sai lệch `0.02` dù truyền tolerance `0.01` | `equal=False` (mismatch) | `equal=False` (mismatch) | Tolerance chỉ áp cho `float`, không áp bừa cho `Decimal` (`comparator.py:36-37`) — đúng thiết kế chặn nới lỏng |

## 5. ThờI gian chuẩn bị, truy vấn, so sánh và dọn (ms)

Đo bằng `time.perf_counter()` trên 2 run độc lập (`R1` / `R2`):

| Job | Dialect | Verdict | prepareMs (R1/R2) | queryMs (R1/R2) | compareMs (R1/R2) | cleanupMs (R1/R2) |
|---|---|---|---|---|---|---|
| Job 1 | PG 17 | AC | 2225.4 / 2209.3 | 27.1 / 28.2 | 0.052 / 0.075 | 557.1 / 582.3 |
| Job 2 | PG 17 | AC | 1761.1 / 2211.2 | 32.7 / 33.0 | 0.074 / 0.076 | 637.4 / 593.3 |
| Job 1 | MySQL 8.4 | AC | 10872.8 / 10029.4 | 63.6 / 78.4 | 0.082 / 0.074 | 838.5 / 716.0 |
| Job 2 | MySQL 8.4 | AC | 9298.8 / 9436.5 | 57.3 / 61.4 | 0.090 / 0.092 | 1093.7 / 746.0 |
| Hủy giữa đọc | PG 17 | `SE/CANCELED` | 2705.0 / 3822.0 | 585.9 / 752.3 | 0.0 (`not-run` — comparator không chạy vì query bị hủy trước khi trả bảng) | 395.0 / 376.2 |
| Hủy giữa đọc | MySQL 8.4 | `SE/CANCELED` | 9032.9 / 19917.5 | 751.4 / 1488.1 | 0.0 (`not-run`) | 251.2 / 313.9 |

Ghi chú đo lường: `prepareMs` ở bảng trên bao gồm `Slot.__enter__` + chờ DB sẵn sàng + `provision` dataset — MySQL khởi tạo `mysqld` lần đầu lâu hơn PG nhiều. Đối chiếu code thật cho thấy `execute_job` `timingMs` nội bộ của `executor.py` chỉ đo các pha bên trong sau khi slot mở (không chứa `cleanup`), và khi `driver.execute` ném lỗi thì `timingMs.query` giữ 0 — JSON kết quả của test lưu **cả hai** loại số đo để không trộn lẫn định nghĩa.

## 6. Phát hiện hạn chế / lỗi thật trong `workers/sql` (chưa sửa mã nguồn ở lượt test này)

Các điểm dưới đây được phát hiện từ chạy thật hoặc đối chiếu dòng mã, ghi lại trung thực để controller và chủ `workers/sql` xử lý trong lượt sửa riêng (không giấu bằng cách chọn query né lỗi):

1. **MySQL 8.4 bị lỗi thiếu đĩa `/tmp` tmpfs bị map nhầm thành `RE / SQL_EXECUTION_ERROR` của học viên**: các câu `COUNT(*)` với cross join 3–4 bảng tạo bảng tạm tràn tmpfs `/tmp` chỉ có **64 MiB** (`slots.py:118`) và `nofile=256` (`slots.py:120`), chết sau khoảng 230–270 ms với `errno 28 (No space left on device)` hoặc `errno 24 (Too many open files)`. Bộ map lỗi MySQL (`mysql.py:123`) gom thành `SQL_EXECUTION_ERROR` → verdict `RE` thay vì lỗi tài nguyên/hạ tầng (`SE` hoặc `TLE`). Hệ quả thứ cấp: query chuẩn bị `COUNT(*) CROSS JOIN` trong `certification/integration.py:103` cũng có thể chết vì tmpfs trước khi chạm ngưỡng timeout trên MySQL. (Để không làm chậm hay làm hỏng TC-49 chính thức, các ca chính thức dùng slow query modulo/join vừa trần tmpfs đã xác minh chạy qua `pg_stat_activity`/`processlist` thật trước khi hủy.)
2. **Nhãn `SQL_QUERY_TIMEOUT` bị hardcode cho cả timeout lúc `provision`** (`common.py:42`): hàm `guarded` bọc cả `provision` ở `postgresql.py:86` và `mysql.py:56`, nên khi chuẩn bị dữ liệu quá hạn cũng bị gắn mã lỗi của truy vấn thay vì lỗi chuẩn bị/hạ tầng (code-verified; các run chính thức không vượt ngưỡng 20s).
3. **`timingMs` thiếu `cleanup` và query giữ 0 khi driver throw** (`executor.py:102-110`): đã ghi ở mục 5 — cần tách rõ thờI gian teardown và ghi nhận thờI gian query kể cả khi thất bại.
4. **`IFNULL` lọt `validate_sql` của PG rồi mới lỗi ở server** (`policy.py:4` + `postgresql.py:126`): `sqlglot` map `IFNULL` sang `Coalesce` nên policy AST cho qua, nhưng executor không transpile lại câu SQL thành `COALESCE` khi chạy trên PG → server trả lỗi `42883` bị map chung thành `SQL_EXECUTION_ERROR`. Cần quyết định rõ chính sách: transpile chuẩn xác qua sqlglot hoặc từ chối sớm nhất quán trước khi thực thi trên PG.
5. **Trên Windows host slot chạy bridge + loopback TCP cổng ngẫu nhiên** (`slots.py:109-119,195`): `isolation_evidence().productionIsolationEvidence` trả `false` — khác topology production Linux (`--network none` + Unix socket). Đây là cơ chế phát hiện môi trường Windows của chính worker, không phải lỗi bịa giấu, và bằng chứng Windows ở đây không được dùng để thay bằng chứng production Linux.

Nhánh quarantine khi `docker rm` thật thất bại (`slots.py:209-213` — ghi `state='quarantined'`, giữ thư mục và raise `SLOT_CLEANUP_FAILED` → `SE` không gắn `lifecycle='canceled'`) mới kiểm bằng đọc code; chưa giả lỗi daemon Docker thật để ép nhánh này (`NOT_RUN` live fault).

## 7. Lệnh chạy lại và hành vi mặc định của bộ test

Mặc định chạy `npm run test:sql` (không bật cờ Docker): file test thêm **3 test thuần** (validate fixture/biểu mẫu kết quả) và bỏ qua gọn **4 integration test Docker** bằng decorator `skipUnless` với lý do rõ ràng — tổng `92 tests`, `OK (skipped=4)`, exit `0`.

Khi chạy kiểm chứng thật TC-49 (PowerShell):

```powershell
$env:CODENAVI_SQL_TC49_DOCKER = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:CODENAVI_SQL_SLOT_ROOT = Join-Path $env:TEMP ('cn-tc49-slots-' + [guid]::NewGuid().ToString('N'))
$env:PYTHONPATH = 'workers/sql/src'
& workers/sql/.venv/Scripts/python.exe -m unittest discover -s tests/sql -p 'test_tc49_*.py' -v
```

Lượt chạy thật có **7/7 test pass, 0 skipped, 0 fail** (~3–4 phút tùy thờI gian khởi tạo MySQL trên Docker Desktop).

## 8. Phạm vi chưa chạy (`NOT_RUN`)

- **Topology Linux production thật**: slot chạy `--network none` với kết nối Unix socket và rootless Docker/containerd trên máy chủ Linux bare-metal (hiện mới chạy trên Docker Desktop Windows với loopback TCP `productionIsolationEvidence=false`).
- **Spring worker poll/claim và HTTP `/v1/cancel`** tới SQL worker qua socket/HTTP thật — test hủy qua chính `threading.Event` mà `transport/server.py:133-135` sử dụng, chưa qua Spring.
- Chứng nhận G6 / `SQL-001` đầy đủ và thực thi đối chiếu 64 cặp bài SQL trên engine đích.
- Nhánh quarantine do lỗi `docker rm` thật hoặc bịa nhãn container trên daemon thật (`NOT_RUN` live fault — không mock Docker daemon).
