<!-- layout: historical -->

# Phase 16 mục 2 — Chuẩn hóa Python SQL, driver, so sánh kết quả và dọn tài nguyên

Trạng thái: **PASS trong phạm vi offline + Docker Desktop Windows loopback TCP trên cây git archive HEAD sạch** (nhãn phạm vi `LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_TCP_PINNED_IMAGES`, `productionIsolationEvidence=false`). Bằng chứng máy đọc: [python-sql-phase16-evidence-v1.json](../../../infra/release/python-sql-phase16-evidence-v1.json); script audit: [python-sql-phase16-audit.mjs](../../../infra/release/python-sql-phase16-audit.mjs); test: [python-sql-phase16.test.mjs](../../../tests/infra/python-sql-phase16.test.mjs).

## 1. Bộ kiểm thử Python SQL chạy trên HEAD sạch

Lệnh chạy trong cây trích xuất `git archive HEAD` mới, với `python -B`, `PYTHONDONTWRITEBYTECODE=1`, `PYTHONPATH=<cây sạch>/workers/sql/src`; các cờ opt-in Docker `CODENAVI_SQL_TC49_DOCKER`, `CODENAVI_SQL_FIX_DOCKER`, `CODENAVI_SQL_TC63_DOCKER` bị xóa khỏi môi trường con để kết quả lặp lại được. Interpreter đo được: Python `3.12.13` (môi trường ảo Python của worker SQL), có `sqlglot`, `psycopg`, `pymysql`.

Kết quả tổng: **110 test được phát hiện, 102 pass, 8 skip, 0 fail, 0 error, exit 0**.

| Module kiểm thử | Tổng | Pass | Skip | Fail |
|---|---:|---:|---:|---:|
| `test_catalog` | 1 | 1 | 0 | 0 |
| `test_cli` | 3 | 3 | 0 | 0 |
| `test_comparator` | 35 | 35 | 0 | 0 |
| `test_contract_transport` | 18 | 18 | 0 | 0 |
| `test_execution_order` | 6 | 6 | 0 | 0 |
| `test_integration` | 1 | 1 | 0 | 0 |
| `test_phase49_cleanup_edges` | 2 | 2 | 0 | 0 |
| `test_policy` | 18 | 18 | 0 | 0 |
| `test_slots` | 4 | 4 | 0 | 0 |
| `test_sql_defect_regressions` | 8 | 5 | 3 | 0 |
| `test_tc49_single_use_integration` | 7 | 3 | 4 | 0 |
| `test_tc63_sql_curriculum_dual_dialect` | 7 | 6 | 1 | 0 |

8 test skip đều thuộc các lớp tích hợp Docker opt-in (3 của sửa lỗi SQL, 4 của TC-49, 1 của TC-63) khi cờ opt-in không bật; không có skip nào bị che giấu. Audit chạy nhánh driver sống riêng ở mục 2 thay vì bật các lớp opt-in nặng đó.

Lưu ý sinh `.pyc`: mọi tiến trình Python của audit chạy `-B` kèm `PYTHONDONTWRITEBYTECODE=1`, nhưng tiến trình con parser của [policy](../../../workers/sql/src/codenavi_sql/execution/policy.py) tự dựng môi trường tối thiểu riêng (không có biến chống ghi bytecode), nên có thể sinh `.pyc` mới trong cây nguồn sạch. Audit ghi nhận và xóa **đúng các file `.pyc` mới sinh** cùng thư mục `__pycache__` rỗng mới tạo (không đụng file có sẵn) trước khi chốt `newPycFiles=0`, `newRepositoryFiles=0`.

Nguồn đã kiểm: [contracts codec](../../../workers/sql/src/codenavi_sql/contracts/codec.py), [payload](../../../workers/sql/src/codenavi_sql/contracts/payload.py), [protocol](../../../workers/sql/src/codenavi_sql/contracts/protocol.py), [policy](../../../workers/sql/src/codenavi_sql/execution/policy.py), [slots](../../../workers/sql/src/codenavi_sql/execution/slots.py), [executor](../../../workers/sql/src/codenavi_sql/execution/executor.py), [transport server](../../../workers/sql/src/codenavi_sql/transport/server.py), [cli](../../../workers/sql/src/codenavi_sql/cli.py), [comparator](../../../workers/sql/src/codenavi_sql/grading/comparator.py), [postgresql driver](../../../workers/sql/src/codenavi_sql/execution/drivers/postgresql.py), [mysql driver](../../../workers/sql/src/codenavi_sql/execution/drivers/mysql.py).

## 2. Driver PostgreSQL 17 và MySQL 8.4 thật, so sánh kết quả thật

Audit dựng đúng **2 container dùng một lần** từ image digest pin sẵn trên máy, đặt tên duy nhất theo tiền tố `codenavi-tc16sql-` (mỗi lần chạy một hậu tố thời điểm, không ghi vào evidence), publish **chỉ** `127.0.0.1::<cổng ngẫu nhiên>` (không dùng cổng `8888`; kiểm cả `docker port` lẫn `NetworkSettings.Ports` và `HostConfig.PortBindings` đều là `127.0.0.1`). Mã nguồn driver sạch trên HEAD được import trực tiếp và gọi thật `provision()` + `execute()`; `validate_sql()` thật kiểm schema, seed và từng câu truy vấn trước khi chạy; `compare()` Python thật chấm từng fixture. `preflight()` thật của worker trả `available=true` cho cả hai dialect (`nativeVerified=false` theo thiết kế worker).

| Hạng mục | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|
| Image digest | `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` | `mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea` |
| Phiên bản server đo được | `17.12 (Debian 17.12-1.pgdg13+1)` | `8.4.13` |
| Driver / phiên bản | `psycopg` `3.3.9` | `PyMySQL` `1.2.4` |
| Collation database/cột đo được | `en_US.utf8` | `utf8mb4_0900_bin` |
| Bind host | `127.0.0.1` (chỉ loopback) | `127.0.0.1` (chỉ loopback) |
| Cổng ephemeral khác 8888 | `true` (`port8888Used=false`) | `true` (`port8888Used=false`) |

Fixture SQL dùng bảng `items (id INT PRIMARY KEY, label VARCHAR(32), amount DECIMAL(20,6))` với 6 dòng có cặp trùng `('dup', 10.500000)`, `NULL`, chữ hoa/thường `Alpha`/`alpha` và decimal `1.234567`/`1.230000`. Kết quả đo trên **cả hai engine**:

| Fixture | Kết quả PostgreSQL 17 | Kết quả MySQL 8.4 |
|---|---|---|
| Bag đầy đủ gồm NULL + dòng trùng (`SELECT id, label, amount`) | `AC / ACCEPTED`, 6 dòng | `AC / ACCEPTED`, 6 dòng |
| `DISTINCT` làm mất bội số dòng trùng | `WA / ROW_COUNT_MISMATCH`, 5 dòng so với 6 | `WA / ROW_COUNT_MISMATCH`, 5 dòng so với 6 |
| NULL khác chuỗi `'NULL'` | bằng NULL: `true`; bằng text `"NULL"`: `false` | bằng NULL: `true`; bằng text `"NULL"`: `false` |
| Decimal cùng giá trị khác scale (`1.230000` so `1.23`) | `AC / ACCEPTED` | `AC / ACCEPTED` |
| Decimal làm tròn `CAST(... AS DECIMAL(20,2))` = `1.23` so `1.234567` với `absoluteTolerance=0.01` | `WA / RESULT_MISMATCH` (tolerance chỉ áp cho `float`) | `WA / RESULT_MISMATCH` |
| So sánh chuỗi phân biệt hoa/thường `label = 'Alpha'` | `AC / ACCEPTED`, 2 dòng | `AC / ACCEPTED`, 2 dòng |
| Thứ tự `ORDER BY label` cho `Alpha`/`alpha` | `['alpha', 'Alpha', 'Alpha']` khớp dialect | `['Alpha', 'Alpha', 'alpha']` khớp dialect |
| Đảo thứ tự collation chéo dialect | bị từ chối (`crossDialectOrderRejected=true`) | bị từ chối (`crossDialectOrderRejected=true`) |
| Float trong tolerance `0.3004` so `0.3000` (`0.001`) / ngoài tolerance so `0.3020` | trong: nhận; ngoài: từ chối | trong: nhận; ngoài: từ chối |
| Truy vấn lỗi cú pháp `SELECT FROM` (sau khi đã chạy các fixture trên) | `RE / SQL_SYNTAX_ERROR` | `RE / SQL_SYNTAX_ERROR` |

## 3. Chuẩn hóa và so sánh thuần bằng comparator Python thật

Audit chạy thêm **35/35 fixture thuần pass** trực tiếp qua `codenavi_sql` sạch, gồm các nhóm: NULL khác text/0/false; đếm bội số dòng trùng và hoán vị bag/ordered; `BIGINT` không làm tròn; Decimal giữ độ chính xác, bằng nhau khác scale, không bị nới bởi tolerance float; tolerance tuyệt đối/tương đối cho float, matching không tham lam và cần chủ sở hữu phân biệt; text giữ hoa/thường, khoảng trắng đầu/cuối/xuống dòng, Unicode không tự chuẩn hóa NFC/NFD; số `-0.0` bằng `0.0`; `instant` so theo thời điểm tuyệt đối, `timestamp` cục bộ từ chối múi giờ; NaN/Infinity bị từ chối; `driver_cell` không ép boolean thành integer và giữ nguyên Decimal; alias cột tùy chọn/bắt buộc/trùng tên, map theo tên cần tên duy nhất; nhóm tie `ordered_with_ties` chấp nhận hoán vị trong nhóm nhưng từ chối sai thứ tự nhóm hoặc sai bội số.

## 4. Dọn tài nguyên

- Tạo đúng **2 container** (`codenavi-tc16sql-...-pg`, `codenavi-tc16sql-...-mysql`), cả hai ID đều không trùng container có sẵn từ trước; khối `finally` gọi `docker rm --force --volumes <exact-id>`; sau đó `docker inspect` trả mã khác 0 cho từng ID (`removedByExactId=true`) và lọc tên riêng còn **0**.
- Sau toàn bộ audit, `docker ps -a --filter name=codenavi-tc16sql-` còn **0** container; thư mục tạm của audit đã bị xóa (`tempWorkDirRemoved=true`); **0 file `.pyc` mới** và **0 file mới** trong cây nguồn (`newPycFiles=0`, `newRepositoryFiles=0`).
- Dọn tài nguyên sau cả đường thành công lẫn đường lỗi driver: cùng một phiên container đã chạy các truy vấn thành công rồi truy vấn lỗi cú pháp `SELECT FROM` (ném `JudgeError`), và container được gỡ bằng đúng ID trong `finally`.
- Thứ tự xác nhận cleanup trước khi nhận kết quả, hủy sau truy vấn trước so sánh, và quarantine khi `docker rm` thất bại (mock) được chứng minh bởi các suite unit pass: `test_execution_order` 6/6, `test_phase49_cleanup_edges` 2/2, `test_slots` 4/4, `test_sql_defect_regressions` 5/5 phần thuần (3 phần Docker opt-in skip).

## 5. Kiểm thử hồi quy hiện có liên quan

- `tests/infra/sql-pedagogy-tc59-62.test.mjs` (offline, đặt `CODENAVI_SQL_PYTHON` trỏ interpreter worker SQL trong cây trích xuất vì cây sạch không chứa môi trường ảo): **25/25 pass, 0 skip, 0 fail**, gồm batch parity 120–200 ca với `comparator.py` Python thật.
- `tests/infra/worker-cancel-tc16.test.mjs` (Phase 16 hủy, **không do mục này sửa**): trên HEAD hiện tại fail ở test Go vì số test top-level pass đo được là **52** trong khi kỳ vọng cứng là **28** (các commit worker mới bổ sung test `springclient`); đây là hồi quy sẵn có ngoài whitelist mục 2, giữ nguyên không sửa.

## 6. Lệnh chạy lại

```sh
node infra/release/python-sql-phase16-audit.mjs
node --test --test-concurrency=1 tests/infra/python-sql-phase16.test.mjs
```

## 7. Phạm vi chưa chạy / giới hạn (`NOT_RUN`)

| Hạng mục | Nhãn | Ghi chú |
|---|---|---|
| Spring thật (poll/claim, HTTP worker) | `NOT_RUN_SPRING_LIVE` | Chưa nối Spring; audit chỉ gọi trực tiếp driver/policy/comparator Python sạch. |
| Sandbox Linux production (`--network none` + Unix socket, rootless/containerd) | `NOT_RUN_EXTERNAL_SANDBOX` | Chỉ chạy Docker Desktop Windows với loopback TCP; `productionIsolationEvidence=false`, không dùng làm bằng chứng cô lập production Linux. |
| GitHub Actions CI chạy thật | `NOT_RUN_CI` | Chỉ chạy cục bộ trên cây `git archive HEAD` sạch. |
| Nghiên cứu người dùng | `NOT_RUN_HUMAN_STUDY` | Không có phiên người dùng thật. |
| Chứng nhận G6 | `NOT_RUN` | Không chạy cổng chứng nhận G6/Phase 52. |
| Các lớp Docker opt-in của bộ test Python sẵn có | 8 test skip khi không bật cờ opt-in | Gồm 3 test sửa lỗi SQL Docker, 4 test TC-49, 1 test TC-63; audit bù bằng phép đo driver sống riêng ở mục 2, không tuyên bố đã chạy lại toàn bộ các lớp đó. |
| Bơm lỗi daemon Docker thật cho nhánh quarantine/timeout-cancel sống | `NOT_RUN` live fault | Chỉ có unit test mock cho các nhánh này; không giả lỗi daemon thật trong audit. |
