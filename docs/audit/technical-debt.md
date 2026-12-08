# Technical Debt

Ordered by delivery risk. Each item includes evidence and a proposed boundary for the next slice.

| ID | Severity | Debt | Evidence | Proposed boundary |
| --- | --- | --- | --- | --- |
| TD-001 | HIGH | Linux GoJudge certification missing | `go-judge` absent locally; production gate remains fail-closed | Dedicated Linux judge host/CI; no local workaround or sandbox degradation |
| TD-002 | HIGH | `CodeNaviService` is still a large multi-responsibility service | `backend/src/modules/core/codenavi-service.ts` owns catalog, authoring, submissions, queue, contest and audit | Split only behind characterization tests into Identity/Problem/Submission/Judge/Contest services |
| TD-006 | MEDIUM | Production identity features incomplete | suspension admin flow and password reset now verified locally (single-use HMAC-hashed 30-minute tokens, uniform anti-enumeration responses, session revocation on reset, CAS-claimed token rows, strict forgot/reset rate limits, dev-local outbox only; successful and denied suspension transitions are audited, with optional reason); email verification verified locally (24h single-use HMAC tokens, email-bound fencing, re-issue invalidation; same fail-closed hook delivery); OIDC authorization-code flow now verified locally with a real RSA-signed mock-provider drill (PKCE S256, single-use state, exact nonce/issuer/audience/expiry validation, JWKS signature verification, external identity linking/provisioning, tampered-signature/wrong-nonce/forged-state/replay rejection); external-provider integration still unproven, still no full role matrix, and no production SMTP delivery; known LOW: redirect_uri falls back to Host-header derivation when publicBaseUrl is unconfigured — production deployments must configure publicBaseUrl (fail-closed enforcement deferred), no azp/nbf JWT hardening checks, JWKS cache does not refetch on unknown kid (reset delivery is hook-injected; without a mailer hook no token is created — fail-closed; known LOW: forgot timing side channel between existing/unknown accounts, non-transactional re-issue can theoretically leave two live single-use tokens) |
| TD-007 | MEDIUM | Production physical guest cleanup after cancellation/worker loss still lacks end-to-end evidence | worker-crash logical recovery passes and dev-local Windows cancellation now proves parent+grandchild PID termination and service cleanupPending release, but there is no Linux/GoJudge cgroup/guest cleanup drill | Linux GoJudge fault-injection suite with real guest/process-tree/cgroup inspection and cleanup acknowledgement |
| TD-008 | MEDIUM | Real judge runtime performance/backpressure still unmeasured | trusted no-op scheduler benchmark exists in `docs/audit/queue-reliability-performance.md`, but no GoJudge/language-runtime load evidence | Benchmark certified runtime path after G1 before tuning workers or queue implementation |
| TD-010 | LOW | Rate limiter is local-memory only | `SlidingRateLimiter` per process | Shared limiter only when multi-process deployment exists |
| TD-011 | LOW | Account UX can improve further | router navigation uses full reload; no field-level error association | UX follow-up after core identity model stabilizes |
| TD-012 | LOW | MCP Stitch design validation unavailable | no Stitch server/API key configured | Document `NOT_VERIFIED`; do not claim Stitch usage |
| TD-013 | MEDIUM | Distributed admission coordination is lease-based and globally serialized | Mongo-backed admission lock removes process-local quota counters and passes independent-instance Memory/Mongo regressions, but it is not a strict pause-proof quorum/ledger and serializes admissions cluster-wide | Replace with a sharded transactional quota/ledger or admission service before high-throughput multi-process deployment; multi-process still lacks real deployment/Linux evidence |

## Deliberate non-debt / rejected shortcuts

- No mock verdicts or fake runtime capabilities will be added to make demos pass.
- No sandbox degradation is acceptable to certify a runtime.
- No exactly-once execution claim: the design target is at-least-once delivery with idempotent logical finalization.
- No rewrite to a different web/framework stack is justified by current evidence.
