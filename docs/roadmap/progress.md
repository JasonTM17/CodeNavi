# CodeNavi — Progress Status

Statuses: VERIFIED (executed evidence read) / PARTIAL (implemented, incomplete evidence) /
MISSING (not implemented) / BLOCKED (implemented or planned, awaiting environment or gate) /
NOT_APPLICABLE (out of scope by design).

Current slice status: **auth/session/production-hardening is R1-verified locally**. It is not R2/R3:
no CI on a pushed exact SHA, no staging deploy, no Linux/production backup-restore acceptance drill, and no production smoke.

## Verification snapshot — 2026-12-07 working tree

| Gate | Status | Evidence |
| --- | --- | --- |
| Build | VERIFIED | `npm run build` exit 0 |
| Source check | VERIFIED | `npm run check`: 64 JS, 65 TS, 85 JSON |
| Unit/backend tests | VERIFIED | `npm test`: 339/339 |
| SQL worker tests | VERIFIED | `npm run test:sql`: 68/68 |
| Mongo integration | VERIFIED locally | `npm run test:mongo`: lifecycle 12/12, Mongo auth 2/2, Mongo-backed HTTP fixture 16/16, readiness drill 1/1, worker-crash recovery drill 1/1, indexed 237-revision cursor drill 1/1, concurrent contest-registration drill 1/1, operational inventory/drain drill 1/1, authoring-pipeline drill 1/1 |
| Chromium E2E | VERIFIED | `npm run test:e2e`: browser report 53/53 |
| Auth UI smoke | VERIFIED | `AUTH_UI_SMOKE_PASS`, register HTTP 201 |
| Production guard drill | VERIFIED locally | 11-case fail-closed env/queue-config boot matrix |
| Backup/restore drill | PARTIAL | exact-source Windows Docker Desktop drill at `e526f6d`: backup/restore exit 0, strict checksums, 67-problem fixture counts match, ACL/record/revision/export/history/progress acceptance pass, post-restore System Design smoke AC; Linux/off-host and certified algorithm/SQL executor journey still missing |
| GoJudge/pattern live certification | BLOCKED | deliberate fail-closed gate; no local GoJudge/attestation |

Detailed evidence: `docs/audit/auth-slice-verification.md`; queue slice evidence: `docs/audit/queue-reliability-performance.md`.

## Auth & session slice

| Area | Status | Evidence / gap |
| --- | --- | --- |
| `AuthService` register/login/logout/password change over `Store` | VERIFIED | focused backend tests + real Mongo integration |
| Persistent server-side sessions | VERIFIED | HMAC-keyed session docs; Mongo restart proof |
| Cookie hardening | VERIFIED | HttpOnly, SameSite=Lax, Path, Max-Age; Secure when staging/production config enables it |
| CSRF + same-origin mutations | VERIFIED | existing regression plus auth flows |
| Rate limiting | VERIFIED locally | exact sliding-window limits enforced jointly across independent app instances on shared Mongo (atomic single-document pipeline update, nonce-membership admission); memory-backed stores keep the in-process limiter; expiry/GC regression plus cross-instance drill pass |
| Security headers/CSP | VERIFIED locally | central response headers cover redirect/API/static/error/404 route classes; real UI boots under strict `script-src 'self'` |
| Production boot guards | VERIFIED locally | 11-case env/port/mongo/devLocal/secret/queue-config fail-closed matrix |
| Bootstrap admin | VERIFIED | created only from explicit `CODENAVI_BOOTSTRAP_ADMIN_PASSWORD` in covered test |
| `/readyz` readiness | VERIFIED locally | Mongo 200 path plus dependency-loss 503 drill |
| `/account` UX | VERIFIED | 51/51 E2E includes register/password rotation/login/logout at desktop and 390px, safe internal `?next=` post-auth redirects, and external-target fallback to `/history` |
| Account suspension administration | VERIFIED locally | admin endpoint suspends/reactivates learner accounts with session revocation, login blocking, idempotent replay, self-targeting and admin-immutability fences in HTTP regression |
| Full production identity | PARTIAL | suspension + password reset + email verification + OIDC verified locally end-to-end (OIDC: RSA-signed mock-provider drill covering PKCE/state/nonce/signature/replay/login-CSRF plus account UI wiring; dev-local/hook delivery, no SMTP); production SMTP delivery wired with mock-server drill proving reset end-to-end; still missing external-provider OIDC integration evidence, full seven-role matrix, real-SMTP/provider delivery evidence |

## Judging pillars

| Area | Status | Evidence / gap |
| --- | --- | --- |
| Mongo lifecycle integration | VERIFIED locally | 12/12 with MongoMemoryServer 7.0.24, including queued-cancellation stale-task fencing plus independent-instance admission replay/quota drills |
| Mongo auth integration | VERIFIED | 2/2: restart persistence/TTL index/concurrent uid allocation |
| Main HTTP fixture | VERIFIED locally | same 16/16 HTTP flow runs against MongoStore in `test:mongo` as well as MemoryStore in unit mode |
| System Design Crash Lab | VERIFIED | local unit/catalog + real E2E simulator submissions |
| Design Pattern Studio local corpus | VERIFIED | local fixture-backed studio and catalog behavior; live GoJudge certification still blocked |
| SQL worker policy | VERIFIED locally | 68/68 local Python tests plus real PostgreSQL 17.12/MySQL 8.4.13 native functional gates and exact-source 20-problem reference/mutant catalog validation on Windows Docker Desktop |
| SQL live Linux isolation | BLOCKED | Windows functional gates pass but use default-bridge loopback TCP; production certificate validation now requires Linux network-none/Unix-socket evidence |
| Algorithm GoJudge isolation | BLOCKED | `go-judge` absent locally; production capability must remain fail-closed |
| Judge performance/backpressure | PARTIAL | scheduler-overhead benchmark exists (`docs/audit/queue-reliability-performance.md`); real GoJudge/runtime load evidence remains blocked by G1 |

## Core service & scheduler

| Area | Status | Evidence / gap |
| --- | --- | --- |
| Executor registry and capability gating | VERIFIED locally | fail-closed registration requirements in unit coverage plus shared Mongo-backed registry/heartbeat regressions (cross-instance admission, exact-version routing, expiry fail-closed) in Memory and Mongo integration |
| Lease/generation/sequence fencing | VERIFIED locally | unit regressions plus Mongo worker-process-kill lease-expiry/retry drill; distributed multi-process evidence pending |
| Idempotent finalization | VERIFIED locally | real-Mongo race drill: two independent service instances racing finalize produce exactly one winner across repeated rounds, winner verdict persisted exactly once, late retries fenced; each fence violation (wrong lease token, stale sequence, wrong generation, queued lifecycle) proven independently decisive on otherwise-eligible running records |
| Priority/FIFO queue claiming | VERIFIED locally | memory regression plus MongoMemoryServer concurrent-claim proof; production load unproven |
| Per-user admission quota | PARTIAL | Mongo-backed admission lease lock coordinates quota check + durable operation insert across independent service instances in Memory/Mongo regressions; strict pause-proof quorum fencing, high-throughput sharded ledger, and real multi-process deployment evidence remain open |
| Cancellation/orphan cleanup | PARTIAL | cancel fences, orphan queue reconciliation, and Windows dev-local parent+grandchild PID plus service `cleanupPending` release regressions verified; production/GoJudge physical guest cleanup acknowledgement still unproven |
| Contest/leaderboard replay projections | VERIFIED locally at R1 | real Mongo live-contest drill covering queue-executed scoring, ACM penalty math, freeze public/manager projection split, replay determinism, clarification and archive authorization fences; large-scale and real-duration contest evidence pending |
| Multi-process dispatcher | VERIFIED locally at R1 | real cross-process Mongo drill: separate worker OS process heartbeat admits/executes exactly, SIGKILL expiry fails admission closed, restart recovers; cross-process pickup latency bounded by 500ms idle-drain polling (proven by cross-process regression: submit with no trigger completes well inside the first 5s reconcile window); mixed-version rolling upgrade now proven on real Mongo (tests/backend/rolling-upgrade-mongo.integration.ts): coexisting executor versions execute only certificate-pinned tasks, re-attestation re-routes new submissions, admission fails closed when the pinned version is unregistered, and retiring a version strands in-flight work without wrong-version execution until the pinned version returns (drain-before-retire); Linux evidence remains open |

## Curriculum & content

| Area | Status | Evidence / gap |
| --- | --- | --- |
| 67 seeded problems | VERIFIED locally | 20 algorithm, 20 SQL, 12 system design, 15 design patterns; E2E catalog checks plus native SQL reference/mutant validation on both dialects |
| Content expansion beyond seed corpus | MISSING | authoring pipeline exists but no scaled validated corpus yet |
| Live contest operations at scale | VERIFIED locally | 16-participant scale drill on real Mongo: concurrent registrations and queue-executed scripted submissions across 3 problems, exact full/frozen scoreboard equality against an independent ICPC oracle recomputed from authoritative records (solved/penalty/lastAcceptedAt ordering), freeze cutoff proven decisive with records on both sides; rejudge-in-contest flows into the record-derived projection with exact oracle equality post-rejudge and a decisive +1 solved delta |

## Out of scope / explicit non-claims

- Hydro-native `postJudge` or counter scoreboards: NOT_APPLICABLE; replay-safe projections are the design.
- Docker socket for web/sandbox tier: NOT_APPLICABLE.
- Production readiness: NOT_CLAIMED. Current completion is local R1 only.
- MCP Stitch design validation: NOT_VERIFIED; no Stitch server/API key is configured.
