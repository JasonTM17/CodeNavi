# Flash-Sale Bot Tsunami & Retry Storm

- **World**: World 2: Bottlenecks & Cascade Storms (`world-2-bottleneck`)
- **Difficulty**: medium
- **SLA**: p95 <= 130ms, errorRate <= 0.03
- **Budgets**: Gold <= $470/mo | Silver <= $530/mo | Hard <= $600/mo

## Brief

A flash sale draws 9,000 RPS mixed with a 45% scalper bot flood. Using `retryPolicy: "immediate"` amplifies drops by 2.4x into `RETRY_STORM_CASCADE`. Combine `guardrail_waf`, rate-limited `api_gateway`, `redis_cache`, and `exponential_backoff` + `circuitBreaker`. Gold ≤ $470/month.
