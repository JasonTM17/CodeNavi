# RAG Customer Support Copilot

- **World**: World 4: AI / RAG & Token Governance (`world-4-ai`)
- **Difficulty**: medium
- **SLA**: p95 ≤ 180 ms, p99 ≤ 320 ms, errorRate ≤ 1%, availability ≥ 99%
- **Budgets**: Gold ≤ $550/mo · Silver ≤ $620/mo · Hard ≤ $700/mo
- **Topics**: `rag` (SIMULABLE), `vector-search` (SIMULABLE), `token-cost` (SIMULABLE), `semantic-cache` (PARTIAL — similarity hit is modeled as a fixed 52% saving, not a real embedding index), `model-routing` (SIMULABLE)

## Scenario

An AI support copilot serves a business-hours baseline of 180 RPS and must survive a hidden release-day peak of 300 RPS. 85% of traffic is RAG Q&A with ~1,200 tokens per request. The starter only wires `client_ingress → app → llm → db`: it has no `vector_db`, no Redis semantic cache, and a starter LLM router that is neither tiered nor capacity-sized for the peak.

## What the simulator actually grades

| Mechanic | How it is graded | Failure signal |
| --- | --- | --- |
| Retrieval path | `vector_db` must exist and be reachable; adds retrieval latency weighted by `aiRatio` | `VECTOR_INDEX_MISSING` (+140 ms × aiRatio per tick) |
| Inference path | `llm_router` must exist and be reachable; request capacity is `capacityRps × replicas` **and** token capacity `min(tokenCapacityPerSec / effectiveTokensPerRequest)` | `LLM_ROUTER_MISSING`, `TOKEN_CAPACITY_SATURATED` |
| Semantic cache | Any reachable `redis_cache` with `semanticCache: true` removes a fixed 52% of AI requests before vector search and LLM routing; adds $45/mo per Redis node | `TOKEN_BUDGET_BLOWOUT`, token saturation |
| Tiered routing | `llm_router.config.tieredRouting: true` (a) lowers LLM latency to 0.68×, (b) prices inference at a $0.95/1M-token blend instead of $3.00/1M, and (c) reduces token-throughput pressure (0.70× token demand factor) | Budget overrun or token saturation |
| Context window | `maxTokensPerReq` is a cap, not a discount: pricing/throughput always uses the wave's average prompt size. Setting the cap below the wave average truncates RAG context and fails | `CONTEXT_BUDGET_TRUNCATED` |
| Budget | `monthlyCostUsd = infrastructure + peak AI inference`; inference cost is charged from remaining RAG RPS × 2,000 peak seconds × tokens/request | `TOKEN_BUDGET_BLOWOUT`, `BUDGET_EXCEEDED` |

## Reference architecture (3★ Gold)

1. Edge: `client_ingress → api_gateway` (cheap control point; keep budget headroom).
2. Application: `app_server` with a sane `dbPoolSize` and `exponential_backoff`.
3. Cache & retrieval: `redis_cache` with `semanticCache: true` + `vector_db` (t1 starter is enough for 300 RPS at 52% cache hit).
4. Inference: `llm_router` with `tieredRouting: true`, `maxTokensPerReq: 1200` (matches the wave average), and a circuit breaker.
5. Persistence: `primary_db` for fallback storage.

Reference monthly cost is about **$529/mo** (≈ $250 infra + ≈ $279 AI inference), comfortably under Gold ($550). Without `semanticCache` or `tieredRouting`, inference cost explodes past the hard cap; without `vector_db` the latency SLA breaks and RAG retrieval is unavailable.

## Common failure modes and fixes

| Reason | Meaning | Fix |
| --- | --- | --- |
| `VECTOR_INDEX_MISSING` | No reachable `vector_db`; RAG falls back to a full scan (+140 ms weighted by AI traffic) | Add `vector_db` and wire `app → vector_db` |
| `LLM_ROUTER_MISSING` | No reachable `llm_router` | Add `llm_router` and wire `app → llm_router` |
| `TOKEN_CAPACITY_SATURATED` | Remaining AI RPS × tokens/request exceeded `tokenCapacityPerSec` | Enable `semanticCache`/`tieredRouting`, add LLM replicas, or raise the LLM tier |
| `CONTEXT_BUDGET_TRUNCATED` | `maxTokensPerReq` is smaller than the wave's required token context | Raise the cap to at least the prompt length (e.g. 1200 here) |
| `TOKEN_BUDGET_BLOWOUT` | Inference dominates monthly spend and exceeds the SLA budget | Enable semantic cache and tiered routing; avoid oversizing LLM tiers |
| `SLA_LATENCY_EXCEEDED` | p95/p99 over budget from retrieval + inference + queueing | Scale app/LLM, cut unnecessary nodes, verify wiring without cycles |

## Study checklist

- Start with a **public Run**: it uses only the public wave, so it never exposes hidden peaks.
- Watch the live **AI / RAG Readiness** checklist while editing (`vector_db`, `llm_router`, `semanticCache`, `tieredRouting`, context cap, token headroom).
- After a Submit, read the **AI/RAG Insights** panel: infrastructure vs inference cost, `vector_db`/`llm_router` utilization, and concrete next steps for the failure reason.
- Check that adding replicas does not blow the budget: every extra node costs monthly infrastructure, while token spend scales with surviving AI traffic × tokens/request.
