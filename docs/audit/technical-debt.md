# Technical debt register

| ID | Severity | Debt | Evidence | Proposed remediation |
|---|---|---|---|---|
| TD-01 | High | Judge capability registry và controllers process-local | `CodeNaviService.capabilities/controllers` là Map in-memory | shared registry/heartbeat, durable worker identity, routing theo capability |
| TD-02 | High | Cleanup reconciliation chưa durable end-to-end cho worker mất kết nối | `cleanupPending` record flag; không có remote cleanup evidence store | cleanup evidence protocol + reconciliation scans + tests fault injection |
| TD-03 | Medium | Execution lifecycle chưa đầy đủ states target | `ACTIVE` có queued/preparing/compiling/running/checking; orchestrator chủ yếu queued/preparing/running/finished/canceled | state machine `claimed/compiling/judging/failed/canceling/cleanup_pending` + compatibility migration |
| TD-04 | Medium | Rate limiter in-memory | `SlidingRateLimiter` trong `app.ts` | distributed limiter khi multi-replica |
| TD-05 | Medium | Contest có hai models: live service và draft stricter service | `live-contest-service.ts` comment explicitly notes unreconciled draft | reconcile lifecycle model hoặc isolate experimental draft |
| TD-07 | Medium | No schema migration framework | indexes initialized in service startup only | migration collection/versioned migrations before service split |
| TD-08 | Medium | Audit retention/admin UI absent | audit API exists; insert/query verified | admin audit UI + retention lifecycle policy |
| TD-09 | Medium | Email delivery provider absent | mailer hook injection only | SMTP/provider module, outbox retry, verification tokens |
| TD-10 | Medium | Session memory guest cap is simple FIFO-like Map eviction | `sessions.size >= 10000` deletes oldest insertion | persistent guest session or bounded LRU with metrics |
| TD-12 | Low | CSP style unsafe-inline remains | many frontend components dynamically set inline styles | migrate to CSS classes/tokens then tighten CSP |
| TD-14 | Medium | No metrics/tracing | only structured startup/error logs | OpenTelemetry or lightweight Prometheus metrics for queue/auth/http |
| TD-15 | Low | Frontend hand-rolled DOM grows complex | `frontend/src/features/*` large modules | introduce typed component boundaries only after behavior tests, not framework rewrite |
| TD-16 | Medium | TypeScript strip-only runtime constrains syntax | parameter properties previously broke Node strip-only execution | keep runtime syntax subset enforced by tests/checks or compile backend before production |

## Resolved in this refactor

- Stale Hydro architecture/deployment docs are rewritten or marked historical; Docker fresh private install is verified.
- `record.histories` now has `(rid,codenavi.generation)` unique index.
- Audit events are queryable through the staff-only `GET /admin/audit` API.
