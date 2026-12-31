# System Design Crash Lab Engine

CodeNavi's **System Design Crash Lab** (`@codenavi/sysdesign` + the `sysdesign` executor in `apps/api/src/executors/`) provides a deterministic, discrete-tick graph flow simulator and multi-world campaign for evaluating cloud and AI/RAG architectures against latency, availability, fault-injection, and monthly cost SLAs.

## Ownership and Source Map

| Component | Location | Responsibility |
| --- | --- | --- |
| Typed component catalog | `packages/judge-sysdesign/src/catalog.ts` | 17 cloud & AI/RAG component definitions across 4 pricing/capacity tiers |
| Contract & topology validator | `packages/judge-sysdesign/src/contract.ts` | Bounds (`<= 40` nodes, `<= 80` edges), DAG cycle checks, C02 graph invariants (durable data-tier path, `app_server` before data tier for sync HTTP, edge-layer order from `client_ingress`), config ranges (`replicaLagMs` in `[0, 10000]`, `staticOffloadRatio <= 0.95`, `botBlockRatio <= 0.95`, `cacheHitRatio <= 0.96`), `config: null` rejected with `INVALID_CONFIG`, fault/target validation, ingress-to-service reachability |
| Discrete-tick simulator | `packages/judge-sysdesign/src/simulator.ts` + `simulation-primitives.ts` | Deterministic flow propagation, queueing latency, failover/disruption faults, token-throughput enforcement, star grading, preview sanitization; shared pure cost/queue/fault/timeline helpers |
| Startup self-attestation | `apps/api/src/executors/sysdesign/startup-attestation.ts` (`runStartupAttestation`) | Sealed legacy oracle (ADR 0020) verifies 11 invariants; the C02 lockstep update gives its token/disruption probes an explicit `app_server -> primary_db` path so `tokenCapacityCaps`, `nodeUnhealthyWa` and `deployRolloutWa` exercise their real faults instead of the no-DB rejection |
| Executor adapter | `apps/api/src/executors/sysdesign/executor.ts` via `sysdesign-executor.ts` (`createSysDesignExecutor`, `registerSysDesignExecutor`) | Registers `system_design:sysdesign_sim` at version `codenavi-sysdesign/3` through `ExecutorRegistryPort` with `verified: true` and `cancellationSafe: true` |
| 12-level campaign corpus | `content/problems/system-design/` | 4 worlds x 3 levels (`01..12`), `catalog.json`, bilingual statements (`vi`/`en`), 3-star references, >=3 WA mutants/level |
| Pure browser rules | `apps/web/src/domain/sysdesign/` | Catalog pricing mirror, topology layout/validation, crash-reason diagnosis (`diagnoses.mjs`), config labels including `replicaLagMs` |
| Shared browser rendering | `apps/web/src/components/system-design/` | Workbench, canvas, inspector, palette, verdict/results renderer and preview timeline; legacy root files are thin facades |
| Engine adoption record | `docs/adr/0011-sysdesign-engine-capability-envelope.md` | What the engine grades, version bump, and deliberate golden re-scoring note |
| Test suites | `tests/sysdesign/` | Unit physics/contract tests (`engine.test.ts`), 12-level certification (`catalog.test.ts`), frozen decisions (`golden.test.ts`, `golden-vectors.json`), independent scoring oracle (`oracle.test.ts`) |

## Component Catalog (17 Components)

1. **Edge & Defense**: `client_ingress`, `dns_cdn`, `guardrail_waf`, `api_gateway`, `load_balancer`
2. **Compute**: `app_server`, `worker_pool`
3. **Cache & Buffering**: `redis_cache`, `message_queue`
4. **Databases & Storage**: `pgbouncer_pooler`, `primary_db`, `read_replica`, `sharded_db`, `search_index`, `object_storage`
5. **AI / RAG**: `vector_db`, `llm_router`

Each component ships four tiers (`t1_starter`, `t2_standard`, `t3_scale`, `t4_enterprise`) with explicit `monthlyCostUsd`, `capacityRps`, `baseLatencyMs`, `maxConnections`, `iopsRead`, `iopsWrite`, and `memoryGb`; `llm_router` tiers also declare `tokenCapacityPerSec` used below.

## Physics & Crash Failure Modes

- **Convex Queueing Latency**: Every hop computes `L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))` where `rho = demandRps / effectiveCapacityRps`.
- **Static & Bot Offload**: `dns_cdn` + `object_storage` absorb static media before `app_server`; `guardrail_waf` blocks bot/prompt floods before `api_gateway` rate limits and `llm_router`.
- **Connection Pool Exhaustion (`CONN_POOL_EXHAUSTED`)**: `sum(app_server.replicas * dbPoolSize) + sum(worker_pool.replicas * dbPoolSize)` is checked against `primary_db.maxConnections` unless multiplexed via `pgbouncer_pooler`.
- **Retry Storm Amplification (`RETRY_STORM_CASCADE`)**: `retryPolicy: "immediate"` multiplies downstream pressure by `2.4x` when drops occur, whereas `exponential_backoff` + `circuitBreaker` bounds retry load and sheds gracefully.
- **Cache Stampede (`CACHE_STAMPEDE_OVERLOAD`)**: `cache_flush` faults or `cacheBustTick` cause a `3.5x` miss surge unless `redis_cache.config.singleflightLock === true`.
- **Async Outbox & Backlog (`QUEUE_BACKLOG_OVERFLOW`, `DB_WRITE_IOPS_SATURATED`)**: `message_queue` buffers write bursts and drains smoothly via `worker_pool` within `primary_db.iopsWrite`.
- **Chaos & Failover (`SPOF_DURING_FAILOVER`, `EdgeKind: 'fallback'`)**: `az_outage` and `primary_failover` fail single-replica components and primary DBs lacking `standbyMultiAz: true` or `replicas >= 2`. A reachable `fallback` edge grants standby only when its target is a distinct, separately-paid, reachable peer of the same component type (for example a second `primary_db`), so a free fallback edge pointing at the only DB node does not rescue `SPOF_DURING_FAILOVER`.
- **Graph & Config Invariants (C02/C05)**: Any effective read/write traffic requires a directed path from `client_ingress` to `primary_db` or `sharded_db` (`MISSING_DATA_TIER_PATH`). Synchronous HTTP traffic requires a reachable `app_server` on a directed path before that durable data tier (`MISSING_APP_SERVER_PATH`). Edges reachable from `client_ingress` must follow ingress → edge → compute → data layer order, and ingress edges must be `sync` or `static` (`INVALID_EDGE_ORDER`). Configs are capped at `staticOffloadRatio <= 0.95`, `botBlockRatio <= 0.95`, `cacheHitRatio <= 0.96`; `"config": null` is rejected with `INVALID_CONFIG`. Go and TS agree on gateway shedding including `originStaticLeak`, LB metrics recording pre-drop demand `peakRps`, and null-config rejection.
- **Read Replica Replication Lag (`REPLICA_LAG_STALE_READS`)**: `read_replica.config.replicaLagMs` (0–10000 ms) makes a deterministic share of offloaded reads stale (`min(0.8, lagMs / 1000)`, weighted 25% when the wave has no writes); stale reads fall back to `primary_db`, raising primary utilization/latency. When the stale share reaches `0.2`, a degraded diagnostic names the lagging replica.
- **Health-Check & Rolling-Deploy Faults (`NODE_UNHEALTHY_OUTAGE`, `DEPLOY_ROLLOUT_DOWNTIME`)**: `node_unhealthy` and `deploy_rollout` faults target a component type (default `app_server`). A fleet with at least two replicas loses one replica's capacity (`(n-1)/n`); a single-replica fleet fails with the corresponding fatal reason code instead of silently degrading. Spec validation rejects unknown fault kinds and target types.
- **Token Throughput (`TOKEN_CAPACITY_SATURATED`)**: `llm_router` request capacity is capped by `min(capacityRps, tokenCapacityPerSec / (avgTokensPerReq * tieredFactor))`, where `avgTokensPerReq` falls back to 1500 and `tieredFactor` is 0.70 when tiered routing is enabled. Demand over the token-bound cap drops requests and emits a fatal `TOKEN_CAPACITY_SATURATED` diagnostic; below the cap, existing RPS utilization physics are unchanged.
- **Sharding Skew (`HOT_SHARD_SKEW`)**: `sharded_db` with `shardKeyQuality: "poor_hot_key"` pins skewed load onto a single shard; `"balanced"` distributes evenly across `shardCount`.
- **AI Token Governance (`TOKEN_BUDGET_BLOWOUT`)**: Evaluates variable monthly inference spend from RAG/LLM RPS and tokens/req; `redis_cache` (`semanticCache: true`) removes 52% of AI requests and adds $45/mo per cache node, and `llm_router` (`tieredRouting: true`) lowers latency to 0.68×, prices inference at a $0.95/1M-token blend versus $3.00/1M, and applies a 0.70× token-throughput demand factor so tiered routing genuinely relieves token saturation. Token cost and throughput always use the wave's `avgTokensPerReq` (fallback 1500); `maxTokensPerReq` is a context-window cap, never a discount — setting it below the wave requirement emits fatal `CONTEXT_BUDGET_TRUNCATED`.

## Grading & Privacy Contract

- **Verdict**: `AC` requires zero fatal crashes, all evaluated waves meeting `maxP95Ms`, `maxP99Ms`, `maxErrorRate`, and `minAvailability`, and `monthlyCostUsd <= hardBudgetUsd`.
- **Stars**: `3` if `<= goldBudgetUsd`, `2` if `<= silverBudgetUsd`, `1` if `<= hardBudgetUsd`, `0` on `WA`/`CE`.
- **Privacy (`run` vs `submit` / `validate`)**:
  - `purpose === 'run'` evaluates **only** `publicWaves` and emits only public waves/ticks (`visibility: 'public'`).
  - `purpose === 'submit' | 'validate'` evaluates `publicWaves + hiddenWaves`, keeps `systemDesignPreview.waves` restricted to public waves, downsamples `timeline` to `<= 120` public ticks, computes preview `summary`, `nodeLoad`, and `bottleneckNodeId` from public waves only (so hidden peaks are not inferable), and validates output through `sanitizeSystemDesignPreview` in `@codenavi/contracts`.
  - Final reason priority is fatal crash first, then budget failure (`TOKEN_BUDGET_BLOWOUT` when inference spend dominates, else `BUDGET_EXCEEDED`) before non-fatal SLA reasons.
  - `GET /problems/:id` exposes sanitized `editorial` VI/EN text (when authored) while continuing to strip hidden waves, hidden fault schedules, reference solutions, and judge testcases.
- **Golden freeze**: `tests/sysdesign/golden-vectors.json` freezes decisions for all 20 published levels. Regenerate only through `node infra/scripts/certify/golden-vectors.mjs --update` with a re-scoring note; the current deliberate update is recorded in ADR 0011 §6.

## Capability Envelope

`docs/system-design-capability-ledger.md` lists which topics the engine can actually grade. `SIMULABLE` topics may be graded; `PARTIAL` topics need a caveat in the level README; `NOT-SIMULABLE` topics are reading only and the campaign certifier rejects them in `topicTags`.
