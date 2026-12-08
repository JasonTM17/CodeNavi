# System Design Crash Lab Engine

CodeNavi's **System Design Crash Lab** (`@codenavi/sysdesign` + the `sysdesign` executor in `apps/api/src/executors/`) provides a deterministic, discrete-tick graph flow simulator and multi-world campaign for evaluating cloud and AI/RAG architectures against latency, availability, fault-injection, and monthly cost SLAs.

## Ownership and Source Map

| Component | Location | Responsibility |
| --- | --- | --- |
| Typed component catalog | `packages/judge-sysdesign/src/catalog.ts` | 17 cloud & AI/RAG component definitions across 4 pricing/capacity tiers |
| Contract & topology validator | `packages/judge-sysdesign/src/contract.ts` | Bounds (`<= 40` nodes, `<= 80` edges), DAG cycle checks, config ranges, ingress-to-service reachability |
| Discrete-tick simulator | `packages/judge-sysdesign/src/simulator.ts` | Deterministic flow propagation, queueing latency, failure detection, star grading, preview sanitization |
| Startup self-attestation | `apps/api/src/executors/sysdesign-executor.ts` (`runStartupAttestation`) | Verifies reference AC, over-budget WA, SPOF WA, conn-pool WA, replay digest determinism, and Run privacy |
| Executor adapter | `apps/api/src/executors/sysdesign-executor.ts` (`createSysDesignExecutor`, `registerSysDesignExecutor`) | Registers `system_design:sysdesign_sim` through `ExecutorRegistryPort` with `verified: true` and `cancellationSafe: true` |
| 12-level campaign corpus | `content/problems/system-design/` | 4 worlds x 3 levels (`01..12`), `catalog.json`, bilingual statements (`vi`/`en`), 3-star references, >=3 WA mutants/level |
| Test suites | `tests/sysdesign/` | Unit physics/contract tests (`engine.test.ts`) and 12-level certification (`catalog.test.ts`) |

## Component Catalog (17 Components)

1. **Edge & Defense**: `client_ingress`, `dns_cdn`, `guardrail_waf`, `api_gateway`, `load_balancer`
2. **Compute**: `app_server`, `worker_pool`
3. **Cache & Buffering**: `redis_cache`, `message_queue`
4. **Databases & Storage**: `pgbouncer_pooler`, `primary_db`, `read_replica`, `sharded_db`, `search_index`, `object_storage`
5. **AI / RAG**: `vector_db`, `llm_router`

Each component ships four tiers (`t1_starter`, `t2_standard`, `t3_scale`, `t4_enterprise`) with explicit `monthlyCostUsd`, `capacityRps`, `baseLatencyMs`, `maxConnections`, `iopsRead`, `iopsWrite`, and `memoryGb`.

## Physics & Crash Failure Modes

- **Convex Queueing Latency**: Every hop computes `L = L0 * (1 + rho^2 / (2 * (1 - min(rho, 0.995))))` where `rho = demandRps / effectiveCapacityRps`.
- **Static & Bot Offload**: `dns_cdn` + `object_storage` absorb static media before `app_server`; `guardrail_waf` blocks bot/prompt floods before `api_gateway` rate limits and `llm_router`.
- **Connection Pool Exhaustion (`CONN_POOL_EXHAUSTED`)**: `sum(app_server.replicas * dbPoolSize) + sum(worker_pool.replicas * dbPoolSize)` is checked against `primary_db.maxConnections` unless multiplexed via `pgbouncer_pooler`.
- **Retry Storm Amplification (`RETRY_STORM_CASCADE`)**: `retryPolicy: "immediate"` multiplies downstream pressure by `2.4x` when drops occur, whereas `exponential_backoff` + `circuitBreaker` bounds retry load and sheds gracefully.
- **Cache Stampede (`CACHE_STAMPEDE_OVERLOAD`)**: `cache_flush` faults or `cacheBustTick` cause a `3.5x` miss surge unless `redis_cache.config.singleflightLock === true`.
- **Async Outbox & Backlog (`QUEUE_BACKLOG_OVERFLOW`, `DB_WRITE_IOPS_SATURATED`)**: `message_queue` buffers write bursts and drains smoothly via `worker_pool` within `primary_db.iopsWrite`.
- **Chaos & Failover (`SPOF_DURING_FAILOVER`)**: `az_outage` and `primary_failover` fail single-replica components and primary DBs lacking `standbyMultiAz: true` or `replicas >= 2`.
- **Sharding Skew (`HOT_SHARD_SKEW`)**: `sharded_db` with `shardKeyQuality: "poor_hot_key"` pins skewed load onto a single shard; `"balanced"` distributes evenly across `shardCount`.
- **AI Token Governance (`TOKEN_BUDGET_BLOWOUT`)**: Evaluates variable monthly inference spend from RAG/LLM RPS and tokens/req; `redis_cache` (`semanticCache: true`) and `llm_router` (`tieredRouting: true`) keep token spend within budget.

## Grading & Privacy Contract

- **Verdict**: `AC` requires zero fatal crashes, all evaluated waves meeting `maxP95Ms`, `maxP99Ms`, `maxErrorRate`, and `minAvailability`, and `monthlyCostUsd <= hardBudgetUsd`.
- **Stars**: `3` if `<= goldBudgetUsd`, `2` if `<= silverBudgetUsd`, `1` if `<= hardBudgetUsd`, `0` on `WA`/`CE`.
- **Privacy (`run` vs `submit` / `validate`)**:
  - `purpose === 'run'` evaluates **only** `publicWaves` and emits only public waves/ticks (`visibility: 'public'`).
  - `purpose === 'submit' | 'validate'` evaluates `publicWaves + hiddenWaves`, keeps `systemDesignPreview.waves` restricted to public waves, downsamples `timeline` to `<= 120` public ticks, and validates output through `sanitizeSystemDesignPreview` in `@codenavi/contracts`.
