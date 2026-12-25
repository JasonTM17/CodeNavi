# Adversarial Prompt Flood Defense

- **World**: World 4: AI / RAG & Token Governance (`world-4-ai`)
- **Difficulty**: hard
- **SLA**: p95 ≤ 170 ms, p99 ≤ 320 ms, errorRate ≤ 2%, availability ≥ 98%
- **Budgets**: Gold ≤ $680/mo · Silver ≤ $760/mo · Hard ≤ $880/mo
- **Topics**: `guardrails` (SIMULABLE), `token-cost` (SIMULABLE), `model-routing` (SIMULABLE), `semantic-cache` (PARTIAL — fixed 52% saving approximation), `rate-limiting` (PARTIAL — gateway cap is read once, no per-client bucket)

## Scenario

An AI gateway sees a normal 260 RPS public baseline with ~10% bot traffic and ~1,400-token prompts. The hidden wave is an adversarial **prompt flood**: 650 RPS with a combined `bot_flood` (raises bot ratio by +0.45) and `token_flood` (raises AI ratio by +0.25 and keeps long ~1,600-token prompts). Without edge filtering, caching, tiered routing, and enough token capacity, inference spend blows past the hard budget.

The reference architecture lands at **$672.06/mo** (about $305 infra + ~$367 AI inference), which fits the $680 Gold cap with ~$8 headroom. The public wave requires 1,400 tokens and the hidden wave requires 1,600; `maxTokensPerReq` must be at least 1,600 for submit (or omitted). Setting 1200/1400 truncates hidden prompts and fails with `CONTEXT_BUDGET_TRUNCATED`.

## Defense layers that are actually graded

1. **Edge guardrail**: `guardrail_waf` with `botBlockRatio` (reference 0.95) removes most bot traffic before the gateway and LLM router. Missing WAF forces even the legitimate gateway to absorb bot floods and raises cost/latency.
2. **Gateway & rate limit**: `api_gateway` rates/queues traffic; `rateLimitRps` is a single global cap in this simulator. Keep it above legitimate peak (e.g. 400 RPS here) or the gateway sheds legitimate requests.
3. **Semantic cache**: `redis_cache` with `semanticCache: true` + `singleflightLock: true` removes 52% of AI calls before vector/LLM work and adds a $45/mo surcharge.
4. **Vector retrieval + tiered LLM**: `vector_db` avoids the +140 ms × aiRatio full-scan penalty; `llm_router` with `tieredRouting: true` lowers latency to 0.68×, prices tokens at $0.95/1M (vs $3.00/1M), and reduces token-throughput demand to 0.70×.
5. **Compute & DB**: two `app_server` replicas with `exponential_backoff`/`circuitBreaker`; `primary_db` for persistence.

## Reason codes and remedies

| Code | Cause | Fix |
| --- | --- | --- |
| `CONTEXT_BUDGET_TRUNCATED` | `maxTokensPerReq` < 1,600-token wave requirement | Raise the cap to ≥ 1,600 (or omit it) |
| `TOKEN_BUDGET_BLOWOUT` | Inference spend dominates after bot flood / missing cache/routing | Add WAF, semantic cache, tiered routing; keep LLM tier minimal |
| `TOKEN_CAPACITY_SATURATED` | Surviving AI RPS × tokens exceeds `tokenCapacityPerSec` | Add LLM replicas/tier; enable tiered routing/cache |
| `VECTOR_INDEX_MISSING` | No reachable `vector_db` | Add `vector_db`, wire `app → vec` |
| `LLM_ROUTER_MISSING` | No reachable `llm_router` | Add `llm_router`, wire `app → llm` |
| `BOT_FLOOD_UNMITIGATED` | High bot ratio reaches core without WAF | Add `guardrail_waf` |
| `SLA_LATENCY_EXCEEDED` | p95/p99 over 170/320 ms | Scale app/LLM, verify WAF + cache + tiered routing |

## Caveats

- `semantic-cache` is **PARTIAL**: the engine models a deterministic 52% AI request saving, not real embedding similarity or prompt-scoped caching.
- `rate-limiting` is **PARTIAL**: `rateLimitRps` caps aggregate gateway throughput; there is no per-client token bucket.
- Token cost and throughput are priced from the wave's average prompt size; config caps never discount inference cost.
