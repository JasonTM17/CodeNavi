# Backup và restore

## Phạm vi

Backup phải giữ MongoDB (users, domains, problems, immutable revisions, native records/tasks, operations, ACL), filesystem storage, secrets cấu hình và runtime certificates. Chỉ copy đề bài hoặc mongodump riêng lẻ không đủ để khôi phục một release.

`backup.sh` và `restore.sh` đã có **local drill thật trên Windows Docker Desktop** tại source SHA `8d4d48e27603336394ea677589674ada5e714b5e`: backup exit 0 sau drain, strict `sha256sum --check --strict` pass cho cả 5 artifact, web/gateway được restart healthy; restore vào project isolated `codenavi-restore-exact` exit 0, aggregate counts khớp đúng 15 collections (4 users/6 sessions), web/gateway của project restore healthy trên port 18082 và user `persist_mxdrwcwp` login lại thành công với session hiển thị `Persistence Smoke`.

Đây vẫn **chưa phải** acceptance P11/A31: dataset rất nhỏ, chưa kiểm tra ACL/record/revision/download/history/progress, chưa chạy certified executor reference/mutant/cancel/rejudge, chưa restore trên Linux/off-host machine và backup chưa được mã hóa vận chuyển. Không dùng drill local này để mở public traffic.

## Backup có drain

```bash
scripts/codenavi/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS
```

Script từ chối thư mục đích đã tồn tại, tạo thư mục 0700/file0600, yêu cầu web và gateway vốn đang chạy, đóng gateway trước, đợi tối đa 60 lần kiểm tra active records/cleanup/reservations/author validation, rồi dừng web dispatcher. Sau đó script kiểm tra drain một lần nữa và từ chối dump nếu còn marker, kể cả marker phát sinh giữa lần kiểm tra trước và lúc dừng web. Nếu drain chưa xong, backup bị hủy và app/gateway được khởi động lại. Mongo dump được stream vào archive; file/config snapshot chỉ được lấy sau khi app dừng ghi. Trap được kích hoạt trước lệnh dừng gateway để phục hồi cả trường hợp dừng một phần hoặc dump thất bại.

Hai regression tests cho backup và bốn tests cho restore đã đạt với command doubles trong thư mục tạm. Chúng kiểm tra nhánh từ chối, phục hồi dịch vụ, conversion Windows bind path và việc build image trước khi capture counts; chúng bổ sung chứ không thay thế drill Docker/Mongo thật.

Các tệp: `mongo.archive.gz`, `files-config.tar.gz`, aggregate `counts.json`, source commit, runtime image lock và `SHA256SUMS`. Archive cấu hình chứa secrets và mã nguồn bài nộp; giữ ngoài Git, mã hóa bằng công cụ đã được tổ chức chọn trước khi chuyển off-host, phân quyền truy cập và kiểm tra khả năng giải mã. Không đưa archive này vào CI artifact công khai.

Script lấy đúng bind source `/data/file` từ Compose đã resolve, hỗ trợ layout do `prepare-local` tạo kể cả khi đổi state root. Nếu thay storage sang S3 hoặc dùng mount khác, phải backup chính backend đó với snapshot consistent; không dùng script filesystem rồi báo đã bảo vệ S3.

## Restore vào môi trường mới

Checkout đúng source SHA trong `source-commit.txt`, kiểm tra phiên bản image và chuẩn bị Docker trên máy Linux riêng:

```bash
scripts/codenavi/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS \
  codenavi-restore-drill 18080
```

Script chỉ chấp nhận tên project `codenavi-restore-*`, từ chối project/container/volume/state đã có, kiểm tra checksum, kiểm tra archive member không có path traversal/link/device, rồi tạo môi trường mới. Inventory Docker phải truy vấn thành công; giá trị đích của Compose được ép trong command environment để shell không thể trỏ thư mục restore về production. `mongorestore --drop` chỉ chạy trong database container của project mới này. Nó không ghi vào project `codenavi` đang vận hành.

Sau restore, script so sánh aggregate counts và giữ môi trường để kiểm tra. Matching counts chỉ chứng minh lượng dữ liệu ở các collection đã kiểm tra; nó không chứng minh ACL hoặc verdict còn đúng. Dùng env file được script in để thao tác project restore; không đổi project name về production.


### Evidence drill local 2026-12-08

- Host/runtime: Windows Docker Desktop, Git Bash/MSYS path conversion; không phải Linux production evidence.
- Source commit trong `source-commit.txt`: `8d4d48e27603336394ea677589674ada5e714b5e`.
- Backup command exit 0; artifact checksums strict pass. `mongo.archive.gz` SHA-256 `0dabe7057431ccd25e0729ed032c470290cc2b189a9e8e196827f3a3960fbcde`; `files-config.tar.gz` SHA-256 `7ab00406cf1813d4d609ef08817d1043743d1a3d982ee9b7ee012ee7fb693aae`.
- Backup pre-drain/final drain đều không có active/cleanup/pending validation marker; sau backup web/gateway restart healthy.
- Restore command exit 0 trong project `codenavi-restore-exact`; `restored-counts.json` parse JSON sạch và khớp byte-for-byte với `counts.json` sau khi restore.
- `web`/`gateway` của restore project healthy; login HTTP 200 cho user đã tồn tại trước backup và session sau login đúng display name `Persistence Smoke`.

## Drill nghiệm thu bắt buộc

Ghi source SHA, engine/toolchain image IDs, backup checksum, command, exit code và thời gian thật. Mở app restore bằng cổng riêng, xác minh login với một user vốn có; thử domain khác không đọc được record/source; mở published revision cũ và download đúng file được phép; kiểm tra history và progress. Sau khi bật các executor đã chứng nhận, chạy lại reference và mutant ở cả algorithm lẫn SQL, rồi thử cancel và rejudge.

Kiểm tra số lượng và digest của revision/storage, không chỉ hàng record. Review queue sau restore: attempt đang chạy trước snapshot không được tiếp tục mang lease cũ; callback của worker cũ phải bị fence. Phải xác nhận worker cũ đã drain trước khi chuyển traffic hoặc dùng namespace worker mới.

Chỉ sau hành trình đó mới ghi A31/P11 passed và cân nhắc chuyển ingress. Nếu thất bại, giữ bằng chứng và môi trường restore để điều tra; không sửa expected/counts cho khớp để làm gate xanh.
