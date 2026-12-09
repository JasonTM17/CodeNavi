# System Design engine capability ledger

Living document for what the deterministic simulator in `packages/judge-sysdesign/src/simulator.ts`
can actually measure. It exists because the campaign authoring gate added in Phase 5 of the
four-pillar plan must refuse a level that teaches a topic the engine cannot score: a lesson the
engine cannot measure is editorial prose, not a grade.

Verdicts:

- **SIMULABLE** — the mechanic changes the numeric result.
- **PARTIAL** — an adjacent mechanic is measured, so a level can gesture at the topic, but the
  stated lesson is only partly graded.
- **NOT-SIMULABLE** — nothing in the engine reads it; grading a level on it would be theatre.

Every claim below was checked against the current tree at commit `dbe3c62` by symbol counting the
simulator source, not by inference from the catalog.

## What the engine reads

| Mechanic | Evidence |
|---|---|
| Tier capacity, cost, latency | per-node `capacityRps`, `monthlyCostUsd`, `baseLatencyMs` from `catalog.ts` |
| Machine count | `node.replicas` multiplies capacity and cost |
| Connection pressure | `maxConnections`, `iopsRead`, `iopsWrite`, `memoryGb` (1-2 reads each in `simulator.ts`) |
| Reachability | BFS over `topology.edges` using only `e.from`/`e.to` (`simulator.ts:177`), plus a type-pair probe (`simulator.ts:216-219`) |
| Cache behaviour | `cacheHit` paths (4 reads) |
| Retries and retry storms | `retr*` paths (14 reads) |
| Sharding and search/vector stores | `sharded` (17), `search_index` (3), `vector_db` (5) |
| Guardrails | `guardrail` (4) |
| Model routing and token pressure | `tieredRouting` (1), `maxTokensPerReq` (1), `rateLimit` (1) |
| Faults | `FaultKind = az_outage, primary_failover, cache_flush, bot_flood, hot_tenant_spike, token_flood, downstream_slowdown` (`types.ts:99-106`) |
| Scoring | `verdict` from `sloMet`; 3/2/1 stars from `monthlyCostUsd` vs `goldBudgetUsd`/`silverBudgetUsd` (`simulator.ts:1060-1067`), with defaults `silver = hard * 0.85`, `gold = hard * 0.65` (`simulator.ts:256-260`) |
| Failure narration | `CrashDiagnostic{reasonCode, nodeId, metric, threshold, message}` (`types.ts:167-176`) and `crashReport.digest` |

## Known dead parameters (do not build a level on these)

| Declared | Validated | Read by the simulator | Consequence |
|---|---|---|---|
| `EdgeKind` = `sync, async, read, write, static, fallback` (`types.ts`) | yes — `contract.ts:281-300` | **no** | Edge `kind` changes nothing; `fallback` edges do not fail traffic over |
| edge `weight` | yes — range-checked `0.01..100` | **no** | Weighted fan-out is decorative |
| `tokenCapacityPerSec` on all four `llm_router` tiers (`catalog.ts:255-258`) | yes | **no** | Token throughput is unbounded: only `capacityRps` and `maxTokensPerReq` price constrain an LLM node |
| read-replica offload (`simulator.ts:662, 689-693`) | — | lag **no** | Offload is instantaneous, so replication lag cannot bite |
| node `zone` | yes | **no** | Multi-zone survives only through the `az_outage` fault, not through zone placement |
| transactional outbox | n/a | **no** | The existing `06-order-outbox-reliability` level grades queue/database effects, not outbox semantics |

## Topic verdicts

| World | Topic | Verdict | Basis / needed extension |
|---|---|---|---|
| Foundation | scale up (tier choice) | SIMULABLE | tier `capacityRps` vs offered rps |
| Foundation | scale out (replicas) | SIMULABLE | `replicas` multiplies capacity and cost |
| Foundation | cache | SIMULABLE | `redis_cache` + `cacheHit` paths |
| Foundation | CDN / origin shield | SIMULABLE | `dns_cdn`, `object_storage` origin offload |
| Foundation | background job | SIMULABLE | `message_queue` type-pair probe |
| Foundation | queue / backpressure | SIMULABLE | queue capacity plus retry storm paths |
| Foundation | rate limiting | PARTIAL | `rateLimit` is read once; there is no per-client limiter model |
| Foundation | multi-zone | PARTIAL | zone placement unread; `az_outage` fault is the only lever |
| Foundation | health check | NOT-SIMULABLE | no unhealthy-node state — **extension: `node_unhealthy` fault kind** |
| Foundation | rolling deploy | NOT-SIMULABLE | no rollout model — **extension: `deploy_rollout` fault kind** |
| High load | connection pool | SIMULABLE | `maxConnections`, `pgbouncer_pooler` |
| High load | index tuning | NOT-SIMULABLE | no index model; only `iopsRead`/`iopsWrite` pressure |
| High load | read replica | SIMULABLE | `simulator.ts:689-693` |
| High load | replication lag | NOT-SIMULABLE | offload is instantaneous — **extension: `replicaLagMs`** |
| High load | partitioning / sharding | SIMULABLE | `sharded_db` (17 references) |
| High load | hot shard / hot tenant | SIMULABLE | `hot_tenant_spike` fault + shard spread |
| High load | failover | PARTIAL | `primary_failover` works; cross-node fallback edges do not — **extension: honour `EdgeKind:'fallback'`** |
| High load | backoff / retry budget | PARTIAL | retry paths exist, no explicit backoff schedule |
| High load | bulkhead | NOT-SIMULABLE | no per-isolation-group capacity split |
| High load | circuit breaker | NOT-SIMULABLE | no breaker state |
| AI apps | token cost | SIMULABLE | `maxTokensPerReq` priced against budget |
| AI apps | token saturation | NOT-SIMULABLE | `tokenCapacityPerSec` unread — **extension: enforce it** |
| AI apps | model routing | SIMULABLE | `tieredRouting` |
| AI apps | prompt caching | PARTIAL | cache paths exist but are not prompt-scoped |
| AI apps | semantic cache | PARTIAL | `vector_db` retrieval is modelled; dedupe-by-similarity is not |
| AI apps | RAG | SIMULABLE | `vector_db` + `search_index` retrieval path |
| AI apps | reranking | NOT-SIMULABLE | no rerank stage |
| AI apps | streaming / TTFT | NOT-SIMULABLE | latency is per-request, not per-token |
| AI apps | structured output | NOT-SIMULABLE | no schema-validity grading |
| Agent harness | agent loop cost | PARTIAL | priced LLM calls exist; no loop-iteration multiplier |
| Agent harness | durable execution | PARTIAL | queue/`worker_pool` exist; no step-log or replay semantics |
| Agent harness | guardrails | SIMULABLE | `guardrail_waf` + `bot_flood` |
| Agent harness | context compaction | NOT-SIMULABLE | no context-window model |
| Agent harness | tool timeout | NOT-SIMULABLE | no tool-call stage |
| Agent harness | least privilege | NOT-SIMULABLE | no permission model |
| Agent harness | human in the loop | NOT-SIMULABLE | no approval state |
| Agent harness | per-tenant budget | PARTIAL | `hot_tenant_spike` stresses a tenant; no budget enforcement |

## Consequences for authoring

1. A level's `topicTags` may only use SIMULABLE, or PARTIAL with the caveat stated in its README.
   NOT-SIMULABLE topics may appear as reading material but never as a graded objective.
2. Exactly four minimal extensions are planned (Phase 8): `replicaLagMs`, fault kinds
   `node_unhealthy` and `deploy_rollout`, honouring `EdgeKind:'fallback'`, and enforcing
   `tokenCapacityPerSec`. Each is one commit with a failing engine test first, and each bumps
   `EXECUTOR_VERSION` so stale capabilities fail closed instead of grading against an old digest.
3. Adding a component or tier is a separate, explicitly versioned change: `runtimeDigest` hashes
   the catalog, so catalog growth rotates the digest while content-only growth does not.
4. The node-level load a player must see (`peakRps` vs `capacityRps`, dropped requests) is
   computed by the simulator but not exposed on the wire — `sanitizeSystemDesignPreview`
   allowlists keys at `packages/contracts/index.cjs:140`. Phase 2 lifts that restriction; until it
   does, no UI can honestly render "received 600 req/s, capacity 500 req/s".
