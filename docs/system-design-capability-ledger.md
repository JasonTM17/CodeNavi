# System Design engine capability ledger

Living document for what the deterministic simulator in `packages/judge-sysdesign/src/simulator.ts`
can actually measure. It exists because the campaign authoring gate must refuse a level that teaches
a topic the engine cannot score: a lesson the engine cannot measure is editorial prose, not a grade.

Verdicts:

- **SIMULABLE** — the mechanic changes the numeric result.
- **PARTIAL** — an adjacent mechanic is measured, so a level can gesture at the topic, but the
  stated lesson is only partly graded.
- **NOT-SIMULABLE** — nothing in the engine reads it; grading a level on it would be theatre.

Every claim below was checked against the current tree (executor version `codenavi-sysdesign/3`,
after the four extensions recorded in ADR 0011) and the symbols named in the evidence column.

## What the engine reads

| Mechanic | Evidence |
|---|---|
| Tier capacity, cost, latency | per-node `capacityRps`, `monthlyCostUsd`, `baseLatencyMs` from `catalog.ts` |
| Machine count | `node.replicas` multiplies capacity and cost |
| Connection pressure | `maxConnections`, `iopsRead`, `iopsWrite`, `memoryGb` |
| Reachability and failover | BFS over `topology.edges`; a reachable `kind: 'fallback'` edge marks its target as a standby/failover endpoint during `az_outage`/`primary_failover` |
| Cache behaviour | `cacheHit` paths, `singleflightLock`, `semanticCache` |
| Retries and retry storms | `retryPolicy`, `circuitBreaker`, `retryCarryFactor` |
| Sharding and search/vector stores | `sharded_db` / `shardKeyQuality` / `hotKeySkew`, `search_index`, `vector_db` |
| Guardrails and rate limiting | `guardrail_waf`, `api_gateway.rateLimitRps` |
| Model routing and token cost | `tieredRouting` (latency ×0.68, $0.95/1M blended cost, 0.70× token-throughput demand), `avgTokensPerReq` (priced/throughput tokens), `maxTokensPerReq` (context cap; below wave requirement triggers fatal `CONTEXT_BUDGET_TRUNCATED`) |
| Semantic cache | `redis_cache.config.semanticCache` removes 52% of AI requests (fixed approximation; +$45/mo per node) and is reflected in the combined cache-hit metric |
| Hidden-wave preview privacy | Submit/validate preview summary, `nodeLoad`, and `bottleneckNodeId` aggregate public waves only; hidden waves/fault schedules remain stripped |
| Token throughput saturation | `tokenCapacityPerSec` × `replicas` capped against `tokensPerRequest`; `TOKEN_CAPACITY_SATURATED` diagnostic and drop accounting |
| Replication lag | `read_replica.config.replicaLagMs` routes stale reads back to `primary_db`; `REPLICA_LAG_STALE_READS` diagnostic at `>= 0.2` stale share |
| Faults | `FaultKind`: `az_outage`, `primary_failover`, `cache_flush`, `bot_flood`, `hot_tenant_spike`, `token_flood`, `downstream_slowdown`, `node_unhealthy`, `deploy_rollout` (last two accept `targetType`, default `app_server`) |
| Health checks / rolling deploy | `node_unhealthy` and `deploy_rollout` remove one replica from a redundant fleet (`(n-1)/n` capacity); single-replica targets crash with `NODE_UNHEALTHY_OUTAGE` / `DEPLOY_ROLLOUT_DOWNTIME` |
| Scoring | `verdict` from `sloMet`; 3/2/1 stars from `monthlyCostUsd` vs `goldBudgetUsd`/`silverBudgetUsd`/`hardBudgetUsd`, with defaults `silver = hard * 0.85`, `gold = hard * 0.65` |
| Failure narration | `CrashDiagnostic{reasonCode, nodeId, metric, threshold, message}` and `crashReport.digest` |

## Known dead parameters (do not build a level on these)

| Declared | Validated | Read by the simulator | Consequence |
|---|---|---|---|
| `EdgeKind` values other than `fallback` (`sync, async, read, write, static`) | yes | **no** | Those edge labels remain descriptive; only `fallback` changes failover physics |
| edge `weight` | yes — range-checked `0.01..100` | **no** | Weighted fan-out is decorative |
| node `zone` | yes | **no** | Multi-zone survives only through the `az_outage` fault, not through zone placement |
| transactional outbox | n/a | **no** | The existing `06-order-outbox-reliability` level grades queue/database effects, not outbox semantics |
| `circuitBreaker` state machine | yes | partial toggle only | The simulator has no half-open/open breaker state; `circuitBreaker: true` only resets `retryCarryFactor` after downstream errors |

## Topic verdicts

| World | Topic | Verdict | Basis / caveat |
|---|---|---|---|
| Foundation | scale up (tier choice) | SIMULABLE | tier `capacityRps` vs offered rps |
| Foundation | scale out (replicas) | SIMULABLE | `replicas` multiplies capacity and cost |
| Foundation | cache | SIMULABLE | `redis_cache` + cache hit paths |
| Foundation | CDN / origin shield | SIMULABLE | `dns_cdn`, `object_storage` origin offload |
| Foundation | background job | SIMULABLE | `message_queue` type-pair probe |
| Foundation | queue / backpressure | SIMULABLE | queue capacity plus retry storm paths |
| Foundation | rate limiting | PARTIAL | `rateLimitRps` is read once; there is no per-client limiter model |
| Foundation | multi-zone | PARTIAL | zone placement unread; `az_outage` fault is the only lever |
| Foundation | health check | SIMULABLE | `node_unhealthy` fault drains one replica; single replica crashes `NODE_UNHEALTHY_OUTAGE` |
| Foundation | rolling deploy | SIMULABLE | `deploy_rollout` fault drains one replica per tick; single replica crashes `DEPLOY_ROLLOUT_DOWNTIME` |
| High load | connection pool | SIMULABLE | `maxConnections`, `pgbouncer_pooler` |
| High load | index tuning | NOT-SIMULABLE | no index model; only `iopsRead`/`iopsWrite` pressure |
| High load | read replica | SIMULABLE | `readReplicaRatio`, replica capacity/IOPS latency |
| High load | replication lag | SIMULABLE | `replicaLagMs` forces stale reads to primary with a degraded diagnostic |
| High load | partitioning / sharding | SIMULABLE | `sharded_db` capacity and shard spread |
| High load | hot shard / hot tenant | SIMULABLE | `hot_tenant_spike` fault + `poor_hot_key` skew |
| High load | failover | SIMULABLE | `primary_failover` / `az_outage` + standby replica or `kind: 'fallback'` edge |
| High load | backoff / retry budget | PARTIAL | retry paths exist, no explicit backoff schedule |
| High load | bulkhead | NOT-SIMULABLE | no per-isolation-group capacity split |
| High load | circuit breaker | NOT-SIMULABLE | no breaker state machine |
| AI apps | token cost | SIMULABLE | `avgTokensPerReq` priced against monthly budget; `maxTokensPerReq` is a context cap, not a discount |
| AI apps | token saturation | SIMULABLE | `tokenCapacityPerSec` caps request throughput; `TOKEN_CAPACITY_SATURATED` diagnostic; tiered routing reduces token demand |
| AI apps | model routing | SIMULABLE | `tieredRouting` lowers latency, blended token cost, and token-throughput pressure |
| AI apps | prompt caching | PARTIAL | cache paths exist but are not prompt-scoped |
| AI apps | semantic cache | PARTIAL | fixed 52% AI-request saving when `redis_cache.semanticCache` is enabled (+$45/mo); real similarity/embedding lookup is not modeled |
| AI apps | RAG | SIMULABLE | `vector_db` is required for AI waves (missing => `VECTOR_INDEX_MISSING` + latency penalty); retrieval quality/reranking is not modeled |
| AI apps | context budget cap | SIMULABLE | `maxTokensPerReq` below the wave's `avgTokensPerReq` triggers fatal `CONTEXT_BUDGET_TRUNCATED` |
| AI apps | reranking | NOT-SIMULABLE | no rerank stage |
| AI apps | streaming / TTFT | NOT-SIMULABLE | latency is per-request, not per-token |
| AI apps | structured output | NOT-SIMULABLE | no schema-validity grading |
| Agent harness | agent loop cost | PARTIAL | priced LLM calls exist; no loop-iteration multiplier |
| Agent harness | durable execution | PARTIAL | queue/`worker_pool` exist; no step-log or replay semantics |
| Agent harness | guardrails | SIMULABLE | `guardrail_waf` + `bot_flood` |
| Agent harness | context compaction | NOT-SIMULABLE | no compaction/summarization; `maxTokensPerReq` only enforces a hard context cap (`CONTEXT_BUDGET_TRUNCATED`) |
| Agent harness | tool timeout | NOT-SIMULABLE | no tool-call stage |
| Agent harness | least privilege | NOT-SIMULABLE | no permission model |
| Agent harness | human in the loop | NOT-SIMULABLE | no approval state |
| Agent harness | per-tenant budget | PARTIAL | `hot_tenant_spike` stresses a tenant; no budget enforcement |

## Consequences for authoring

1. A level's `topicTags` may only use SIMULABLE, or PARTIAL with the caveat stated in its README.
   NOT-SIMULABLE topics may appear as reading material but never as a graded objective.
2. The four minimal extensions that the Phase 8 plan called for are implemented and reflected in
   `content/game/topics.json`: `replicaLagMs`, `node_unhealthy`, `deploy_rollout`, honouring
   `EdgeKind: 'fallback'`, and enforcing `tokenCapacityPerSec`. Each new grading mechanic is proven
   by an engine test and by the startup self-attestation probes in `sysdesign-executor.ts`.
3. Any further engine extension is a versioned change: write the failing engine test first, bump
   `EXECUTOR_VERSION`, review the `golden-vectors.json` diff with a re-scoring note, and update the
   capability verdicts here and in `content/game/topics.json` in the same change.
4. Adding a component or tier is a separate, explicitly versioned change: `runtimeDigest` hashes the
   catalog, so catalog growth rotates the digest while content-only growth does not.
5. `nodeLoad` (peakRps vs capacityRps, droppedRpsTotal, overloaded) is on the sanitized wire so the
   UI can explain failures with the engine's numbers rather than decoration.
