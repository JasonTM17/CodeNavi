# Cài đặt và vận hành

## Trạng thái kiểm chứng

Dockerfiles/Compose và các lệnh dưới đây là triển khai có thể review, **chưa được chạy fresh-install trong workspace này** vì không có Docker daemon/cgroup phù hợp và Mongo native bị chặn syscall. YAML parse, shell syntax và JavaScript syntax được kiểm tra riêng; chúng không thay thế `docker compose config`, build image, health checks hoặc kiểm thử ứng dụng.

Không mở public traffic trước khi các gate P01/P04/P05/P06/P10/P11 đạt. Cấu hình mặc định chỉ publish gateway lên loopback `127.0.0.1:8080` và chưa bật executor.

## Máy yêu cầu

Linux x86_64, Docker Engine + Compose v2 có memory/PID/CPU controls và seccomp. Sandbox thuật toán cần cgroup write, namespace và quyền privileged trên một host judge được cách ly. SQL worker điều khiển Docker; app web và database guest không có Docker socket. Chuẩn bị dung lượng cho toolchain Java/C++, image PostgreSQL/MySQL, Mongo và backup riêng; không đặt runner chấm bài không tin cậy cạnh credentials dịch vụ khác.

Runtime identities lấy từ `deploy/codenavi/images.lock.json`. Các digest trong lock đã được resolve từ registry; việc một digest tồn tại không chứng minh image đã khởi động/chấm đúng. Sau build, lưu image ID/toolchain inventory và chạy native gate tương ứng.

## Khởi tạo riêng tư

Từ root repository ở đúng release commit:

```bash
node scripts/codenavi/prepare-local.mjs
scripts/codenavi/compose.sh config
scripts/codenavi/compose.sh build web
scripts/codenavi/compose.sh up -d --wait mongo web gateway
scripts/codenavi/compose.sh logs --tail 100 web
```

Mở `http://127.0.0.1:8080/codenavi` trên chính host hoặc qua SSH tunnel. Không có tài khoản/mật khẩu admin cố định. `prepare-local` tạo secrets ngẫu nhiên bằng CSPRNG, file mode 0600, giữ secrets và `.env` đã có, không in giá trị. `web-entrypoint` chỉ đặt cấu hình mặc định bằng `$setOnInsert`, không ghi đè operator settings khi restart.

App dùng Mongo user `codenavi_app` có `readWrite` trên database `hydro`, không dùng tài khoản Mongo root. Root Mongo chỉ phục vụ init/backup/restore. Secrets, database URI và filesystem data ở `.codenavi/`, đã bị loại khỏi Git và Docker context. Thiết lập UID/GID ở `.env` khớp chủ thư mục bind mount; preparation từ chối UID root. `HYDRO_DATA_DIR=/home/node/.hydro` giữ đường dẫn Hydro ổn định cả khi numeric UID không có passwd entry. SQL worker dùng cùng UID và Docker socket group lấy từ host, không dựa vào root đọc vượt quyền. Mongo wrapper copy secrets vào tmpfs riêng mode0400 thuộc user `mongodb` trước khi official entrypoint hạ quyền; host secret vẫn0600.

## Tài khoản quản trị và native Hydro

Dùng UI đăng ký native Hydro để tạo tài khoản của operator. Thăng quyền cho **đúng UID đã xác minh**, qua native model trong container:

```bash
# Thay REAL_OPERATOR_UID bằng UID thực đã kiểm tra trong native user model.
scripts/codenavi/compose.sh exec web node packages/hydrooj/bin/hydrooj.js \
  cli user setSuperAdmin REAL_OPERATOR_UID
```

Không tạo sẵn user có password dùng chung và không ghi password vào repository hoặc lịch sử shell. Sau khi đăng nhập, kiểm tra domain và role thật trước khi import/publish. Route authoring dùng các native permission khác nhau cho xem dữ liệu chấm, sửa và publish.

## Bật bộ chấm sau certification

```bash
scripts/codenavi/compose.sh --profile judge build sandbox sql-worker
# Pull exact engine digests from the lock before the private worker needs them.
scripts/codenavi/compose.sh --profile judge up -d sandbox sql-worker
```

SQL worker không pull image theo request người học. Pull image trước bằng chính chuỗi digest trong `.env`/lock. Worker dùng Unix sockets riêng cho database container `--network none`; slot root phải là cùng đường dẫn tuyệt đối ở host và container điều khiển.

Chạy `scripts/codenavi/test-algorithm-matrix.sh` trên runner riêng. Với SQL, chạy **cả** `integration --dialect ...` và `integration --dialect ... --catalog ...` như [SQL policies](sql-policies.md). Không dùng content-only report để chứng nhận cancellation.

Cấu hình plugin được lưu bởi native Hydro trong `system.config` (YAML), scope theo tên package:

| Scope | Cấu hình cần thiết |
|---|---|
| `@codenavi/core` | `worker: true`; API và trusted dispatcher cùng tiến trình; `concurrency`, `leaseMs`, `maxPending` |
| `@codenavi/method` | `enabled: true`, private `endpoint`, `attestationFile`, `evidenceSha256`, `sourceCommit`, `runtimeImageDigest` khớp bằng chứng |
| `@codenavi/sql` | private `endpoint`, `certificateFile`, `sourceCommit`, `evidenceSha256`; token đọc từ secret file ở entrypoint |

Gắn tệp certificate vào `.codenavi/certificates/`; đường dẫn trong container là `/run/codenavi-certificates/`. Tính SHA-256 đúng bytes của tệp sau khi tạo báo cáo, không tự điền verdict pass. Mọi chứng nhận phải gắn đúng release SHA. Nếu cấu hình sai hoặc sandbox khác evidence, capability không được quảng cáo sẵn sàng.

Capability registry hiện ở bộ nhớ. **Không scale web thành nhiều replica hoặc tách một API không có executor registrations** trước khi triển khai registry/heartbeat và validation routing chung. Không coi một endpoint `/healthz` trả available là native verification.

## Nhập bộ 40 bài

Giao diện `/codenavi/author` nhận `problem.json` (algorithm) hoặc `manifest.json` (SQL) của từng thư mục trong `examples/codenavi-problems/`. Đăng nhập tác giả đúng domain, import rồi lưu draft. Chạy validation trên từng runtime được manifest yêu cầu; reference được chạy lặp lại và mutant phải bị từ chối bởi kết quả. Publish chỉ hợp lệ với revision digest và capability certificates hiện hành.

Nguồn ví dụ được commit công khai; testcase mang `hidden:true` chỉ biểu diễn chính sách không gửi dữ liệu tới người học, không khiến dữ liệu trong repo công khai trở thành bí mật. Khi vận hành contest thật, tạo bộ hidden riêng có provenance và lưu trong storage riêng.

## Theo dõi, drain và rollback

Endpoint admin `/codenavi/api/v1/admin/operations` dùng quyền Hydro; không trả payload chấm bí mật. Theo dõi queue tuổi lớn, runtime unavailable, lease expiry, attempt retry và `cleanupPending`. Mất HTTP transport không chứng minh guest đã dừng. Không tự bỏ cờ cleanupPending để rejudge; kiểm tra worker/container identity và thu hồi thật.

Trước khi đổi release: đóng ingress, drain, xác nhận cleanup, backup, pin source/image digests mới, rồi chạy migration và smoke tests. Rollback chỉ về code/runtime/contract tương thích với snapshot đã ghi; không chạy worker contract cũ trên revision mới hoặc xóa revision để ép chạy.

Build frontend đã bỏ plugin tự gửi telemetry/source maps về Sentry của upstream. Runtime telemetry chỉ được cấu hình riêng bởi operator khi có chủ đích; CodeNavi không cài DSN hoặc token mặc định.

## Những gate còn phải đóng

- Fresh Mongo/Hydro initialization, bootstrap account, author preview/publish/import và learner HTTP journey.
- 12 algorithm cells + hai SQL engines native trên source/image chính xác.
- Queue/record/finalizer kết nối các bộ chấm thật, crash/orphan cleanup, cancellation race và bounded recovery.
- Native contest/training projections, custom Run input, source/privacy/WS xuyên domain.
- Browser responsive/Monaco trong ứng dụng Hydro thật, backup → restore → ACL/record/fixture journey.

Các điều kiện này giữ nguyên phạm vi V1; danh sách không phải tuyên bố đã hoàn tất hoặc tự loại chức năng.
