# Cài đặt và vận hành

Tài liệu này mô tả topology standalone hiện tại của CodeNavi. Nó không còn áp dụng các cấu hình Hydro legacy; nếu nội dung khác với source/Compose hiện tại thì source là đúng và tài liệu cần được sửa trước khi vận hành.

## Trạng thái kiểm chứng

Default Compose profile gồm `mongo`, `web`, `gateway` đã có smoke evidence trên Windows Docker Desktop: cả ba container healthy, `/codenavi` và `/healthz` trả HTTP 200, register/login qua HTTP và Chromium pass, session còn dùng được sau restart web/Mongo. Backup/restore exact-source drill tại `e526f6d` cũng đã pass một phần: counts khớp, ACL/record/revision/export/history/progress được kiểm tra và System Design smoke sau restore `AC`; xem `docs/backup-restore.md`.

Đây chưa phải certification production: không phải Linux CI immutable exact SHA, chưa staging/public deploy, judge profile chưa được bật trong drill và Algorithm/SQL chưa có certified Linux isolation evidence. Gateway mặc định chỉ bind `127.0.0.1`; không mở public traffic trước khi các gate production còn lại đạt.

## Yêu cầu máy chủ mục tiêu

Linux x86_64, Docker Engine + Compose v2, memory/PID/CPU controls và seccomp. Sandbox thuật toán yêu cầu host judge riêng với cgroup/namespace phù hợp; SQL worker điều khiển Docker qua socket, còn web và Mongo không có Docker socket. Không đặt judge runner cạnh credentials của dịch vụ khác.

Image/digest nền được pin trong `infra/docker/images.lock.json` và được `prepare-local` đưa vào `.env`. Digest tồn tại không đồng nghĩa executor đã được certification; phải chạy native gate tương ứng trên target host.

## Khởi tạo private local

Từ repository root ở đúng release commit:

```bash
node infra/scripts/prepare-local.mjs
infra/scripts/compose.sh config
infra/scripts/compose.sh build web
infra/scripts/compose.sh up -d --wait mongo web gateway
infra/scripts/compose.sh logs --tail 100 web
```

Mở `http://127.0.0.1:8080/codenavi` trên host hoặc qua SSH tunnel.

`prepare-local` tạo `.codenavi/{secrets,data,certificates,slots}` và bốn secret ngẫu nhiên `mongo-root`, `mongo-app`, `session-key`, `sql-token` mode 0600. File `.env` cũng mode 0600 và chỉ được tạo nếu chưa có. Khi đổi release phải cập nhật tường minh `CODENAVI_SOURCE_COMMIT` trong `.env`, rebuild `web` và kiểm tra label `org.opencontainers.image.revision` trước khi dùng container làm evidence.

`web-entrypoint.mjs` đọc secrets, dựng Mongo URI cho user ứng dụng qua `mongo-url.mjs`, chờ Mongo và khởi động đúng entry theo `CODENAVI_ROLE`: `worker` chạy `apps/api/src/worker.ts` (không cần `session_key`, không mở port), các role còn lại chạy `apps/api/src/main.ts`. Mongo app user chỉ có quyền trên database ứng dụng; root Mongo chỉ dùng cho init/backup/restore. Không in secret vào log và không commit `.codenavi` hoặc `.env`.

## Tài khoản và seed dữ liệu

Production không tạo admin mặc định với password cố định. Có thể cung cấp `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD` qua cơ chế secret của môi trường khi boot lần đầu; backend chỉ tạo `admin` nếu user này chưa tồn tại. Không ghi password vào repository, shell history hoặc backup công khai.

`CODENAVI_SEED_PROBLEMS=1` là opt-in rõ ràng để seed catalog phát triển/drill. Không bật trong production trừ khi đó là môi trường drill được kiểm soát. Một số drill restore dùng `infra/scripts/seed-restore-fixture.mjs`; script này yêu cầu `CODENAVI_RESTORE_DRILL_FIXTURE=1` và chỉ là fixture tooling, không phải đường vận hành production.

## Giao email (SMTP) và public base URL

Password reset và email verification là fail-closed theo mặc định: không có kênh giao thì không token nào được tạo. Để bật giao thật cấu hình:

- `CODENAVI_SMTP_URL` — `smtp://user:pass@host:port` hoặc `smtps://user:pass@host:port` (STARTTLS được nâng cấp tự động khi server quảng bá; credentials chỉ dùng cho AUTH LOGIN, không bao giờ xuất hiện trong nội dung thư hay log).
- `CODENAVI_MAIL_FROM` — optional override địa chỉ gửi khi SMTP user vắng mặt.
- `CODENAVI_PUBLIC_BASE_URL` — origin public tuyệt đối (ví dụ `https://oj.example.com`); **bắt buộc** khi bật SMTP vì link reset/verify phải tuyệt đối và ổn định, đồng thời là nguồn redirect_uri cho OIDC. Boot sẽ throw nếu SMTP bật mà thiếu biến này.

Delivery SMTP đã được drill local end-to-end với mock server in-process (dialogue EHLO/AUTH/DATA đầy đủ, dot-stuffing, chống CRLF injection, token trích từ thư thật hoàn tất được reset).

## Judge profile và capability fail-closed

Compose có profile `judge` cho `sandbox` và `sql-worker`:

```bash
infra/scripts/compose.sh --profile judge build sandbox sql-worker
infra/scripts/compose.sh --profile judge up -d sandbox sql-worker
```

Không bật profile này như một certification. Algorithm/pattern capabilities chỉ được đăng ký khi cấu hình GoJudge/attestation/evidence digest/source commit/runtime digest khớp; SQL chỉ đăng ký khi certificate file và evidence Linux isolation khớp. Nếu thiếu evidence, backend phải fail-closed và không quảng cáo capability sẵn sàng.

Shared capability registry/heartbeat (10s lease, 2s renew, TTL cleanup) và exact queue routing theo `(mode, runtimeId, executorVersion, runtimeDigest)` đã được triển khai và kiểm chứng trong Memory/Mongo integration, kể cả bằng chứng hai tiến trình thật: `tests/api/role-split.integration.ts` chạy `apps/api/src/worker.ts` như một OS process riêng và một web tier không đăng ký executor nào, submission vẫn được chấp nhận và hoàn tất (`latencyMs=3745`, nằm trong bound reconcile 5s). Tuy nhiên web tier mặc định vẫn là single-process co-located: chưa có drill `docker compose --profile split up -d` thật trên máy chủ, chưa có bằng chứng rolling upgrade mixed-version, và distributed admission vẫn là global lease lock serialize toàn cụm (xem `docs/audit/queue-reliability-performance.md`). Không scale web thành nhiều replica hoặc tách dispatcher/worker cho production cho tới khi các drill đó pass.

## Tách dispatcher khỏi web (profile `split`)

Cùng một image gánh ba role, chọn bằng `CODENAVI_ROLE`: `all` (mặc định, hành vi cũ), `http` (chỉ serving) và `worker` (chỉ judging). Dispatcher không mở port, không đọc `session_key` và không seed catalog; nó chỉ đăng ký executor, heartbeat và claim queue theo route chính xác.

```bash
# bật drilling split trên máy local, không phải production
CODENAVI_ROLE=http infra/scripts/compose.sh --profile split up -d web dispatcher
infra/scripts/compose.sh --profile split ps dispatcher
```

Healthcheck của dispatcher đếm heartbeat của chính nó trong `codenavi.executor.capabilities` theo `CODENAVI_INSTANCE_ID` (`dispatcher-health.mjs`, stale sau 30s). Đó là lý do instance id mang thêm pid: nếu không, một replica khác có thể "giữ khỏe" cho container đã chết.

Dừng dispatcher thì web vẫn phục vụ catalog, còn submission mới fail-closed `CAPABILITY_UNAVAILABLE` ngay ở admission sau khi lease của tier đã chết hết hạn — queue không im lặng lớn dần. Hành vi này có bằng chứng tự động: `npm run test:split` in `CROSS_PROCESS_FAILCLOSED_PASS` sau khi SIGKILL tiến trình judging. `docs/adr/0009-modular-monolith-service-boundaries.md` (Amendment 2026-12-08) ghi rõ những seam đã phải sửa để nó đúng.

## Backup, drain và restore

Dùng:

```bash
infra/scripts/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS
infra/scripts/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS codenavi-restore-drill 18080
```

Backup đóng ingress, drain active/cleanup/pending validation, dừng web, dump Mongo và snapshot file/config/secrets/certificates. Restore chỉ vào project `codenavi-restore-*` mới, kiểm tra checksum/path traversal và so counts trước khi cho traffic. Sau đó chạy `infra/scripts/restore-acceptance.mjs verify ... --execute-smoke` như evidence local hiện tại. Chi tiết và giới hạn ở `docs/backup-restore.md`.

Trước đổi release: đóng ingress, drain, backup, pin source/image digest mới, migration/smoke test, rồi mới mở lại. Rollback chỉ về runtime/contract tương thích với snapshot đã ghi; không xóa revision hoặc ép worker cũ chạy trên contract mới.

## Gate bắt buộc trước public traffic

- Linux CI/staging exact-source build và smoke test.
- Linux GoJudge matrix và physical cleanup/cancellation evidence.
- SQL Linux network-none/Unix-socket production certificate.
- Backup/restore off-host Linux với certified algorithm/SQL reference/mutant/cancel/rejudge journey.
- Shared capability registry/heartbeat trước mọi multi-process deployment.
- Rate limiting/control-plane phân tán nếu triển khai nhiều replica.

Các mục trên là điều kiện vận hành, không phải tuyên bố đã hoàn thành.
