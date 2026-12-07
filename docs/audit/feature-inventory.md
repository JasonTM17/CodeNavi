# Feature inventory

Trạng thái: `VERIFIED`, `PARTIAL`, `MISSING`, `BLOCKED`, `NOT_APPLICABLE`. `VERIFIED` nghĩa có automated/runtime evidence trong repo hiện tại, không đồng nghĩa production-certified trên mọi hạ tầng.

| Feature | Status | Evidence / gap |
|---|---|---|
| Algorithm Arena catalog | VERIFIED | 67 seeded problems trong browser/backend suite; catalog filters tests |
| Algorithm submit/run contract | VERIFIED | contract/framing/int64/signed-zero/checker/custom-run unit tests |
| Custom Run không verdict/không score | VERIFIED | `sanitizeCustomRunResult`, admission digest, redaction tests |
| GoJudge algorithm executor certification | PARTIAL | local Docker matrix/custom-run/resource/cancellation evidence pass; isolated Linux production runner remains open |
| SQL Lab worker logic | VERIFIED | Python unittest suite; adapter/cancellation/certification tests |
| SQL PostgreSQL/MySQL native containers | PARTIAL | worker logic verified; full native two-engine integration chưa được certify trong session |
| System Design Crash Lab | VERIFIED | deterministic simulator, catalog 12 packs, privacy/downsampling tests, browser E2E workspace |
| Design Pattern Studio | VERIFIED | 15 packs, structural rules, 3-phase harness tests, browser E2E studio |
| ACM contests + freeze scoreboard | VERIFIED | replay-safe projection tests và browser E2E scoreboard freeze |
| Contest registration/clarifications/archive | VERIFIED | live contest routes/service và API tests |
| Contest rating/virtual participation/teams | MISSING | chưa có implementation |
| Practice leaderboard | VERIFIED | projection service và API/browser coverage |
| Problem bookmarks/progress/stars | VERIFIED | catalog/progress/bestStars tests và UI |
| Immutable problem revisions | VERIFIED | digest/immutability/cursor pagination/certificate invalidation tests |
| Authoring import/validate/publish/archive/export | VERIFIED | route/service tests; runtime validation depends on certified executors |
| Hidden testcase privacy | VERIFIED | public DTO redaction tests for algorithm/sysdesign/pattern/SQL previews |
| Register/login/logout | VERIFIED | backend identity tests + Playwright auth-flow E2E |
| Password hashing | VERIFIED | scrypt reviewed primitive, salt, timingSafeEqual; Argon2id not used because no native dependency added |
| Password reset token | VERIFIED | random token, SHA-256 hash at rest, expiry, single-use, revocation tests |
| Email verification | PARTIAL | hook/provider boundary exists for mailer; no real SMTP/OIDC provider integration |
| Session persistence across restart | VERIFIED | MemoryStore-backed restart identity test; Mongo persistence covered by same collection interface + Mongo integration |
| Session rotation/revocation | VERIFIED | identity-session tests |
| Secure cookies/CSRF/origin validation | VERIFIED | backend tests and production headers |
| Account suspension | VERIFIED | identity tests |
| Role model 7 roles | VERIFIED | constants + admin role API tests |
| Bootstrap admin without default password | VERIFIED | config and bootstrap tests |
| Production Mongo fail-closed | VERIFIED | config tests |
| Production dev role bypass disabled | VERIFIED | config test + route guard |
| Liveness/readiness split | VERIFIED | `/livez` independent, `/readyz` store ping regression test |
| Request IDs/safe errors/structured 5xx logs | VERIFIED | app middleware/error envelope implementation |
| Rate limiting | PARTIAL | server-side sliding window exists but process-local only |
| Trusted proxy-aware client IP | VERIFIED | config option and `clientAddress` implementation |
| Request size limits | VERIFIED | per-route readJsonBody byte limits |
| Upload/archive extraction audit | VERIFIED | bounded ZIP/import path traversal tests |
| Security headers/CSP | VERIFIED | CSP/security header module + E2E pass |
| Queue generation/lease/sequence fencing | VERIFIED | fencing regression tests |
| Cancellation physical cleanup uncertainty | PARTIAL | cleanupPending exists; durable remote cleanup reconciliation remains open |
| Worker recovery/retry bounded | VERIFIED | reconcile tests; production worker heartbeats still process-local |
| Audit event append | VERIFIED | identity/revision/submission/contest operations write audit events |
| Audit query API | VERIFIED | `GET /admin/audit` is staff-only with action/uid filters |
| Audit admin UI/retention policy | MISSING | API exists; no UI or retention lifecycle yet |
| Multi-replica web scaling | BLOCKED | capability registry/rate limiter are process-local |
| Docker Compose fresh private install | VERIFIED | config/build/up healthy, seeded catalog, bootstrap admin login, certified local algorithm submit/custom-run pass; public ingress and SQL/pattern judge profiles remain open |
| Backup/restore scripts | PARTIAL | shell guard tests pass; chưa hoàn tất restore drill trên Docker stack thật |
| Observability metrics/tracing | MISSING | chỉ structured startup/error logs; chưa metrics/tracing |
| Study plans/editorials/discussions | MISSING | không có trong standalone source hiện tại |
| OAuth/OIDC | MISSING | optional future integration |
| AI-assisted feedback | NOT_APPLICABLE | invariant: AI không quyết định verdict |
