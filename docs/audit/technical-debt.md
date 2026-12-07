# Technical Debt

Ordered by delivery risk. Each item includes evidence and a proposed boundary for the next slice.

| ID | Severity | Debt | Evidence | Proposed boundary |
| --- | --- | --- | --- | --- |
| TD-001 | HIGH | Linux GoJudge certification missing | `go-judge` absent locally; production gate remains fail-closed | Dedicated Linux judge host/CI; no local workaround or sandbox degradation |
| TD-002 | HIGH | `CodeNaviService` is still a large multi-responsibility service | `backend/src/modules/core/codenavi-service.ts` owns catalog, authoring, submissions, queue, contest and audit | Split only behind characterization tests into Identity/Problem/Submission/Judge/Contest services |
| TD-003 | HIGH | Process-local capability registry prevents safe split deployment | executor `capabilities` map is in-process | Shared registry + heartbeat + routing validation before multi-process topology |
| TD-004 | MEDIUM | Hydro-era docs are stale | `docs/architecture.md` and `docs/api-contracts.md` refer to Hydro addons/models not present at HEAD | Rewrite against standalone source or label historical |
| TD-005 | MEDIUM | Main HTTP Mongo integration label is stronger than the evidence | `tests/backend/app.test.ts` uses memory store even when run by `mongo-integration.mjs`; true Mongo proof now exists for lifecycle and auth only | Extend HTTP integration to boot against MongoStore or rename/report the distinction honestly |
| TD-006 | MEDIUM | Production identity features incomplete | no email verification/reset, suspension admin flow, OAuth/OIDC, full role matrix | Follow-up vertical slice; current slice is local account/session foundation only |
| TD-007 | MEDIUM | Cancellation/orphan cleanup lacks live fault-injection evidence | fences exist in unit tests; no worker-kill drill | Fault-injection integration suite with process kill and cleanup acknowledgement |
| TD-008 | MEDIUM | Real judge runtime performance/backpressure still unmeasured | trusted no-op scheduler benchmark exists in `docs/audit/queue-reliability-performance.md`, but no GoJudge/language-runtime load evidence | Benchmark certified runtime path after G1 before tuning workers or queue implementation |
| TD-009 | LOW | MemoryStore TTL/index parity is incomplete | TTL index options accepted but not enforced by background expiry | Dev-only documented limitation or periodic sweeper |
| TD-010 | LOW | Rate limiter is local-memory only | `SlidingRateLimiter` per process | Shared limiter only when multi-process deployment exists |
| TD-011 | LOW | Account UX can improve further | router navigation uses full reload; no `?next=`; no field-level error association | UX follow-up after core identity model stabilizes |
| TD-012 | LOW | MCP Stitch design validation unavailable | no Stitch server/API key configured | Document `NOT_VERIFIED`; do not claim Stitch usage |
| TD-013 | MEDIUM | Global/per-user admission quotas are process-local | admission reservation counters in `CodeNaviService` are in-memory process-local state | Replace with distributed quota/ledger before multi-process admission; current topology remains single-process only |

## Deliberate non-debt / rejected shortcuts

- No mock verdicts or fake runtime capabilities will be added to make demos pass.
- No sandbox degradation is acceptable to certify a runtime.
- No exactly-once execution claim: the design target is at-least-once delivery with idempotent logical finalization.
- No rewrite to a different web/framework stack is justified by current evidence.
