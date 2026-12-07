# CodeNavi integration map

> Trạng thái: cập nhật cho standalone modular monolith. Tài liệu trước đây mô tả pinned Hydro baseline và không còn phản ánh source hiện tại.

## Internal boundaries

| Boundary | Current implementation | Contract/ownership |
|---|---|---|
| Browser → API | `frontend/src/core/api.mjs` calls `/codenavi/api/v1` with same-origin JSON + CSRF | error envelope, owner-scoped DTOs, no hidden judge payloads |
| API routes → application services | `ApiRouteContext` in `backend/src/http/api-context.ts` | narrow context exposes auth, permissions, service facade, body limits, rate limiter |
| Core facade → bounded services | `modules/core/codenavi-service.ts` | compatibility facade only; business behavior lives in context services |
| Application services → persistence | `CollectionLike`/`Store` in `backend/src/repositories/store.ts` | Mongo production; MemoryStore test/dev double |
| Submission → orchestration | `SubmissionService` calls `materializeOperation`/`enqueue` ports | operation reservation idempotency and deterministic queue IDs |
| Orchestrator → executors | `Executor` interface in `modules/judges/executor-types.ts` | execute(job,signal), version, runtimeDigest, verified, cancellationSafe, evidenceRef |
| Worker result → public DTO | `@codenavi/contracts` sanitizers + `domain.publicRecord` | hidden data/lease/private diagnostics cannot cross |
| Auth actions → audit | `AuditService.log` through narrow ports | append-only operational events |

## External/service integrations

| Integration | Status | Notes |
|---|---|---|
| MongoDB | Production authoritative store | readiness probe pings store; production startup fail-closed without URL |
| GoJudge algorithm runtime | Local Docker certification path verified; isolated production runner open | registration requires endpoint/attestation/evidence digest exact commit/runtime image |
| GoJudge pattern runtime | Adapter exists; local corpus certification separate | production fail-closed without certificate |
| Python SQL worker | Separate service boundary | private health/auth token; no Mongo/session access |
| Email provider | Hook/interface only | password reset delivery depends on injected mailer; no built-in SMTP yet |
| OIDC/OAuth | Not implemented | optional future identity integration |
| Docker Compose | Local/private production-like deployment | gateway publishes loopback by default; judge profiles optional |

## Submission integration sequence

1. Route validates auth/permission/rate/body shape.
2. `SubmissionService.submit` parses contract and binds active immutable revision digest.
3. Operation reservation uses unique `(domainId,uid,purpose,keyHash)` plus fingerprint conflict detection.
4. Pending record snapshot allows crash recovery before queue materialization.
5. `tasks` queue entry is deterministic by record/generation.
6. `JudgeOrchestrator` claims with CAS, stores only lease hash, heartbeats lease expiry.
7. Executor receives job contract with source/execution payload and AbortSignal.
8. `finalize` accepts exactly one fenced result per sequence.
9. Public API projects safe DTOs; custom Runs remain ungraded.
10. Cancel/rejudge mutate generation and preserve audit/history semantics.

## Deployment network boundaries

- `frontend` network: gateway ↔ web.
- `database` network: web ↔ Mongo, internal only.
- `control` network: web ↔ judge control services, internal only.
- Web container does not mount Docker socket.
- SQL worker is the only service intended to control execution database containers.
- Sandbox profile is privileged and must stay on isolated judge infrastructure.

## Current scaling constraint

Executor registrations, abort controllers and rate-limit buckets are process-local. The supported production shape is one web/API/dispatcher process plus isolated execution services. Multi-process extraction must first implement shared capability heartbeats, distributed rate limiting and durable cleanup evidence.
