# Adversarial Prompt Flood Defense

- **World**: World 4: AI / RAG & Token Governance (`world-4-ai`)
- **Difficulty**: hard
- **SLA**: p95 <= 170ms, errorRate <= 0.02
- **Budgets**: Gold <= $620/mo | Silver <= $700/mo | Hard <= $820/mo

## Brief

Attackers launch a combined `bot_flood` + `token_flood` against your AI gateway (650 RPS, 1,600-token prompts). Without edge `guardrail_waf`, rate-limited `api_gateway`, `semanticCache`, and `tieredRouting`, token costs explode (`TOKEN_BUDGET_BLOWOUT`). Gold ≤ $620/month.
