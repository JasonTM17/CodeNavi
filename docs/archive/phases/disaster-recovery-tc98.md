<!-- layout: historical -->

# Phase 98 / TC-98 — PITR PostgreSQL 17 thật và phát lại tombstone sau PITR

## 1. Lớp bằng chứng và kết quả tổng hợp

- **Lớp bằng chứng PITR:** `measured-pg17-pitr-container` — chạy PostgreSQL 17 vật lý thật trong Docker container trên máy dev (Docker Desktop Linux engine), dùng `pg_basebackup` thật + WAL archive thật + PITR vật lý (`recovery.signal` + `recovery_target_time` + `promote`) + `pg_checksums --check` thật trên cụm đã dừng sạch + `amcheck` thật + sổ tombstone JSONL độc lập trên host OS và Post-PITR Tombstone Replay thật hai lần.
- **Lớp bằng chứng pure mặc định:** các unit test pure (không Docker) kiểm toán RPO/RTO/LSN, cổng đọc 8 điều kiện fail-closed, parser/validator template `pgBackRest`, bộ quét secret và SQL replay idempotent.
- **File thực hiện:**
  - Module pure: `infra/release/disaster-recovery-gate.mjs`
  - Bộ test (pure mặc định + PITR opt-in bằng `CODENAVI_PG_PITR_DOCKER=1`): `tests/infra/disaster-recovery-tc98.test.mjs`
- **Tóm tắt lượt opt-in thật gần nhất (`runToken = c331597b`):** bộ test **PASS 5/5, 0 fail, 0 skipped**, drill thật **PASS**, dọn dẹp sạch **0 container/volume/network `cn-pg98-*` sót lại**, thư mục journal tạm đã xóa.
- **Kết luận ngưỡng quan trọng (trung thực):**
  - **Contest (`RPO = 0`, `RTO ≤ 30m`): RTO đạt (`PASS`), RPO không đạt (`FAIL`, RPO thực đo > 0) → tổng thể Contest `FAIL` trên topology chỉ có file-based WAL archive.** Nguyên nhân kiến trúc: `archive_mode` file-based (`archive_timeout = 5s`, archive theo segment) không phải synchronous streaming replication; mất cụm gốc khi chỉ dựa vào WAL file archive không thể cam kết `RPO = 0`. Đạt `RPO = 0` cho Contest bắt buộc cần Patroni Sync Standby với `synchronous_commit = on` (`OJ-DRILL-01`, `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §7).
  - **Practice (`RPO ≤ 5m` với trần duyệt 24h, `RTO ≤ 2h`): đạt cả RPO lẫn RTO (`PASS`).**
  - **pgBackRest binary trong image `postgres:17` chính thức: `ABSENT`** (đã kiểm thật bằng `command -v pgbackrest || echo ABSENT` bên trong container source của drill) → mọi phần chạy pgBackRest thật là **`pgBackRest: NOT_RUN`**, không bịa đã chạy pgBackRest. Bản PITR thật chạy bằng công cụ vật lý native `pg_basebackup` của PostgreSQL 17.

## 2. Cách ly môi trường và an toàn Docker host

- **Image ghim digest bắt buộc:** `postgres:17@sha256:00bac32e99d4924150fa2a55aa5ae7ef0cea493b04f9484af55219ca20152a57`.
- **Phiên bản thật trong container:**
  - `SELECT version()` = `PostgreSQL 17.12 (Debian 17.12-1.pgdg13+1) on x86_64-pc-linux-gnu, compiled by gcc (Debian 14.2.0-19) 14.2.0, 64-bit`
  - `SHOW server_version_num` = `170012`.
- **Mạng riêng hoàn toàn:** tạo Docker network bridge mới `cn-pg98-<rand8>-net` với cờ `--internal` và label `io.codenavi.tc98=<rand8>`. **Không container nào publish cổng TCP ra host** (kiểm `docker port` trả chuỗi rỗng trên cả source lẫn restore), mọi truy vấn qua `docker exec ... psql` bên trong container hoặc TCP nội bộ `src:5432` / `restore:5432` trên mạng `--internal` (giữa các container cùng mạng drill; mạng không có đường ra Internet). Cổng host **8888 tuyệt đối không bị bind/dùng/kill**, mọi cổng host khác cũng không bị đụng.
- **Xác thực không mật khẩu:** `POSTGRES_HOST_AUTH_METHOD=trust` (chỉ có trên mạng `--internal` cô lập của run), không truyền `POSTGRES_PASSWORD`/`PGPASSWORD` — test kiểm mảng `Config.Env` của cả source và restore trong `docker inspect` xác nhận **không có biến mật khẩu nào** và không có credential URI.
- **Tên & label cô lập:** mọi container/volume/network của run đều mang prefix `cn-pg98-<rand8>-...` và label `io.codenavi.tc98=<rand8>`. Không mount volume hay thư mục dữ liệu của bất kỳ container dự án nào khác.
- **Cleanup trong `try/finally`-style bắt buộc (chạy cả khi test fail):**
  - Chỉ gọi `docker rm -f -v <ID>` trên mảng `createdContainerIds` do chính run tạo, `docker volume rm <name>` trên mảng `createdVolumes` của run, `docker network rm <ID>` trên network do run tạo. Không chạy bất kỳ lệnh `prune` nào, không `docker kill` bừa.
  - Thư mục journal nằm tại `path.join(os.tmpdir(), 'cn-tc98-journal-<rand8>')` chỉ chứa `tombstones.jsonl` và `manifest.json`; trước khi xóa kiểm `lstat` không phải symlink/junction, cha đúng là `os.tmpdir()` và basename bắt đầu `cn-tc98-journal-` rồi mới `fs.rmSync`.
  - **Chống bằng chứng xóa nhầm tài nguyên bên ngoài:** test ghi lại chính xác danh sách ID/tên được truyền vào lệnh xóa và kiểm **giao của tập bị run xóa với tập baseline = 0** (`removedByUsIntersectsBaseline = 0`). Trên máy dev dùng chung có các agent khác chạy test song song nên container ephemeral của họ có thể tự xuất hiện/biến mất; test báo riêng số lượng baseline container biến mất (trong lượt pass gần nhất: `0` container, `0` volume, `0` network baseline biến mất — tức bảo toàn 100%).
  - Kết quả lượt pass gần nhất: tạo và xóa **15 container**, **5 volume**, **1 network** của run; còn sót lại **0 container, 0 volume, 0 network** `cn-pg98-*` (kiểm cả theo label); bên ngoài test sau lệnh opt-in cũng kiểm `docker ps -a`, `docker volume ls`, `docker network ls` không còn `cn-pg98-*`.

## 3. Schema, phân quyền và ánh xạ với ADR 0015

### 3.1 Schema tối thiểu tạo trên source

- `platform.schema_migrations(version text PK, applied_at timestamptz)` với `'2026.12.001'`..`'2026.12.003'`.
- `submission.records` (`record_id text PK`, `idempotency_key text NOT NULL UNIQUE`, `verdict text NOT NULL`, `created_at timestamptz NOT NULL DEFAULT clock_timestamp()`) với `fillfactor = 80`, không cột `source_code`.
- `submission.record_payloads` (`record_id text PK REFERENCES submission.records(record_id) ON DELETE CASCADE`, `source_code text NOT NULL`) — FK chỉ trong cùng schema `submission`.
- `platform.erasure_tombstones` (`entity_kind`, `entity_id`, `deleted_at`, `reason_code`, PK `(entity_kind, entity_id)`).
- `tutor.chunks` (`chunk_id PK`, `source_id`, `content_text`) và sổ `tutor.tombstones` (`chunk_id PK`, `source_id`, `deleted_at`) **không FK** vào bảng nội dung để tombstone sống độc lập.
- `platform.recovery_markers` để đặt sentinel sau `T_pitr`.
- Extension `amcheck` (kiểm index btree thật) và `unaccent` kèm hàm schema-qualified `public.immutable_unaccent(text)` (`SELECT public.unaccent('public.unaccent'::regdictionary, $1)`) theo khuyến nghị của ADR 0015 §8 để kiểm thêm `pg_dump`/`pg_restore` khi `search_path` rỗng.
- Hai role thật: `app_reader` chỉ có `SELECT` trên `submission.records`, bị `REVOKE` trên `submission.record_payloads`; `payload_owner` có `SELECT` trên cả hai bảng.

### 3.2 Đối chiếu và ghi rõ khác biệt có chủ đích so với ADR 0015 / thiết kế group 19

- `docs/adr/0015-spring-pure-postgresql-modular-monolith.md` §4 và `docs/data-ownership-erasure.md` §4.5 mô tả chính sách S5 production: đặt `source_code = NULL` trên `submission.record_payloads` trong khi **giữ dòng `submission.records`** (điểm/verdict) để D6 và bảng điểm contest không đổi; đồng thờI DDL group 19 dùng `platform.erasure_tombstones(domain_id, subject_hash, scope, erased_at, ...)` và `tutor.tombstones(source_id, revision_id, domain_id, revoked_epoch, revoked_at, reason)`.
- Drill TC-98 này theo đúng SQL bắt buộc trong brief giao việc: xóa dòng trong cả `submission.record_payloads` lẫn `submission.records` cho 3 bản ghi bị xóa và dùng schema tombstone khóa thực thể `(entity_kind, entity_id)` / `chunk_id` đơn giản hóa để đối chiếu bằng số đếm tuyệt đối (`0` dòng cha và `0` dòng payload/marker còn sót). Vì đó là dữ liệu tổng hợp của drill trên container thử, không ảnh hưởng production.
- **Điểm giữ nguyên nguyên tắc append-only từ ADR:** lệnh `INSERT` tombstone dùng **`ON CONFLICT (...) DO NOTHING` thay vì `DO UPDATE`/`DELETE`** trên bảng tombstone (`docs/data-ownership-erasure.md` yêu cầu sổ tombstone append-only, `REVOKE UPDATE, DELETE`). Nhờ đó phát lại lần 2 vẫn thành công, không lỗi duplicate key và không cập nhật/xóa bản ghi sổ tombstone đã ghi.
- Các bước production bắt buộc khác trong `docs/data-ownership-erasure.md` §4.5 mà drill cục bộ chưa làm trên hạ tầng thật: purge cache tiến trình/ngoài và rebuild index RAG từ dữ liệu sạch (`NOT_RUN` trên hạ tầng cache/index thật), replay delta đã kiểm chứng sau restore (`NOT_RUN`), **chữ ký ngườI thứ hai (second-person E12 sign-off)** trước khi mở ingress thật (`NOT_RUN`).

## 4. Luồng dữ liệu, base backup, mốc `T_pitr` và WAL archive

1. **Batch A (trước base backup):** 12 dòng `submission.records` + payload (`A01`..`A10` mang marker `SYNTHETIC_CODE_MARKER_A_<i>` cùng `R_del1`, `R_del2`) + 4 chunk `tutor.chunks` (`chunk-keep-1`, `chunk-keep-2`, `chunk-del-1`, `chunk-del-2`). Đếm thật trên source = **12** dòng `submission.records`.
2. **Base backup vật lý `full1` thật:** container helper chạy cùng image pin digest trên mạng nội bộ, mount volume `<prefix>-backup` vào `/backup`:
   ```bash
   pg_basebackup -h <src-container-name> -p 5432 -U postgres -D /backup/full1 -Ft -z -X stream -P
   ```
   - Exit code **0**, tạo `base.tar.gz` và `backup_manifest` (file manifest độc lập cạnh file tar — đã kiểm nội dung JSON manifest và quét secret: **0 vi phạm secret**).
   - SHA-256 `full1/base.tar.gz` ở lượt `c331597b`: `6455e4324288a15302dfc52f252ddb03d6a596b11785a9427b77d22583e298de` (ghi nhận trước khi phá `full2_bad`, kiểm lại sau khi phá `full2_bad` — **không đổi**).
3. **`pg_dump` logic bổ sung (`pg_dump -Fc`):** chạy ngay sau `full1` trước Batch B khi source còn Batch A (12 bản ghi) → exit 0, lưu `/backup/logical_batchA.dump` để kiểm thêm bước `pg_restore` sau.
4. **Batch B sau `full1`:** thêm 6 dòng (`B1`..`B5` đúng tên và `R_del3` — tổng 18 dòng trên source). Sau khi `COMMIT`, lấy mốc từ **đồng hồ chính server PostgreSQL** bằng `clock_timestamp()`:
   - `T_pitr` literal cho `recovery_target_time`: **`2026-12-27 18:43:02.894628+00`** (ISO `2026-12-27T18:43:02.894Z`).
   - Quy ước đồng hồ: mốc so sánh dữ liệu dùng timestamp từ `clock_timestamp()` của chính PostgreSQL (tránh lệch giờ Windows host vs container Linux); RTO wall-time đo bằng `performance.now()` monotonic của host Node.
5. **Sau `T_pitr`:**
   - **Batch C:** `C1`, `C2`, `C3` được commit trong **3 transaction riêng biệt** với marker `SYNTHETIC_CODE_MARKER_C_1..3`. Commit timestamp trả về từ PG: `18:43:03.224Z`, `18:43:03.549Z`, `18:43:03.876Z` (ISO ngày 2026-12-27).
   - **Xóa S5/tombstone sau `T_pitr`** trong một transaction (mốc `deleted_at` lấy từ `clock_timestamp()` của transaction đó, timestamp ISO đọc lại từ chính kết quả psql):
     - `DELETE` `record_payloads` và `records` của `R_del1, R_del2, R_del3`, thêm 3 dòng `platform.erasure_tombstones` (`reason_code = S5_LEARNER_ERASURE`).
     - `DELETE` `tutor.chunks` của `chunk-del-1`, `chunk-del-2`, thêm 2 dòng `tutor.tombstones`.
     - Trước khi xóa, test đọc `source_code` / nội dung chunk trên source và tính **SHA-256** lưu vào journal (`sourceCodeSha256BeforeErase`); journal JSONL trên host **chỉ chứa hash SHA-256 và metadata**, test quét xác nhận **0 chuỗi mã thô marker** lẫn secret trong file journal. Tổng **5 sự kiện tombstone** ghi vào journal.
   - **Sentinel sau mốc:** thêm dòng `POST_TARGET_SENTINEL` vào `platform.recovery_markers` (cam kết sau `T_pitr`) để WAL archive chứa record commit sau `recovery_target_time`, giúp PG đi qua target và `promote` sạch.
6. **Đẩy và xác minh WAL vào `/wal_archive` bằng điều kiện thật (không sleep đoán mò):**
   - Ghi nhận segment trước switch từ `pg_walfile_name(pg_current_wal_lsn())` = `000000010000000000000004`, chạy `SELECT pg_switch_wal(); CHECKPOINT; SELECT pg_switch_wal();`.
   - Poll SQL thật trên `pg_stat_archiver` kết hợp `ls -1 /wal_archive` cho tới khi: `failed_count = 0` (assert cả trước switch `failed_count = 0` nhờ chown sẵn volume cho `postgres` ngay từ đầu), `archived_count` tăng (lượt cuối `6` segment archive), `last_archived_wal` ≥ segment trước switch (`000000010000000000000005` ≥ `...04`), và cả file segment trước switch lẫn `last_archived_wal` đều có mặt trong `/wal_archive`. Kết quả: đạt tất cả, `archive_timeout = 5` giây.
   - Trên source mount `/wal_archive` `rw` (bắt buộc để `archive_command` `test ! -f /wal_archive/%f && cp %p /wal_archive/%f` ghi WAL). Trên container restore và mọi helper restore mount `/wal_archive` **`read-only` (`:ro`)** (`restore_command = 'cp /wal_archive/%f %p'` chỉ đọc từ archive).

## 5. Sự cố kép: phá cụm source gần nhất + làm hỏng bản backup mới nhất `full2_bad`

### 5.1 Bản backup mới nhất bị làm hỏng bị từ chối

- Trước khi hủy source, chạy `pg_basebackup` thật lần hai tạo `full2_bad` (bản mới nhất, exit 0).
- Cố ý cắt cụt file `full2_bad/base.tar.gz` bằng `truncate -s` còn 40% kích thước gốc trong volume backup. Lượt `c331597b`:
  - Kích thước đổi từ **3.105.633 bytes xuống 1.242.253 bytes**.
  - SHA-256 đổi từ `091f0f0c25e7df5ed234230858244ba9f111b5be977ab30e7e89148e96ed4f9e` sang `4bc659e2aab30330b48b7c3f66bc4b317c8a93ea2acfef7194eec6dcbb7c4e03` (xác nhận file thật sự bị đổi byte và kích thước).
  - Trong lúc phá `full2_bad`, SHA-256 của `full1/base.tar.gz` đo lại vẫn đúng `6455e4324288a15302dfc52f252ddb03d6a596b11785a9427b77d22583e298de` — **bản trước nguyên vẹn tuyệt đối**.
- Thử giải nén phục hồi `full2_bad` vào một volume data mới tinh `<prefix>-dstbad-data`:
  - **Bị chặn ngay ở bước `tar -xzf` (kiểm toàn vẹn gzip EOF/CRC): exit code = `2`**.
  - stderr thật: `gzip: stdin: unexpected end of file` / `tar: Unexpected EOF in archive` / `tar: Error is not recoverable: exiting now`.
  - Vì bản hỏng đã bị chặn ngay ở `tar -xzf` (không sinh data directory hợp lệ), nhánh dự phòng `pg_checksums --check` trên thư mục lỗi không phải kích hoạt — ghi rõ cơ chế bắt được bản lỗi là **`tar -xzf` gzip EOF check (exit 2)**.
  - Cổng đọc của bản hỏng giữ **`readGateOpen === false`** (kiểm bằng hàm pure `openReadGate` với report trống).

### 5.2 Phá hủy cụm gần nhất trên source và đóng cổng đọc

- Lưu `lastPreDisasterCommitEpochSeconds` = `max(created_at)` của `submission.records` trên source trước khi xóa = `1798396983.712044` (lượt `c331597b`); số dòng `records` tạo sau `T_pitr` còn trên source = **3** (`C1, C2, C3`).
- Ghi mốc bắt đầu đồng hồ RTO `tIncidentStartWallMs = performance.now()` ngay trước khi thực thi sự cố phá hủy.
- Chạy SQL phá hủy thật trên source: `DROP TABLE submission.record_payloads; DROP TABLE submission.records;` → kiểm lại `SELECT count(*) FROM submission.records` **thất bại (psql exit ≠ 0)**; cờ model `readGateState.readGateOpen` = `false`. Sau đó xóa container source của riêng run (`docker rm -f -v <srcContainerId>`). Từ đây mọi đọc/ghi trên cụm gần nhất đều không thể thực hiện.

## 6. Phục hồi PITR vật lý từ bản trước `full1` và kiểm toàn vẹn trước replay

- Giải nén `/backup/full1/base.tar.gz` vào volume mới tinh `<prefix>-restore-data` (kiểm volume trống trước khi giải nén), ghi đè `postgresql.auto.conf` và tạo `recovery.signal` (`touch`), `chown` về `postgres:postgres`:
  ```ini
  restore_command = 'cp /wal_archive/%f %p'
  recovery_target_time = '2026-12-27 18:43:02.894628+00'
  recovery_target_action = 'promote'
  recovery_target_timeline = 'latest'
  archive_mode = 'off'
  listen_addresses = '*'
  port = 5432
  ```
  (Giá trị `recovery_target_time` thực tế mỗi lượt được lấy động từ `clock_timestamp()` của server source sau commit Batch B.)
- Start container restore mới hoàn toàn trên cùng mạng `--internal`, mount `<prefix>-wal` ở chế độ `:ro`, không publish cổng. Chờ `pg_isready` exit 0 **và** `SELECT pg_is_in_recovery()` = `f` (đã promote thành primary read-write sau PITR).

### 6.1 Bằng chứng PITR trần tự nó KHÔNG đủ (dữ liệu đã xóa bị hồi sinh)

Ngay sau promote và **trước** replay tombstone (read gate vẫn đóng), số đo thật:

| Phép kiểm trên cụm PITR trần (trước tombstone replay) | Giá trị kỳ vọng | Số đo thật lượt `c331597b` |
|---|---:|---:|
| `count(*) FROM submission.records WHERE record_id IN ('R_del1','R_del2','R_del3')` | > 0 (hồi sinh) | **3** |
| `count(*) FROM submission.record_payloads WHERE record_id IN ('R_del1','R_del2','R_del3')` | > 0 (payload bị hồi sinh) | **3** |
| `count(*) FROM submission.record_payloads WHERE source_code LIKE '%SYNTHETIC_DELETE_ME%'` | > 0 (source code bị xóa hồi sinh) | **3** |
| `count(*) FROM tutor.chunks WHERE chunk_id IN ('chunk-del-1','chunk-del-2')` | > 0 (chunk đã rút hồi sinh) | **2** |
| Số bản ghi Batch C (`C1, C2, C3`) có mặt sau PITR về `T_pitr` | 0 (sau mốc target) | **0** |
| Số sentinel `POST_TARGET_SENTINEL` có mặt sau PITR | 0 | **0** |
| Số dòng `submission.records` còn hiệu lực trước xóa | 15 (18 − 3 bị xóa; đúng tập ID mong đợi) | **15** (khớp từng ID) |
| `MAX` bản mới nhất trong `platform.schema_migrations` | `2026.12.003` | `2026.12.003` |
| `SHOW data_checksums` trên cụm restore | `on` | `on` |

Đây là bằng chứng cốt lõi của TC-98: **PITR trần đã hồi sinh 3 bản ghi submission cùng source_code và 2 chunk tài liệu đã bị xóa sau `T_pitr`** — bắt buộc phải có Post-PITR Tombstone Replay từ sổ ngoài độc lập trước khi mở đọc.

### 6.2 `pg_checksums --check` offline, `amcheck` và kiểm quyền `42501`

1. **Dừng sạch cluster restore** bằng `docker stop -t 20 <restoreId>`, xác minh `pg_controldata` trên helper container in ra `Database cluster state:               shut down` (`cleanShutdownVerified = true`). Không chạy `pg_checksums` trên thư mục data đang mở.
2. Chạy helper container `--user postgres --entrypoint pg_checksums` mount data volume chạy `pg_checksums --check -D /var/lib/postgresql/data`:
   - **Exit code = 0**
   - Output thật:
     ```text
     Checksum operation completed
     Files scanned:   977
     Blocks scanned:  2889
     Bad checksums:  0
     Data checksum version: 1
     ```
   - `docker start` lại container restore, chờ `pg_isready` + `pg_is_in_recovery() = f` thành công.
3. **`amcheck`** sau khi restart (extension `amcheck` đã tồn tại qua restore, `CREATE EXTENSION IF NOT EXISTS` idempotent exit 0):
   - Xác nhận đúng 3 index btree mục tiêu tồn tại trong `pg_class` (`records_pkey`, `records_idempotency_key_key`, `record_payloads_pkey` — kiểm cả `relnamespace` của schema `submission`).
   - Gọi `bt_index_check(c.oid, false)` cho cả 3 index bằng SQL với OID join `pg_namespace`: **exit code = 0**, 0 lỗi index.
4. **Kiểm quyền thật trên cụm restore:**
   - `psql -U app_reader` chạy `SELECT count(*) FROM submission.records` → **exit 0**.
   - `psql -U app_reader -v VERBOSITY=verbose` chạy `SELECT count(*) FROM submission.record_payloads` → **exit code = 3 (lỗi SQL)**, stderr chứa SQLSTATE thật **`42501`** và `permission denied for table record_payloads`.
   - `psql -U payload_owner` SELECT `submission.record_payloads` → **exit 0**.
   - Ma trận `has_table_privilege` = `t|f|t` đúng thiết kế.

## 7. Post-PITR Tombstone Replay từ sổ JSONL ngoài và cổng mở đọc 8 điều kiện

- Test đọc lại file `tombstones.jsonl` trên host bằng Node, quét 0 marker code thô và 0 secret, lọc bằng hàm pure `filterTombstonesForReplay` (chỉ giữ sự kiện `deletedAtIso <= disasterTimeIso`, sắp xếp xác định theo `(deletedAtIso, eventId)`, loại bỏ cả event giả lập sau thờI điểm sự cố — đã kiểm unit test). Lượt thật áp dụng **5/5 sự kiện** (`deletedAtIso` xảy ra trước `disasterTimeIso = 2026-12-27T18:43:09.109Z`).
- SQL replay được build bằng hàm pure `buildTombstoneReplaySql` chạy trong **một transaction `BEGIN ... COMMIT`** (`psql -v ON_ERROR_STOP=1`), mỗi event xóa lại `record_payloads` + `records` (hoặc `tutor.chunks`) và chèn sổ tombstone với `ON CONFLICT (...) DO NOTHING`.

| Chỉ số sau replay | Sau lần replay #1 | Sau lần replay #2 (chạy lại y hệt SQL) | Kết luận |
|---|---:|---:|---|
| `record_id` đã xóa còn trong `submission.records` | **0** | **0** | Đạt (hết hồi sinh) |
| Dòng `record_payloads` của các ID đã xóa | **0** | **0** | Đạt (kiểm trực tiếp bảng con, không dựa vào cascade) |
| Dòng `source_code` còn `LIKE '%MARKER_DEL%'` | **0** | **0** | Đạt |
| Dòng `source_code` còn `LIKE '%SYNTHETIC_DELETE_ME%'` | **0** | **0** | Đạt |
| Chunk đã rút còn trong `tutor.chunks` | **0** | **0** | Đạt |
| Số dòng tombstone trong `platform.erasure_tombstones` | **3** (đúng 3 event) | **3** | Không trùng, không duplicate key |
| Số dòng tombstone trong `tutor.tombstones` | **2** (đúng 2 event) | **2** | Không trùng, không duplicate key |
| Tổng `submission.records` so với `COUNT(DISTINCT idempotency_key)` | **15** vs **15** | **15** vs **15** | 0 lượt nhân đôi idempotency key |

- **Idempotency lần 2:** chạy replay lần 2 thành công (`psql` exit 0), toàn bộ bảng số liệu snapshot #2 `deepEqual` snapshot #1 (`replayIdempotentSecondRun = true`).
- **Khóa `idempotency_key` không bị nhân đôi:** chạy thêm `INSERT` thử với `idempotency_key` đã tồn tại và `ON CONFLICT (idempotency_key) DO NOTHING` → `COUNT(*)` trước/sau không đổi (`idempotencyKeyConflictProbeUnchanged = true`).
- **Cổng đọc 8 điều kiện (`evaluateRecoveryReadiness` và `openReadGate` pure):** chỉ mở khi đủ 8 cờ đều `=== true`:
  `pitrVerified`, `schemaVersionVerified`, `permissionsVerified`, `amcheckPassed`, `checksumsPassed`, `tombstoneReplayApplied`, `tombstoneRecheckZeroRevived`, `idempotencyVerified`.
  - Lượt thật: cả 8 cờ = `true`, `missing = []`, `readGateState.readGateOpen = true`.
  - Test unit mặc định có **8 test phản chứng riêng cho từng điều kiện thiếu/false** (kèm cả kiểm thiếu key hoàn toàn) — tất cả đều giữ `readGateOpen = false`.
- **Hành trình ngườI dùng sau khi mở gate:**
  - `SELECT` danh sách bài nộp còn hiệu lực trả về đúng **15** dòng (đã loại 3 bản ghi bị xóa, đã xác nhận 0 Batch C).
  - Ghi mới một lượt nộp hợp lệ `POST_RECOVERY_JOURNEY` (`idempotency_key = idem-post-recovery-journey`) kèm payload trong transaction và đọc lại được `AC|SYNTHETIC_CODE_MARKER_POST_RECOVERY_OK` — chứng minh cụm đã promote có quyền ghi và phục vụ hành trình ngườI dùng.

### 7.1 Bonus đã chạy thật: `pg_dump` / `pg_restore` logic và `immutable_unaccent`

- `pg_dump -Fc` lúc source còn Batch A: **exit 0**.
- Tạo DB mới `logical_restore_check` trên cụm restore và chạy `pg_restore` qua TCP nội bộ mạng drill với `--no-owner --no-privileges --exit-on-error -1`: **exit 0**.
- Số bản ghi `submission.records` trong DB restore logic = **12** (đúng Batch A tại thờI điểm dump).
- Kiểm tra hàm ADR 0015 với `SET search_path = ''; SELECT public.immutable_unaccent('café');` → trả về **`cafe`** (đúng chuẩn schema-qualified qua được restore khi `search_path` rỗng).

## 8. RPO và RTO thực đo đối chiếu ngưỡng Contest vs Practice

### 8.1 RPO thực đo (không bịa `RPO = 0`)

- **Mốc thờI gian từ server PostgreSQL source:**
  - `T_pitr` = `2026-12-27T18:43:02.894Z` (mốc phục hồi có chủ chọn trước các thao tác xóa để kiểm hiện tượng hồi sinh + replay tombstone).
  - Commit cuối cùng trước sự cố trên source (`max(created_at)` của `submission.records`) = epoch `1798396983.712044` giây.
  - Mốc sự cố trên server PG ngay trước phá hủy `tDisaster` = `2026-12-27T18:43:09.109Z` (epoch `1798396989.109` giây).
- **Điểm nhất quán dữ liệu thực tế sau PITR:** `max(created_at)` của `submission.records` sau restore = epoch `1798396982.731273` giây (`lastRecoveredCommitTimestamp`).
- **Ba cách nhìn số liệu RPO thật (đều ghi vào evidence JSON):**
  1. `rpoLastPreDisasterMinusRecoveredSeconds` = `lastPreDisasterCommit − lastRecoveredCommit` = **0,98077 giây** (~0,98 s — khoảng cách giữa commit cuối `C3` lúc 18:43:03,876 và commit dữ liệu cuối còn lại sau PITR lúc khoảng 18:43:02,731).
  2. `rpoDisasterTimeMinusLastRecoveredSeconds` = `tDisaster − lastRecoveredCommitTime` = **6,37773 giây** (~6,38 s — thờI điểm sự cố cách điểm dữ liệu nhất quán được khôi phục bao lâu). Mô hình lấy giá trị **lớn hơn (bảo thủ hơn)** làm `rpoDataLossSeconds = 6.3777` giây.
  3. Số commit transaction đã xác nhận trước sự cố sau `T_pitr` nhưng không có trong bản PITR: **`rpoLostCommittedTransactions = 3`** (`C1, C2, C3` — cả 3 đều commit thành công trên source, trên cụm PITR về `T_pitr` có 0 dòng Batch C; các tombstone sau `T_pitr` đã được tái áp dụng bằng journal ngoài nên hiệu ứng xóa không bị mất sau replay).

### 8.2 RTO thực đo

- **Định nghĩa đồng hồ RTO:** bắt đầu bằng `performance.now()` (monotonic của host Node) tại thờI điểm bắt đầu sự cố (ngay trước lệnh `DROP TABLE` phá hủy cụm source — bao gồm cả thờI gian xác nhận cụm hỏng và xóa container source), kết thúc khi **tất cả** điều kiện sau cùng pass: PITR promote + readiness, `pg_checksums --check` offline exit 0, restart lại sạch, `amcheck` exit 0, quyền `42501` pass, Post-PITR Tombstone Replay chạy 2 lần idempotent và 0 dữ liệu đã xóa còn lại, `openReadGate` mở được (đủ 8 điều kiện), **và hành trình ngườI dùng thật (`SELECT` danh sách + `INSERT` và `SELECT` bản ghi mới) chạy thành công**.
- Số đo thật lượt `c331597b`:
  - Từ bắt đầu sự cố đến lúc `readGate` mở (8 điều kiện pass): **8.981,05 ms** (~8,98 s).
  - Khoảng thờI gian từ khi container restore đã promote đến khi gate mở: **7.041,93 ms** (bao gồm kiểm bare PITR, dừng cụm chạy `pg_checksums` offline, start lại, `amcheck`, kiểm quyền và 2 lần replay).
  - Khoảng thờI gian xác nhận outage + xóa container source (nằm trong tổng RTO): **308,25 ms**.
  - **RTO tổng tới khi hành trình ngườI dùng xong (`rtoMs`): `9.469,84 ms` (~9,47 giây).**

### 8.3 Bảng đối chiếu ngưỡng đã chốt trong plan/ADR 0015

| Tầng | Chỉ số | Ngưỡng | Số đo thật lượt `c331597b` | Kết quả thật |
|---|---|---|---|---|
| **Contest** | RPO | `0` (yêu cầu Patroni Sync Standby) | **6,3777 giây** (và 3 transaction commit `C1..C3` không có trong PITR về `T_pitr`) | **FAIL** |
| **Contest** | RTO | `≤ 30 phút` (`1.800.000 ms`) | **9.469,84 ms** (~9,95 s) | **PASS** |
| **Contest** | **Tổng thể** | RPO=0 và RTO ≤ 30m | — | **FAIL** trên topology chỉ có WAL file archive (chưa có sync standby) |
| **Practice** | RPO | `≤ 5 phút` (`300.000 ms`), trần duyệt 24h | **6,3777 giây** (cả hai đều rất xa ngưỡng 5m và trần 24h) | **PASS** (và `withinApproved24hCeiling = PASS`) |
| **Practice** | RTO | `≤ 2 giờ` (`7.200.000 ms`) | **9.469,84 ms** (~9,95 s) | **PASS** |
| **Practice** | **Tổng thể** | RPO ≤ 5m và RTO ≤ 2h | — | **PASS** |

**Giải thích kiến trúc trung thực về RPO:** trên topology chỉ dùng `archive_mode = on` + `archive_command` sao chép segment WAL ra volume archive (`archive_timeout = 5s`), WAL mới chỉ được đưa vào archive theo segment hoặc chu kỳ archive. Khi phải PITR về một mốc an toàn trước các thao tác xóa/sự cố (`T_pitr`), các transaction commit sau `T_pitr` (`C1..C3`) không nằm trong trạng thái dữ liệu khôi phục. Vì vậy **mô hình chỉ bằng file WAL archive không thể cam kết Contest `RPO = 0`** — kết quả RPO `FAIL` ở bảng trên là phát hiện kiến trúc thật, không phải lỗi test. Để đạt `RPO = 0` cho Contest cần topology **Patroni + Sync Standby (`synchronous_commit = on`, `OJ-DRILL-01`)**; đồng thờI muốn tận dụng tối đa dữ liệu mà vẫn an toàn GDPR/S5 thì quy trình restore phải luôn kết hợp phát lại tombstone từ ledger ngoài độc lập như drill này đã chứng minh.

## 9. Cấu hình `pgBackRest` mục tiêu (template + validator pure) và trạng thái `NOT_RUN`

### 9.1 Tên tham số thật của pgBackRest và cách chèn secret

- Tên tham số đúng trong file ini của pgBackRest là **`repo1-cipher-type`** (tên option có chỉ số repo `repo1-...` và host `pg1-...`; trong tài liệu tham số chung gọi họ tên là `repo-cipher-type`, còn trong file cấu hình thực dùng `repo1-cipher-type` cho repo số 1) với giá trị duy nhất pgBackRest hỗ trợ là **`aes-256-cbc`**.
- `repo1-cipher-pass` **không bao giờ được ghi giá trị mật khẩu thật vào file ini hay vào backup**: pgBackRest **không nội suy cú pháp `${VAR}` trong file ini**. Cách chuẩn là truyền mật khẩu vào tiến trình pgBackRest qua biến môi trường **`PGBACKREST_REPO1_CIPHER_PASS`** lấy từ KMS/secret manager lúc chạy (hoặc file secret mount quyền `0600` ngoài git qua cơ chế include của pgBackRest). Lớp mã hóa bổ sung trên object storage ngoài host dùng bucket policy bắt buộc SSE-KMS và IAM role/workload identity — file cấu hình không chứa static S3 key.
- `pgBackRest` là CLI, **không có bộ lịch cron bên trong**: lịch Full tuần và Diff ngày được chạy bằng cron hoặc systemd timer bên ngoài (`fullCron = 15 2 * * 0`, `diffCron = 15 2 * * 1-6`), còn WAL liên tục dùng `archive-push` với `compress-type=zst` (`zstd`).
- pgBackRest là công cụ riêng cho PostgreSQL nên **không có option ini tên `type=pg`**: stanza xác định PG qua `pg1-path`, còn loại bản sao chọn bằng cờ lệnh `--type=full` / `--type=diff`. Chuỗi `type=pg` trong template được ghi rõ là **comment marker mô tả target**, và validator unit test kiểm marker đó tồn tại dưới dạng comment chứ không phải key ini giả.

Template (cùng nội dung với `PGBACKREST_CONFIG_TEMPLATE` trong `infra/release/disaster-recovery-gate.mjs`, đã chạy qua `validatePgBackRestTemplate` = `ok: true`, 0 secret violation):

```ini
# pgBackRest config template for CodeNavi PostgreSQL 17 HA — 0 literal secrets, 0 credentials URI.
# Logical target marker: type=pg (PostgreSQL; stanza pg1-path identifies PG data dir).
# Backup level is selected on CLI: --type=full (weekly cron) and --type=diff (daily cron).
[global]
repo1-type=s3
repo1-path=/pgbackrest/codenavi-prod
repo1-s3-bucket=codenavi-pgbackrest-offhost
repo1-s3-endpoint=object-storage.internal.example
repo1-s3-region=ap-southeast-1
repo1-s3-uri-style=path
# Off-host S3-compatible object storage with bucket policy enforcing SSE-KMS + IAM workload identity;
# zero static S3 keys in this file. KMS key IDs are non-secret identifiers supplied by infra config.
compress-type=zst
compress-level=3
repo1-cipher-type=aes-256-cbc
# repo1-cipher-pass is NEVER stored in this file: injected at runtime via env PGBACKREST_REPO1_CIPHER_PASS
# from the external KMS/secret manager (or a root-only 0600 config-include outside git).
repo1-retention-full=2
repo1-retention-full-type=count
repo1-retention-diff=14
repo1-retention-archive=2
repo1-retention-archive-type=full
archive-async=y
spool-path=/var/spool/pgbackrest
log-level-console=info
log-level-file=info

[codenavi]
pg1-path=/var/lib/postgresql/data
pg1-port=5432
pg1-user=postgres
```

Các phản chứng kiểm template trong test mặc định: đổi `compress-type=zst` sang `gzip` → FAIL; đổi `repo1-cipher-type` sang `none` → FAIL; chèn `repo1-cipher-pass` literal hoặc URI `postgresql://user:password@...` hay `POSTGRES_PASSWORD=<chuỗi thật>` → bộ quét secret bắt được và validator trả `ok = false` (bản ghi lỗi cũng **che mật khẩu thành `<redacted>`**, không in giá trị bí mật ra log).

Ví dụ lệnh vận hành pgBackRest khi triển khai trên staging (chỉ minh họa — **`NOT_RUN`** trong lượt này):

```bash
# Secret nạp từ KMS/secret manager vào env của tiến trình, không nằm trong file ini:
export PGBACKREST_REPO1_CIPHER_PASS="$(cat /run/secrets/pgbackrest_cipher_pass)"
pgbackrest --stanza=codenavi --type=full backup
pgbackrest --stanza=codenavi --type=diff backup
# archive_command trên PostgreSQL production khi dùng pgBackRest:
# pgbackrest --stanza=codenavi archive-push %p
```

### 9.2 Trạng thái pgBackRest và phần `NOT_RUN` (nêu rõ, không suy diễn)

- Kiểm bằng `docker exec <src> sh -c 'command -v pgbackrest || echo ABSENT'` trên container source thật của drill → kết quả **`ABSENT`**. Image chính thức `postgres:17` không cài sẵn `pgbackrest` (có sẵn `pg_basebackup` và `pg_checksums`).
- **`pgBackRest` chạy backup/WAL/PITR thật ra object storage mã hóa AES-256/KMS: `NOT_RUN`.** Bản PITR đo được trong tài liệu này dùng **`pg_basebackup` native + `cp` WAL archive không gzip/mã hóa trên volume Docker nội bộ**. Vì `cp` lưu segment WAL thô (chưa nén `zstd` lẫn chưa mã hóa cipher lên object storage), đây là bằng chứng cơ chế PITR vật lý + kiểm toàn vẹn + replay tombstone của PostgreSQL 17, **không phải** bằng chứng vận hành pgBackRest hay mã hóa KMS.

Danh sách **`NOT_RUN`** đầy đủ của Phase 98 trong buổi làm việc này:

1. **Patroni 3-node + DCS etcd (và Linux watchdog) `kill -9` Primary failover `RPO = 0` (`OJ-DRILL-01`)**: **`NOT_RUN`** (drill chỉ có 1 source cluster + 1 restore cluster; chính vì chưa có sync standby mà RPO Contest thực đo > 0 và `FAIL`).
2. **`pgBackRest` thật** Full tuần + Diff ngày + WAL `archive-push` mã hóa `aes-256-cbc` lên S3 ngoài host bật SSE-KMS: **`NOT_RUN`** (`binary = ABSENT`; template config đã được validator pure kiểm).
3. **`OJ-DRILL-02`** (ngắt mạng giữa Spring và PgBouncer / cạn pool HikariCP thật) và job dở dang với worker thật: **`NOT_RUN`** (phần hàng đợi job mô phỏng nằm ở mô hình TC-97; drill PG không bật Spring/PgBouncer thật).
4. **Post-restore delta replay** từ WAL/messages nghiệp vụ sau mốc restore, **purge cache thật + rebuild RAG index trên hạ tầng cache/vector thật**, và **second-person E12 sign-off** trước khi mở ingress production: **`NOT_RUN`** (chỉ kiểm được gate thuần 8 điều kiện + hành trình DB thật trên cụm restore cô lập).
5. **Cụm Patroni + PgBouncer/Hikari thật** đo RTO/RPO staging production-like và chạy lại bởi ngườI thứ hai: **`NOT_RUN`**.
6. **Kiểm chứng 0 secret trong backup vật lý:** phạm vi kiểm bằng máy quét là manifest JSON `backup_manifest` (0 vi phạm), file cấu hình `postgresql.auto.conf` do drill sinh (chỉ có `cp` và target time), biến môi trường container (`docker inspect`) và journal sổ xóa. Data pages trong file `base.tar.gz` theo đúng bản chất backup vật lý trước khi xóa **có chứa `source_code` tổng hợp của dữ liệu lúc backup** — đó chính là lý do bản PITR trước replay hồi sinh được 3 dòng code bị xóa, và sổ tombstone replay là lớp bảo vệ bắt buộc trước khi mở đọc.

## 10. Lệnh kiểm chứng và đề xuất trạng thái checklist Phase 98

Các lệnh kiểm (controller/subagent chạy lại):

```bash
# Mặc định nhanh (Docker PITR bị skip đúng 1 test opt-in, toàn bộ unit test pure pass):
node --test tests/infra/load-capacity-tc97.test.mjs tests/infra/disaster-recovery-tc98.test.mjs

# Opt-in PITR PostgreSQL 17 thật (0 skipped):
# PowerShell: $env:CODENAVI_PG_PITR_DOCKER='1'; node --test tests/infra/disaster-recovery-tc98.test.mjs
CODENAVI_PG_PITR_DOCKER=1 node --test tests/infra/disaster-recovery-tc98.test.mjs

node --test tests/infra/folder-layout.test.mjs
node infra/scripts/gates/boundaries.mjs
node infra/scripts/gates/check-doc-links.mjs docs/load-capacity-tc97.md docs/disaster-recovery-tc98.md
```

File kế hoạch `phase-98-disaster-recovery.md` và `plan.md` không bị subagent này chỉnh sửa. Đề xuất cho controller:

| Mục checklist Phase 98 (`phase-98-disaster-recovery.md`) | Đề xuất | Ghi chú phạm vi chính xác |
|---|---|---|
| Phục hồi `pgBackRest` PITR vào cụm trống (`OJ-DRILL-06`), chạy `pg_checksums --check` + `amcheck`, xác nhận mã phiên bản, quyền và thờI điểm nhất quán | **Giữ mở nhãn `pgBackRest`, tick riêng phần PITR native + integrity** | Đã chạy thật **PITR vật lý bằng `pg_basebackup`** vào volume/container trống (`OJ-DRILL-06` phần cơ chế), `pg_checksums --check` exit 0 (`Bad checksums: 0`), `amcheck` exit 0 trên 3 index, schema `2026.12.003`, quyền `42501`, mốc nhất quán đo được; nhưng `pgBackRest` binary `ABSENT` nên phần chạy `pgBackRest` cụ thể vẫn **`NOT_RUN`** |
| Mô phỏng bản sao lỗi, `kill -9` Primary (`OJ-DRILL-01`, `RPO=0`) và job dở dang; phát lại bắt buộc Post-PITR Tombstone Replay trước mở đọc | **Một phần tick (bản sao lỗi + replay tombstone); giữ mở `OJ-DRILL-01`** | `full2_bad` bị cắt cụt thật bị `tar -xzf` từ chối exit 2, `full1` SHA-256 nguyên vẹn, `readGateOpen` giữ đóng; Post-PITR Tombstone Replay chạy thật xóa hết 3 source code bị hồi sinh (PITR trần đã hồi sinh 3 records / 3 payloads / 2 chunks → sau replay còn 0). `kill -9` Primary trên cụm Patroni `OJ-DRILL-01` vẫn `NOT_RUN` |
| Đo được RPO và RTO theo ngưỡng đã duyệt, không hồi sinh dữ liệu đã xóa, có ngườI thứ hai làm lại được | **Giữ mở (chưa đạt đủ điều kiện)** | RPO và RTO đo được thật và đã đối chiếu ngưỡng (Practice PASS, Contest RPO `FAIL` trên WAL-archive-only); sau replay 0 dữ liệu đã xóa còn lại; nhưng Contest `RPO=0` chưa đạt trên topology này và chưa có **ngườI thứ hai ký duyệt E12** |
| Tính RPO từ thờI điểm sự cố về điểm dữ liệu khôi phục nhất quán cuối, RTO tới khi ngườI dùng thực hiện được hành trình kiểm chứng | **Tick được (phạm vi PITR native)** | RPO từ `tDisaster` về commit nhất quán cuối đã đo = 6,3777 s (đồng thờI báo cả chênh lệch commit cuối 0,9808 s); RTO từ sự cố tới khi `SELECT`+`INSERT` hành trình thành công = 9.469,84 ms |
| TC-98: Làm hỏng bản gần nhất ở vùng thử, phục hồi bản trước và phát lại. Đo đủ 2 thờI lượng, 0 dữ liệu đã xóa xuất hiện và 0 lượt nhân đôi | **Tick được trong phạm vi PITR native + container thử** | Làm hỏng `full2_bad` mới nhất và cả cụm source, phục hồi `full1` bằng PITR + phát lại journal tombstone ngoài: sau replay 0 bản ghi/source_code đã xóa, `COUNT(*) = COUNT(DISTINCT idempotency_key)` và replay lần 2 idempotent; đã đo đủ RPO/RTO. Lưu ý trong biên bản RPO Contest chưa đạt trên WAL-archive-only |
| Biên bản E12 nêu đơn vị, ngưỡng đã duyệt, sai lệch và xác nhận độc lập trước mở đọc | **Một phần — giữ mở xác nhận độc lập của ngườI thứ hai** | Đã ghi đơn vị (ms/giây/số lượng commit), ngưỡng Contest/Practice, sai lệch RPO thực đo và cổng 8 điều kiện trước mở đọc; chưa có chữ ký con ngườI thứ hai (E12 sign-off production) |
