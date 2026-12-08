# RAG Customer Support Copilot

- **World**: World 4: AI / RAG & Token Governance (`world-4-ai`)
- **Difficulty**: medium
- **SLA**: p95 <= 180ms, errorRate <= 0.01
- **Budgets**: Gold <= $550/mo | Silver <= $620/mo | Hard <= $700/mo

## Brief

An AI support copilot serves 300 RPS (85% RAG queries, 1,200 tokens/req). Missing `vector_db` breaks latency SLA, while omitting `semanticCache: true` and `tieredRouting: true` on `llm_router` triggers `TOKEN_BUDGET_BLOWOUT`. Gold ≤ $550/month.
