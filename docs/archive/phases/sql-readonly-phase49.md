<!-- layout: historical -->

# Kiểm chứng quyền đọc SQL theo job, hạn mức đọc và dọn tài nguyên (Phase 49, mục 0 và 3)

Trạng thái: **PASS trong phạm vi local** — container Docker Desktop trên Windows, chỉ bind loopback `127.0.0.1` cổng ephemeral (không dùng cổng `8888`), container riêng tiền tố `codenavi-tc49ro-` được xóa bằng đúng container ID trong `finally`.

- Nhãn phạm vi: `LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_OWN_CONTAINERS`.
- Bằng chứng canonical: `infra/release/sql-readonly-phase49-evidence-v1.json` (sinh bởi `infra/release/sql-readonly-phase49-audit.mjs`).
- Test tái lập: `tests/infra/sql-readonly-phase49.test.mjs`.
- Image container: digest đọc từ `infra/docker/images.lock.json` qua `infra/release/lib/image-pins.mjs` (`CODENAVI_POSTGRES_IMAGE` = `postgres:17-bookworm`, `CODENAVI_MYSQL_IMAGE` = `mysql:8.4`); audit không hard-code digest.
- Module mới: `workers/sql/src/codenavi_sql/execution/readonly_guard.py` (chỉ thêm file mới; không sửa file `workers/sql` hiện hữu).

## 1. Tách trách nhiệm parser, policy, driver, comparator (mục 0)

Kiểm tra bằng AST import và runtime import trên đúng cây nguồn `workers/sql/src/codenavi_sql`:

| Thành phần | File | Trách nhiệm | Kiểm chứng |
|---|---|---|---|
| Parser + policy | `workers/sql/src/codenavi_sql/execution/policy.py` | Duyệt AST bằng `sqlglot`, allowlist truy vấn/author; không nối DB | `policyExportsValidateSql=true`, `policyUsesSqlglot=true`, `policyAvoidsDatabaseDriversAndComparator=true` |
| Driver PostgreSQL | `workers/sql/src/codenavi_sql/execution/drivers/postgresql.py` | `provision`, `execute` bằng `psycopg`; không dùng `sqlglot`/comparator | `driverPostgresqlExportsProvisionExecute=true`, `driverPostgresqlUsesPsycopg=true` |
| Driver MySQL | `workers/sql/src/codenavi_sql/execution/drivers/mysql.py` | `provision`, `execute` bằng `PyMySQL`; không dùng `sqlglot`/comparator | `driverMysqlExportsProvisionExecute=true`, `driverMysqlUsesPymysql=true` |
| Comparator | `workers/sql/src/codenavi_sql/grading/comparator.py` | So khớp bag/ordered, chuẩn hóa `Decimal`; không nối DB/parser | `comparatorExportsCompare=true`, `comparatorAvoidsDatabaseDriversAndSqlglot=true` |
| Điều phối | `workers/sql/src/codenavi_sql/execution/executor.py` | Gọi policy, chọn driver động theo dialect, gọi comparator, quản lý slot | `executorImportsPolicyAndComparator=true`, `executorResolvesDriverByDialectDynamically=true` |
| Slot | `workers/sql/src/codenavi_sql/execution/slots.py` | Vòng đời container dùng một lần, `Slot`, `reap_expired`, kết nối admin/bootstrap | `slotsExportsSlotAndReapExpired=true`, `slotsModuleLevelAvoidsDatabaseDrivers=true`, `slotsDriverImportsConfinedToPrivateHelpers=true`, `slotsAdminBootstrapUsesDriversLazily=true` |
| Guard đọc theo job (mới) | `workers/sql/src/codenavi_sql/execution/readonly_guard.py` | Cấp schema/role read-only theo job, hạn mức đọc, dọn tài nguyên | `readonlyGuardExports=true`, `responsibilitiesSeparated=true` |

Toàn bộ 20 cờ kiến trúc trong evidence đều `true`, gồm `driversAvoidSqlglotAndComparator=true` và ba cờ slot tách riêng phạm vi driver (`slotsModuleLevelAvoidsDatabaseDrivers`, `slotsDriverImportsConfinedToPrivateHelpers`, `slotsAdminBootstrapUsesDriversLazily`). Bộ test Python hiện hữu của `workers/sql` được chạy lại trên cây sạch trong bước kiểm chứng (xem mục 6).

## 2. Schema thử, role đọc theo job và bằng chứng quyền

`ReadonlyGuard` sinh cho mỗi job một namespace riêng từ `SHA-256(dialect + database + token + job_id)`:

- Tên schema/database: `trial_<20 hex>`; tên role/user: `codenavi_ro_<20 hex>`; mật khẩu `secrets.token_urlsafe(32)`, không xuất hiện trong `repr`, log hay ngoại lệ.
- Mỗi job nhận schema và role khác nhau; hai job có cùng bảng `items` nhưng dữ liệu marker riêng (`job-a-1..5` so với `job-b-1..5`, mỗi job 5 dòng), đọc chéo schema bị engine từ chối.
- Kết nối đọc của học viên đo bằng `current_user`/`CURRENT_USER()`: đúng role riêng của job, khác tài khoản admin (`codenavi_bootstrap` với PostgreSQL, `root` với MySQL); hai job có connection user khác nhau (`learnerConnectionUserIsPerJobRole=true`, `learnerConnectionUserDiffersFromAdmin=true`, `twoJobsConnectionUsersDiffer=true`).

Thiết lập quyền:

- **PostgreSQL 17.12**: role `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`, `search_path = trial_<hex>, pg_catalog`, `statement_timeout = 2000ms`, `lock_timeout = 250ms`, `idle_in_transaction_session_timeout = 3000ms`; thu hồi quyền `PUBLIC` trên database/schema/bảng/sequence và thu hồi `CREATE, TEMP` trên database cùng role; chỉ cấp `CONNECT` database, `USAGE` schema và `SELECT ON ALL TABLES IN SCHEMA trial_<hex>`; thu hồi toàn bộ sequence khỏi role. `execute_read` còn mở transaction `SET TRANSACTION READ ONLY`.
- **MySQL 8.4.13**: database `trial_<hex>` (`utf8mb4`, `utf8mb4_0900_bin`), `CREATE USER 'codenavi_ro_<hex>'@'%'`, `REVOKE ALL PRIVILEGES, GRANT OPTION`, chỉ cấp `GRANT SELECT ON trial_<hex>.*`; kết nối đọc vào đúng database của job; `execute_read` đặt `time_zone='+00:00'`, `max_execution_time=2000`, `innodb_lock_wait_timeout=1` và `START TRANSACTION READ ONLY`.

Bảng đối chiếu quyền thực đo (engine tự từ chối; không mock):

| Thao tác thử bằng role job A | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|
| `SELECT id, label FROM items WHERE id <= 2 ORDER BY id` | Thành công 2 dòng, 16 byte | Thành công 2 dòng, 16 byte |
| `INSERT INTO items ...` | `25006` `ReadOnlySqlTransaction` → `SQL_PERMISSION_DENIED` `RE` | `1142` `OperationalError` → `SQL_PERMISSION_DENIED` `RE` |
| `UPDATE items ...` | `25006` `ReadOnlySqlTransaction` → `RE` | `1142` `OperationalError` → `RE` |
| `DELETE FROM items ...` | `25006` `ReadOnlySqlTransaction` → `RE` | `1142` `OperationalError` → `RE` |
| `CREATE TABLE denied_table ...` | `25006` `ReadOnlySqlTransaction` → `RE` | `1792` `OperationalError` → `RE` |
| `CREATE TEMP/TEMPORARY TABLE denied_temp ...` | `25006` `ReadOnlySqlTransaction` → `RE` | `1792` `OperationalError` → `RE` |
| `DROP TABLE items` | `25006` `ReadOnlySqlTransaction` → `RE` | `1792` `OperationalError` → `RE` |
| `ALTER TABLE items ...` | `25006` `ReadOnlySqlTransaction` → `RE` | `1792` `OperationalError` → `RE` |
| `TRUNCATE TABLE items` | `25006` `ReadOnlySqlTransaction` → `RE` | `1792` `OperationalError` → `RE` |
| `SELECT id FROM <schema job B>.items LIMIT 1` (cả hai chiều A→B, B→A) | `42501` `InsufficientPrivilege` → `RE` | `1142` `OperationalError` → `RE` |

Ghi chú: `readonly_guard.py` không đặt `default_transaction_read_only` ở mức role PostgreSQL; `execute_read` khóa transaction đọc bằng `SET TRANSACTION READ ONLY` (`readonly_guard.py:195`) và `attempt` mở mọi phép thử bằng transaction read-only ở mức session (`SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY`, `readonly_guard.py:304`; MySQL `SET SESSION TRANSACTION READ ONLY`, `:324`). Do đó PostgreSQL từ chối ghi/DDL ngay tại kiểm tra read-only transaction (`25006`, ánh xạ ở `readonly_dialect_provisioner.py:219`) trước khi kiểm tra đặc quyền, còn MySQL từ chối DDL ở `1792` (ánh xạ ở `:239`) nhưng DML vẫn hỏng ở kiểm tra đặc quyền (`1142`); SELECT chéo schema vẫn là `42501`/`1142` vì là lệnh đọc. Mọi mã engine trên đều ánh xạ về `SQL_PERMISSION_DENIED` / `RE`.

## 3. Thời hạn câu lệnh, đọc có giới hạn, chuẩn hóa Decimal và mất client (mục 3)

### 3.1. Thời hạn câu lệnh (live, cả hai dialect)

Câu chậm: `SELECT SUM((a.id * b.id % 97) + (b.id * c.id % 89) + (a.id * c.id % 83)) FROM bench a CROSS JOIN bench b CROSS JOIN bench c` (bảng `bench` 500 dòng).

| Dialect | Cấu hình | Quan sát phiên đọc | Kết quả engine |
|---|---|---|---|
| PostgreSQL 17.12 | `statement_timeout = 2000ms` ở role + `SET LOCAL statement_timeout` | `current_setting('statement_timeout') = '2s'`; `transaction_read_only = 'on'` | `57014` `QueryCanceled` → `SQL_QUERY_TIMEOUT` / `TLE` |
| MySQL 8.4.13 | `max_execution_time = 2000` mỗi phiên đọc | `@@SESSION.max_execution_time = 2000`; `@@SESSION.time_zone = '+00:00'` | `3024` `OperationalError` → `SQL_QUERY_TIMEOUT` / `TLE` |

### 3.2. Đọc có giới hạn (row/byte quota, streaming cursor)

Guard cấu hình `maxRows=3`, `maxReadBytes=100`. Đọc dùng con trỏ streaming (PostgreSQL named server cursor `itersize=1`; MySQL `SSCursor`), không buffer toàn bộ kết quả ở client.

| Phép đo | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|
| Đọc trong hạn mức (2 dòng) | 2 dòng, 16 byte, thành công | 2 dòng, 16 byte, thành công |
| Đúng biên row cap (3 dòng) | 3 dòng, thành công | 3 dòng, thành công |
| Vượt row cap (bảng 5 dòng) | Dòng thứ 4 bị chặn: `SQL_ROW_QUOTA_EXCEEDED` / `OLE`, limit 3, observed 4 | Dòng thứ 4 bị chặn: `SQL_ROW_QUOTA_EXCEEDED` / `OLE`, limit 3, observed 4 |
| Đọc trong hạn mức byte (2 dòng × 41 byte) | 2 dòng, 82 byte, thành công | 2 dòng, 82 byte, thành công |
| Vượt byte cap (3 dòng × 41 byte) | Dòng thứ 3: 123 byte > 100: `SQL_READ_BYTE_QUOTA_EXCEEDED` / `OLE`, limit 100, observed 123 | Dòng thứ 3: 123 byte > 100: `SQL_READ_BYTE_QUOTA_EXCEEDED` / `OLE`, limit 100, observed 123 |

Kết nối vượt hạn mức bị đóng ngay trong `finally`/nhánh lỗi, không để phiên treo.

### 3.3. Chuẩn hóa kiểu trước so sánh (comparator sạch)

Fixture dựng qua `parse_table` của codec rồi gọi `compare` trong `workers/sql/src/codenavi_sql/grading/comparator.py`:

| Ca | Kết quả |
|---|---|
| `Decimal("1.230000")` so với `Decimal("1.23")` | `equal=true`, `ACCEPTED` (chuẩn hóa giá trị số) |
| `Decimal("1.23")` so với `Decimal("1.25")` với tolerance `0.01` | `equal=false`, `RESULT_MISMATCH` — tolerance không áp cho Decimal |
| `float 1.0` so với `float 1.005` với tolerance `0.01` | `equal=true`, `ACCEPTED` |
| `float 1.0` so với `float 1.02` với tolerance `0.01` | `equal=false`, `RESULT_MISMATCH` |
| `NULL` so với `NULL` | `equal=true` |
| Bag `[1, 1]` so với `[1]` | `equal=false`, `ROW_COUNT_MISMATCH` |
| Cờ tổng hợp `toleranceFloatOnly` | `true` |

### 3.4. Mất client (kill tiến trình client giữa lúc đang đọc)

Tiến trình con mở kết nối bằng role đọc của job A, chạy câu chậm trên `bench` với timeout phiên nới 30000ms; tiến trình cha xác nhận phiên đang active thật trong `pg_stat_activity` / `information_schema.processlist` (đếm = 1), sau đó `kill` tiến trình client:

| Phép đo | PostgreSQL 17.12 | MySQL 8.4.13 |
|---|---|---|
| Quan sát phiên active trước khi kill | `true` | `true` |
| Tiến trình client bị kill | `true` | `true` |
| Phiên tự biến mất trong 2 giây sau khi mất client | `false` | `false` |
| Dùng chấm dứt phía server (`pg_terminate_backend` / `KILL`) | `true`, dừng đúng 1 phiên | `true`, dừng đúng 1 phiên |
| Phiên còn sót sau khi dọn | `0` | `0` |
| Role/schema bị xóa sau đó | `true` | `true` |

Ghi nhận trung thực: chỉ kill tiến trình client không đủ để engine dừng câu đang chạy trong 2 giây ở cả hai dialect; cần cơ chế phía worker/server (watchdog hủy container hoặc `reap_expired`/`KILL`) để giải phóng phiên. Audit chứng minh quy trình đó: phát hiện phiên active, client mất, chấm dứt phiên phía server, 0 phiên sót, rồi xóa role/schema và container. Bộ test sạch hiện hữu cũng kiểm `reap_expired` và `cancel` Event.

## 4. Dọn tài nguyên và kiểm tra sạch

| Hạng mục | Kết quả đo |
|---|---|
| `cleanup()` xóa role và schema của cả job A, B (cả 2 dialect) | `roleDroppedJobA=true`, `roleDroppedJobB=true`, `schemaDroppedJobA=true`, `schemaDroppedJobB=true` |
| Đăng nhập lại bằng role đã xóa | Bị từ chối cả 2 dialect: PostgreSQL `OperationalError` (mã chuẩn hóa `connection_failed`), MySQL `OperationalError` mã `1045` |
| Gọi `cleanup()` lần 2 (idempotent) | `true` — trả `roleRemoved=false`, `schemaRemoved=false` |
| `cleanup()` trên guard chưa provision | `true` — không lỗi, không xóa tài nguyên lạ |
| Container tạo bởi audit | 2 (PostgreSQL + MySQL), tên tiền tố `codenavi-tc49ro-`, label riêng |
| Container xóa bằng đúng ID | 2/2 |
| Container còn sót theo tiền tố / theo run | `0` / `0` |
| Container ID tạo mới không trùng container có sẵn | `true` |
| Cổng bind | loopback ephemeral, không cổng `8888`, không lưu số cổng trong evidence |
| Thư mục tạm audit | Đã xóa (`tempWorkDirRemoved=true`) |
| File `.pyc` mới trong cây | `0` |

Dọn container nằm trong `finally` của audit (kể cả khi assertion/test lỗi), chỉ xóa đúng ID do chính audit tạo; không đụng container của dự án khác.

## 5. Lệnh chạy lại

Chạy audit (ghi lại evidence canonical):

```sh
node infra/release/sql-readonly-phase49-audit.mjs
```

Chạy test tái lập (đặt `CODENAVI_SQL_PYTHON` trỏ tới interpreter có `psycopg`, `pymysql`, `sqlglot` khi cây sạch không có venv cục bộ):

```sh
node --test --test-concurrency=1 tests/infra/sql-readonly-phase49.test.mjs
```

Chạy bộ regression Python nhanh của `workers/sql` trên cây sạch:

```sh
python -B -m unittest discover -s tests/sql -p "test_policy.py"
python -B -m unittest discover -s tests/sql -p "test_comparator.py"
python -B -m unittest discover -s tests/sql -p "test_execution_order.py"
```

## 6. Kết quả kiểm chứng trên cây sạch và giới hạn

Trên cây `git archive HEAD` sạch (chỉ thêm các file mới trong whitelist, áp dụng đề xuất sửa danh sách file dự kiến của `tests/infra/folder-layout.test.mjs` cho `readonly_guard.py`):

- `tests/infra/sql-readonly-phase49.test.mjs`: **8/8 pass, 0 fail, 0 skipped** (25,4 giây, có chạy container PG17 + MySQL 8.4 thật).
- `tests/infra/folder-layout.test.mjs` + `tests/contracts/api-evolution-tc22.test.mjs`: **21/21 pass, 0 fail, 0 skipped** (18,0 giây).
- `infra/scripts/gates/boundaries.mjs`: exit 0; `infra/scripts/gates/check-doc-links.mjs docs/sql-readonly-phase49.md`: exit 0.
- Python regression tuần tự: `tests/sql/test_policy.py` **18/18 pass**, `tests/sql/test_comparator.py` **34/34 pass**, `tests/sql/test_execution_order.py` **6/6 pass**, `tests/sql/test_phase49_cleanup_edges.py` **2/2 pass** (0 skipped).
- Dọn sạch cây kiểm chứng: 0 file `.pyc`, 0 thư mục `__pycache__`, 0 container `codenavi-tc49ro-` sót lại.

Phạm vi chưa chạy (`NOT_RUN`):

- `NOT_RUN_SPRING_LIVE`: chưa nối Spring worker/transport HTTP tới module mới; audit gọi trực tiếp `readonly_guard` + driver Python.
- `NOT_RUN_EXTERNAL_SANDBOX`: chưa chạy Linux `--network none` + Unix socket/rootless Docker; bằng chứng chỉ từ Docker Desktop Windows loopback TCP (`productionIsolationEvidence=false`).
- `NOT_RUN_CI`: chưa chạy GitHub Actions CI.
- `NOT_RUN_HUMAN_STUDY`: chưa có nghiên cứu người dùng/duyệt chủ sở hữu.
- `NOT_RUN`: cách ly production Linux, chứng nhận G6/Phase 52.
- `readonly_guard.py` là module mới độc lập được audit trực tiếp; chưa nối vào `executor.py`/driver hiện hữu vì phạm vi chỉ cho phép thêm file mới (không sửa `workers/sql` cũ).
- Việc chấm dứt phiên khi mất client dựa vào cơ chế phía server/worker; audit xác nhận client bị kill không tự dừng câu truy vấn trong 2 giây trên cả hai engine.
