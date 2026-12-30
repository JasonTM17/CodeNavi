# Backup và restore

> **Trạng thái (2026-12-30):** tài liệu này mô tả **lane Mongo legacy** (`web` + `mongodump`). Trên topology
> hiện tại (`spring-server` + PostgreSQL 17) đường này **không còn chạy được**: `infra/scripts/ops/backup.sh`
> gọi service `web` và `mongo` đã bị gỡ khỏi `infra/docker/compose.yaml`. Đường PostgreSQL 17 ở
> [runbooks/pg17-backup-restore.md](runbooks/pg17-backup-restore.md). Các mục dưới giữ nguyên như bản ghi
> drill đã chạy tại `e526f6dd` trên stack cũ.

## Phạm vi

Backup phải giữ MongoDB (users, domains, problems, immutable revisions, native records/tasks, operations, ACL), filesystem storage, secrets cấu hình và runtime certificates. Chỉ copy đề bài hoặc mongodump riêng lẻ không đủ để khôi phục một release.

`backup.sh` và `restore.sh` đã có **local drill thật trên Windows Docker Desktop** tại source SHA `e526f6dd778e4e0bd4835dc1fc52485aeebf718f`: backup exit 0 sau drain, strict `sha256sum --check --strict` pass cho cả 5 artifact, web/gateway được restart healthy; restore vào project isolated `codenavi-restore-rich` exit 0, aggregate counts khớp byte-for-byte, web/gateway của project restore healthy trên port 18083. Acceptance harness HTTP đã pass trên bản restore: login user cũ, history/progress/bookmark/bestStars, owner đọc đúng source record AC, user khác bị 404, admin đọc private revision/export full có hidden waves, learner export full bị 403, và một System Design submit smoke sau restore kết thúc `AC`.

Đây vẫn **chưa phải** acceptance P11/A31 đầy đủ: drill chạy trên Windows Docker Desktop thay vì Linux/off-host production, backup chưa được mã hóa vận chuyển, và executor smoke là System Design simulator local chứ không phải ma trận certified algorithm/SQL reference/mutant/cancel/rejudge. Không dùng drill local này để mở public traffic.

## Backup có drain

```bash
infra/scripts/ops/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS
```

Script từ chối thư mục đích đã tồn tại, tạo thư mục 0700/file0600, yêu cầu web và gateway vốn đang chạy, đóng gateway trước, đợi tối đa 60 lần kiểm tra active records/cleanup/reservations/author validation, rồi dừng web dispatcher. Sau đó script kiểm tra drain một lần nữa và từ chối dump nếu còn marker, kể cả marker phát sinh giữa lần kiểm tra trước và lúc dừng web. Nếu drain chưa xong, backup bị hủy và app/gateway được khởi động lại. Mongo dump được stream vào archive; file/config snapshot chỉ được lấy sau khi app dừng ghi. Trap được kích hoạt trước lệnh dừng gateway để phục hồi cả trường hợp dừng một phần hoặc dump thất bại.

Hai regression tests cho backup và bốn tests cho restore đã đạt với command doubles trong thư mục tạm. Chúng kiểm tra nhánh từ chối, phục hồi dịch vụ, conversion Windows bind path và việc build image trước khi capture counts; chúng bổ sung chứ không thay thế drill Docker/Mongo thật.

Các tệp: `mongo.archive.gz`, `files-config.tar.gz`, aggregate `counts.json`, source commit, runtime image lock và `SHA256SUMS`. Archive cấu hình chứa secrets và mã nguồn bài nộp; giữ ngoài Git, mã hóa bằng công cụ đã được tổ chức chọn trước khi chuyển off-host, phân quyền truy cập và kiểm tra khả năng giải mã. Không đưa archive này vào CI artifact công khai.

Script lấy đúng bind source `/data/file` từ Compose đã resolve, hỗ trợ layout do `prepare-local` tạo kể cả khi đổi state root. Nếu thay storage sang S3 hoặc dùng mount khác, phải backup chính backend đó với snapshot consistent; không dùng script filesystem rồi báo đã bảo vệ S3.

## Restore vào môi trường mới

Checkout đúng source SHA trong `source-commit.txt`, kiểm tra phiên bản image và chuẩn bị Docker trên máy Linux riêng:

```bash
infra/scripts/ops/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS \
  codenavi-restore-drill 18080
```

Script chỉ chấp nhận tên project `codenavi-restore-*`, từ chối project/container/volume/state đã có, kiểm tra checksum, kiểm tra archive member không có path traversal/link/device, rồi tạo môi trường mới. Inventory Docker phải truy vấn thành công; giá trị đích của Compose được ép trong command environment để shell không thể trỏ thư mục restore về production. `mongorestore --drop` chỉ chạy trong database container của project mới này. Nó không ghi vào project `codenavi` đang vận hành.

Sau restore, script so sánh aggregate counts và giữ môi trường để kiểm tra. Matching counts chỉ chứng minh lượng dữ liệu ở các collection đã kiểm tra; nó không chứng minh ACL hoặc verdict còn đúng. Dùng env file được script in để thao tác project restore; không đổi project name về production.


### Evidence drill local 2026-12-08

- Host/runtime: Windows Docker Desktop, Git Bash/MSYS path conversion; không phải Linux production evidence.
- Source commit trong `source-commit.txt`: `e526f6dd778e4e0bd4835dc1fc52485aeebf718f`; image label của cả web gốc và web restore đúng cùng SHA này.
- Dataset fixture gồm 67 problems/revisions/publications đã seed, 7 users, 11 sessions, 1 bookmark, 1 operation và 1 record AC trước backup.
- Backup command exit 0; artifact checksums strict pass. `mongo.archive.gz` SHA-256 `078226bf0cad1fe74803d60635ed373c32257002f7371c25a540b54dabd88ee2`; `files-config.tar.gz` SHA-256 `841dcd7cac50a405ba2821bc29547c13d7486c875eda16d1e4127d48a53179cf`.
- Backup pre-drain/final drain đều không có active/cleanup/pending validation marker; sau backup web/gateway restart healthy.
- Restore command exit 0 trong project `codenavi-restore-rich`; `restored-counts.json` parse JSON sạch và khớp byte-for-byte với `counts.json` sau khi restore.
- `web`/`gateway` của restore project healthy trên port 18083.
- `restore-acceptance.mjs verify ... --execute-smoke` pass: revision active `e9777774-5a5c-4bbd-a3b1-5c79a5f85af2`, record fixture `6b1744da322afc6459dddec9` vẫn `AC` với source khớp byte-for-byte, progress `solved`, bookmark true, bestStars 3, cross-user record read trả 404, learner full export trả 403, admin full export giữ hidden waves, và submit smoke sau restore `6b17451a57acde675bfdf12e` kết thúc `AC`.
- Harness có regression test MemoryStore end-to-end trong `tests/infra/restore-acceptance.test.mjs`; test này không thay thế Docker/Mongo drill ở trên.

## Drill nghiệm thu bắt buộc

Ghi source SHA, engine/toolchain image IDs, backup checksum, command, exit code và thời gian thật. Mở app restore bằng cổng riêng, xác minh login với một user vốn có; thử domain khác không đọc được record/source; mở published revision cũ và download đúng file được phép; kiểm tra history và progress. Sau khi bật các executor đã chứng nhận, chạy lại reference và mutant ở cả algorithm lẫn SQL, rồi thử cancel và rejudge.

Kiểm tra số lượng và digest của revision/storage, không chỉ hàng record. Review queue sau restore: attempt đang chạy trước snapshot không được tiếp tục mang lease cũ; callback của worker cũ phải bị fence. Phải xác nhận worker cũ đã drain trước khi chuyển traffic hoặc dùng namespace worker mới.

Chỉ sau hành trình đó mới ghi A31/P11 passed và cân nhắc chuyển ingress. Nếu thất bại, giữ bằng chứng và môi trường restore để điều tra; không sửa expected/counts cho khớp để làm gate xanh.
