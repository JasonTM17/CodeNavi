<!-- layout: historical -->

# Fencing single-writer và cổng cutover — Phase 17 (TC-17) và Phase 18 (TC-18)

## 1. Phạm vi kiểm chứng, nhãn bằng chứng và điều không được kết luận

Tài liệu này mô tả bằng chứng kiểm chứng cho hai mục kiểm tra bàn giao của Phase 17 và Phase 18 trên kiến trúc đích thuần PostgreSQL 17 (theo [ADR 0015](../../adr/0015-spring-pure-postgresql-modular-monolith.md), liên quan cổng ngoại tuyến Phase 99 tại [cutover-verification-tc99.md](cutover-verification-tc99.md) và [backup-restore.md](../../backup-restore.md)).

### 1.1 Trung thực phạm vi (bắt buộc đọc trước mọi con số)

- Nhãn bằng chứng TC-17 là `writerProcessesModelOnRealPostgres17`: các lệnh SQL, khóa hàng, trigger, sequence watermark, LSN, bảng lịch sử lease và transaction nghiệp vụ đều chạy **thật trên PostgreSQL 17.12** (`SHOW server_version` = `17.12 (Debian 17.12-1.pgdg13+1)`, `server_version_num` = `170012`) trong một container disposable được tạo và xóa riêng cho bài kiểm.
- Hai "bên" Node và Spring trong diễn tập này là **hai tiến trình hệ điều hành (Python writer processes, mỗi bên một tiến trình riêng mở các kết nối `psycopg` 3.3.9 độc lập)** cộng bộ điều phối. Chúng mô phỏng hai hệ staging ở tầng writer/queue/ledger. Đây **không** phải Spring Boot HTTP staging thật, không phải hai cụm PostgreSQL vật lý độc lập, và không phải nghiệm thu hai staging HTTP thật.
- Vai trò người quyết định dừng trong biên bản là **vai trò policy mô phỏng** (`simulatedHumanDecisionRole`). Mọi chữ ký/phê duyệt con người giữ nguyên `humanSignOff: "pending"` và `ownerSignOff: "pending"` (`PENDING_HUMAN`), không điền tên hay chữ ký giả của con người thật.
- TC-18 là **mô hình cổng chuyển lưu lượng thuần** (state machine xác định, chạy offline). Kịch bản chênh lệch điểm của TC-18 được chạy như mô phỏng đúng yêu cầu "Giả lập một chênh lệch điểm".

Các phạm vi sau là **`NOT_RUN`** trong bài này (tuyệt đối không suy diễn từ kết quả container đơn lẻ):

| Hạng mục chưa chạy | Trạng thái | Lý do kỹ thuật |
|---|---|---|
| Node staging HTTP thật và Spring staging HTTP thật | `NOT_RUN` | Không dựng hai hệ HTTP staging thật; Spring Boot chưa được khởi chạy ở đây |
| Chạy Android và web với Spring cùng worker thật đủ M01–M16 | `NOT_RUN` | Không có app Android thiết bị/emulator và bốn máy chấm thật trong phạm vi này |
| Patroni Primary `kill -9` failover `RPO=0` (`OJ-DRILL-01`) trên cụm PostgreSQL 17 HA | `NOT_RUN` | Container kiểm là PostgreSQL đơn nút, không có Patroni/etcd/Sync Standby; kịch bản Patroni HA `kill -9` vẫn `NOT_RUN` |
| `pgBackRest` WAL archiving xanh và PITR + Post-PITR Tombstone Replay trên HA | `NOT_RUN` | Binary `pgbackrest` không có trên máy (`where pgbackrest` exit 1), không có cụm HA/repository lưu trữ PITR |
| `amcheck` trên cụm PostgreSQL 17 HA thật và `Sync Standby` trạng thái sync | `NOT_RUN` | Không có cụm HA để chứng nhận |
| PgBouncer transaction pool, 99 bài + 12 thế giới campaign qua `content_seed_runs`, Flyway `V0001..V0013` Expand trên cụm HA đích | `NOT_RUN` | Không chạy Flyway/content seed của hệ Spring thật trong container kiểm |
| Quay lui 2 chiều `Spring vN ↔ Spring v(N-1)` trên cụm HA và Android maintenance D6 | `NOT_RUN` | Chỉ mô hình cổng quay lui có kiểm logic; không chạy hai phiên bản Spring thật |
| Hồ sơ 08 và 14 hoàn chỉnh, khóa đủ SHA/digest/versionCode/checksum/chữ ký Android trên kênh kín, duyệt cài mới/nâng cấp | `NOT_RUN` / `PENDING_HUMAN` | Thiếu chứng cứ phát hành và thiết bị thật; không tự phong nghiệm thu |
| Biên bản quan sát vận hành thật ít nhất 7 ngày (`pg_stat_io`, autovacuum, chi phí, SLO, phiên cũ) | `NOT_RUN` | `real7DayObservation: "NOT_RUN"`, `observationWindow7d: "NOT_RUN"`; không bịa 7 ngày log |
| Chữ ký vận hành/chủ sản phẩm/người trực/người quyết định dừng và duyệt hết hạn rollback | `PENDING_HUMAN` | `humanSignOff: "pending"`, `ownerSignOff: "pending"` |

## 2. Vị trí tệp và lệnh kiểm

Module và kiểm chứng mới nằm tại các đường dẫn sau (tất cả là file mới, không sửa tracked file nào khi tạo):

- Orchestrator chính và module model export: `infra/release/cutover-fencing-audit.mjs` — pure khi import, chỉ chạy live khi CLI có cờ `--run`.
- Mô hình cổng Phase 18 thuần: `infra/release/cutover/cutover-gate-model.mjs` — không import `fs`/`child_process`/`net`.
- DDL, trigger và script Python `psycopg` nhúng dưới dạng chuỗi: `infra/release/cutover/pg-fencing-sql.mjs`. Script Python được truyền qua `python -B -c` (mật khẩu chỉ qua biến môi trường `PGPASSWORD` của tiến trình con, không truyền qua argv), đặt `sys.dont_write_bytecode = True` và `PYTHONDONTWRITEBYTECODE=1`, không tạo file `.py` hay `.pyc` trong repo.
- Bằng chứng snapshot có hash: `infra/release/cutover-audit-evidence-v1.json` kèm `payloadSha256` tính trên canonical JSON (sắp xếp khóa đệ quy, chuỗi chuẩn hóa LF `\n`, loại trường `payloadSha256` trước khi băm SHA-256).
- Test model thuần: `tests/infra/cutover-model-tc17-18.test.mjs` (không đọc `.git`, không đọc thư mục kế hoạch, 0 skipped).
- Test live Docker opt-in: `tests/infra/cutover-pg17-docker.test.mjs` (bật bằng `CODENAVI_CUTOVER_DOCKER=1`; không bật env vẫn chạy 1 sanity test và 0 skipped).

Các lệnh kiểm chứng (thư mục gốc của bản sao kiểm, thiết lập `PYTHONDONTWRITEBYTECODE=1`):

```sh
node --test tests/infra/cutover-model-tc17-18.test.mjs
CODENAVI_CUTOVER_DOCKER=1 node --test tests/infra/cutover-pg17-docker.test.mjs
node --test tests/infra/cutover-pg17-docker.test.mjs
node --test tests/infra/cutover-model-tc17-18.test.mjs tests/infra/cutover-pg17-docker.test.mjs
node infra/release/cutover-fencing-audit.mjs --run
```

Biên bản và log chi tiết khi chạy `--run` được ghi vào thư mục báo cáo gitignored của lộ trình (không được test thuần đọc và không đưa vào commit). Đường dẫn Python mặc định mượn interpreter venv SQL của workspace hiện tại (có package `psycopg` 3.3.9); khi chạy trên cây `git archive HEAD` sạch (không chứa thư mục venv) module tự fallback sang interpreter venv tại `D:/CodeNavi/workers/sql` hoặc override qua biến môi trường `CODENAVI_SQL_PYTHON`. Cấm `pip install`.

## 3. An toàn Docker và cổng

- Image ghim đúng digest: `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57` (đã kiểm bằng `docker image inspect` trước khi chạy; chỉ `docker pull` đúng digest nếu máy chưa có). Không dùng tag lơ lửng, không sửa `infra/docker/compose.yaml`.
- Tối đa **1 container** cùng lúc, tên `cn-cutover-pg-<12 hex ngẫu nhiên>` từ `crypto.randomBytes(6)`, label `io.codenavi.audit=tc17-cutover`, chạy `--rm` kèm `--tmpfs /var/lib/postgresql/data:rw,size=512m` (xóa container là dữ liệu biến mất hoàn toàn).
- Bind cổng `-p 127.0.0.1::5432`: Docker cấp cổng host ngẫu nhiên trên loopback. Lần đo lưu trong evidence dùng cổng `53100`, đo `hostIp = 127.0.0.1`, `port8888Used = false`. Không bao giờ bind `0.0.0.0` hay cổng 8888.
- Mật khẩu 48 ký tự hex sinh bằng `crypto.randomBytes(24)` chỉ truyền qua `-e POSTGRES_PASSWORD=...` và env tiến trình con; không ghi vào file hay log, mọi thông báo lỗi từ `docker`/Python đều che mật khẩu thành `***`.
- Dọn dẹp trong `finally`: đóng tiến trình Python, kiểm lại đúng label `tc17-cutover` và regex tên rồi `docker rm -f <đúng tên container của mình>`. Không bao giờ gọi lệnh dừng/xóa lên ID ngoài tên container tự tạo.
- Bảo toàn baseline: trước chạy chụp danh sách ID container (`docker ps -aq`, `docker ps -q`) và tập hạ tầng được bảo vệ (mọi container có label compose project cộng các container hạ tầng chạy dài ngày tên bắt đầu `autonova-`, `codenavi-restore-`, `ecommerce_car-`, `nexachat-`, `cn-tutor93-`, `codenavi-sql-`). Sau chạy kiểm: số container label `io.codenavi.audit=tc17-cutover` còn lại = **0**, `baselineProtectedMissingIds` rỗng và `baselineProtectedRunningMissingIds` rỗng (0 hạ tầng ngoài bị xóa/dừng). Trên máy dùng chung có các agent khác chạy container test `--rm` riêng, biến động của các container tạm đó được ghi nhận thông tin riêng chứ không tính là thao tác của bài kiểm.

## 4. Kiến trúc fencing trên PostgreSQL 17 thật

### 4.1 Vì sao đặt hai bảng hàng đợi trong cùng một database PostgreSQL thật

Nếu đặt `queue_node` và `queue_spring` ở hai database tách biệt còn bảng `fence_epoch` ở database thứ ba, transaction `INSERT` kết quả và kiểm tra `FOR SHARE` trên `fence_epoch` không thể nằm trong **một transaction ACID cục bộ** (trừ khi dùng 2PC `PREPARE TRANSACTION`), làm hở cửa sổ race giữa lúc kiểm fence và lúc commit kết quả.

Vì vậy thiết kế này dùng **một cụm PostgreSQL 17.12 thật, một database**, nhưng tách bạch vật lý logic bằng **bốn bảng riêng**:

- Hai hàng đợi tách biệt: `queue_node` (có `CHECK (side = 'node')`, PK `attempt_id`) và `queue_spring` (`CHECK (side = 'spring')`, PK `attempt_id`).
- Hai kho kết quả tách biệt: `results_node` và `results_spring` (mỗi bảng có `attempt_id TEXT UNIQUE NOT NULL`, `writer`, `epoch`, `payload_hash`, `seq` lấy từ sequence toàn cục `cutover_result_seq`, `fence_checked_at`, `replicated`, `backend_pid`).

Bằng chứng cách ly hàng đợi được đo bằng hai cơ chế độc lập:

1. **Bộ đếm bảng chạm tới của từng worker process** (ghi lại mọi tên bảng xuất hiện trong SQL phát từ tiến trình worker): tiến trình Node worker chỉ chạm `queue_node` và `results_node`; tiến trình Spring worker chỉ chạm `queue_spring` và `results_spring`. Không worker nào đọc hay ghi bảng hàng đợi/kho kết quả của bên kia.
2. **Trigger PostgreSQL `BEFORE INSERT`** trên cả bốn bảng hàng đợi/kết quả: mọi trigger đều chạy `PERFORM 1 FROM fence_epoch ... FOR SHARE`. Vì `FOR SHARE` lấy row lock chia sẻ ngay cả khi câu `INSERT` đến từ một session SQL trực tiếp bỏ qua tầng ứng dụng (rogue insert), trigger buộc bên không phải chủ ghi hoặc sai epoch bị chặn. Lệnh `INSERT` rogue trực tiếp vào bảng hàng đợi bên cũ sau chuyển ghi bị trigger từ chối (`committed = false`).

Ngoài ra bảng `fence_rejections` ghi lịch sử các lần bị từ chối ghi với `observed_active_writer`, `observed_epoch`, `observed_state` và `reason = 'FENCED_WRITE_REJECTED'`.

### 4.2 Bảng `fence_epoch` và cơ chế `FOR SHARE` đối lập `FOR UPDATE`

Bảng trung lập `fence_epoch` chỉ có đúng 1 dòng (`singleton boolean PRIMARY KEY CHECK (singleton)`):

| Cột | Kiểu / ràng buộc | Ý nghĩa |
|---|---|---|
| `active_writer` | `text CHECK IN ('node','spring')` | Bên duy nhất được quyền ghi ở epoch hiện tại |
| `epoch` | `bigint CHECK (>= 1)` | Fencing token đơn điệu, chỉ tăng 1 ở mỗi lần chuyển quyền |
| `state` | `'NORMAL'` / `'DRAINING'` / `'FREEZING'` | Trạng thái điều phối: mở thường, đang drain lượt đã nhận, hoặc đóng cứng |
| `lease_open` | `boolean` | Cờ cấp lease/enqueue mới (`true` chỉ khi `state='NORMAL'`) |
| `cut_id` | `uuid` | Định danh lần cắt gần nhất |
| `updated_at` | `timestamptz` | Mốc cập nhật `clock_timestamp()` |

Quy tắc trong từng transaction trên cùng một kết nối DB:

1. **Enqueue (`enqueue`)**: mở transaction → `SELECT active_writer, epoch, state, lease_open FROM fence_epoch WHERE singleton = true FOR SHARE` (giữ `FOR SHARE` tới commit/rollback) → chỉ khi `active_writer = mySide AND state = 'NORMAL' AND lease_open = true` mới `INSERT` vào `queue_<mySide>` và commit. Không thỏa thì `ROLLBACK` và trả `ENQUEUE_REJECTED_FROZEN` (client ghi nhận từ chối và gửi lại sau khi hàng đợi mở).
2. **Ghi kết quả (`write_result`)**: mở transaction → `SELECT ... FOR SHARE` trên đúng dòng `fence_epoch` → kiểm `active_writer = mySide AND epoch = myLeaseEpoch` và `state = 'NORMAL'` (đường xử lý thường) hoặc `state IN ('NORMAL','DRAINING')` chỉ dành cho drain nội bộ ở bước 3 của bộ điều phối khi `lease_open = false` → claim dòng `queue_<mySide>` bằng `FOR UPDATE`, ghi `results_<mySide>` với `ON CONFLICT (attempt_id) DO NOTHING` và đánh dấu hàng đợi `DONE` → commit. Sai fence thì `ROLLBACK`, ghi `fence_rejections` và trả `FENCED_WRITE_REJECTED`.
3. **Đổi trạng thái/chuyển chủ ghi của coordinator**: thực hiện `UPDATE fence_epoch ...` (lấy exclusive row lock tương đương `FOR UPDATE`). Theo ma trận tương thích khóa hàng của PostgreSQL, khóa `FOR UPDATE` xung đột với `FOR SHARE` nên:
   - Nếu writer cũ đang giữ `FOR SHARE` (đang xử lý lượt chậm), `UPDATE` của coordinator **bị chặn chờ** cho tới khi writer cũ commit (hoặc rollback) xong. Không thể có cảnh `UPDATE` đổi chủ ghi commit trong khi transaction nghiệp vụ cũ vẫn đang chạy.
   - Sau khi `UPDATE` commit, mọi transaction mới `SELECT ... FOR SHARE` đọc được giá trị mới đã commit (`active_writer` và `epoch` mới) nên bên cũ nhất định bị từ chối.
   - Bổ sung trigger `PERFORM ... FOR SHARE` trên `results_*` (chỉ miễn cho bản sao reconciliation có `replicated = true`) để kể cả SQL direct insert bỏ qua ứng dụng cũng không thể commit ghi trái quyền.

Tính chất định lượng: không tồn tại hai transaction ghi nghiệp vụ từ hai bên khác nhau cùng đang mở chưa kết thúc sau điểm cắt; mọi commit của bên cũ nằm trước thời điểm handover, mọi commit của bên mới nằm sau khi transaction handover commit.

### 4.3 Lịch sử lease `writer_lease_history` không giao nhau và watermark kỹ thuật

Mỗi lease được ghi vào `writer_lease_history` (`lease_seq`, `cut_id`, `writer`, `epoch UNIQUE`, `state`, `granted_at`, `revoked_at`, `lsn`). Ở bước chuyển chủ ghi, cùng một giá trị `clock_timestamp()` (`t_handover`, đọc sau khi khóa hàng đã về `FREEZING`) được dùng cho cả `revoked_at` của lease cũ lẫn `granted_at` của lease mới. Vì vậy các khoảng quyền ghi theo nửa khoảng đóng-mở `[granted_at, revoked_at)` tiếp giáp nhau tại đúng một mốc biên và giao nhau bằng **0**.

Hai mốc kỹ thuật thật của PostgreSQL được ghi tại bước 1 vào `cutover_audit`:

- `pg_current_wal_lsn()`: vị trí LSN hiện tại trong stream WAL của cụm PostgreSQL tại điểm cắt (đơn vị byte offset WAL, kiểm chứng bằng `cutover-gate.mjs` của Phase 99 có parser LSN).
- `last_value` của sequence `cutover_result_seq` làm `cutover_seq` watermark: mỗi dòng kết quả có `seq` từ sequence toàn cục này, cho phép đếm chính xác các lượt ghi sau watermark (`seq > cut_seq`) cũng như toàn bộ delta còn thiếu chưa có ở kho mục tiêu.

## 5. Trạng thái tại từng bước cắt (cả hai chiều)

### 5.1 Bảng máy trạng thái lý thuyết (bám sát thứ tự plan: "Ghi điểm cắt, ngừng cấp lease, khóa chủ ghi cũ, đối soát delta rồi mới cho hệ mới nhận. Lặp theo chiều ngược")

| Bước | Tên thao tác | Trước khi commit bước (thuận `node → spring`) | Sau khi commit bước (thuận) | Tác dụng fencing và hàng đợi |
|---|---|---|---|---|
| 0 | Trạng thái nền | `active_writer=node`, `epoch=E`, `state=NORMAL`, `lease_open=true` | Giữ nguyên, tải nền 4 loop liên tục từ cả 2 process | Chỉ Node enqueue/ghi thành công; Spring enqueue bị từ chối |
| 1 | Ghi điểm cắt | Tạo `cut_id` mới; lượt chậm in-flight của Node đã chèn và đang giữ `FOR SHARE` + `pg_sleep` | Ghi `cutover_audit` order 1 với LSN WAL thật và `cut_seq`; `fence_epoch` chưa đổi (`node`, `E`, `NORMAL`) | Đánh dấu mốc kỹ thuật, chưa mở bất cứ quyền nào cho Spring |
| 2 | Ngừng cấp lease | Coordinator `UPDATE fence_epoch` chờ khóa hàng của lượt in-flight | `active_writer=node`, `epoch=E`, `state=DRAINING`, `lease_open=false` | Hàng đợi Node ngừng nhận enqueue mới (`ENQUEUE_REJECTED_FROZEN`); lượt in-flight cũ đã commit trước khi bước 2 commit |
| 3 | Khóa chủ ghi cũ | Drain mọi dòng còn `QUEUED` trong `queue_node` bởi chính writer Node (`lease_open=false` nên không sinh thêm hàng đợi mới), sau đó `UPDATE` khóa cứng | `queue_node` còn `QUEUED` = 0; `state=FREEZING`, `lease_open=false`, `active_writer=node`, `epoch=E` | Không bên nào ghi thêm; bên cũ bị khóa hoàn toàn kể cả ghi kết quả |
| 4 | Tăng epoch đơn điệu và đổi chủ ghi (chưa mở) | CAS `WHERE singleton=true AND epoch=E` trong transaction | `active_writer=spring`, `epoch=E+1`, `state=FREEZING`, `lease_open=false`; đóng lease `(node,E)` mở lease `(spring,E+1)` tại cùng `t_handover` | Các ghi muộn của Node mang epoch cũ bị `FENCED_WRITE_REJECTED`; Spring vẫn chưa mở nhận |
| 5 | Đối soát delta 2 lần | Cả hai hàng đợi đều đóng; chỉ coordinator chạy reconcile idempotent | `INSERT INTO results_spring ... SELECT FROM results_node ... ON CONFLICT (attempt_id) DO NOTHING` chạy lần 1 rồi lần 2 trong 1 transaction | Lần 1 copy toàn bộ delta còn thiếu; lần 2 copy **0**; delta sau = **0**; bản sao giữ nguyên `writer` và `epoch` gốc, đánh `replicated=true` |
| 6 | Mở hàng đợi cho hệ mới nhận | Đã đối soát xong | `active_writer=spring`, `epoch=E+1`, `state=NORMAL`, `lease_open=true` | Chỉ từ lúc này Spring mới nhận enqueue/ghi mới |

Chiều ngược `spring → node` lặp đúng 6 bước trên với vai trò hoán đổi (`active_writer` từ `spring` về `node`, `epoch` từ `E+1` lên `E+2`, hàng đợi đóng mở đảo chiều, đối soát từ `results_spring` sang `results_node`). Vì hai kho đã được đồng bộ một phần ở lần cắt thuận, lần cắt ngược chỉ đưa thêm các kết quả Spring mới sinh kể từ sau lần cắt thuận vào `results_node`.

### 5.2 Bảng số đo thật trên PostgreSQL 17.12 (đo từ lần chạy được lưu trong evidence snapshot)

Bảng dưới đây là các giá trị đo thật được đọc lại từ `infra/release/cutover-audit-evidence-v1.json` (mọi giá trị này cũng được test kiểm lại và chạy lại độc lập khi bật `CODENAVI_CUTOVER_DOCKER=1`):

| Chỉ số | Chiều thuận `node → spring` | Chiều ngược `spring → node` |
|---|---|---|
| `cut_id` | `bb399747-70da-46d6-9368-de5271b89500` | `654d28fb-5902-4188-a5a0-5fd9accf96ee` |
| Epoch trước → sau | `1 → 2` (`epochCasUpdateRowcount = 1`) | `2 → 3` (`epochCasUpdateRowcount = 1`) |
| Watermark `cut_seq` (`last_value` của `cutover_result_seq`) | `131` | `508` |
| `pg_current_wal_lsn()` tại điểm cắt | `0/15A3CE8` | `0/1B08A08` |
| Lượt in-flight chậm (job id rút gọn) | `inflight-node-spring-b0c563c9-...` | `inflight-spring-node-42632dc7-...` |
| Số backend đang `pg_sleep` trong `pg_stat_activity` tại điểm cắt | `1` (xác nhận đang xử lý thật) | `1` |
| ThờI gian `UPDATE` ngừng lease chờ khóa hàng `FOR SHARE` (ms) | `1275.61` ms | `1281.41` ms |
| In-flight commit trước handover / trạng thái ghi | `true` / `COMMITTED` (1 lần) | `true` / `COMMITTED` (1 lần) |
| Dòng hàng đợi cũ còn `QUEUED` trước khi khóa cứng | `0` | `0` |
| `deltaBeforeReconcile` | `245` (trong đó sau watermark `114`) | `379` (trong đó sau watermark `124`) |
| `copiedRun1` → `deltaAfterRun1` | `245` → `0` | `379` → `0` |
| `copiedRun2` → `deltaAfterReconcile` | `0` → `0` | `0` → `0` |
| Probe enqueue khi đang freeze bị chặn | `8/8` (`ENQUEUE_REJECTED_FROZEN`) | `8/8` (`ENQUEUE_REJECTED_FROZEN`) |
| Burst đồng thời 100 lượt client trong lúc chuyển chiều | `100/100` được chấp nhận sau khi mở hàng đợi mới (có retry sau từ chối freeze) | `100/100` được chấp nhận sau retry |
| Ghi muộn của bên cũ sau handover | `25/25` bị `FENCED_WRITE_REJECTED`, `0` dòng lọt vào kho | `25/25` bị `FENCED_WRITE_REJECTED`, `0` dòng lọt vào kho |
| Rogue direct SQL `INSERT` bỏ qua app | `8/8` bị trigger chặn (`0` commit) | `8/8` bị trigger chặn (`0` commit) |

Tổng hợp độc lập sau cả hai chiều bằng câu SQL độc lập và kiểm chéo bằng tập hợp `attempt_id` từ các lượt enqueue đã chấp nhận:

| Phép kiểm tổng hợp | Kết quả đo |
|---|---|
| `hai_ben_ghi_cung_luc` (overlap khoảng lease khác bên bằng SQL `tstzrange` và kiểm chéo JS) | `0` |
| Cặp cùng `attempt_id` có `writer` khác nhau giữa hai kho | `0` |
| Dòng kết quả không nằm trong lease hợp lệ của `(writer, epoch)` lúc kiểm fence | `0` |
| Số lượt `accepted_enqueues` duy nhất | `843` |
| Số dòng `results_node` / `COUNT(DISTINCT attempt_id)` | `843` / `843` |
| Số dòng `results_spring` / `COUNT(DISTINCT attempt_id)` | `843` / `843` |
| Lượt accepted mà thiếu kết quả (`lostAcceptedCount`) | `0` |
| Dòng nhân đôi (`duplicateRowsCount`) | `0` |
| Chênh lệch đối xứng giữa hai kho sau hội tụ cuối | `0` |
| `fence_rejections` ghi nhận lý do `FENCED_WRITE_REJECTED` | `55` (gồm các lượt ghi muộn và retry của worker nền) |
| Số backend PostgreSQL khác nhau đã thực hiện ghi kết quả (`pg_backend_pid` distinct) | `66` |
| Tiến trình OS writer Node chạm bảng | `["queue_node","results_node"]` |
| Tiến trình OS writer Spring chạm bảng | `["queue_spring","results_spring"]` |
| Chuỗi `(writer, epoch)` của các lease | `(node, 1) → (spring, 2) → (node, 3)` (tăng đơn điệu không giảm) |
| Container label `io.codenavi.audit=tc17-cutover` còn lại / hạ tầng bảo vệ bị xóa-dừng | `0` / `0` |

### 5.3 Vai trò người quyết định dừng trong biên bản hai chiều

Biên bản hai chiều ghi rõ thứ tự thao tác 1–6, các sai lệch `deltaBeforeReconcile`/`deltaAfterWatermarkBefore` và kết quả sau đối soát, số lần bị chặn, và trường quyết định dừng:

- Trong lượt diễn tập này không có sự cố cần con người thật quyết định dừng thực vận hành (`autoStopTriggered: false` ở mức hạ tầng PG); mọi quyết định ngắt/dừng cổng lưu lượng khi có chênh lệch điểm đều do **cổng policy** phát ra (`STOP_RAMP_AND_RECONCILE`).
- Vai trò chịu trách nhiệm quyết định dừng được ghi bằng `stopDecisionRole: "simulatedHumanDecisionRole"`, kèm `humanSignOff: "pending"`, `ownerSignOff: "pending"`. Chữ ký con người thật là `PENDING_HUMAN`, chưa bàn giao nghiệm thu chính thức.

## 6. Mô hình cổng cutover Phase 18 và các điều kiện `NO_GO`

### 6.1 Ánh xạ mốc trong plan vào state machine

Plan Phase 18 có 6 mốc trong bảng ("Trước chuyển", "Chuyển đọc", "Chuyển ghi", "Phát Android", "Dừng hoặc quay lui", "Kết thúc") và quy trình sau phát hành quy định nhóm mở dần **"Nhóm nội bộ → một lớp thử → nhóm rộng hơn → toàn bộ"**. Plan không quy định con số phần trăm tải cụ thể cho từng nhóm; vì vậy mô hình dùng đúng 4 nhóm của plan làm danh tính nấc chính và gắn tỉ lệ phần trăm **minh họa** `5% → 25% → 50% → 100%` với nhãn `ratioSource: "illustrative-model-not-plan-number"`.

| Mốc trong plan | Mode / hành động mô hình | Điều kiện chuyển tiếp được kiểm | Hành vi khi sai |
|---|---|---|---|
| Trước chuyển | `PRE_CUTOVER` | `identityMatchesLocked === true` (SHA web/Spring, digest Go/Python/sandbox/gateway/schema, phiên bản đề, cờ, versionCode, checksum, chữ ký Android đã khóa) và `cutoverIdentitySignOff === true` | Lệch định danh: `NO_GO_RETURN_TO_PHASE_17` (`phase17ReturnedCount + 1`, trả về Phase 17). Thiếu phê duyệt: `PRE_CUTOVER_SIGN_OFF_MISSING` |
| Chuyển đọc | `SHADOW_READ` | Chỉ request xác nhận read-only và không ghi session/audit/cache bền/thống kê mới được phát sang so sánh trên bản sao | Request có side effect hoặc chưa xác nhận read-only: `BLOCKED_SIDE_EFFECT` (`SIDE_EFFECT_REQUEST_BLOCKED_FROM_SHARED_SOURCE`), tăng `sideEffectBlockedCount`, Node vẫn là chủ ghi duy nhất. Sai lệch/lỗi ở bước đọc: `WITHDRAW_TRIAL_GROUP` theo đúng luật plan "Nếu sai thì rút nhóm thử" |
| Chuyển ghi | `WRITE_CUTOVER` | Đủ 6 cờ: `amcheckOk`, `pgBackRestWalGreen`, `syncStandbySync` (RPO=0), `contentSeed99AndCampaignLoaded` (99 bài + campaign Git), `flywayExpandCompatible` (`V0001..V0013` Expand), `smokeWebOk` (đăng nhập/nộp/hủy/chấm/D6 trên web trước Android), và `activeSideLocked === true` | Thiếu cờ HA/seed/Flyway/smoke: `NO_GO` với `PRECONDITION_EVIDENCE_MISSING` và mã cụ thể từng thiếu. Chưa khóa bên đang hoạt động: `WRITER_LOCK_REQUIRED_BEFORE_SWITCH`, giữ nguyên chủ ghi cũ |
| Phát Android (mở dần theo nhóm) | `RAMP_UP` với 4 nấc `internal` (5% minh họa, kênh nội bộ), `pilot_class` (25% minh họa, lớp thử), `wider_group` (50% minh họa, nhóm rộng), `public` (100% minh họa, công khai sau duyệt) | Cần `rollbackPathTested === true` và `metricsObserved === true` để vào ramp; mỗi lần tăng nấc cần `observedFullSessionAtStage === true` (theo dõi ít nhất một phiên học đủ lưu lượng ở mỗi bước) và `scoreDiscrepancy` không vượt ngưỡng `0` | Chưa thử rollback/thiếu metric: `NO_GO` `ROLLBACK_PATH_OR_METRICS_NOT_PROVEN`. Chưa đủ lưu lượng phiên: `STAGE_OBSERVATION_INCOMPLETE` |
| Dừng hoặc quay lui | `STOP_RAMP_AND_RECONCILE` (chênh lệch điểm trước bước tăng) hoặc `ROLLBACK_TO_PREVIOUS_VERSION` vào mode `ROLLBACK_HOLD` (khi có P0/`errorRateBreach`) | Chênh lệch điểm (`abs(scoreDiscrepancy) > 0`): dừng tăng ngay, `rampHalted=true`, `reconciling=true`, `reconciled=false`, giữ nấc trước. P0: hạ traffic về `Spring v(N-1)` trên cùng cụm PG 17 HA (`rollbackTargetVersion: "Spring v(N-1)"`), đặt ratio về 0 | Mọi yêu cầu tăng tỉ lệ tiếp khi chưa xong đều bị từ chối `RAMP_HALTED_PENDING_RECONCILIATION` |
| Kết thúc / Quan sát hết hạn rollback | `HOLD_FOR_ROLLBACK_WINDOW` → kiểm `evaluateRollbackWindow` (7 ngày = 168 giờ = `604800000` ms) | Đủ 168h **và** đủ cả 8 cờ evidence bắt buộc (`REQUIRED_ROLLBACK_EVIDENCE_FLAGS`) mới cho `rollbackExpired = true`; việc giải nhiệm Node ngoài mô hình còn cần con người xác nhận chi phí, SLO, lỗi bản cũ, snapshot và cập nhật README/ADR/OpenAPI/tài liệu vận hành | Chưa đủ 168h: `ROLLBACK_WINDOW_NOT_EXPIRED`. Đủ giờ nhưng thiếu bất kỳ cờ nào: `PRECONDITION_EVIDENCE_MISSING`. Cờ thực tế hiện tại luôn giữ `retireNodeAllowed: false` |

### 6.2 Tại sao TC-18 chọn `STOP_RAMP_AND_RECONCILE` thay vì tự đổi chủ ghi

Trong bảng plan có câu "Nếu sai thì rút nhóm thử" nằm ở hàng **Chuyển đọc** (khi chỉ so sánh request đọc và Node vẫn là bên ghi duy nhất). Còn yêu cầu **TC-18** nêu cụ thể ở bước tăng lưu lượng sau chuyển ghi: "Giả lập một chênh lệch điểm trước bước tăng tiếp. Dừng tăng ngay và đối soát, không tự đổi chủ ghi khi chưa khóa bên đang hoạt động."

Vì vậy mô hình phân biệt rõ hai quyết định:

- Ở `SHADOW_READ`: sai lệch thì `WITHDRAW_TRIAL_GROUP` (rút nhóm thử theo plan, Node vốn vẫn là chủ ghi nên không có chuyển chủ ghi).
- Ở `RAMP_UP`: chênh lệch điểm trước bước tăng (`threshold = 0` tuyệt đối vì plan yêu cầu "Không bỏ qua verdict hoặc điểm") trả `STOP_RAMP_AND_RECONCILE` — **dừng tăng ngay**, đặt `rampHalted = true`, `reconciling = true`, `reconciled = false` và mở lại khóa trạng thái (`activeSideLocked = false` vì đang nghi ngờ chất lượng bên đang hoạt động). Trong lúc này bộ điều phối bị cấm tự chuyển lưu lượng lên nấc cao hơn và bị cấm tự đổi `active_writer`: đổi chủ ghi khi chưa khóa bên đang hoạt động (`activeSideLocked === false`) bị từ chối bằng mã `WRITER_LOCK_REQUIRED_BEFORE_SWITCH` và `writerSwitchCount` không đổi (bằng 0 nếu trước đó chưa từng switch). Ngay cả khi đã truyền `activeSideLocked: true`, nếu đang còn `reconciling = true` hay `reconciled = false` thì lệnh switch vẫn bị từ chối (`RECONCILIATION_NOT_COMPLETE`).

Chỉ khi tuần tự hoàn tất: (a) đối soát xong với sai lệch dư = `0` (`COMPLETE_RECONCILIATION` đặt `reconciled: true`, `reconciling: false`), (b) khóa bên đang hoạt động có xác minh fence (`LOCK_ACTIVE_SIDE` với `fenceVerified: true` đặt `activeSideLocked: true`), mới có thể `RESUME_RAMP` và tiếp tục tăng tỉ lệ sau khi kiểm lại `scoreDiscrepancy = 0` và lưu lượng phiên đã đủ.

### 6.3 Số liệu kịch bản TC-18 đã chạy trên mô hình thuần

| Bước trong kịch bản | Hành vi / lệnh | Kết quả thực đo từ model |
|---|---|---|
| So định danh lệch ở mốc Trước chuyển | `identityMatchesLocked: false` | `NO_GO_RETURN_TO_PHASE_17`, `phase17ReturnedCount = 1` |
| Lọc đọc có side effect | 1 request đọc sạch + 5 biến thể ghi session/audit/cache bền/thống kê hoặc non-read | 1 request được phát shadow (`readForwardedCount = 1`), **5/5** bị chặn (`sideEffectBlockedCount = 5`), Node luôn là chủ ghi |
| Rút nhóm thử ở chuyển đọc | `WITHDRAW_TRIAL_GROUP` với `scoreDiscrepancy = 2` | `WITHDRAW_TRIAL_GROUP` / `TRIAL_GROUP_WITHDRAWN_PER_PLAN` |
| Vào chuyển ghi khi thiếu HA flags | Đặt `amcheckOk=false`, `pgBackRestWalGreen=false`, `syncStandbySync=false` | `NO_GO` / `PRECONDITION_EVIDENCE_MISSING` (liệt kê đủ mã thiếu), mode giữ `SHADOW_READ` |
| Đi tới nấc thử lớp `pilot_class` | 5% → 25% (minh họa) sau khi kiểm sạch và đủ phiên | `rampStageIndex = 1`, `trafficRatioPercent = 25`, `executedRampSteps` có **2** phần tử |
| **Tiêm chênh lệch điểm trước bước tăng 25% → 50%** | `STEP_UP_RAMP` với `scoreDiscrepancy = 1.25` | Decision **`STOP_RAMP_AND_RECONCILE`**, reason `SCORE_DISCREPANCY_BEFORE_STEP_UP`; `rampHalted = true`, `reconciling = true`, `reconciled = false`; **giữ nguyên nấc 25%**, `executedRampSteps` dừng ở **2** bước (không ghi bước 50%) |
| Cố tăng tỉ lệ tiếp khi đang halt | 5 lần `STEP_UP_RAMP` liên tiếp | **5/5** bị từ chối `RAMP_HALTED_PENDING_RECONCILIATION`, ratio vẫn 25% |
| Tự đổi chủ ghi khi chưa khóa bên đang hoạt động | 3 lần `SWITCH_ACTIVE_WRITER` với `activeSideLocked: false` | **3/3** bị từ chối `WRITER_LOCK_REQUIRED_BEFORE_SWITCH`; số lần tự đổi chủ ghi **= 0** |
| Đối soát sai lệch dư chưa về 0 | `residualScoreDiscrepancy = 0.5` | Từ chối `RECONCILIATION_RESIDUAL_DISCREPANCY` |
| Đối soát xong nhưng switch khi chưa khóa | `COMPLETE_RECONCILIATION(0)` rồi switch với `activeSideLocked: false` | Đối soát xong nhưng switch vẫn bị `WRITER_LOCK_REQUIRED_BEFORE_SWITCH` |
| Khóa đúng quy trình rồi resume | `LOCK_ACTIVE_SIDE(fenceVerified=true)` → `RESUME_RAMP` → bước lên 50% với `scoreDiscrepancy=0` | Resume hợp lệ, bước lên nấc 50% thành công sau kiểm sạch (`executedRampSteps` cuối: 5% → 25% → 50%) |
| Giữ AI đóng | Truyền `aiEnabled: true` trong payload 3 lần + gọi hành động `ENABLE_AI` | **4/4** bị từ chối `AI_MUST_REMAIN_DISABLED`; `aiEnabled` luôn `false` xuyên suốt trace (test mở rộng cả 400 bước ngẫu nhiên xác định đều `false`) |

## 7. Biên bản quan sát 7 ngày và hết hạn rollback trước giải nhiệm Node

### 7.1 Trạng thái thực tế: `observationWindow7d: "NOT_RUN"`

Trong thực tế bài kiểm này **không** có 7 ngày quan sát vận hành thật. Mọi biên bản và hồ sơ đều ghi:

```text
observationWindow7d: "NOT_RUN"
real7DayObservation: "NOT_RUN"
simulatedClock: true (chỉ dành cho phần kiểm logic đồng hồ giả ở mục 7.3)
humanSignOff: "pending"
ownerSignOff: "pending"
retireNodeAllowed (trên dữ liệu thật hiện tại): false
```

Vì vậy phần này chỉ cung cấp **khung mẫu biên bản và yêu cầu chứng cứ tối thiểu** để một đội vận hành thật điền sau khi chạy thật trên cụm PostgreSQL 17 HA — không được dùng chuỗi mô phỏng bên dưới để tick mục 7 ngày.

### 7.2 Khung mẫu biên bản 7 ngày và chứng cứ tối thiểu cần thu thập thật

| Yêu cầu bằng chứng tối thiểu trong 7 ngày thật | Nội dung phải có trong biên bản thật (khung mẫu để trống, chưa thu thập) |
|---|---|
| Nhịp thu thập và phủ lưu lượng | Mốc bắt đầu T0 (timestamp UTC, LSN, epoch, SHA release), các mốc T+24h, T+72h, T+120h, T+168h; mỗi nấc nhóm lưu lượng có ít nhất một phiên học đủ tải; chia theo phiên bản app, thiết bị và game |
| Phiên cũ và tương thích Android | Tỉ lệ phiên cũ còn hoạt động, lỗi version/contract, app links, M01–M16 và M16 (nháp trong bảo trì, không mất bài nộp sau T0) |
| Đồng bộ, dữ liệu và D6 | Số phiên đồng bộ lỗi, `D6` đối soát 100% (0 lệch verdict/điểm), số tombstone replay, bằng chứng 0% MongoDB trên đường production |
| Tải và PostgreSQL 17 HA (`pg_stat_io`, autovacuum) | Snapshot `pg_stat_io` đầu/cuối và chênh lệch reads/writes/evictions từng loại I/O; log autovacuum/autoprewarm, dead tuples, age của bảng lớn (`submission.records`, `judging.tasks`...), độ trễ replication và trạng thái `Sync Standby` (`sync_state = 'sync'`) |
| Sức khỏe cụm HA và sao lưu | `amcheck` chạy trên cụm HA 0 lỗi; trạng thái Patroni leader/standby không đổi ngoài diễn tập được duyệt; `pgBackRest` WAL archive backlog = 0 và tối thiểu một lần kiểm tra phục hồi/PITR đã duyệt |
| Lỗi, độ trễ và sai lệch điểm | Error rate, P95/P99 latency so mốc O1, số lần chênh lệch điểm > 0 (yêu cầu 0 hoặc mọi lệch đều có quyết định dừng/đối soát ghi lại), khiếu nại chấm sai |
| Chi phí và hành vi rờI bỏ | Chi phí mỗi lượt hoàn thành (completion rate), chi phí CPU/RAM/I/O mỗi ngày, hành vi rờI bỏ so với mốc trước chuyển |
| Đường quay lại giữ nguyên hiệu lực | Xác nhận quay lui `Spring v(N-1)` trên cùng PG 17 HA còn khả dụng, không bị hết hạn image/config, không bị đổi schema phá tương thích ngược |
| Chữ ký và phê duyệt con người thật | Tên và chữ ký thật của vận hành, chủ sản phẩm, người trực (`PENDING_HUMAN` hiện tại); quyết định gia hạn hay cho phép hết hạn rollback đã duyệt (`ownerSignOff` thật) |

Chỉ sau khi cả hai điều kiện đồng thời đạt: **(1)** đã quan sát thật ít nhất 7 ngày (`real7DayObservationComplete` thật sự `true`, có biên bản ký thật) **và (2)** thời hạn rollback đã duyệt đã hết hạn (`ownerSignOffApproved = true`), hệ mới mới được xem xét `retireNodeAllowed` — trước mọi thao tác giải nhiệm Node vẫn phải kiểm chi phí, SLO, lỗi bản cũ, lưu snapshot được phép và bộ kiểm thử hồi quy, rồi mới gỡ route, quyền DB, image và tiến trình backend Node cũ và cập nhật README, ADR, OpenAPI, tài liệu vận hành/hỗ trợ/phát hành.

### 7.3 Chuỗi kiểm logic trên đồng hồ giả (`simulatedClock: true` — KHÔNG phải quan sát thật)

Để kiểm nhánh logic đồng hồ mà không bịa thời gian thật, mô hình tiêm vào `simulatedElapsedMs` và trả nhãn `clockBasis: "injected simulatedElapsedMs (NOT wall-clock observation)"`. Có hai bộ cờ evidence:

- Bộ cờ giả định đầy đủ trong test (`hypotheticalEvidence`): bật cả 8 cờ `REQUIRED_ROLLBACK_EVIDENCE_FLAGS = true` để chứng minh mô hình không bị kẹt ở `false` mãi mãi và nhánh `168h` chỉ lật đúng khi đủ điều kiện.
- Bộ cờ thực tế hiện tại (`realEvidenceFlags`): cả 8 cờ đều `false` vì chưa có bằng chứng live thật.

| Mốc đồng hồ giả | `simulatedElapsedMs` | Với cờ evidence giả định đầy đủ: `rollbackExpired` / `retireNodeAllowed` / mã lý do | Với cờ evidence thực tế hiện tại: `rollbackExpired` / `retireNodeAllowed` / mã lý do |
|---|---|---|---|
| Bắt đầu `0h` | `0` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` |
| `24h` (1 ngày giả lập) | `86400000` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` |
| `72h` (3 ngày giả lập) | `259200000` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` |
| `167h59m` (sát hạn trước 1 phút) | `604740000` | **`false` / `false`** / `ROLLBACK_WINDOW_NOT_EXPIRED` | `false` / `false` / `ROLLBACK_WINDOW_NOT_EXPIRED` |
| `168h` (đủ 7 ngày trên đồng hồ giả) | `604800000` | **`true` / `true`** / `ROLLBACK_WINDOW_EXPIRED_AND_EVIDENCE_COMPLETE` | **`false` / `false`** / `PRECONDITION_EVIDENCE_MISSING` |
| `200h` (quá hạn nhưng trên dữ liệu thật) | `720000000` | `true` / `true` (chỉ khi mọi cờ giả định vẫn true) | **`false` / `false`** / `PRECONDITION_EVIDENCE_MISSING` |

Điều kiện if-and-only-if được kiểm cả hai chiều: tại `168h`, nếu chỉ một trong 8 cờ bắt buộc (`real7DayObservationComplete`, `pgBackRestWalArchiveGreen`, `patroniSyncStandbyRpoZero`, `amcheckCleanOnHa`, `springRollbackCompatibilityTested`, `phase17Accepted`, `phase14AndroidDossierComplete`, `ownerSignOffApproved`) bị tắt thì `rollbackExpired` và `retireNodeAllowed` đều là `false`. Kết luận cho dữ liệu thực tế hiện tại: **luôn `retireNodeAllowed = false`**, kể cả khi chạy kiểm trên đồng hồ giả đã vượt 168h.

## 8. Dossier cổng cho tình huống hiện tại của repo: `NO_GO`

Hàm `evaluateCurrentRepoDossier(facts)` đánh giá các sự kiện thật hiện có (không tự khai `true`): vì các điều kiện trước chuyển của plan chưa có bằng chứng live đầy đủ, kết quả hiện tại là:

- `decision: "NO_GO"`, `mode: "PRE_CUTOVER"`, `retireNodeAllowed: false`, `rollbackExpiredReal: false`, `aiEnabled: false`.
- `ownerSignOff: "pending"`, `humanSignOff: "pending"`, `stopDecisionRole: "simulatedHumanDecisionRole"`.
- `observationWindow7d: "NOT_RUN"`, `real7DayObservation: "NOT_RUN"`.

Danh sách 27 mục `MISSING_LIVE_EVIDENCE` được cổng nêu rõ (mã ổn định):

1. `MISSING_LOCKED_CANDIDATE_IDENTITY_MATCH_WITH_17` — chưa đối chiếu và khóa khớp định danh với bản đã nghiệm thu ở Phase 17.
2. `MISSING_ANDROID_RELEASE_SIGNATURE_AND_CHECKSUM_VERIFIED` — chưa xác minh chữ ký gói Android release và checksum trên kênh đã duyệt.
3. `MISSING_VERSIONCODE_SHA_DIGEST_CHECKSUM_LOCK` — chưa khóa đủ bộ SHA web/Spring, digest Go/Python/sandbox/gateway/schema, phiên bản đề, cờ, versionCode và checksum.
4. `MISSING_PHASE_14_ANDROID_DOSSIER_COMPLETE` — hồ sơ Android Phase 14 chưa đủ để bàn giao chuyển hệ thật.
5. `MISSING_PHASE_17_ACCEPTED_LIVE_STAGING` — Phase 17 chưa nghiệm thu đầy đủ trên hai staging thật (phụ thuộc Phase 08, 14 và 99 qua 06J chưa hoàn chỉnh).
6. `MISSING_PHASE_99_SIGNED_REHEARSAL_APPROVAL` — chưa có biên bản phê duyệt đã ký của diễn tập Phase 99 trên hạ tầng thật.
7. `MISSING_SPRING_STAGING_HTTP_LIVE_REHEARSAL` — Spring staging HTTP thật chưa được diễn tập trong bài này (`NOT_RUN`).
8. `MISSING_NODE_STAGING_HTTP_LIVE_REHEARSAL` — Node staging HTTP thật chưa được diễn tập song song hai hàng đợi thật (`NOT_RUN`).
9. `MISSING_M01_M16_ON_ANDROID_WEB_SPRING_REAL_WORKERS` — ma trận M01–M16 trên Android/web/Spring và worker thật chưa chạy.
10. `MISSING_PATRONI_KILL9_FAILOVER_RPO_ZERO_OJ_DRILL_01` — diễn tập Patroni Primary `kill -9` `RPO=0` trên cụm HA chưa chạy.
11. `MISSING_AMCHECK_CLEAN_ON_POSTGRESQL_17_HA` — `amcheck` trên cụm HA chưa chạy/xanh.
12. `MISSING_PGBACKREST_WAL_ARCHIVING_GREEN_ON_HA` — `pgBackRest` WAL archiving trên HA chưa xác nhận xanh (binary cũng đang vắng).
13. `MISSING_PGBACKREST_PITR_TOMBSTONE_REPLAY_DRILL` — diễn tập PITR trên đích trống + `amcheck` + Post-PITR Tombstone Replay chưa chạy.
14. `MISSING_SYNC_STANDBY_RPO_ZERO_STATUS` — chưa có trạng thái `Sync Standby` thật `sync` (`RPO=0`).
15. `MISSING_PGBOUNCER_TRANSACTION_POOL_VERIFIED` — PgBouncer transaction pool chưa kiểm chứng trong diễn tập này.
16. `MISSING_SPRING_VN_VN_MINUS_1_ROLLBACK_DRILL_ON_HA` — quay lui `Spring vN ↔ Spring v(N-1)` trên cùng cụm HA chưa diễn tập.
17. `MISSING_99_PROBLEMS_12_CAMPAIGNS_GIT_CONTENT_SEED_RUNS` — nạp sạch 99 bài + 12 thế giới từ Git vào `content_seed_runs` trên đích chưa kiểm trong phạm vi này.
18. `MISSING_FLYWAY_V0001_V0013_EXPAND_COMPAT_VERIFIED` — Flyway `V0001..V0013` tương thích ngược Expand trên đích chưa kiểm.
19. `MISSING_WEB_LOGIN_SUBMIT_CANCEL_GRADE_D6_SMOKE_LIVE` — smoke đăng nhập/nộp/hủy/chấm/D6 trên web thật trước Android chưa chạy.
20. `MISSING_ZERO_MONGODB_PRODUCTION_EVIDENCE` — bằng chứng 0% MongoDB trong cấu hình production mục tiêu chưa được cổng chấp nhận từ dữ liệu thật.
21. `MISSING_HUMAN_OWNER_PRODUCT_OPS_SIGN_OFF` — chưa có chữ ký biên bản vận hành/chủ sản phẩm (`PENDING_HUMAN`).
22. `MISSING_ON_CALL_PERSONNEL_CONFIRMATION` — chưa xác nhận danh sách người trực (`PENDING_HUMAN`).
23. `MISSING_HUMAN_STOP_DECISION_MAKER_SIGN_OFF` — chưa xác định/chưa ký bởi người quyết định dừng con người thật (`PENDING_HUMAN`).
24. `MISSING_7_DAY_REAL_OPERATIONAL_OBSERVATION` — thiếu biên bản theo dõi 7 ngày thật sau mở.
25. `MISSING_APPROVED_ROLLBACK_WINDOW_EXPIRY` — cửa sổ phục hồi/rollback đã duyệt chưa hết hạn trên thực tế.
26. `MISSING_POST_RELEASE_COST_SLO_LEGACY_ERROR_CHECKS` — chưa kiểm chi phí, SLO và lỗi bản cũ sau giai đoạn quan sát thật.
27. `MISSING_ANDROID_PUBLIC_RELEASE_CHANNEL_APPROVAL` — lộ trình kênh nội bộ → lớp thử → nhóm rộng → công khai sau duyệt chưa được duyệt phát hành công khai.

## 9. Đánh giá phạm vi checklist (đề xuất cho controller cập nhật)

Chỉ những mục được chứng minh đầy đủ theo đúng phạm vi nhãn của chúng mới đề xuất `tick` kèm ghi chú phạm vi:

- Phase 17, mục quy trình 6 bước cắt hai chiều: đề xuất `tick` trong phạm vi hai tiến trình writer mô phỏng chạy SQL thật trên PostgreSQL 17.12.
- Phase 17, mục TC-17: đề xuất `tick` trong cùng phạm vi trên (đã chèn lượt in-flight tại cả hai điểm cắt, đo 0 overlap quyền ghi, 0 mất, 0 nhân đôi).
- Phase 18, mục TC-18 (vốn yêu cầu "Giả lập"): đề xuất `tick` ở phạm vi mô hình cổng thuần.

Các mục còn lại của hai checklist giữ `open` (không sửa checklist trực tiếp trong module/test), lý do cụ thể nằm trong block JSON trả về cho controller để cập nhật theo whitelist của session chính.
