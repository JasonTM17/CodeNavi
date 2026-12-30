<!-- layout: historical -->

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
| `IFNULL` | `RE / SQL_FUNCTION_DIALECT_UNSUPPORTED` (chặn ngay ở policy, không mở Slot; lịch sử trước sửa là `RE / SQL_EXECUTION_ERROR` từ server `42883`) | `AC` | Policy PG từ chối sớm hàm MySQL-specific `IFNULL` ở tầng token; `COALESCE` chuẩn SQL chạy cả hai (xem mục 6) |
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

Ghi chú đo lường: `prepareMs` ở bảng trên (số đo bên ngoài bằng `time.perf_counter()` lúc chạy TC-49 ban đầu) bao gồm `Slot.__enter__` + chờ DB sẵn sàng + `provision` dataset — MySQL khởi tạo `mysqld` lần đầu lâu hơn PG nhiều. Sau lượt sửa các lỗi §6.1–6.4, `timingMs` nội bộ của `executor.py` đã bổ sung khoá `cleanup` (chỉ đo `Slot.__exit__`), đo `prepare` (`driver.provision`) và `query` (`driver.execute`) bằng `try/finally` nên vẫn ghi thờI gian thực tế khi driver throw; thờI gian tạo container trong `Slot.__enter__` vẫn nằm ngoài `prepare` và chỉ nằm trong `total`. Các file JSON lưu lịch sử `run1`/`run2` là evidence thờI điểm trước sửa (chưa có `timingMs.cleanup`, query lỗi giữ 0); JSON chạy lại sau sửa đã có `cleanup` (ví dụ `ifnull_native_idiom` trên MySQL `query=78ms`, `cleanup=579ms`; trên PG bị chặn ở policy nên `prepare=query=cleanup=0`).

## 6. Phát hiện hạn chế / lỗi thật trong `workers/sql` (mục 1–4 đã sửa; mục 5 giữ mở)

Các điểm 1–4 dưới đây được phát hiện từ chạy thật TC-49 và **đã được sửa hẹp kèm regression test fail-trước/pass-sau** trong `tests/sql/test_sql_defect_regressions.py` (log fail-trước lưu tại thư mục evidence gitignored của Phase 49, tên tệp *sql-defect-regressions-fail-before.log* — 5/5 unit test phần A fail trên code cũ). Mục 5 là giới hạn topology host Windows, **không sửa** và giữ mở:

1. **[ĐÃ SỬA] Tràn tmpfs `/tmp` và giới hạn file descriptor bị đổ lỗi học viên (`RE`)**: nguyên nhân cũ là `/tmp` tmpfs hardcode 64 MiB (`slots.py`) và MySQL `errno 28`/`24` (kể cả server code `3`/`1` với thông điệp `OS errno 28`/`24`) rơi vào fallback `SQL_EXECUTION_ERROR` (`RE`), PG SQLSTATE `53100` (`disk_full`) cũng thành `RE`. Đã sửa:
   - `slots.py`: thêm `SlotConfig.tmpfs_bytes: int = 64*1024*1024` (field cuối, mặc định bảo toàn 64 MiB, test có thể chỉnh nhỏ như 16 MiB); tách `_base_create_args` dùng `size={self.tmpfs_bytes}` cho `/tmp` và giữ nguyên cờ bảo mật.
   - `drivers/mysql.py`: map `errno 28` / `OS errno 28` → `SQL_DISK_SPACE_EXHAUSTED` (`SE`), `errno 24` / `OS errno 24` → `SQL_FILE_DESCRIPTOR_LIMIT` (`SE`), không lộ chuỗi lỗi driver. Lưu ý probe thật cho thấy MySQL 8.4 trả PyMySQL error code `3` kèm `OS errno 28` (không phải `args[0] == 28`), nên mapper kiểm cả hai.
   - `drivers/postgresql.py`: map `sqlstate == "53100"` → `SQL_DISK_SPACE_EXHAUSTED` (`SE`) trước nhánh `OperationalError` (vì `psycopg.errors.DiskFull` cũng là `OperationalError`).
   - Hệ quả `certification/integration.py` (query busy `COUNT(*) CROSS JOIN`): hàm này tự bắt `JudgeError` quanh `driver.execute` nên không crash chương trình; nếu query chạm tràn tmpfs trước ngưỡng timeout trên MySQL thì mã bắt được giờ là `SQL_DISK_SPACE_EXHAUSTED` (vẫn lệch kỳ vọng timeout của gate đó nếu dùng tmpfs quá nhỏ — `run_native` mặc định 64 MiB không nằm trong bộ test mặc định và chưa chạy lại riêng trong lượt sửa này).
2. **[ĐÃ SỬA] Nhãn `SQL_QUERY_TIMEOUT` bị hardcode cho cả timeout lúc `provision`** (`drivers/common.py`): `guarded` thêm tham số keyword mặc định `timeout_code: str = "SQL_QUERY_TIMEOUT"`. Cả `mysql.py` và `postgresql.py` `provision` truyền `timeout_code="FIXTURE_PREPARATION_TIMEOUT"` → timeout khi chuẩn bị fixture trả `SE / FIXTURE_PREPARATION_TIMEOUT` thay vì `TLE / SQL_QUERY_TIMEOUT`. `CANCELED` giữ nguyên `SE` + `lifecycle='canceled'`.
3. **[ĐÃ SỬA] `timingMs` thiếu `cleanup` và `query`/`prepare` giữ 0 khi driver throw** (`executor.py`): `timingMs` khởi tạo thêm `"cleanup": 0`; `_timed_slot` đo `Slot.__exit__` và cộng `timingMs["cleanup"]` cả khi thành công lẫn ném lỗi; `prepare` và `query` đo bằng `try/finally`. `timeMs` vẫn bằng `timingMs["query"]`.
4. **[ĐÃ SỬA] `IFNULL` lọt `validate_sql` của PG rồi mới lỗi ở server**: `policy.py` chọn chính sách từ chối sớm nhất quán (không transpile). Khi `dialect == "postgresql"`, token `VAR` có giá trị `IFNULL` (không phân biệt hoa thường) theo sau bởi `(` bị raise `PolicyError("SQL_FUNCTION_DIALECT_UNSUPPORTED")` (`RE`) ngay trong parser subprocess — trước khi mở Slot. Literal chuỗi `'IFNULL(...)'` và cột quoted `"IFNULL"` không bị chặn; `COALESCE` pass cả hai; `IFNULL` trên MySQL tiếp tục `AC / ACCEPTED`. Đã cập nhật `tests/sql/test_tc49_single_use_integration.py` (assert IFNULL PG `RE / SQL_FUNCTION_DIALECT_UNSUPPORTED` và policy unit tương ứng).
5. **MỞ — giữ nguyên [Khác biệt topology Windows host]: Trên Windows host slot chạy bridge + loopback TCP cổng ngẫu nhiên** (`slots.py`): `isolation_evidence().productionIsolationEvidence` trả `false` — khác topology production Linux (`--network none` + Unix socket). Đây là cơ chế phát hiện môi trường Windows của chính worker, không phải lỗi bịa giấu; bằng chứng Windows ở đây không được dùng để thay bằng chứng production Linux.

Nhánh quarantine khi `docker rm` thật thất bại (`slots.py` — ghi `state='quarantined'`, giữ thư mục và raise `SLOT_CLEANUP_FAILED` → `SE` không gắn `lifecycle='canceled'`) vẫn mới kiểm bằng đọc code và unit test mock; chưa giả lỗi daemon Docker thật để ép nhánh này (`NOT_RUN` live fault).

## 7. Lệnh chạy lại và hành vi mặc định của bộ test

Mặc định chạy `npm run test:sql` (không bật cờ Docker): đếm thực tế sau khi thêm `tests/sql/test_sql_defect_regressions.py` là **107 tests**, `OK (skipped=8)`, exit `0` — 8 test bị skip đều là integration Docker opt-in (4 của TC-49, 1 của TC-63, 3 test Docker mới gated bằng `CODENAVI_SQL_FIX_DOCKER`), còn cả 5 unit test mới của file regression đều chạy thật không skip. (Trước lượt sửa và trước TC-63 là 92 tests / 4 skip; sau TC-63 commit `851ae07` là 99 tests / 5 skip.)

Chạy opt-in regression sửa lỗi trên Docker thật (PowerShell):

```powershell
$env:CODENAVI_SQL_FIX_DOCKER = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONPATH = 'workers/sql/src'
& workers/sql/.venv/Scripts/python.exe -m unittest discover -s tests/sql -p 'test_sql_defect_regressions.py' -v
```

Lượt chạy thật lệnh trên sau khi sửa: **8/8 pass, 0 skipped, 0 fail** (~22.4s, gồm MySQL 8.4 thật tràn `/tmp` 16 MiB bị map `SE / SQL_DISK_SPACE_EXHAUSTED`, PG `IFNULL` bị chặn với 0 Slot được tạo, và `COALESCE` PG / `IFNULL` MySQL chạy thật `AC / ACCEPTED`).

Khi chạy kiểm chứng thật TC-49 (PowerShell):

```powershell
$env:CODENAVI_SQL_TC49_DOCKER = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:CODENAVI_SQL_SLOT_ROOT = Join-Path $env:TEMP ('cn-tc49-slots-' + [guid]::NewGuid().ToString('N'))
$env:PYTHONPATH = 'workers/sql/src'
& workers/sql/.venv/Scripts/python.exe -m unittest discover -s tests/sql -p 'test_tc49_*.py' -v
```

Lượt chạy thật TC-49 có **7/7 test pass, 0 skipped, 0 fail** (~3–4 phút tùy thờI gian khởi tạo MySQL trên Docker Desktop; lượt chạy lại ngay sau lượt sửa lỗi mục 6 đạt 7/7 pass, 0 skipped trong ~157.5s).

## 8. Phạm vi chưa chạy (`NOT_RUN`)

- **Topology Linux production thật** (`NOT_RUN_EXTERNAL_SANDBOX`): slot chạy `--network none` với kết nối Unix socket và rootless Docker/containerd trên máy chủ Linux bare-metal (hiện mới chạy trên Docker Desktop Windows với loopback TCP `productionIsolationEvidence=false` — lỗi mục 6.5 giữ mở).
- **Spring worker poll/claim và HTTP `/v1/cancel`** tới SQL worker qua socket/HTTP thật — test hủy qua chính `threading.Event` mà `transport/server.py` sử dụng, chưa qua Spring.
- **Chứng nhận G6 / Phase 52**: chưa đạt; các bài SQL trong README curriculum vẫn giữ nhãn `draft` (TC-63 mới đạt 58/64 cặp certified trên hai dialect, chưa phải cổng G6 64/64 đầy đủ).
- Nhánh quarantine do lỗi `docker rm` thật hoặc bịa nhãn container trên daemon thật (`NOT_RUN` live fault — không mock Docker daemon).
