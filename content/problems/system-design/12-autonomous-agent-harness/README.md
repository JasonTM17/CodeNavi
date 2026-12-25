# Autonomous Agent Production Harness (Capstone)

- **World**: World 4: AI / RAG & Token Governance (`world-4-ai`)
- **Difficulty**: hard (boss)
- **SLA**: p95 ≤ 210 ms, p99 ≤ 380 ms, errorRate ≤ 2%, availability ≥ 98%
- **Budgets**: Gold ≤ $1,650/mo · Silver ≤ $1,880/mo · Hard ≤ $2,150/mo
- **Topics**: `agent-loop-cost` (PARTIAL — each LLM call is priced, but loop-iteration semantics are not simulated), `guardrails` (SIMULABLE), `rag` (SIMULABLE), `multi-zone` (PARTIAL — the `az_outage` fault is modeled, zone placement labels are descriptive), `async-queue` (SIMULABLE)

## Scenario

A production agent platform serves a steady 1,400 RPS baseline and a hidden 2,400 RPS chaos wave (65% reads, 35% async writes, ~18% RAG/LLM calls, ~20% bots, ~850 tokens per AI call). The hidden wave injects three partially overlapping faults: `az_outage` (ticks 2–6), `cache_flush` (tick 4) and `token_flood` (ticks 5–8) which raises AI ratio by +25 points (to ~43%). The goal is to keep every SLA while landing at Gold budget.

## Capstone design pillars

1. **Edge defense**: `guardrail_waf` blocks 95% of bot/prompt-flood traffic before it reaches the gateway; `api_gateway` adds a request control point. Bot floods raise bot ratio and token floods raise AI ratio, so skipping the WAF/cache/routing stack pushes both latency and inference spend past the budget.
2. **Multi-AZ redundancy (N+1)**: `load_balancer`, `app_server`, `redis_cache`, `message_queue`, and `worker_pool` need ≥2 replicas (plus `primary_db` `standbyMultiAz: true` or a fallback edge) so `az_outage` drains one replica without a single point of failure (exactly 2 replicas keep only 50% capacity, so critical tiers should run 3+ replicas or standby).
3. **Connection management**: `pgbouncer_pooler` multiplexes app/worker connections so `dbPoolSize × replicas` does not exhaust `primary_db.maxConnections`.
4. **Async write smoothing**: `message_queue` + `worker_pool` buffer the 35% write mix so primary DB write IOPS stay inside capacity.
5. **RAG & token governance**: `vector_db` serves retrieval, `redis_cache.semanticCache: true` removes ~52% of repeated AI work (and survives cache-flush pressure via `singleflightLock`), `llm_router` with `tieredRouting: true` cuts latency to 0.68× and prices tokens at a $0.95/1M blend, and enough LLM replicas provide both request and `tokenCapacityPerSec` headroom. Keep `maxTokensPerReq` at least the 850-token workload or the context cap fails.
6. **Cache stampede safety**: `singleflightLock: true` on Redis + `exponential_backoff` + `circuitBreaker: true` prevent the hidden `cache_flush` tick from turning into a thundering herd.

The 3★ reference uses roughly **$1,628/mo** (about $980 infra + ~$648 AI inference), leaving about $22 of Gold headroom. Extra replicas or oversized tiers can still pass SLAs while falling to 2★ or 1★.

## Failure matrix

| Reason code | Trigger | Remedy |
| --- | --- | --- |
| `SPOF_DURING_FAILOVER` | `az_outage` hits a single-replica tier or primary DB without standby/fallback | Run ≥2 replicas across LB/app/cache/queue/worker/AI nodes; enable `standbyMultiAz` or add a fallback edge |
| `CACHE_STAMPEDE_OVERLOAD` | `cache_flush` with `singleflightLock: false` | Enable `singleflightLock` and keep cache replicas healthy |
| `TOKEN_BUDGET_BLOWOUT` | Inference spend dominates and total > hard budget | Turn on semantic cache + tiered routing, trim oversized LLM replicas/tiers |
| `TOKEN_CAPACITY_SATURATED` | Surviving AI RPS exceeds LLM token throughput | Add LLM replicas/tier, enable tiered routing, add semantic cache |
| `CONTEXT_BUDGET_TRUNCATED` | `maxTokensPerReq` below the 850-token wave average | Raise `maxTokensPerReq` ≥ 850 |
| `VECTOR_INDEX_MISSING` / `LLM_ROUTER_MISSING` | Missing or unreachable RAG/inference node | Add both components and wire from `app_server` |
| `BOT_FLOOD_UNMITIGATED` | High bot ratio reaches core without WAF | Add `guardrail_waf`; tune `botBlockRatio` |
| `CONN_POOL_EXHAUSTED` / `DB_WRITE_IOPS_SATURATED` | Too many DB connections or unbuffered writes | Add `pgbouncer_pooler`, `message_queue` + `worker_pool` |
| `SLA_LATENCY_EXCEEDED` | p95/p99 over limit | Scale the bottleneck tier, check `preview.nodeLoad` |

## Caveats

- `agent-loop-cost` is **PARTIAL**: the simulator prices each LLM call and hidden token flood, but it does not model loop iteration counts, tool retries, or per-tenant budget buckets.
- `multi-zone` is **PARTIAL**: `az_outage` drains replicas deterministically; explicit zone placement labels are descriptive only.
- Hidden wave details are never exposed through run previews, and submit previews aggregate only public-wave summary/node-load data.
