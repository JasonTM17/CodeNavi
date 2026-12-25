# ADR 0011 — System Design engine capability envelope and versioned scoring

- Status: accepted
- Date: 2026-12-24
- Extends: ADR 0006 (deterministic System Design simulation and privacy separation)

## Context

ADR 0006 made the System Design Crash Lab deterministic and private, and the engine freeze in
`tests/sysdesign/golden-vectors.json` protects published levels from silent re-grading. The
capability ledger (`docs/system-design-capability-ledger.md`) then separated what the simulator can
actually measure from editorial prose. At the end of that audit five declared mechanics were still
decorative or missing:

- `read_replica` accepted only `readReplicaRatio`; replication lag had no effect on the result.
- `EdgeKind: 'fallback'` was validated but ignored, so a fallback edge could not rescue a single
  primary database during failover.
- Health-check and rolling-deploy topics had no fault representation.
- `llm_router` tiers declared `tokenCapacityPerSec`, but only request capacity and token cost were read.

Leaving those topics in the campaign would have graded a lesson the engine did not measure.

## Decision

Implement the four planned engine extensions inside `@codenavi/sysdesign` while keeping the run/submit
privacy boundary and deterministic canonical digests from ADR 0006, then bump the executor version to
`codenavi-sysdesign/2`.

### 1. Replication lag is a freshness fallback

`read_replica.config.replicaLagMs` is validated as a finite value in `[0, 10000]` ms (default `0`).
When lag is non-zero, a deterministic share of would-be replica reads is stale and falls back to the
primary database:

`staleShare = min(0.8, replicaLagMs / 1000) * (hasWrites ? 1 : 0.25)`

The offloaded replica demand is reduced by `staleShare`, primary read load and latency rise, and a
degraded `REPLICA_LAG_STALE_READS` diagnostic is emitted once `staleShare >= 0.2`. With the default
`0`, replica physics and the twelve existing golden references are unchanged.

### 2. `fallback` edges are real failover endpoints

A reachable edge with `kind: 'fallback'` marks its target node as a standby endpoint for AZ/failover
physics. During `az_outage` or `primary_failover`, a target is considered to have standby capacity,
so the graph can survive a single primary database that has neither `standbyMultiAz` nor
`replicas >= 2`. An identical topology with the same edge as `sync` still fails
`SPOF_DURING_FAILOVER`; the edge label is now decisive rather than decorative. Existing crash messages
are kept byte-for-byte so historical golden digests remain stable.

### 3. Health failures and rolling deployments are explicit faults

Two fault kinds are added and validated at spec load:

- `node_unhealthy` — a targeted component type loses one replica to failed health checks.
- `deploy_rollout` — a targeted component type is drained one replica at a time during rollout.

Both default `targetType` to `app_server`. A fleet with `n >= 2` replicas keeps `(n - 1) / n` capacity;
a single-replica fleet fails with a distinct fatal reason code (`NODE_UNHEALTHY_OUTAGE` or
`DEPLOY_ROLLOUT_DOWNTIME`). Fault schedules, wave faults and `targetType` are validated in
`packages/judge-sysdesign/src/contract.ts`, so an unknown fault can no longer be silently ignored.

### 4. Token throughput is enforced

For each `llm_router`, request capacity is bounded by both `capacityRps` and
`sum(tokenCapacityPerSec * replicas) / tokensPerRequest`, where `tokensPerRequest` is
`node.config.maxTokensPerReq ?? wave.avgTokensPerReq ?? 1500`. Drops and downstream error accounting
use the tighter effective cap. When token throughput is the binding constraint and demand exceeds it,
the simulator emits a `TOKEN_CAPACITY_SATURATED` diagnostic and marks the LLM node overloaded.
Request-latency utilization keeps its historical RPS formula until token saturation is reached, so
workloads that never hit the token ceiling are not re-graded.

### 5. Startup self-attestation and version pinning

`runStartupAttestation()` now proves eleven invariants before the executor registers:
the original six (reference AC, over-budget WA, SPOF WA, connection-pool WA, replay digest
determinism, run privacy isolation) plus `replicaLagBites`, `fallbackFailoverSurvives`,
`tokenCapacityCaps`, `nodeUnhealthyWa` and `deployRolloutWa`. `EXECUTOR_VERSION` is
`codenavi-sysdesign/2`, and `runtimeDigest` hashes the version, catalog, replay digest and all
checks, so a stale worker fails closed through the existing exact-version routing instead of grading
with old physics.

### 6. Deliberate golden-vector re-scoring note

An intentional engine change requires regenerating `tests/sysdesign/golden-vectors.json` with
`node infra/scripts/certify/golden-vectors.mjs --update` and reviewing the diff. In this change:

- All twelve reference solutions, all reference star/cost decisions and every mutant verdict,
  reason code, star count and monthly cost are unchanged.
- Only the `starter` vectors of `10-rag-support-copilot` and `11-prompt-flood-defense` change
  `previewDigest` / `crashDigest` (the latter also gains one overloaded LLM node), because their
  under-provisioned LLM now hits the newly enforced token ceiling. Verdict (`WA`), reason code
  (`VECTOR_INDEX_MISSING`), stars, cost and first crash are unchanged.

## Capability envelope consequences

- `content/game/topics.json` promotes `replication-lag`, `health-check`, `rolling-deploy`, `failover`
  and a new `token-saturation` topic to `SIMULABLE`; `multi-zone` remains `PARTIAL` because zone
  placement still has no model beyond faults.
- Still deliberately outside the envelope: index tuning, bulkhead, circuit-breaker state, streaming
  TTFT, reranking, structured-output validity, agent context compaction, tool timeout, least
  privilege, human-in-the-loop approvals, per-tenant budget enforcement and transactional outbox
  semantics. A level may teach them as reading, but the certification gate refuses to grade them.
- Any future engine extension must add a failing engine test first, bump `EXECUTOR_VERSION` when
  scoring physics change, and land its golden-vector diff with a written re-scoring note such as the
  one above.

## Amendment 2026-12-25 — version `codenavi-sysdesign/3` (AI/RAG fairness and preview privacy)

AI/RAG grading fixes require a new engine version (`codenavi-sysdesign/3`) and a fresh golden-vector
re-scoring note:

- **Context caps are not discounts**: token cost and throughput always use the wave's
  `avgTokensPerReq`; a reachable `llm_router.maxTokensPerReq` below that requirement is fatal
  `CONTEXT_BUDGET_TRUNCATED`.
- **Semantic cache** now computes a deterministic combined hit rate instead of recursive averaging;
  the fixed 52% AI request saving and +$45/month cache surcharge remain.
- **Tiered routing** applies a 0.70× token-throughput demand factor (in addition to ×0.68 latency and
  $0.95/1M blended cost) so it genuinely relieves `TOKEN_CAPACITY_SATURATED`; token exhaustion is
  fatal and budget failures (`TOKEN_BUDGET_BLOWOUT` / `BUDGET_EXCEEDED`) rank ahead of non-fatal SLA
  reasons.
- **Hidden-wave preview privacy**: `summary`, `nodeLoad`, and `bottleneckNodeId` aggregate public
  waves only; hidden waves still decide verdict/stars/monthly cost.
- Golden re-score: all twelve references remain 3★ AC and all starters/mutants WA. Level 11
  (`11-prompt-flood-defense`) raises its context cap from 1200 to the real 1600-token wave size and
  retunes budgets to Hard $880 / Silver $760 / Gold $680 (reference cost $672.06); its first mutant
  now isolates `TOKEN_BUDGET_BLOWOUT` rather than context truncation. Preview/crash digests change
  across levels because preview aggregates are public-only; starter reasons on levels 10/11 become
  `TOKEN_CAPACITY_SATURATED`, and capstone mutant 2 surfaces `TOKEN_BUDGET_BLOWOUT`.

## Verification

- `node --test tests/sysdesign/engine.test.ts tests/sysdesign/golden.test.ts tests/sysdesign/catalog.test.ts tests/sysdesign/oracle.test.ts`
- `npm run content:certify` (campaign staleness + per-level certification against the updated
  topic verdicts)
- `npm run build`, `npm run check`, `npm test`, `npm run test:sql`, `npm run test:e2e`

See `docs/system-design-engine.md` for the engine contract and
`docs/system-design-capability-ledger.md` for the per-topic verdict table.
