# Security findings và trạng thái xử lý

## Đã xử lý trong refactor này

| ID | Severity | Finding | Evidence/remediation |
|---|---|---|---|
| SEC-01 | High | Account sessions trước đây phụ thuộc memory Map/dev bypass, không phù hợp production | Persistent `codenavi.identity.sessions`, sid hash, expiry, rotation, revocation; tests `tests/backend/identity*.test.ts` |
| SEC-02 | High | Không có register/login/reset/suspension production-ready | `modules/identity/identity-service.ts` + routes + UI + E2E auth flow |
| SEC-03 | High | Production có thể fallback MemoryStore hoặc bật dev role bypass | `platform/config.ts` fail-closed khi `NODE_ENV=production`; tests `config.test.ts` |
| SEC-04 | High | Session fixation sau login/register/change password | auth success tạo persistent session mới và xóa memory predecessor; regression tests |
| SEC-05 | High | Reset token có thể reuse/lưu plaintext nếu implement sai | token random, SHA-256 hash at rest, expiry, single-use; regression test |
| SEC-06 | Medium | Cookie thiếu production flags | HttpOnly/SameSite=Lax/Max-Age/Secure config; secure-cookie test |
| SEC-07 | High | CSRF/origin ambient credential risk | JSON-only POST, matching CSRF token, Origin/Referer host enforcement; existing regression |
| SEC-08 | Medium | CSP inline scripts/styles | `boot-theme.mjs` extracted, `script-src 'self'`, security headers module |
| SEC-09 | Medium | `/readyz` báo ready ngay cả khi store chết | Store ping interface + 503 regression test |
| SEC-10 | Medium | Error responses/log có thể lộ internals | safe error envelope; 5xx structured log chỉ code/request metadata |
| SEC-11 | Medium | Roles chỉ guest/learner/author/admin, không đủ vận hành | 7 roles và admin user/role APIs with server permissions |

## Còn mở / cần hardening tiếp

| ID | Severity | Finding | Remediation đề xuất |
|---|---|---|---|
| SEC-12 | High | Algorithm đã có local Docker GoJudge evidence nhưng algorithm/pattern chưa được certify trên isolated production runner | chạy matrix trên Linux isolated runner, bind evidence digest exact release; giữ fail-closed cho production chưa chứng nhận |
| SEC-13 | High | SQL worker điều khiển Docker socket là privileged control boundary | giữ socket chỉ trong sql-worker profile, isolate host/network, chạy native cancellation/escape tests |
| SEC-14 | Medium | Capability registry process-local | shared registry/heartbeat + validation routing trước khi scale/tách process |
| SEC-15 | Medium | Rate limiter process-local | Redis/Mongo distributed limiter hoặc gateway/WAF policy khi nhiều replica |
| SEC-16 | Medium | Password reset không có built-in email provider | tích hợp SMTP/transactional provider qua interface, retry/outbox, never log token |
| SEC-17 | Medium | Email verification chưa hoàn chỉnh | token lifecycle giống reset + provider delivery + enforcement policy |
| SEC-18 | Medium | Audit events đã query được nhưng chưa có admin UI/retention control | admin UI, retention/export policy |
| SEC-19 | Medium | Hidden testcases trong public repo examples không phải secret | tách private hidden storage cho contest thật, provenance và access audit |
| SEC-20 | Low | `style-src` vẫn cần `'unsafe-inline'` do legacy dynamic inline styles | loại inline styles dần rồi tighten CSP |
| SEC-21 | Medium | Backup/restore chưa có full live drill trên Docker stack | restore vào isolated project và xác minh ACL/record/session behavior |
| SEC-22 | Medium | No OIDC/OAuth | optional provider integration; không chặn password auth hiện tại |

## Positive invariants được test

- Hidden cases/reference/mutants/private waves/OCP probes không xuất hiện trong public DTO.
- Worker không thể smuggle hidden rows qua diagnostics/public feedback.
- Runtime capability không verified thì không advertise available.
- Custom Run không có authority verdict/score/solved.
- Lease token không lưu plaintext trong durable record; finalizer dùng hash verifier.
- Archive/import paths chặn traversal, absolute Windows paths, NUL và symlink-like paths.
- Request body sizes bounded theo route.
