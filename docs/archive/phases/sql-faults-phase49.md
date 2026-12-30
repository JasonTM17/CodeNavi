<!-- layout: historical -->

# Đối chiếu fixture, dừng sau khi đọc trước khi so sánh và cách ly tài nguyên SQL (Phase 49 mục 1–2)

Trạng thái: **PASS trong phạm vi `LOCAL_DOCKER_DESKTOP_WINDOWS_LOOPBACK_PG17_MYSQL84_OWN_CONTAINERS`** (`productionIsolationEvidence=false`). Bằng chứng máy đọc: [sql-faults-phase49-evidence-v1.json](../../../infra/release/sql-faults-phase49-evidence-v1.json); audit: [sql-faults-phase49-audit.mjs](../../../infra/release/sql-faults-phase49-audit.mjs); test: [sql-faults-phase49.test.mjs](../../../tests/infra/sql-faults-phase49.test.mjs); module tiêm lỗi: [fault_probe.py](../../../workers/sql/src/codenavi_sql/execution/fault_probe.py). Mã nguồn sạch của `workers/sql` (driver, `policy.py`, `slots.py`, `executor.py`, `comparator.py`) chạy thật; không sửa file tracked nào ngoài whitelist của đợt này.

Phạm vi fixture và kết quả tham chiếu cho mục 1 nằm trong [sql-isolation-tc49.md](sql-isolation-tc49.md); tài liệu này bổ sung phần còn thiếu: dừng đúng sau khi đọc kết quả trước khi gọi comparator, kiểm chứng cả hai stop point trên cả hai dialect, biên bản tách dialect, hai lượt không lẫn dòng, thu hồi thật và nhánh cách ly khi `docker rm` thất bại được ép lỗi tất định.

## 1. Fixture hỗn hợp NULL, duplicate, collation và Decimal trên PostgreSQL 17 và MySQL 8.4

Audit chạy song song hai tiến trình Python cho PostgreSQL và MySQL; mỗi dialect dùng đúng 6 container dùng một lần (tổng 12 container), tên do shim tiến trình đổi sang tiền tố `codenavi-tc49flt-` và chỉ publish loopback `127.0.0.1::<cổng ngẫu nhiên>` (không dùng cổng `8888`). Bảng `items` có 6 dòng seed: `(1,'Alpha',7,10.500000)`, `(2,'Alpha',7,10.500000)` (trùng hoàn toàn), `(3,'alpha',5,1.234567)`, `(4,'ALPHA',5,1.230000)`, `(5,NULL,5,NULL)`, `(6,'dup',NULL,NULL)`.

| Kiểm tra | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|
| Phiên bản server đo thật | `17.12 (Debian 17.12-1.pgdg13+1)` | `8.4.13` |
| Driver / phiên bản | `psycopg 3.3.9` | `PyMySQL 1.2.4` |
| Số bảng user trước provision | `0` | `0` |
| Policy AST xác nhận schema, seed và mọi câu truy vấn | `true` | `true` |
| Bag hỗn hợp NULL + duplicate + Decimal (`SELECT label, val, amount FROM items`) | `ACCEPTED`, 6 dòng, `equal=true` | `ACCEPTED`, 6 dòng, `equal=true` |
| `DISTINCT val` làm mất multiplicity (bag 6 dòng) | `ROW_COUNT_MISMATCH`, 3 dòng, `equal=false` | `ROW_COUNT_MISMATCH`, 3 dòng, `equal=false` |
| NULL khác literal text `'NULL'` | `equalWithNullLiteral=true`, `equalWithTextNULL=false` | `equalWithNullLiteral=true`, `equalWithTextNULL=false` |
| So khớp chuỗi phân biệt hoa thường `label = 'Alpha'` | `ACCEPTED`, 2 dòng | `ACCEPTED`, 2 dòng |
| Thứ tự collation `ORDER BY label` (4 nhãn) | `['alpha','Alpha','Alpha','ALPHA']` (`en_US.utf8`), khớp oracle dialect | `['ALPHA','Alpha','Alpha','alpha']` (`utf8mb4_0900_bin`), khớp oracle dialect |
| Oracle thứ tự của dialect kia | bị từ chối (`equal=false`) | bị từ chối (`equal=false`) |
| Decimal `10.500000` = `10.5`, `1.230000` = `1.23`, `1.234567` | `ACCEPTED`, 4 dòng, chuẩn hóa `Decimal` | `ACCEPTED`, 4 dòng, chuẩn hóa `Decimal` |
| `CAST(amount AS DECIMAL(20,2))` với tolerance `0.01` | `RESULT_MISMATCH` (tolerance chỉ áp float) | `RESULT_MISMATCH` (tolerance chỉ áp float) |
| Marker chéo của job khác (`LIKE 'job-one-%'`) | `0` dòng | `0` dòng |

Mỗi dialect đều đếm **0 bảng user trước khi nạp dữ liệu** và **0 dòng marker chéo** sau provision. Sau khi dừng slot fixture, container và thư mục slot đều bị xóa thật (`containerRemoved=true`, `slotDirectoryRemoved=true`).

## 2. Dừng giữa lúc tạo và dừng sau khi đọc kết quả trước khi so sánh

### 2.1 Dừng trong lúc tạo/provision

Job chuẩn bị bị hủy bằng `threading.Event` ngay khi manifest của slot vừa xuất hiện (trong cửa sổ tạo container/provision). Kết quả đo trên **cả PostgreSQL 17 và MySQL 8.4**:

| Trường | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|
| Manifest thấy trong lúc tạo | `true` | `true` |
| Cancel được bật | `true` | `true` |
| Verdict / reason | `SE` / `CANCELED` | `SE` / `CANCELED` |
| Lifecycle | `canceled` | `canceled` |
| `completedDatasets` / `passed` | `0` / `0` | `0` / `0` |
| `compare()` được gọi | `0` lần | `0` lần |
| Container tạo ra rồi bị xóa | `1` tạo, `containerRemoved=true` | `1` tạo, `containerRemoved=true` |
| Thư mục slot còn lại | `0` | `0` |

### 2.2 Dừng ngay sau khi đọc kết quả, trước khi gọi comparator

Cơ chế: `install_post_read_cancel()` trong `workers/sql/src/codenavi_sql/execution/fault_probe.py` bọc `driver.execute()` của driver thật. Driver thật đọc trọn bảng có giới hạn và đóng kết nối, trả `Table` về hook; hook ghi nhận số dòng đã đọc, kiểm tra số kết nối candidate đang mở, rồi bật cờ `cancel` **ngay lập tức** trước khi trả về executor. Executor thoát slot (dọn container), chạm đúng nhánh kiểm tra `if cancel.is_set(): raise JudgeError("CANCELED")` trong `workers/sql/src/codenavi_sql/execution/executor.py`, nên không gọi `compare()`. Spy comparator thay thế tham chiếu `executor.compare` theo từng luồng để đếm chính xác số lần gọi.

| Trường đo | PostgreSQL 17 | MySQL 8.4 |
|---|---|---|
| Hook chạy sau khi driver trả bảng | `true` | `true` |
| Số dòng đã đọc trước khi hủy | `2` | `2` |
| Kết nối candidate còn mở sau khi đọc | `0` | `0` |
| Verdict / reason / lifecycle | `SE` / `CANCELED` / `canceled` | `SE` / `CANCELED` / `canceled` |
| `completedDatasets` / `passed` | `0` / `0` | `0` / `0` |
| `compare()` gọi | **`0`** | **`0`** |
| `timingMs.compare` | `0` | `0` |
| `timingMs.query > 0`, `timingMs.cleanup > 0` | `true`, `true` | `true`, `true` |
| Không có verdict học viên một phần (`publicFeedback` vắng, pass 0) | `true` | `true` |
| Container bị xóa / thư mục slot rỗng | `true` / `true` | `true` / `true` |

Nhánh đối chứng chạy bình thường không tiêm lỗi trên cả hai dialect: job đúng trả `AC / ACCEPTED`, `completedDatasets=1`, `passed=1`, `compareCalls=1`, `compareEqual=true`, 2 dòng công khai; job sai oracle trả `WA / RESULT_MISMATCH`, `completedDatasets=1`, `passed=0`, `compareCalls=1`, `compareEqual=false`, 4 dòng công khai. Như vậy comparator vẫn chạy và cho cả `AC` lẫn `WA` khi không có lỗi, còn trên nhánh lỗi thì **0 lần gọi**.

## 3. Biên bản tách dialect, hai lượt không lẫn dòng và thu hồi/cách ly tài nguyên

- **Biên bản tách dialect**: kết quả JSON có hai báo cáo riêng `dialectReports.postgresql` và `dialectReports.mysql` với image pin khác nhau (`postgres:17@sha256:00bac32e...` và `mysql:8.4@sha256:40cbe63f...`), phiên bản server/driver riêng và không chia sẻ object. Không tự đổi engine.
- **Hai lượt liên tiếp không lẫn dòng**: mỗi dialect chạy job `job-one-*` (`AC`, 2 dòng) và job `job-two-*` (`WA` do oracle cố tình sai, 4 dòng thực tế) trên cùng bảng `items`. Hai container khác nhau và khác container đang cách ly; kết quả công khai mỗi lượt chỉ chứa marker của chính lượt đó (`run1OnlyOwnMarkers=true`, `run2OnlyOwnMarkers=true`), không thấy marker lượt kia hay marker `job-q-*`; sau mỗi lượt container bị xóa và thư mục slot rỗng.
- **Thu hồi thành công thật**: 12 container được tạo (6 mỗi dialect), **0 container còn lại**, **0 container tiền tố `codenavi-tc49flt-` sót lại**; 12 binding cổng được lấy mẫu đều chỉ `127.0.0.1`, `port8888Used=false`. Cleanup thật của `Slot.cleanup()` gọi `docker rm --force --volumes` rồi kiểm `docker ps -aq --filter name=...` và xóa thư mục slot.
- **Nhánh cách ly khi `docker rm` lỗi**: audit dùng shim tiến trình cục bộ ở biên `slots.subprocess` (phương thức ghi nhãn trung thực: `PROCESS_LOCAL_CLEANUP_SHIM_FAULT_INJECTION_NOT_DAEMON_STOP`). Shim chỉ trả mã thoát khác 0 cho đúng lệnh `docker rm --force --volumes <container-id>` với các container ID do chính instance shim đó tạo; mọi lệnh Docker khác vẫn gọi Docker thật. Khi đó `Slot.cleanup()` chạy tiếp lệnh `docker ps` thật, thấy container còn tồn tại, ném `SLOT_CLEANUP_FAILED`; manifest của slot được giữ lại với `state="quarantined"` và thư mục slot không bị xóa.

| Bước nhánh cách ly (cả hai dialect) | Kết quả đo |
|---|---|
| Số lần shim ép lỗi `docker rm` cho container sở hữu | `1` |
| Kết quả job executor | `SE` / `SLOT_CLEANUP_FAILED`, `lifecycle=finished`, `completedDatasets=0`, `passed=0` |
| `compare()` gọi trên nhánh lỗi dọn | `0` (không báo thành công giả) |
| `manifest.json` còn lại | `state="quarantined"`, có `containerId`, `slotId` khớp tên thư mục |
| Container vẫn tồn tại sau khi `docker rm` bị ép lỗi | `true` |
| Job bình thường kế tiếp khi container cách ly vẫn tồn tại | `AC / ACCEPTED`, 1 container mới khác container cách ly, chỉ marker riêng; container cách ly vẫn còn, thư mục cách ly vẫn là mục duy nhất trong slot root; container của job mới bị xóa |
| Quét dọn `reap_expired()` thật sau khi đánh dấu manifest hết hạn (`expiresAt=1` trên thư mục test sở hữu) | `removed=1`, `quarantined=0`; Docker thật xóa đúng container cách ly; thư mục cách ly bị xóa |

## 4. Lệnh chạy lại và kết quả kiểm chứng

```powershell
node infra/release/sql-faults-phase49-audit.mjs
node --test --test-concurrency=1 tests/infra/sql-faults-phase49.test.mjs
```

Test tự chạy audit thật một lần, so khớp chính xác object canonical với `infra/release/sql-faults-phase49-evidence-v1.json` (JSON LF, newline cuối, không có host path/mật khẩu/cổng ngẫu nhiên/ID/timestamp/wall ms), kiểm tra các assertion ngữ nghĩa và đối chứng âm. Trên Docker Desktop Windows cục bộ, một lượt audit đầy đủ mất khoảng 65 giây (trong ngân sách 120 giây của test); `finally` trong audit và trong tiến trình Python chỉ xóa đúng container ID đã tạo, xóa thư mục làm việc tạm và dọn các file `.pyc` mới sinh (còn `0`). Audit dùng biến môi trường `CODENAVI_SQL_PYTHON` nếu có, nếu không tự tìm interpreter Python 3.12 của worker có `sqlglot`, `psycopg`, `pymysql`.

## 5. Phạm vi chưa chạy (`NOT_RUN`)

- **Lỗi thật của Docker daemon (`NOT_RUN_LIVE_DAEMON_FAILURE`)**: audit không dừng daemon Docker, không dùng container lạ và không ép daemon hỏng thật. Nhánh cách ly được chứng minh tất định bằng shim subprocess tiến trình cục bộ `PROCESS_LOCAL_CLEANUP_SHIM_FAULT_INJECTION_NOT_DAEMON_STOP`; không tuyên bố đây là lỗi daemon thật.
- **Sandbox Linux external (`NOT_RUN_EXTERNAL_SANDBOX`)**: chưa chạy topology Linux `--network none` + Unix socket/rootless; trên Windows phạm vi là loopback TCP với `productionIsolationEvidence=false`.
- **Spring live (`NOT_RUN_SPRING_LIVE`)**: chưa nối qua Spring worker/HTTP thật; audit dùng trực tiếp `executor.execute_job`, `Slot`, driver và comparator sạch của `workers/sql`.
- **GitHub Actions CI (`NOT_RUN_CI`)**: chưa chạy CI; bằng chứng là chạy cục bộ trên cây `git archive HEAD` sạch.
- **Human study (`NOT_RUN_HUMAN_STUDY`)**: không có nghiên cứu người học; chứng nhận G6/Phase 52 vẫn giữ mở.
- **Giả nhãn container trên daemon thật / quét dọn container cách ly do bên thứ ba tạo** chưa chạy; `reap_expired()` chỉ được kiểm trên manifest cách ly do chính audit tạo.
