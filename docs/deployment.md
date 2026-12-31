# Cài đặt và vận hành

Tài liệu này mô tả topology standalone hiện tại của CodeNavi. Nó không còn áp dụng các cấu hình Hydro legacy; nếu nội dung khác với source/Compose hiện tại thì source là đúng và tài liệu cần được sửa trước khi vận hành.

## Trạng thái kiểm chứng

Default Compose profile hiện gồm `postgres`, `spring-server`, `gateway`. Smoke evidence trên Windows Docker Desktop đã có cho stack Node/Mongo trước cutover (`mongo`, `web`, `gateway`): cả ba container healthy, `/codenavi` và `/healthz` trả HTTP 200, register/login qua HTTP và Chromium pass, session còn dùng được sau restart web/Mongo. Stack Spring/PostgreSQL hiện tại **chưa** có smoke evidence tương đương được ghi trong tài liệu này. Backup/restore exact-source drill tại `e526f6d` cũng đã pass một phần: counts khớp, ACL/record/revision/export/history/progress được kiểm tra và System Design smoke sau restore `AC`; xem `docs/backup-restore.md`.

Đây chưa phải certification production: không phải Linux CI immutable exact SHA, chưa staging/public deploy, judge profile chưa được bật trong drill và Algorithm/SQL chưa có certified Linux isolation evidence. Gateway mặc định chỉ bind `127.0.0.1`; không mở public traffic trước khi các gate production còn lại đạt.

## Yêu cầu máy chủ mục tiêu

Linux x86_64, Docker Engine + Compose v2, memory/PID/CPU controls và seccomp. Sandbox thuật toán yêu cầu host judge riêng với cgroup/namespace phù hợp; `go-runner` chạy non-root (10001), không `privileged` và không có `/var/run/docker.sock`, còn `sql-worker` vẫn mount Docker socket trong `infra/docker/compose.yaml`; `spring-server` và `postgres` không có Docker socket. Không đặt judge runner cạnh credentials của dịch vụ khác.

Image/digest nền được pin trong `infra/docker/images.lock.json` và được `prepare-local` đưa vào `.env`. Digest tồn tại không đồng nghĩa executor đã được certification; phải chạy native gate tương ứng trên target host.

## Khởi tạo private local

Từ repository root ở đúng release commit:

```bash
node infra/scripts/local/prepare-local.mjs
infra/scripts/local/compose.sh config
infra/scripts/local/compose.sh build spring-server
infra/scripts/local/compose.sh up -d --wait postgres spring-server gateway
infra/scripts/local/compose.sh logs --tail 100 spring-server
```

Mở `http://127.0.0.1:8080/codenavi` trên host hoặc qua SSH tunnel.

`prepare-local` tạo `.codenavi/{secrets,data,certificates,slots}` và file `bootstrap-admin-password` ngẫu nhiên mode 0600. Các giá trị môi trường stack PostgreSQL 17 cần để boot (`CODENAVI_PG_PASSWORD`, `CODENAVI_SESSION_SECRET`, `CODENAVI_WORKER_TOKEN`, `CODENAVI_SANDBOX_PG_PASSWORD`, `CODENAVI_SANDBOX_MYSQL_PASSWORD`) được sinh 32 byte url-safe và ghi vào `.env` (mode 0600), không in ra log. Nếu `.env` đã tồn tại, script giữ nguyên toàn bộ giá trị hiện có và chỉ bổ sung các khóa còn thiếu (`COMPOSE_PROJECT_NAME`, `CODENAVI_HTTP_PORT`, `CODENAVI_STATE_ROOT`, `CODENAVI_SQL_SLOT_ROOT`, `CODENAVI_SOURCE_COMMIT`, `CODENAVI_CONTENT_SEED_ON_STARTUP` và các khóa secret ở trên); file `.env` đã đầy đủ thì không bị sửa một byte nào. Khi đổi release phải cập nhật tường minh `CODENAVI_SOURCE_COMMIT` trong `.env`, rebuild `web` và kiểm tra label `org.opencontainers.image.revision` trước khi dùng container làm evidence.

`spring-server` dùng hai login PostgreSQL tách biệt (C09): Flyway kết nối trực tiếp `:5432` bằng `CODENAVI_PG_DIRECT_USER` (mặc định `codenavi_migrator`, password `CODENAVI_PG_DIRECT_PASSWORD`/`CODENAVI_PG_ADMIN_PASSWORD`), còn runtime dùng `CODENAVI_PG_USER=codenavi_app` với `CODENAVI_PG_APP_PASSWORD` (fallback `CODENAVI_PG_PASSWORD`). `codenavi_app` là `NOINHERIT` và mỗi transaction chạy `SET LOCAL ROLE` vào một trong năm group role của V0013/V0026, nên không cần cấp quyền trực tiếp cho login. Backup/restore và `pg_isready` cũng chạy bằng login admin, không phải `codenavi_app`. Compose fresh-install tạo `codenavi_app` qua `infra/docker/postgres/initdb.d/10-codenavi-app-role.sh`; database đã tồn tại thì Flyway V0026 áp role/grant. Đặt cùng một giá trị cho `CODENAVI_PG_PASSWORD` là đủ cho môi trường local; production nên tách admin và app password.

`spring-server` (Spring Boot, `apps/server/Dockerfile`) đọc secret qua cơ chế file/secret của compose, chờ PostgreSQL 17 healthy rồi mới phục vụ `/codenavi/api/v1/**` và SPA tĩnh của `apps/web`. Container `web` chỉ là image bundle tĩnh (`infra/docker/app/Dockerfile.web` → nginx-unprivileged, `USER 101:101`, `EXPOSE 8080`) dùng để preview/verify, không chứa backend và không có entrypoint Node. Lane chấm bài chạy bằng `go-runner` (profile `judge`, non-root 10001, không socket Docker/không privileged) và SQL worker ở chế độ pull. `apps/api` (Node/Mongo) đã sealed, chỉ còn là oracle đọc-only. Mongo app user chỉ có quyền trên database ứng dụng; root Mongo chỉ dùng cho init/backup/restore của di sản. Không in secret vào log và không commit `.codenavi` hoặc `.env`.

## Tài khoản và seed dữ liệu

Production không tạo admin mặc định với password cố định. Có thể cung cấp `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD` hoặc `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE` qua cơ chế secret của môi trường khi boot lần đầu; hai hình thức này loại trừ lẫn nhau và file được chọn phải đọc được, khác rỗng. Backend chỉ tạo `admin` nếu user này chưa tồn tại. Compose local không mount file secret: mọi giá trị bí mật đi vào `spring-server` qua biến môi trường trong `.env` (`CODENAVI_SESSION_SECRET`, `CODENAVI_WORKER_TOKEN`, …), không đi vào tier chấm bài. `prepare-local` chỉ log username `admin`, không log password. Không ghi password vào repository, shell history hoặc backup công khai.

`CODENAVI_CONTENT_SEED_ON_STARTUP=true` là default cục bộ được `prepare-local` ghi khi tạo `.env` mới (hoặc khi khóa còn thiếu), và là opt-in rõ ràng để seed catalog phát triển/drill; compose đặt cùng default khi biến vắng mặt. Script không thay đổi giá trị seed đã có trong `.env`. Không bật trong production trừ khi đó là môi trường drill được kiểm soát. Một số drill restore dùng `infra/scripts/ops/seed-restore-fixture.mjs`; script này yêu cầu `CODENAVI_RESTORE_DRILL_FIXTURE=1` và chỉ là fixture tooling, không phải đường vận hành production.

Khi digest đề không đổi, seeder chỉ refresh certificate của revision mà chính nó đã tạo, publish và validate; `validatedAt`/`validatedBy` gốc được giữ nguyên và lượt refresh ghi `refreshedAt`/`refreshedBy` riêng. Certificate của author không bị ghi đè bằng runtime evidence dùng chung: khi executor version/runtime digest đổi, revision đó phải được author validate lại trước khi admission mở cho runtime mới.

## Giao email (SMTP) và public base URL

Password reset và email verification là fail-closed theo mặc định: không có kênh giao thì không token nào được tạo. Để bật giao thật cấu hình:

- `CODENAVI_SMTP_URL` — `smtp://user:pass@host:port` hoặc `smtps://user:pass@host:port` (STARTTLS được nâng cấp tự động khi server quảng bá; credentials chỉ dùng cho AUTH LOGIN, không bao giờ xuất hiện trong nội dung thư hay log).
- `CODENAVI_MAIL_FROM` — optional override địa chỉ gửi khi SMTP user vắng mặt.
- `CODENAVI_PUBLIC_BASE_URL` — origin public tuyệt đối (ví dụ `https://oj.example.com`); **bắt buộc** khi bật SMTP vì link reset/verify phải tuyệt đối và ổn định, đồng thời là nguồn redirect_uri cho OIDC. Boot sẽ throw nếu SMTP bật mà thiếu biến này.

Delivery SMTP đã được drill local end-to-end với mock server in-process (dialogue EHLO/AUTH/DATA đầy đủ, dot-stuffing, chống CRLF injection, token trích từ thư thật hoàn tất được reset).

## Judge profile và capability fail-closed

Compose có profile `judge` cho `go-runner` (lane chấm thuật toán/pattern) cùng `sql-worker`; service `sandbox` privileged legacy đã được gỡ khỏi compose, SQL sandbox dùng `sql-sandbox-pg`/`sql-sandbox-mysql` non-root:

```bash
infra/scripts/local/compose.sh --profile judge build go-runner sql-worker
infra/scripts/local/compose.sh --profile judge up -d go-runner sql-worker
```

Không bật profile này như một certification. Algorithm/pattern capabilities chỉ được đăng ký khi cấu hình GoJudge/attestation/evidence digest/source commit/runtime digest khớp; SQL chỉ đăng ký khi certificate file và evidence Linux isolation khớp. Nếu thiếu evidence, backend phải fail-closed và không quảng cáo capability sẵn sàng.

### Certification local có orchestration

Bốn command sau gọi các matrix hiện tại và ghi evidence vào `.codenavi/certificates/`; chúng **có build/start container** và chỉ được chạy khi đã có authorization trên target host phù hợp:

```bash
npm run certify:sql:local -- --defer-web
npm run certify:pattern:local -- --defer-web
npm run certify:algorithm:local
npm run certify:judges:local
```

- `certify:algorithm:local` build `sandbox`/`web`, chạy `tests/algorithm/live-matrix.ts` với workspace links tới `apps/api`, `apps/web` và `packages/judge-*`, rồi ghi `algorithm-evidence.json`. Image và network được suy ra từ `COMPOSE_PROJECT_NAME`, không cố định tên project.
- `certify:pattern:local` chạy `tests/patterns/gojudge-matrix.ts` trên `content/problems/design-patterns` (15 đề × 4 runtime, 60 reference submit, 60 reference run và 120 mutant) và ghi `pattern-evidence.json`.
- `certify:sql:local` chạy native và catalog cho cả PostgreSQL/MySQL trên `content/problems/sql`, rồi ghi `sql-evidence.json` và `sql-content-evidence.json`. File content là artifact của local catalog gate; runtime hiện tại chỉ đọc native certificate qua `CODENAVI_SQL_CERT`, nên không có env reader content nào được bịa thêm. Command này fail-closed trên Windows; target phải là Linux với `CODENAVI_SQL_SLOT_ROOT` là thư mục tuyệt đối đã tồn tại, mode 700, không có whitespace/dấu phẩy. Bind source và target phải giống nhau để các sibling container thấy cùng path; không có named-volume migration hay `CODENAVI_SQL_SLOT_VOLUME`.
- `certify:judges:local` chạy theo thứ tự SQL → Pattern → Algorithm, chỉ để Algorithm kích hoạt web/gateway, sau đó probe `/codenavi/api/v1/capabilities` và yêu cầu đủ 11 mode/runtime được liệt kê trong script. Dùng command tổng hợp này thay vì chạy lặp lại ba command riêng phía trên.

Mọi certification script yêu cầu worktree sạch và exact 40-hex source commit trước khi tạo evidence; `--defer-web` chỉ trì hoãn kích hoạt web, không biến một matrix thành runner-free dry-run. Image digest được pin không thay thế cho live evidence. Trong integration port này chỉ có syntax/static tests và `docker compose ... config` được chạy; build image, container `up`, GoJudge và SQL certification đều **NOT_RUN**. Không suy ra capability production từ các command chưa được thực thi.

Certification script **không ghi `.env`**. Các giá trị certificate được merge atomically vào fragment mode 0600 `.codenavi/certificates/local-certification.fragment` (không phải file `.env*`) và được truyền cho các lệnh Compose qua process environment, nên `.env` hiện có giữ nguyên từng byte. Script in đường dẫn fragment cùng cách supply; để dùng thủ công, chạy `set -a; . ./.codenavi/certificates/local-certification.fragment; set +a` hoặc thêm `--env-file .codenavi/certificates/local-certification.fragment` sau `--env-file .env` cho `docker compose`. Chạy `certify:judges:local` sẽ merge dần SQL → Pattern → Algorithm vào cùng fragment trước khi kích hoạt web/gateway.

Shared capability registry/heartbeat (10s lease, 2s renew, TTL cleanup) và exact queue routing theo `(mode, runtimeId, executorVersion, runtimeDigest)` đã được triển khai và kiểm chứng trong Memory/Mongo integration, kể cả bằng chứng hai tiến trình thật: `tests/api/role-split.integration.ts` chạy `apps/api/src/worker.ts` như một OS process riêng và một web tier không đăng ký executor nào, submission vẫn được chấp nhận và hoàn tất (`latencyMs=3745`, nằm trong bound reconcile 5s). Tuy nhiên đây là bằng chứng của lane Node đã sealed: drill `docker compose --profile split up -d` không còn khả thi vì service `dispatcher` đã gỡ khỏi compose, chưa có bằng chứng rolling upgrade mixed-version, và distributed admission vẫn là global lease lock serialize toàn cụm (xem `docs/audit/queue-reliability-performance.md`). Không scale HTTP tier thành nhiều replica hoặc tách dispatcher/worker cho production cho tới khi các drill đó pass.

## Tách dispatcher khỏi web (profile `split`) — đã gỡ

Mục này từng hướng dẫn topology `split` của lane Node: cùng một image gánh ba role chọn bằng `CODENAVI_ROLE` (`all`, `http`, `worker`); `dispatcher` không mở port, không đọc `session_key`, không seed catalog, chỉ đăng ký executor, heartbeat và claim queue theo route chính xác; healthcheck `dispatcher-health.mjs` đếm heartbeat của chính nó trong `codenavi.executor.capabilities` theo `CODENAVI_INSTANCE_ID` (stale sau 30 s).

**Trạng thái 2026-12-30:** compose hiện tại không còn service `web` hay `dispatcher`, và `infra/docker/app/dispatcher-health.mjs` chỉ còn là fixture audit legacy, nên các lệnh `--profile split` cũ không còn chạy được và không phải đường vận hành. Tier chấm bài production là `go-runner` (profile `judge`) cộng SQL worker, gọi qua bridge `/internal/judging/*` của `spring-server`. Bằng chứng fail-closed của lane cũ vẫn giữ giá trị như bản ghi lịch sử: `npm run test:split` in `CROSS_PROCESS_FAILCLOSED_PASS` sau khi SIGKILL tiến trình judging, và `docs/adr/0009-modular-monolith-service-boundaries.md` (Amendment 2026-12-08) ghi rõ những seam đã phải sửa.

## Backup, drain và restore

Dùng:

```bash
infra/scripts/ops/backup.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS
infra/scripts/ops/restore.sh /absolute/private-backups/codenavi-YYYYMMDD-HHMMSS codenavi-restore-drill 18080
```

Đường backup hiện tại là **PostgreSQL 17**: `infra/scripts/ops/backup.sh` yêu cầu service `postgres` đang chạy rồi dump `pg_dump -Fc --no-owner --no-acl` qua `compose exec -T postgres` vào `postgres.dump` (kèm `postgres.dump.sha256`, `counts.json`, `source-commit.txt`, `images.lock.json`, `SHA256SUMS`) và kiểm tra archive bằng `pg_restore --list` trước khi publish. Bước drain/stop cũ **đã bị gỡ** cùng lane Mongo: `web`/`mongo`/`dispatcher` không còn trong compose, CLI drain đọc lane `apps/api` đã seal, và snapshot của `pg_dump` vốn nhất quán trong một transaction nên writer không cần dừng. Không còn archive file/config/secrets. `infra/scripts/ops/restore.sh` restore vào project `codenavi-restore-*` mới qua `pg-restore.sh`, so catalog counts rồi mới dựng `spring-server`/`gateway` trên cổng riêng; sau đó chạy `infra/scripts/ops/restore-acceptance.mjs verify ... --execute-smoke` như evidence local. Chi tiết, lane thủ công `pg-backup.sh`/`pg-restore.sh` và giới hạn ở `docs/backup-restore.md` và `docs/runbooks/pg17-backup-restore.md`. **Live drill off-host Linux vẫn `NOT_RUN`.**

Trước đổi release: đóng ingress, drain, backup, pin source/image digest mới, migration/smoke test, rồi mới mở lại. Rollback chỉ về runtime/contract tương thích với snapshot đã ghi; không xóa revision hoặc ép worker cũ chạy trên contract mới.

## Gate bắt buộc trước public traffic

- Linux CI/staging exact-source build và smoke test.
- Linux GoJudge matrix và physical cleanup/cancellation evidence.
- SQL Linux network-none/Unix-socket production certificate.
- Backup/restore off-host Linux với certified algorithm/SQL reference/mutant/cancel/rejudge journey.
- Shared capability registry/heartbeat trước mọi multi-process deployment.
- Rate limiting/control-plane phân tán nếu triển khai nhiều replica.

Các mục trên là điều kiện vận hành, không phải tuyên bố đã hoàn thành.
