# Backup và restore

## Phạm vi

Backup phải giữ MongoDB (users, domains, problems, immutable revisions, native records/tasks, operations, ACL), filesystem storage, secrets cấu hình và runtime certificates. Chỉ copy đề bài hoặc mongodump riêng lẻ không đủ để khôi phục một release.

`backup.sh` và `restore.sh` đã được kiểm tra cú pháp, **chưa thực hiện một drill thực tế trong workspace này**. Không tuyên bố P11/A31 đạt dựa trên việc có hai script.

## Backup có drain

```bash
scripts/codenavi/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS
```

Script từ chối thư mục đích đã tồn tại, tạo thư mục 0700/file0600, yêu cầu web và gateway vốn đang chạy, đóng gateway trước, đợi tối đa 60 lần kiểm tra active records/cleanup/reservations/author validation, rồi dừng web dispatcher. Sau đó script kiểm tra drain một lần nữa và từ chối dump nếu còn marker, kể cả marker phát sinh giữa lần kiểm tra trước và lúc dừng web. Nếu drain chưa xong, backup bị hủy và app/gateway được khởi động lại. Mongo dump được stream vào archive; file/config snapshot chỉ được lấy sau khi app dừng ghi. Trap được kích hoạt trước lệnh dừng gateway để phục hồi cả trường hợp dừng một phần hoặc dump thất bại.

Hai regression tests cho backup và ba tests cho restore đã đạt với command doubles trong thư mục tạm. Chúng kiểm tra nhánh từ chối và phục hồi dịch vụ; chưa thay thế drill với Docker/Mongo thật.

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

## Drill nghiệm thu bắt buộc

Ghi source SHA, engine/toolchain image IDs, backup checksum, command, exit code và thời gian thật. Mở app restore bằng cổng riêng, xác minh login với một user vốn có; thử domain khác không đọc được record/source; mở published revision cũ và download đúng file được phép; kiểm tra history và progress. Sau khi bật các executor đã chứng nhận, chạy lại reference và mutant ở cả algorithm lẫn SQL, rồi thử cancel và rejudge.

Kiểm tra số lượng và digest của revision/storage, không chỉ hàng record. Review queue sau restore: attempt đang chạy trước snapshot không được tiếp tục mang lease cũ; callback của worker cũ phải bị fence. Phải xác nhận worker cũ đã drain trước khi chuyển traffic hoặc dùng namespace worker mới.

Chỉ sau hành trình đó mới ghi A31/P11 passed và cân nhắc chuyển ingress. Nếu thất bại, giữ bằng chứng và môi trường restore để điều tra; không sửa expected/counts cho khớp để làm gate xanh.
