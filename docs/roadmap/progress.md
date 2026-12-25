# CodeNavi — Progress Status

Statuses: VERIFIED (executed evidence read) / PARTIAL (implemented, incomplete evidence) /
MISSING (not implemented) / BLOCKED (implemented or planned, awaiting environment or gate) /
NOT_APPLICABLE (out of scope by design).

Current slice status: **auth/session/production-hardening is R1-verified locally**. It is not R2/R3:
no CI on a pushed exact SHA, no staging deploy, no Linux/production backup-restore acceptance drill, and no production smoke.

## Verification snapshot — 2026-12-08 working tree (service-boundary restructure)

| Gate | Status | Evidence |
| --- | --- | --- |
| Build | VERIFIED | `npm run build` exit 0 after `apps/api/src/{modules→application,bootstrap,contexts,executors,platform}` and `apps/web/src/{domain,components,features}` moves |
| Source check | VERIFIED | `npm run check`: 70 JS, 97 TS, 85 JSON (script now chains `check.mjs` and `check-doc-links.mjs`) |
| Boundary gate | VERIFIED | same `npm run check` run: `Boundary gate passed: 263 internal import edges across 88 source files honour ADR 0009, 2 documented exemption(s).` — 15 rules, each proven to fire on a temporary probe import; unused exemptions are reported stale. The two newest rules are what keep the process split honest: `bootstrap-no-transport` (shared wiring may not reach the HTTP edge) and `worker-headless` (`worker.ts` composes without transport, contexts or the web edge) |
| Boundary self-test | VERIFIED | `tests/infra/service-boundaries.test.mjs`: 13/13 — every rule fires on its illegal edge and stays silent on the legal edge beside it, the live tree yields zero failures and zero tracked orphans (the module count is cross-checked against an independent filesystem walk of `contexts/`, so a walker that quietly measures less cannot pass), both exemption entries are still load-bearing, and each inventory half plus each published-table binding is proven red on a synthetic fixture before it is trusted green on the live tree. Mutation-checked: neutering a rule and making one always-true each turn this suite red |
| Doc reference gate | VERIFIED | `npm run check:docs`: `All current-layout doc references resolve (118 files).` — every markdown link and every backticked repo path in shipped docs resolves; three legitimate exception classes are reported separately, never silently: `UPSTREAM` (Hydro lineage paths the standalone repo does not vendor), `KNOWN-GAP` (`THIRD_PARTY_NOTICES.md`, owner decision pending), `HISTORICAL` (dated records marked `<!-- layout: historical -->` or labelled fences) |
| Doc gate self-test | VERIFIED | 11/11 cases in `infra/scripts/gates/check-doc-links.mjs --self-test`: dead link, missing current path and retired path in a current doc each fire once; historical file, historical-labelled fence, `content/problems/*`, upstream path, known gap and rule-name tokens each stay silent. Fixed while writing it: the live-fence case was initially missed because `String.prototype.replace`-style state — a `/g` regex `.test()` advances `lastIndex` and desynchronised the later `matchAll` — so a non-global twin is now used for membership tests |
| Unit/backend tests | VERIFIED | `npm test`: 370/370 — includes the 6 process-role cases in `tests/api/process-roles.test.ts`, 6 compose-shape cases in `tests/infra/compose-config.test.cjs`, 13 gate self-test cases in `tests/infra/service-boundaries.test.mjs`, the 36 wired-contest cases in `tests/api/contest-projection.test.ts`, and the identity surface merged in from `main` (OIDC authorization-code drills, SMTP delivery round trip, admin suspension, email verification) |
| Data-ownership gate | VERIFIED | third half of `infra/scripts/gates/boundaries.mjs`: `Data-ownership gate passed: 22 collections opened by a context, each by exactly one owner (22 declared in DATA_OWNERSHIP).` Fails on an undeclared collection, a second writer, a moved owner and a stale declaration; the per-context migration list for database-per-service is therefore already enumerable instead of being rediscovered at extraction time |
| Inventory-doc gate | VERIFIED | fourth assertion of the same script: `Inventory-doc gate passed: 22 rows in docs/audit/database-inventory.md agree with DATA_OWNERSHIP owner for owner.` The published table now carries an `Owning context` column and is compared row by row against the enforced inventory — a missing row, a renamed section, a duplicated row, a doc-only collection and a doc that names a different owner each fail `npm run check` and are each covered by a synthetic red case |
| Rule-doc gate | VERIFIED | fifth assertion: `Rule-doc gate passed: 15 rule rows in docs/adr/0009-modular-monolith-service-boundaries.md match the enforced rules one for one.` It found real drift the moment it was written — the ADR table still listed 13 rules after `bootstrap-no-transport` and `worker-headless` were added, so two enforced contracts were unpublished. Both rows are in the table now |
| Reachability gate | VERIFIED | second half of `infra/scripts/gates/boundaries.mjs`, run by `npm run check`: `Reachability gate passed: 41 API modules, every one reachable from a production entrypoint except 0 tracked orphan(s).` It fails three ways — an unlisted unreachable module, a tracked orphan that no longer matches the tree, and an inventory entry that skips its reason or removal condition. The four pre-standalone contest modules it used to list (`contest-service`, `project`, `routes`, `types`) are gone: their 32 proven properties were ported onto the wired path as 36 cases in `tests/api/contest-projection.test.ts`, and the owner decision recorded in ADR 0009 was taken on 2026-12-08 |
| Process roles | VERIFIED | `CODENAVI_ROLE=http\|worker\|all` parsed once in `apps/api/src/bootstrap/config/runtime-config.ts`; `main.ts` refuses to boot as `worker`, `worker.ts` boots headless (TCP probe on its port: `refused`) and advertises 9 executors; the judging tier needs no `CODENAVI_SESSION_SECRET` |
| Cross-process judging | VERIFIED | `tests/api/role-split.integration.ts` (also `npm run test:split`): a web-only process that registers zero executors accepts `POST /runs` and the separate `worker.ts` process finalizes it over shared MongoDB — `CROSS_PROCESS_JUDGE_PASS record=6b17af43d2fe12752a6211b8 latencyMs=3025`, inside the 5 s reconcile bound, verdict `WA` matching the monolith. Killing the judging tier then yields `CROSS_PROCESS_FAILCLOSED_PASS`: the capability row stops being usable once its lease expires, the catalog still answers `200` with 67 problems, and a new run is refused `503 CAPABILITY_UNAVAILABLE` instead of queueing invisibly |
| Deployment split | PARTIAL | `infra/docker/compose.yaml` now carries a `dispatcher` service (`profiles: [split]`, same anchored image, `database` + `control` networks only, no `session_key`, heartbeat healthcheck); `docker compose --profile split config` renders clean. Both shipped deployment scripts are inside the `node --check` sweep over `infra/` that `npm run check` runs, and the fields the healthcheck probes (`instanceId`, `lastHeartbeatAt`) are the ones written at `apps/api/src/contexts/judging/service/judging-context.ts:223`. No live `up -d` of the split topology has been run, so the healthcheck has never executed inside a container |
| SQL worker tests | VERIFIED | `npm run test:sql` exit 0 |
| Mongo integration | VERIFIED locally | `npm run test:mongo` exit 0 (lifecycle 12/12, Mongo auth 2/2, HTTP fixture 16/16, role split 1/1, plus the six 1/1 drills) |
| Chromium E2E | VERIFIED | `npm run test:e2e` exit 0 — 51/51 scenarios incl. the relocated `profile strip renders streak + badges` case |
| Backup/restore, GoJudge, SQL Linux | unchanged | Still PARTIAL / BLOCKED as recorded in the 2026-12-07 snapshot below |

Structural outcome: `apps/api` is a modular monolith with eight bounded contexts and no
context-to-context import; the last layering violations were closed by naming ports
(`IdentityPort`, `ExecutorRegistryPort`, `ContestCorePort`) instead of allowlisting them.
Extraction is now a directory move per `docs/adr/0009-modular-monolith-service-boundaries.md`, and
the move has been rehearsed rather than asserted: `bootstrap/config/runtime-config.ts` parses every role
from one place, `bootstrap/judge/judge-runtime.ts` owns one executor roster, `apps/api/src/worker.ts` runs
the judging tier with no listener and no signing secret, and `compose.yaml` ships it as the
`dispatcher` service.

Two defects found while proving that split, both invisible in a single process:

- The headless judging tier exited by itself seconds after booting. Every lease and heartbeat timer in
  the judging context is `unref()`-ed, and role `worker` binds no server handle, so the event loop ran
  empty. A worker-only container would have crash-looped in production while every in-process test
  stayed green. Fixed with an explicit keep-alive anchor cleared on shutdown, plus an assertion that
  the tier is still alive three seconds after it reports ready.
- `bootstrap/content/problem-seeder.ts` derived runtime certificates from `service.capabilities`, which is
  this process's local roster. A web-only tier therefore published 67 revisions whose certificate
  named no runtime, and `certificateValidForRuntime` rejected every submission with
  `CAPABILITY_UNAVAILABLE` — the admission path already honoured the shared registry, so the failure
  looked like a routing bug. Certification now reads the shared registry
  (`sharedCapabilityMap()`), while validation still requires a local roster because it executes the
  reference and mutant solutions in-process.

Defect found and fixed during this snapshot: splitting `features/profile/profile-strip.mjs`
into `domain/engagement.mjs` (pure rules) + `components/profile-strip.mjs` (renderer) left
`MAX_PAGES` behind in the domain file, so `fetchAllPages` threw a `ReferenceError` that the
renderer's intentional silent-catch swallowed — the strip rendered empty for every user while
all endpoints returned 200 and no console error appeared. Caught only by the Chromium gate.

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
