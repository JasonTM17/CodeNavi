<!-- layout: historical - Phase 02 offline security record; service names frozen at authoring date -->
# Phase 02 · Bảo mật, danh tính và quyền riêng tư — hồ sơ offline

Hồ sơ này gom mô hình đe dọa, kiểm tra S1–S6, diễn tập thu hồi phiên và sổ ngoại lệ
của Phase 02 trong phạm vi **offline, chạy thật trên HTTP `createApp` + `MemoryStore`**.
Bằng chứng canonical do `infra/release/security-phase02-audit.mjs` sinh ra từ lần chạy
thật và ghi tại `infra/release/security-phase02-evidence-v1.json`; kiểm thử tái chạy và
so khớp byte-for-byte tại `tests/infra/security-phase02.test.mjs`.

**Phạm vi đã chứng minh** — `OFFLINE_NODE_HTTP_MEMORY_STORE_PHASE02`: HTTP thật qua cổng
loopback tạm, `MemoryStore` trong bộ nhớ, tài khoản và đề tổng hợp; hai instance
`createApp` dùng chung một `MemoryStore` cho diễn tập thu hồi. Không đọc/ghi `.env`,
không dùng mật khẩu hay dữ liệu thật, không chạy Docker, không gọi nhà cung cấp ngoài.

**Phạm vi chưa chứng minh (`NOT_RUN`)** — trình duyệt thật hai tab qua HTTPS, Mongo thật
hai tiến trình, host Linux cách ly cho sandbox/SQL worker, CSP report-only trên staging,
GitHub Actions, OIDC/SMTP thật, quét bí mật/CVE/image/SBOM và backup off-host:
`two-browser-tabs-https`, `real-mongo-two-instance-tc02`, `linux-isolated-judge-host`,
`staging-csp-report-only`, `github-actions-ci`, `real-oidc-smtp-providers`,
`secret-cve-image-sbom-scan`, `production-offhost-encrypted-backup-restore`.
Không có kết quả offline nào thay thế các mục này.

## 1. Mô hình đe dọa — 4 ranh giới

| ID | Ranh giới | Chủ sở hữu | Tài sản | Kiểm soát đã đo offline | Còn thiếu / `NOT_RUN` |
| --- | --- | --- | --- | --- | --- |
| `browser-to-api` | Trình duyệt → API | identity | Cookie phiên, CSRF, nháp/source, email, lịch sử | Cookie `codenavi_sid` 64 hex `HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`, không `Domain`; CSRF thiếu token → `403 CSRF`, 0 ghi; mọi quyền nhạy cảm có ca cho phép/từ chối | Tab thật qua HTTPS, cookie `Secure`/HSTS trên trình duyệt, nháp game theo uid |
| `api-to-storage` | API → DB và lưu trữ | data | Domain/uid, email, source, verdict, audit, revision | Cô lập chủ sở hữu/domain trả 404; `readRecordCode`/`readProblemData` bị chặn khi thiếu quyền, không rò marker; audit append-only qua repository | Truy vấn/index Mongo thật hai domain; vòng đời/xóa dữ liệu P-01/P-02 |
| `api-to-worker-to-execution` | API → worker → môi trường thực thi | judge | Test ẩn, verdict, tài nguyên host, Docker socket | Không có capability đã chứng nhận → `503 CAPABILITY_UNAVAILABLE`, 0 record/task/operation; `/readyz?strict=1` → `503 CAPABILITIES_EMPTY`; roster mặc định chỉ có `system_design:sysdesign_sim`; profile `judge` opt-in cho `go-runner` (seccomp allowlist) và `sql-worker`; 0 service privileged, 0 mount `docker.sock`; sandbox SQL chỉ internal-only | Chứng nhận Linux/go-runner, SQL worker Unix socket/read-only/cleanup, G5 hai tiến trình |
| `ci-to-staging-to-production` | CI → staging → production | operations | Bí mật triển khai, image, quyền phê duyệt | CI `permissions: contents: read`, 0 tham chiếu `secrets.*`, action pin SHA 40 hex, `persist-credentials: false`; lockfile Node đủ integrity; Python pin `--require-hashes`; image nền pin digest; gateway bind loopback; chưa có job deploy | Chạy CI thật, secret/CVE/image scan, SBOM, digest image ứng dụng, staging phê duyệt/rollback |

Mã kiểm chứng trong evidence: `probeResults`, `controls`, `sourceAudit`.

## 2. Danh mục **tên** bí mật (không có giá trị)

Chỉ ghi tên và nơi quản lý; evidence chỉ lưu tên (`threatModel.secretCatalog.nameOnly = true`).

| # | Tên bí mật | Nơi quản lý / người truy cập | Thu hồi / khóa |
| --- | --- | --- | --- |
| 1 | `CODENAVI_SESSION_SECRET` | Env tier HTTP; file secret `session_key` | Đổi secret + restart; phiên cũ vô hiệu |
| 2 | `CODENAVI_METRICS_TOKEN` | Env tier HTTP | Gỡ/đổi token + restart; thiếu/sai Bearer trả 401, thiếu cấu hình ngoài `devLocal` trả 404 |
| 3 | `CODENAVI_MONGO_URL` | Env tầng app; dựng từ `mongo_app_password` | Xoay mật khẩu Mongo app + restart |
| 4 | `mongo_root_password` | Chỉ container Mongo init và backup/restore | Xoay thủ công; không lộ vào tier HTTP |
| 5 | `bootstrap_admin_password` | Secret file của `web`; dùng một lần khi boot | Đổi mật khẩu admin qua API; không log giá trị |
| 6 | `CODENAVI_SQL_TOKEN` | Secret `sql_token` cho web/dispatcher/sql-worker | Thay file + restart cả ba dịch vụ; thiếu token SQL không đăng ký executor |
| 7 | `CODENAVI_SMTP_URL` | Env tier HTTP | Gỡ cấu hình → không tạo token reset/verify (fail-closed) |
| 8 | `OIDC clientSecret` | Env cấu hình provider OIDC | Gỡ provider → `404 OIDC_PROVIDER_UNKNOWN` |
| 9 | `config.json Mongo URI` | File sinh lại mỗi lần web khởi động, mode 0600 | Xoay mật khẩu Mongo + restart; không đưa vào log/artifact |
| 10 | `TLS certificate and key` | Mount read-only vào gateway/web | Thu hồi theo CA; chưa có runbook trong repo |
| 11 | `passwordHash` | `codenavi.auth.users` (scrypt + salt) | Đổi mật khẩu + bump `passwordVersion`, thu hồi phiên |
| 12 | `GITHUB_TOKEN` | `permissions: contents: read`, không secret repo | Vô hiệu khi job kết thúc; 0 secret repo |

## 3. Kiểm tra S1–S6

| Nhóm | Trạng thái offline | Bằng chứng đo được | `NOT_RUN` |
| --- | --- | --- | --- |
| S1 quyền theo vai trò/đối tượng/domain | `PASS_OFFLINE_HTTP_MEMORY_STORE` | 9/9 quyền có ca cho phép và từ chối; record khác chủ/khác domain 404; author không publish đề người khác; test ẩn không lộ | Ma trận route đầy đủ trên Mongo; trình duyệt thật |
| S2 danh tính, phiên, CSRF | `PASS_OFFLINE_HTTP_MEMORY_STORE` | Cờ cookie đo trên HTTP; thiếu CSRF `403 CSRF`, 0 ghi; diễn tập thu hồi khi đổi mật khẩu, khóa tài khoản, hạ quyền qua hai instance chung store | Hai tab HTTPS thật; `tests/api/session-revocation-tc02.integration.ts` cần chạy riêng trên Mongo; OIDC/SMTP thật |
| S3 nội dung không tin cậy/CSP | `PASS_OFFLINE_WITH_DOCUMENTED_CSP_EXCEPTION` | 8 lớp phản hồi cùng một CSP; `script-src 'self'`, `frame-ancestors 'none'`, `nosniff`, `X-Frame-Options: DENY`, API JSON `no-store`; test ẩn không có trong projection công khai | CSP report-only staging; ngoại lệ F2 `style-src 'unsafe-inline'` + Google Fonts |
| S4 quyền máy chấm | `PARTIAL_OFFLINE_FAIL_CLOSED_CERTIFICATION_NOT_RUN` | Không capability → 503 `CAPABILITY_UNAVAILABLE`, 0 ghi; `/readyz?strict=1` → 503 `CAPABILITIES_EMPTY`; roster mặc định không có algorithm/pattern/SQL; certificate SQL tổng hợp bị từ chối; profile `judge` opt-in cho `go-runner`/`sql-worker`; 0 privileged, 0 `docker.sock`; seccomp deny-by-default cho `go-runner`; sandbox SQL internal-only/cap_drop ALL/read_only/noexec; web không privileged/socket | Chứng nhận Linux cách ly go-runner/SQL worker; G5 hai tiến trình |
| S5 quyền riêng tư và chuỗi cung ứng | `PARTIAL_OFFLINE_PRIVACY_GAPS_AND_SCANS_NOT_RUN` | Metrics fail-closed (404 không token, 401 token thiếu/sai, 200 token đúng); OIDC/SMTP fail-closed; lock integrity/pin hash/image digest; 0 secret CI | P-01/P-02 retention/xóa source; secret/CVE/image scan; SBOM; backup off-host |
| S6 quản trị bảo mật và ứng phó | `PARTIAL_OFFLINE_THREAT_MODEL_AND_EXCEPTIONS_STAGING_DRILL_NOT_RUN` | Mô hình 4 ranh giới + 12 tên bí mật; dev route 404 ngoài `devLocal`; production từ chối thiếu Mongo/session secret và `devLocal`; sổ ngoại lệ đủ chủ sở hữu/hạn/kill switch có probe | Diễn tập khóa giả trên staging (`phase02-key-rotation-drill` NOT_RUN); CI thật; rà quyền định kỳ |

## 4. Ma trận quyền nhạy cảm — cho phép và từ chối

Mọi ca chạy qua HTTP thật, khoá theo `ROLE_PERMISSIONS` trong `apps/api/src/domain/constants.ts`.
Cột "từ chối" phải trả mã lỗi công khai, **0** thay đổi trên `records`, `tasks`,
`codenavi.operations`, `codenavi.audit`, `problems`, `revisions` và không rò marker bí mật.

| Quyền | Ca cho phép (actor → kết quả) | Ca từ chối (actor → kết quả) |
| --- | --- | --- |
| `view` | guest `GET /problems` → 200 | identity overlay `view=false` `GET /problems` → 403 `PERMISSION_DENIED` |
| `viewProblem` | guest `GET /problems/100` → 200 | identity overlay `viewProblem=false` `GET /problems` → 403 `PERMISSION_DENIED` |
| `viewHidden` | admin `GET /problems/101` (đề ẩn) → 200 | learner `GET /problems/101` → 404 `PROBLEM_NOT_FOUND` |
| `submit` | learner `POST /submissions` → 202 | guest `POST /submissions` → 401 `AUTHENTICATION_REQUIRED`, 0 ghi |
| `author` | author `POST /authoring/problems` → 201 | learner `POST /authoring/problems` → 403 `PERMISSION_DENIED`, 0 problem/revision |
| `publish` | author publish đề sở hữu `rev-104` → 200 `published` | author publish đề người khác `rev-101` → 403 `PERMISSION_DENIED`, trạng thái giữ nguyên |
| `rejudge` | admin `POST /admin/submissions/:rid/rejudge` → 200, generation 2 | learner cùng route → 403 `PERMISSION_DENIED`, 0 ghi |
| `readRecordCode` | admin đọc record người khác → 200 có `source` | learner đọc record người khác → 404 `RECORD_NOT_FOUND`, không có source |
| `readProblemData` | author export `?full=true` đề sở hữu → 200 có manifest/test ẩn | identity overlay `author:readProblemData=false` cùng route → 403 `PERMISSION_DENIED`, không có marker |

## 5. Diễn tập thu hồi quyền (`phase02-revocation-drill`)

Chạy thật trên hai instance `createApp` độc lập (khác service/auth/limiter trong tiến trình)
dùng chung một `MemoryStore`; mỗi request qua HTTP edge. Kết quả canonical nằm trong
`revocationDrill` và `summary.revocationDrillPassed`.

| Bước | Kết quả đo | Bất biến DB |
| --- | --- | --- |
| Đối chứng dương: tab B ghi khi cả hai phiên sống | 202 | +1 record, +1 task, +1 operation |
| Thiếu `X-CodeNavi-CSRF` trên tab B | 403 `CSRF` | 0/0/0 |
| Đổi mật khẩu trên tab A | 200, 0 phiên còn lại của uid | — |
| Tab B (cookie+CSRF cũ) ghi sau thu hồi | 401 `AUTHENTICATION_REQUIRED` | 0 record, 0 task, 0 operation |
| Tab A (cookie cũ) ghi sau thu hồi | 401 `AUTHENTICATION_REQUIRED` | 0/0/0 |
| Cookie cũ đọc `GET /session` | `user: null` | — |
| Admin khóa tài khoản (suspend) | 200; 0 phiên còn lại; tab cũ ghi → 401 `AUTHENTICATION_REQUIRED`; `GET /session` → `user: null` | 0/0/0 |
| Hạ quyền `author` → `learner` khi phiên còn sống | Trước hạ: tạo đề 201 (+1 problem, +1 revision); sau hạ: 403 `PERMISSION_DENIED` dù hàng phiên vẫn còn | 0 problem/revision mới |

Bằng chứng Mongo hai tiến trình thật đã có sẵn trong repo tại
`tests/api/session-revocation-tc02.integration.ts` (A1, A2, A3, B1–B3, C, D; xem thêm
`tests/api/session-csrf.test.ts`, `tests/api/authorization-matrix.test.ts`,
`tests/api/game-hint-authorization.test.ts`). Hồ sơ này **không** chạy lại Mongo và không
tuyên bố hai tab trình duyệt thật; điểm kiểm tra session trong lúc ghi nằm trong
`submission-context.ts` (`recheckSession` ngay trước `insertPendingOperation`).

## 6. Sổ ngoại lệ — chủ sở hữu, hạn xử lý, kill switch

Mỗi ngoại lệ bên dưới có `owner`, `expiresOn = 2027-02-13` (đề xuất chờ chủ dự án chốt)
và `killSwitch` với `kind`, cơ chế, danh sách probe đã chạy thật; `summary.allExceptionsHaveOwnerExpiryKillSwitch`
chỉ đúng khi mọi probe đều đạt và hạn còn hiệu lực.

| ID | Chủ sở hữu | Hạn | Kill switch (kind) | Giới hạn trung thực |
| --- | --- | --- | --- | --- |
| `JUDGE-001` | judge | 2027-02-13 | Profile `judge` opt-in cho `go-runner`/`sql-worker`, 0 privileged, 0 `docker.sock`, seccomp deny-by-default cho `go-runner`; capability fail-closed: không khả dụng → 503 `CAPABILITY_UNAVAILABLE`, 0 ghi; `/readyz?strict=1` → 503 `CAPABILITIES_EMPTY` (`RUNTIME_LIVE_PROBE`) | Seccomp/no-socket/no-privileged kiểm tĩnh từ compose + file allowlist; chưa chứng nhận namespace/cgroup và enforcement Linux thật |
| `SQL-001` | judge | 2027-02-13 | Thiếu certificate SQL hợp lệ/token → không đăng ký executor; profile `judge` opt-in; sandbox SQL internal-only, cap_drop ALL, read_only, tmpfs noexec, không publish cổng; admission fail-closed; certificate tổng hợp bị từ chối `SQL_*` (`RUNTIME_LIVE_PROBE`) | Mạng internal-only/noexec là cấu hình tĩnh; chưa chứng minh no-network/cleanup slot trên Linux |
| `JUDGE-003` | judge | 2027-02-13 | Không quảng cáo Pattern runtime khi chưa có capability chứng nhận; admission 503, 0 ghi (`RUNTIME_LIVE_PROBE`) | Không tuyên bố chống giả verdict bằng nonce |
| `F2` | frontend | 2027-02-13 | CSP phát tập trung một header cho mọi lớp phản hồi; siết `style-src`/`font-src` để bỏ `unsafe-inline` và Google Fonts, giữ `script-src 'self'`/`frame-ancestors 'none'` (`CONFIG_ONLY`) | Đổi cấu hình/mã, không phải cờ runtime; chưa chạy CSP report-only staging |
| `P-01/P-02` | data | 2027-02-13 | Gỡ capability executor → admission mới 503, 0 record/operation (`PARTIAL`) | Chỉ chặn ghi mới; **không** xóa/hết hạn source, record, audit hay PII đã lưu |
| `AUTH-008` | identity | 2027-02-13 | Thiếu provider OIDC → 404 `OIDC_PROVIDER_UNKNOWN`; thiếu kênh SMTP/verify → 0 token reset/verify, `deliverable:false` (`RUNTIME_LIVE_PROBE`) | Provider OIDC/SMTP thật vẫn `NOT_RUN` |
| `AUTH-009` | operations | 2027-02-13 | `SlidingRateLimiter` vượt ngân sách → 429 `RATE_LIMITED` (`PARTIAL`) | Chỉ đo một tiến trình; limiter chia sẻ đa tiến trình dựa vào test Mongo TC-02; chưa có limiter biên phân tán |
| `OPS-001` | operations | 2027-02-13 | Production từ chối thiếu Mongo/session secret và `devLocal`; gateway bind loopback; mạng database/control internal; chưa có job deploy (`CONFIG_ONLY`) | Chỉ là bao vây; backup mã hóa off-host và staging phê duyệt/rollback chưa chạy |
| `SUPPLY-001` | operations | 2027-02-13 | CI read-only, 0 secret, action pin SHA, không lưu credential checkout; lock Node đủ integrity, Python hash pin, image nền digest (`CONFIG_ONLY`) | Chưa có secret scan/CVE/image scan/SBOM/digest image ứng dụng |

Ghi chú: `F2`, `OPS-001`, `SUPPLY-001` là kill switch cấu hình (không phải cờ runtime);
`P-01/P-02` và `AUTH-009` chỉ đạt một phần. Các giới hạn này được giữ nguyên trong evidence,
không nâng thành PASS đầy đủ.

## 7. Lệnh chạy và lặp lại

```sh
node infra/release/security-phase02-audit.mjs
node --test tests/infra/security-phase02.test.mjs
node --test tests/api/authorization-matrix.test.ts tests/api/session-csrf.test.ts tests/api/game-hint-authorization.test.ts
npm run check
```

`node infra/release/security-phase02-audit.mjs` sinh lại `infra/release/security-phase02-evidence-v1.json`
với JSON canon (LF, không đường dẫn host, không cổng, không timestamp, không token/cookie).
`tests/infra/security-phase02.test.mjs` chạy lại audit, so khớp `deepStrictEqual` với file
đã commit, kiểm tra từng ca cho phép/từ chối, diễn tập thu hồi, sổ ngoại lệ và các ca
giả mạo bằng chứng (tamper) phải bị phát hiện.

## 8. Trạng thái checkbox Phase 02 (trung thực)

- Đã đủ bằng chứng offline: mô hình đe dọa 4 ranh giới, kiểm tra S1–S6 trong phạm vi ghi rõ,
  diễn tập thu hồi phiên offline qua hai instance + đối chứng Mongo đã có trong repo;
  mỗi quyền nhạy cảm có ca cho phép/từ chối; sổ ngoại lệ có chủ sở hữu, hạn, kill switch
  kèm probe thật (một số kill switch chỉ cấu hình/một phần như ghi ở mục 6).
- Vẫn mở do môi trường: G2/G5 thật hai tiến trình/trình duyệt HTTPS, S4 trên host Linux
  cách ly và G6, CSP report-only staging, diễn tập khóa giả `phase02-key-rotation-drill`,
  OIDC/SMTP thật, CI thật, quét chuỗi cung ứng và backup off-host.
