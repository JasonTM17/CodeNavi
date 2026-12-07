# Technical Debt

Ordered by delivery risk. Each item includes evidence and a proposed boundary for the next slice.

| ID | Severity | Debt | Evidence | Proposed boundary |
| --- | --- | --- | --- | --- |
| TD-001 | HIGH | Linux GoJudge certification missing | `go-judge` absent locally; production gate remains fail-closed | Dedicated Linux judge host/CI; no local workaround or sandbox degradation |
| TD-002 | HIGH | `CodeNaviService` is still a large multi-responsibility service | `backend/src/modules/core/codenavi-service.ts` owns catalog, authoring, submissions, queue, contest and audit | Split only behind characterization tests into Identity/Problem/Submission/Judge/Contest services |
| TD-003 | HIGH | Process-local capability registry prevents safe split deployment | executor `capabilities` map is in-process | Shared registry + heartbeat + routing validation before multi-process topology |
| TD-004 | MEDIUM | Hydro-era docs are stale | `docs/architecture.md` and `docs/api-contracts.md` are now explicitly labeled Hydro-era historical, but their detailed content still refers to Hydro addons/models not present at HEAD | Rewrite against standalone source or label historical |
| TD-006 | MEDIUM | Production identity features incomplete | no email verification/reset, suspension admin flow, OAuth/OIDC, full role matrix | Follow-up vertical slice; current slice is local account/session foundation only |
| TD-007 | MEDIUM | Production physical guest cleanup after cancellation/worker loss still lacks end-to-end evidence | worker-crash logical recovery passes and dev-local Windows cancellation now proves parent+grandchild PID termination and service cleanupPending release, but there is no Linux/GoJudge cgroup/guest cleanup drill | Linux GoJudge fault-injection suite with real guest/process-tree/cgroup inspection and cleanup acknowledgement |
| TD-008 | MEDIUM | Real judge runtime performance/backpressure still unmeasured | trusted no-op scheduler benchmark exists in `docs/audit/queue-reliability-performance.md`, but no GoJudge/language-runtime load evidence | Benchmark certified runtime path after G1 before tuning workers or queue implementation |
| TD-010 | LOW | Rate limiter is local-memory only | `SlidingRateLimiter` per process | Shared limiter only when multi-process deployment exists |
| TD-011 | LOW | Account UX can improve further | router navigation uses full reload; no `?next=`; no field-level error association | UX follow-up after core identity model stabilizes |
| TD-012 | LOW | MCP Stitch design validation unavailable | no Stitch server/API key configured | Document `NOT_VERIFIED`; do not claim Stitch usage |
| TD-013 | MEDIUM | Distributed admission coordination is lease-based and globally serialized | Mongo-backed admission lock removes process-local quota counters and passes independent-instance Memory/Mongo regressions, but it is not a strict pause-proof quorum/ledger and serializes admissions cluster-wide | Replace with a sharded transactional quota/ledger or admission service before high-throughput multi-process deployment; multi-process remains blocked by TD-003 |

## Deliberate non-debt / rejected shortcuts

- No mock verdicts or fake runtime capabilities will be added to make demos pass.
- No sandbox degradation is acceptable to certify a runtime.
- No exactly-once execution claim: the design target is at-least-once delivery with idempotent logical finalization.
- No rewrite to a different web/framework stack is justified by current evidence.
