# Midnight Cache Stampede

- **World**: World 1: Traffic Surge & Caching (`world-1-surge`)
- **Difficulty**: medium
- **SLA**: p95 <= 135ms, errorRate <= 0.01
- **Budgets**: Gold <= $510/mo | Silver <= $570/mo | Hard <= $640/mo

## Brief

At midnight (and during hidden cache-flush bursts), hot keys expire simultaneously under 6,000 RPS (95% reads). Without `singleflightLock: true` on `redis_cache`, a thundering herd crashes `primary_db`. Meet p95 ≤ 135ms, Gold ≤ $510/month.
