# Backup và restore

> **Trạng thái (2026-12-30):** đường vận hành hiện tại là **PostgreSQL 17** cho `spring-server`
> (`infra/scripts/ops/backup.sh` → `pg_dump -Fc` trên service `postgres`, khôi phục bằng
> `infra/scripts/ops/restore.sh` → `pg-restore.sh` trong project `codenavi-restore-*`).
> Lane **Mongo legacy** (`web` + `mongo` + `mongodump`, drain rồi stop service) đã bị gỡ khỏi
> `infra/docker/compose.yaml` và **không còn đường chạy**; phần cuối tài liệu giữ lại như bản ghi
> lịch sử của drill `e526f6dd` trên stack cũ. **Live drill off-host Linux của lane PG17 là `NOT_RUN`**
> — chưa có bằng chứng backup/restore thật trên topology hiện tại. Runbook PG17:
> [runbooks/pg17-backup-restore.md](runbooks/pg17-backup-restore.md).

## Đường PostgreSQL 17 hiện tại

```bash
# 1. Backup (thư mục tuyệt đối, mới, ngoài repo)
infra/scripts/ops/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS

# 2. Restore vào project cô lập, cổng riêng
infra/scripts/ops/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS \
  codenavi-restore-drill 18080

# 3. Acceptance HTTP (script không tự chạy)
node infra/scripts/ops/restore-acceptance.mjs verify "http://127.0.0.1:18080" <fixture.json> [--execute-smoke]
```

Backup chỉ chạy khi service `postgres` **đã** running (`compose ps --status running --services`), rồi
dump `pg_dump -U <user> -d <db> -Fc --no-owner --no-acl` qua `compose exec -T postgres`, kiểm tra archive
bằng `pg_restore --list` **trước khi** công bố artifact, và chỉ publish khi dump không rỗng. Thư mục đích
phải tuyệt đối, **mới**, ngoài repo, không có `..`/`.`/segment rỗng, không phải `/`; script tạo `0700` và
mọi file `0600`. Không in secret, không dump `.env`, không copy `secrets/` hay `certificates/`.

Artifact (`SHA256SUMS` phủ toàn bộ):

| Tệp | Nội dung |
| --- | --- |
| `postgres.dump` | Logical dump **custom format** (`-Fc`); format này đã nén sẵn nên không thêm lớp gzip và giữ tương thích `pg-restore.sh` |
| `postgres.dump.sha256` | Sidecar đúng định dạng `pg-restore.sh` yêu cầu |
| `counts.json` | `database`, `schemas`, `tables` (chính xác), `liveTuplesApproximate` (xấp xỉ từ `pg_stat_user_tables`), `bytes` |
| `source-commit.txt` | `git rev-parse HEAD` của lần backup |
| `images.lock.json` | Bản copy `infra/docker/images.lock.json` |
| `SHA256SUMS` | Checksum của các tệp trên |

**Vì sao bỏ bước drain/stop:** `web`, `mongo` và `dispatcher` đã rời compose; CLI drain cũ
(`infra/scripts/ops/ops-data.cjs`) đọc lane Mongo của `apps/api` đã seal nên không còn tổng hợp được
marker. `pg_dump` lấy một snapshot nhất quán trong một transaction, writer tiếp tục chạy mà snapshot vẫn
point-in-time coherent. Vì vậy **không** dừng gateway/service, **không** cần drain, và cũng không còn
archive `files-config.tar.gz` (topology này không giữ bind mount dữ liệu app trên host; nội dung bài nằm
trong repo và secret do operator quản lý).

Restore từ chối thư mục tương đối, traversal, trong repo, `SHA256SUMS` không khớp, `source-commit.txt`
khác `HEAD` hiện tại, project/container/volume đã tồn tại, state dir đã tồn tại, project không khớp
`codenavi-restore-*`, hoặc cổng trùng `8080`/`5432`. Sau khi PostgreSQL trong project mới healthy, script
gọi `pg-restore.sh` (drop/create, `pg_restore --clean --if-exists --exit-on-error`, rồi kiểm tra
`platform.immutable_unaccent`, `flyway_schema_history`, số schema), so `database`/`schemas`/`tables` với
`counts.json`, cảnh báo (không chặn) khi số tuple xấp xỉ hoặc dung lượng lệch, rồi mới `up -d --wait
spring-server gateway` trên cổng riêng. Khớp count **không** chứng minh ACL/verdict/storage còn đúng.

### Giới hạn đã biết (`NOT_RUN`)

- `NOT_RUN (live drill)`: chưa chạy backup/restore thật trên PostgreSQL 17 + `spring-server` của repo này; toàn bộ test hiện tại là **command double** trong thư mục tạm, không có daemon/database.
- `NOT_RUN (off-host)`: chưa có bản backup mã hóa, chưa chuyển off-host, chưa diễn tập Linux.
- `NOT_RUN (acceptance)`: `restore-acceptance.mjs verify` chưa được chạy trên bản restore PG17.
- `NOT_RUN (exactness)`: `liveTuplesApproximate` là xấp xỉ; muốn so chính xác phải `ANALYZE` cả hai phía.

## Lịch sử: lane Mongo legacy (đã gỡ)

Phần dưới giữ nguyên như bản ghi drill đã chạy tại `e526f6dd` trên stack **cũ** (`web` + `mongo`). Không
áp dụng cho compose hiện tại; chỉ dùng để đối chiếu khi điều tra sự cố cũ.

### Phạm vi (bản ghi cũ)

Backup phải giữ MongoDB (users, domains, problems, immutable revisions, native records/tasks, operations, ACL), filesystem storage, secrets cấu hình và runtime certificates. Chỉ copy đề bài hoặc mongodump riêng lẻ không đủ để khôi phục một release.

`backup.sh` và `restore.sh` đã có **local drill thật trên Windows Docker Desktop** tại source SHA `e526f6dd778e4e0bd4835dc1fc52485aeebf718f`: backup exit 0 sau drain, strict `sha256sum --check --strict` pass cho cả 5 artifact, web/gateway được restart healthy; restore vào project isolated `codenavi-restore-rich` exit 0, aggregate counts khớp byte-for-byte, web/gateway của project restore healthy trên port 18083. Acceptance harness HTTP đã pass trên bản restore: login user cũ, history/progress/bookmark/bestStars, owner đọc đúng source record AC, user khác bị 404, admin đọc private revision/export full có hidden waves, learner export full bị 403, và một System Design submit smoke sau restore kết thúc `AC`.

Đây vẫn **chưa phải** acceptance P11/A31 đầy đủ: drill chạy trên Windows Docker Desktop thay vì Linux/off-host production, backup chưa được mã hóa vận chuyển, và executor smoke là System Design simulator local chứ không phải ma trận certified algorithm/SQL reference/mutant/cancel/rejudge. Không dùng drill local này để mở public traffic.

### Backup có drain (bản ghi cũ)

Script cũ từ chối thư mục đích đã tồn tại, tạo thư mục `0700`/file `0600`, yêu cầu `web` và `gateway` vốn đang chạy, đóng gateway trước, đợi tối đa 60 lần kiểm tra active records/cleanup/reservations/author validation, rồi dừng web dispatcher. Sau đó script kiểm tra drain một lần nữa và từ chối dump nếu còn marker. Trap phục hồi service khi dừng một phần hoặc dump thất bại. Các tệp cũ: `mongo.archive.gz`, `files-config.tar.gz`, `counts.json`, source commit, image lock và `SHA256SUMS`.

### Restore vào môi trường mới (bản ghi cũ)

Script chỉ chấp nhận tên project `codenavi-restore-*`, từ chối project/container/volume/state đã có, kiểm tra checksum, kiểm tra archive member không có path traversal/link/device, rồi tạo môi trường mới. `mongorestore --drop` chỉ chạy trong database container của project mới này; không ghi vào project `codenavi` đang vận hành. Sau restore, script so sánh aggregate counts và giữ môi trường để kiểm tra.

### Evidence drill local 2026-12-08 (bản ghi cũ)

- Host/runtime: Windows Docker Desktop, Git Bash/MSYS path conversion; không phải Linux production evidence.
- Source commit trong `source-commit.txt`: `e526f6dd778e4e0bd4835dc1fc52485aeebf718f`; image label của cả web gốc và web restore đúng cùng SHA này.
- Dataset fixture gồm 67 problems/revisions/publications đã seed, 7 users, 11 sessions, 1 bookmark, 1 operation và 1 record AC trước backup.
- Backup command exit 0; artifact checksums strict pass. `mongo.archive.gz` SHA-256 `078226bf0cad1fe74803d60635ed373c32257002f7371c25a540b54dabd88ee2`; `files-config.tar.gz` SHA-256 `841dcd7cac50a405ba2821bc29547c13d7486c875eda16d1e4127d48a53179cf`.
- Backup pre-drain/final drain đều không có active/cleanup/pending validation marker; sau backup web/gateway restart healthy.
- Restore command exit 0 trong project `codenavi-restore-rich`; `restored-counts.json` parse JSON sạch và khớp byte-for-byte với `counts.json` sau khi restore.
- `web`/`gateway` của restore project healthy trên port 18083.
- `restore-acceptance.mjs verify ... --execute-smoke` pass: revision active `e9777774-5a5c-4bbd-a3b1-5c79a5f85af2`, record fixture `6b1744da322afc6459dddec9` vẫn `AC`, progress `solved`, bookmark true, bestStars 3, cross-user record read trả 404, learner full export trả 403, admin full export giữ hidden waves, và submit smoke sau restore `6b17451a57acde675bfdf12e` kết thúc `AC`.
- Harness có regression test MemoryStore end-to-end trong `tests/infra/restore-acceptance.test.mjs`; test này không thay thế Docker drill ở trên.

## Drill nghiệm thu bắt buộc

Ghi source SHA, engine/toolchain image IDs, backup checksum, command, exit code và thời gian thật. Mở app restore bằng cổng riêng, xác minh login với một user vốn có; thử domain khác không đọc được record/source; mở published revision cũ và download đúng file được phép; kiểm tra history và progress. Sau khi bật các executor đã chứng nhận, chạy lại reference và mutant ở cả algorithm lẫn SQL, rồi thử cancel và rejudge.

Kiểm tra số lượng và digest của revision/storage, không chỉ hàng record. Review queue sau restore: attempt đang chạy trước snapshot không được tiếp tục mang lease cũ; callback của worker cũ phải bị fence. Phải xác nhận worker cũ đã drain trước khi chuyển traffic hoặc dùng namespace worker mới.

Chỉ sau hành trình đó mới ghi A31/P11 passed và cân nhắc chuyển ingress. Nếu thất bại, giữ bằng chứng và môi trường restore để điều tra; không sửa expected/counts cho khớp để làm gate xanh.
