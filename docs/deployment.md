# Cài đặt và vận hành

## Trạng thái kiểm chứng hiện tại

Docker/Compose đã được chạy thật trong workspace này sau khi sửa hai lỗi packaging:

- `docker compose build web`: PASS.
- `docker compose up -d --wait mongo web gateway`: PASS; cả mongo/web/gateway healthy.
- `GET /livez`: PASS độc lập store.
- `GET /readyz`: PASS với `store=mongo`, `devLocal=false`.
- Browser production-like register ở `http://127.0.0.1:8080/codenavi/signin`: PASS với Secure+HttpOnly cookie trên loopback.
- Restart `web` rồi login lại bằng tài khoản đã đăng ký: PASS, chứng minh account/session durable trong Mongo.

Các pass trên là fresh local private deployment smoke, **không phải certification public production**. Judge algorithm/SQL/Design Pattern có thể được certify local qua các script dưới đây; public ingress vẫn chưa được mở hoặc certify.

## Yêu cầu máy

Linux x86_64, Docker Engine + Compose v2 có memory/PID/CPU controls. Web/Mongo/gateway có thể chạy như một private single-node deployment. Sandbox thuật toán và SQL execution cần host judge cách ly, cgroup/namespace và Docker socket chỉ cấp cho đúng control service.

`infra/docker/images.lock.json` pin image digests. Resolve digest không đồng nghĩa runtime đã được certify; judge evidence phải bind đúng source commit và image/toolchain thật.

## Khởi tạo private local deployment

Từ root repository:

```bash
node infra/scripts/prepare-local.mjs
bash infra/scripts/compose.sh config
bash infra/scripts/compose.sh build web
bash infra/scripts/compose.sh up -d --wait mongo web gateway
bash infra/scripts/compose.sh logs --tail 100 web
```

Mở:

```text
http://127.0.0.1:8080/codenavi
```

`prepare-local` tạo `.env` và `.codenavi/secrets` random bằng CSPRNG, mode 0600 khi hệ điều hành hỗ trợ, không in secret. File secret đã có không bị ghi đè; `.env` đã có được giữ nguyên giá trị hiện hữu và chỉ bổ sung các local-default còn thiếu. `.env`/`.codenavi/` đã được gitignore.

Trên Windows checkout, shell scripts phải giữ LF. Repository có `.gitattributes` `*.sh text eol=lf`; không convert các file này sang CRLF vì Mongo container sẽ không chạy được entrypoint.

## Tài khoản và nội dung ban đầu

`prepare-local` là local-first nhưng không dùng password mặc định:

- `.env` mặc định có `CODENAVI_SEED_PROBLEMS=true`, nên fresh local Compose có đủ 67 bài public examples sau khi web healthy.
- `.env` mặc định có `CODENAVI_BOOTSTRAP_ADMIN_EMAIL=admin@local.test`.
- Password admin random được tạo một lần tại `.codenavi/secrets/bootstrap-admin-password` mode 0600 và truyền vào container bằng Docker secret, không nằm plaintext trong `.env`.
- Đăng nhập local bằng email `admin@local.test` và password đọc từ file secret đó. Không commit, không log và không chia sẻ file này.
- Người dùng thường vẫn có thể tự đăng ký ở `/codenavi/signin` với role `learner`; admin có thể đổi role/suspend qua API `/admin/users`.

Nếu đổi sang vận hành không phải local demo, đặt `CODENAVI_SEED_PROBLEMS=false` và import/publish nội dung qua authoring workflow. Có thể dùng `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD` trực tiếp hoặc `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD_FILE`, nhưng không được cấu hình đồng thời cả hai.

## Public ingress và cookie/TLS

Compose mặc định publish gateway chỉ trên loopback `127.0.0.1:8080`, `auto_https off`, phù hợp SSH tunnel/private review. `CODENAVI_SECURE_COOKIES=true` và `CODENAVI_TRUST_PROXY=true` là mặc định trong compose.

Trước khi expose ra mạng thật:

1. Đặt gateway sau TLS terminator/domain HTTPS thật hoặc cấu hình Caddy TLS.
2. Giữ `CODENAVI_SECURE_COOKIES=true`.
3. Chỉ bật `CODENAVI_TRUST_PROXY=true` khi proxy trusted strip/set `X-Forwarded-For` đúng.
4. Không expose trực tiếp port web `8888` hoặc Mongo `27017`.
5. Đổi host/port publish có chủ đích trong `.env`.

Không dùng `CODENAVI_SECURE_COOKIES=false` cho public ingress.

## Judge profiles

Sandbox và SQL worker nằm dưới profile `judge` và không start trong smoke mặc định. Algorithm, SQL và Design Pattern runtime chỉ được advertise khi có evidence khớp exact source commit và runtime image/database digest; không có chế độ fake/bypass trong Compose.

Để certify và bật cả ba judge local thật trên cùng một clean commit:

```bash
git status --short   # phải sạch trước khi certify
node infra/scripts/certify-local-judges.mjs
```

Orchestrator `certify-local-judges.mjs` chạy từng certification trên cùng clean commit rồi mới activate Compose một lần; các script riêng vẫn còn cho từng runtime. Các certification chạy matrix thật qua internal control network, không publish judge ra host, force-recreate sandbox vào đúng image vừa build, ghi evidence vào `.codenavi/certificates/`, ghi digest cấu hình vào `.env`, rồi recreate `web`/`gateway`:

- Algorithm: GoJudge reference/mutant matrix, custom-run cells, resource limits, cancellation và artifact cleanup.
- SQL: PostgreSQL/MySQL native protocol/privilege/resource/cancellation gates và catalog gate 20 problem × 2 dialects trong database containers networkless dùng per-slot named-volume subpaths.
- Design Pattern: 60 reference submit AC, 60 run-mode AC, 120 mutant WA trên GoJudge, resource-limit cases và cancellation/artifact reconciliation.

Nếu source tree dirty, thiếu clean exact commit, matrix fail, live worker khác evidence, hoặc evidence digest không khớp thì runtime fail-closed. Vì evidence bind exact commit, sau khi đổi source cần chạy lại các certification liên quan trên cùng commit cuối trước khi kỳ vọng đủ capabilities.

## Backup/restore

Scripts nằm ở `infra/scripts/backup.sh` và `infra/scripts/restore.sh`; guard tests hiện pass. Trước production cần live drill:

1. backup stack đang chạy;
2. restore sang project/volume isolated;
3. xác minh Mongo users/sessions/records/problems;
4. xác minh không leak secrets và không có container failed;
5. mới cho phép traffic quay lại.

## Observability/vận hành hiện tại

- `/livez`: process sống, không ping store.
- `/readyz` và `/healthz`: ping store; trả 503 khi store unavailable.
- `X-Request-Id` có trên responses và error envelope.
- Startup/shutdown/lỗi 5xx có structured JSON logs tối thiểu.
- Admin operations endpoint: `/codenavi/api/v1/admin/operations` cho staff có quyền rejudge.

Chưa có metrics/tracing dashboard. Cần bổ sung queue age, active attempts, lease expiry, retry count, cleanupPending, auth failures và rate-limit counters trước public production.

## Gates còn mở

- Local judge certification có thể pass trên Docker host hiện tại, nhưng public production vẫn cần isolated Linux runner/certification pipeline riêng.
- Durable remote cleanup reconciliation/fault injection.
- Distributed capability registry/heartbeat trước khi scale hoặc tách dispatcher.
- Full backup→restore drill trên Docker stack thật.
- Email provider verification/reset delivery.
- Metrics/tracing/audit query.
- Public HTTPS ingress review.

Không mở public production traffic khi các gate trên chưa đóng.
